/**
 * 书库豆瓣抓取（ADR-0291）：影院三路检索链的书籍同源兄弟（ADR-0129/0178 口径，字段解析各归各域）。
 *
 * 检索两路：①book.douban.com suggest（书籍专用 host——影院 suggest 走 movie host 且只留
 * movie/tv 条目，书条目被滤，不能直接复用链体；头构造复用 cinema doubanHeaders + 同一
 * Cookie 设置键 cinemaDoubanCookie）→ ②www.douban.com/search 结果页 HTML（cat=1001
 * 服务端滤书；rexxar search 对书 403 已废——2026-11-09 实测任何 Referer 全 403）。
 * **ISBN 反查接口已废**（suggest 恒 []，2026-11-08 实测），检索键只认书名（书名尾贴的
 * ISBN 自动剥——带着只会搜不到）；ISBN 反过来是**补写字段**：详情 JSON 里没有，走详情页
 * HTML 尽力而为（第三腿，被风控静默跳过——缺 ISBN 不影响其余字段落袋）。
 * 详情 = rexxar api/v2/subject/<sid>（书籍条目扁平键 author/translator/press/pubdate/
 * pages/price/rating/cover_url/url，无 attrs 包裹）+ tags 子端点（分类回填 = 首个非书名/
 * 作者 tag——豆瓣 tags[0] 常是书名本身）。
 * 写回口径沿影院 C8/C9：除豆瓣链接（修正脏值）一律「缺失才填」，md 书直接复用影院
 * updateFrontmatterFields 行级口径；封面 downloadBinary 写 CONFIG/BOOK/<书名>/。
 * EPUB 不是 md 没处写 frontmatter → bookshelf.json BsMark.douban（借书卡台账消费）。
 * 纯逻辑 + 依赖注入（httpGet/downloadBinary），node 环境可测。
 */
import { requestUrl } from 'obsidian';
import { doubanHeaders, updateFrontmatterFields, type FmFieldSpec } from '../cinema/douban-fetcher';
import { sleep } from '../core/utils';
import { enqueueFileTask, storageFile, jsonFileStore } from '../core/storage';
import { tryGetSettings } from '../core/settings-provider';

// ---------- 依赖注入（影院 DoubanFetchDeps 的书籍子集；无 ApiZero——书籍不走付费接口） ----------

export type HttpGet = (url: string, headers?: Record<string, string>) => Promise<string | null>;
export type DownloadBinary = (url: string, headers?: Record<string, string>) => Promise<ArrayBuffer | null>;

export interface DoubanBookDeps {
  httpGet: HttpGet;
  downloadBinary: DownloadBinary;
  writeBinary: (path: string, data: ArrayBuffer) => Promise<void>;
  mkdir: (path: string) => Promise<void>;
  /** 豆瓣 Cookie（复用影院设置键 cinemaDoubanCookie——同一豆瓣帐号单一配置） */
  doubanCookie?: string;
}

export interface DoubanBookCandidate {
  sid: string;
  title: string;
  author: string;
  year: string;
  pic: string;
}

export interface DoubanBookInfo {
  sid: string;
  title: string;
  author: string;
  translator: string;
  press: string;
  pubDate: string;
  pages: string;
  price: string;
  score: string;
  scoreCount: string;
  url: string;
  coverUrl: string;
  /** 分类候选（tags 子端点首个非书名/作者 tag；拿不到为空串——缺失才填语义自然兜住） */
  category: string;
  /** ISBN13（详情页 HTML 尽力而为；拿不到为空串） */
  isbn: string;
}

export type DoubanBookOutcome =
  | { ok: true; info: DoubanBookInfo }
  | { ok: false; reason: 'ambiguous'; candidates: DoubanBookCandidate[] }
  | { ok: false; reason: 'blocked' | 'notfound' | 'network' };

// ---------- 纯解析 ----------

/** suggest 条目（book host；type='b' 才是书） */
interface BookSuggestItem {
  title?: string;
  id?: string;
  img?: string;
  author_name?: string;
  year?: string;
  type?: string;
}

/** 纯函数：解析 book.douban.com suggest JSON（只留 type='b' 书条目；sid=id 直取） */
export function parseBookSuggest(jsonText: string): DoubanBookCandidate[] {
  let items: unknown;
  try {
    items = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(items)) return [];
  const out: DoubanBookCandidate[] = [];
  for (const it of items as BookSuggestItem[]) {
    const sid = String(it?.id ?? '').trim();
    if (it?.type !== 'b' || !/^\d+$/.test(sid)) continue;
    out.push({
      sid,
      title: String(it?.title ?? '').trim(),
      author: String(it?.author_name ?? '').trim(),
      year: String(it?.year ?? '').trim(),
      pic: String(it?.img ?? '').trim(),
    });
  }
  return out;
}

/** 纯函数：详情页 HTML 提 ISBN13（97[89] 开头 13 位首个匹配——唯一来源，尽力而为） */
export function parseIsbnFromHtml(html: string): string {
  const m = html.match(/97[89]\d{10}/);
  return m ? m[0] : '';
}

/** 纯函数：分类候选 = tags 里首个不与书名/作者重合的 tag（豆瓣 tags[0] 常是书名本身；
 *  作者名片段也跳——「圣埃克苏佩里」这种 tag 属于作者不是分类） */
export function pickCategoryTag(tags: string[], title: string, author: string): string {
  const t = title.trim();
  const a = author.trim();
  for (const raw of tags) {
    const tag = String(raw).trim();
    if (!tag) continue;
    if (t && (tag === t || tag.includes(t) || t.includes(tag))) continue;
    if (a && a.includes(tag)) continue;
    return tag;
  }
  return '';
}

/** 书名检索键清理：用户把 ISBN 贴在书名尾（「活着 9787506365437」）时剥掉——ISBN 反查
 *  接口已废，带着尾缀只会搜不到 */
export function cleanBookQuery(title: string): string {
  return title.replace(/\s*(?:ISBN|isbn)?[:：]?\s*97[89]\d{10}\s*$/, '').trim();
}

// ---------- 检索链（suggest 全名 → 主书名变体 → 2s 重试 → subject_search 限流感知） ----------
// rexxar search 对书已废（2026-11-09 实测任何 Referer 全 403；subject 详情接口仍活）；
// www.douban.com/search 结果页走 Node https 恒 403（TLS 指纹级拦截，curl 同头 200——
// 网页端点对非浏览器客户端更严），两者均不设路。suggest 是宽松池（实测限流窗口内
// rexxar/search 全挂时 suggest 仍 200 命中）；subject_search 内嵌 __DATA__ 带「搜索
// 访问太频繁」限流信号，作末路兜底并给用户限流话术。

type BookProbeResult = { kind: 'hit' | 'empty' | 'blocked' | 'network'; results: DoubanBookCandidate[] };

/** 软拒绝形态（沿影院口径）：登录墙 HTML（非 JSON）/ 带 code 的对象响应都算被拦；
 *  suggest 的「200+空数组」归 empty 交下一路 */
function bookResponseLooksBlocked(text: string | null): boolean {
  if (!text) return true;
  const t = text.trim();
  if (!t.startsWith('[') && !t.startsWith('{')) return true;
  try {
    const j = JSON.parse(t);
    return Boolean(j && typeof j === 'object' && !Array.isArray(j) && j.code !== undefined);
  } catch {
    return true;
  }
}

async function probeBookSuggest(name: string, deps: DoubanBookDeps): Promise<BookProbeResult> {
  const headers = doubanHeaders('https://book.douban.com/', { doubanCookie: deps.doubanCookie } as never, true);
  let json: string | null;
  try {
    json = await deps.httpGet(`https://book.douban.com/j/subject_suggest?q=${encodeURIComponent(name)}`, headers);
  } catch {
    return { kind: 'network', results: [] };
  }
  if (bookResponseLooksBlocked(json)) return { kind: 'blocked', results: [] };
  const results = parseBookSuggest(json!);
  return results.length > 0 ? { kind: 'hit', results } : { kind: 'empty', results };
}

/** 纯函数：解析 book.douban.com/subject_search 内嵌 window.__DATA__（书籍搜索页）。
 *  error_info 含「频繁」= 搜索限流（返回 throttled）；items 形状防御式解析
 *  （id/title/url/img/author_name/year 缺项跳过）。 */
export function parseSubjectSearchData(jsonText: string): { candidates: DoubanBookCandidate[]; throttled: boolean } {
  let j: any;
  try {
    j = JSON.parse(jsonText);
  } catch {
    return { candidates: [], throttled: false };
  }
  if (!j || typeof j !== 'object') return { candidates: [], throttled: false };
  if (String(j.error_info ?? '').includes('频繁')) return { candidates: [], throttled: true };
  const items = Array.isArray(j.items) ? j.items : [];
  const out: DoubanBookCandidate[] = [];
  for (const it of items as any[]) {
    const sid = String(it?.id ?? '').trim() || String(it?.url ?? '').match(/subject\/(\d+)/)?.[1] || '';
    if (!sid) continue;
    out.push({
      sid,
      title: String(it?.title ?? '').trim(),
      author: Array.isArray(it?.author_name) ? it.author_name.map((x: unknown) => String(x).trim()).join(' / ') : String(it?.author_name ?? '').trim(),
      year: String(it?.year ?? '').trim(),
      pic: String(it?.img ?? '').trim(),
    });
  }
  return { candidates: out, throttled: false };
}

/** 三路单发：book.douban.com/subject_search（内嵌 __DATA__；同 host 宽松池；带限流感知） */
async function probeBookSubjectSearch(name: string, deps: DoubanBookDeps): Promise<BookProbeResult> {
  const headers = doubanHeaders('https://book.douban.com/', { doubanCookie: deps.doubanCookie } as never, true);
  let html: string | null;
  try {
    html = await deps.httpGet(`https://book.douban.com/subject_search?search_text=${encodeURIComponent(name)}&cat=1001`, headers);
  } catch {
    return { kind: 'network', results: [] };
  }
  if (!html) return { kind: 'blocked', results: [] };
  // __DATA__ 提取：花括号惰性配对到 `};`，边界容忍（后面接 window./</script>/var 或文末）——
  // 不依赖换行（页面/夹具的序列化形态可能不同）；JSON 内层对象的 `}` 后面跟的是 `,` 或键名，
  // 不会被误认成顶层收尾
  const m = html.match(/window\.__DATA__\s*=\s*(\{[\s\S]*?\});\s*(?:window\.|<\/script>|var\b|let\b|const\b|$)/);
  if (!m) return /accounts\.douban\.com\/(login|passport)/.test(html.slice(0, 3000)) && !/items/.test(html)
    ? { kind: 'blocked', results: [] }
    : { kind: 'empty', results: [] };
  const { candidates, throttled } = parseSubjectSearchData(m[1]);
  if (candidates.length > 0) return { kind: 'hit', results: candidates };
  return { kind: throttled ? 'blocked' : 'empty', results: [] };
}

/** 主书名变体：剥副标题/版次括号（「击败庄家：21点的有利策略」→「击败庄家」、
 *  「学会提问（原书第11版）」→「学会提问」）——suggest 对长名/带副名命中率更低 */
function mainTitleVariant(q: string): string | null {
  const v = q.split(/[：:（(]/)[0].trim();
  return v && v !== q ? v : null;
}

/** 书名检索链（ADR-0291 修订 5）：suggest(全名) → suggest(主书名变体) → 2s 后 suggest 重试
 *  → subject_search（限流感知兜底）。全空且有路被拦 → blocked、全空无拦 → notfound。 */
export async function queryBookCandidates(name: string, deps: DoubanBookDeps): Promise<{ kind: 'hit' | 'blocked' | 'notfound' | 'network'; candidates: DoubanBookCandidate[] }> {
  const q = cleanBookQuery(name);
  const variant = mainTitleVariant(q);
  let sawBlocked = false;
  let sawNetwork = false;
  const suggestProbe = async (query: string) => {
    const r = await probeBookSuggest(query, deps);
    if (r.kind === 'hit') return { kind: 'hit' as const, candidates: r.results };
    if (r.kind === 'blocked') sawBlocked = true;
    if (r.kind === 'network') sawNetwork = true;
    return null;
  };
  // ① 全名 → ② 主书名变体 → ③ 2s 后全名重试（软拒绝窗口边缘）
  for (const query of [q, ...(variant ? [variant] : [])]) {
    const hit = await suggestProbe(query);
    if (hit) return hit;
  }
  await sleep(1500);
  const retry = await suggestProbe(q);
  if (retry) return retry;
  // ④ subject_search 末路（同 host 宽松池，带限流信号）
  try {
    const r = await probeBookSubjectSearch(q, deps);
    if (r.kind === 'hit') return { kind: 'hit', candidates: r.results };
    if (r.kind === 'blocked') sawBlocked = true;
    if (r.kind === 'network') sawNetwork = true;
  } catch {
    sawNetwork = true;
  }
  if (sawBlocked) return { kind: 'blocked', candidates: [] };
  if (sawNetwork) return { kind: 'network', candidates: [] };
  return { kind: 'notfound', candidates: [] };
}

// ---------- 详情（扁平键 + tags 子端点 + HTML ISBN 第三腿） ----------

/** rexxar 书籍条目扁平值取串（数组 join「 / 」——消费端列表口径与影院一致；单值直取） */
function flat(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean).join(' / ');
  return String(v ?? '').trim();
}

/** 拉 tags 子端点（分类候选源；被拦/空 → []，缺失才填语义自然兜住） */
async function fetchBookTags(sid: string, deps: DoubanBookDeps): Promise<string[]> {
  try {
    const headers = doubanHeaders(`https://book.douban.com/subject/${sid}/`, { doubanCookie: deps.doubanCookie } as never);
    const json = await deps.httpGet(`https://m.douban.com/rexxar/api/v2/subject/${sid}/tags`, headers);
    if (!json) return [];
    const j = JSON.parse(json);
    const tags = Array.isArray(j?.tags) ? j.tags : [];
    return tags.map((t: unknown) => (typeof t === 'string' ? t : String((t as any)?.title ?? ''))).filter(Boolean);
  } catch {
    return [];
  }
}

/** 详情页 HTML 尽力而为拿 ISBN（唯一来源；被风控/超时 → 空串跳过） */
async function fetchIsbnFromPage(sid: string, deps: DoubanBookDeps): Promise<string> {
  try {
    const headers = doubanHeaders(`https://book.douban.com/subject/${sid}/`, { doubanCookie: deps.doubanCookie } as never);
    const html = await deps.httpGet(`https://book.douban.com/subject/${sid}/`, headers);
    if (!html) return '';
    return parseIsbnFromHtml(html);
  } catch {
    return '';
  }
}

/** rexxar 书籍详情 → 规范化信息包（title 兜底回检索名；HTTP 失败/登录墙返回 null——
 *  语义 = blocked，fillBookDouban 据此给「风控」话术；真网络异常**上抛**归 network） */
export async function fetchBookSubject(sid: string, name: string, deps: DoubanBookDeps): Promise<DoubanBookInfo | null> {
  const headers = doubanHeaders(`https://book.douban.com/subject/${sid}/`, { doubanCookie: deps.doubanCookie } as never);
  const json = await deps.httpGet(`https://m.douban.com/rexxar/api/v2/subject/${sid}`, headers);
  if (bookResponseLooksBlocked(json)) return null; // null（HTTP 4xx/5xx）与登录墙都算风控
  let j: any;
  try {
    j = JSON.parse(json!);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object') return null;
  const title = String(j?.title ?? '').trim() || name;
  const author = flat(j?.author);
  return {
    sid,
    title,
    author,
    translator: flat(j?.translator),
    press: flat(j?.press),
    pubDate: flat(j?.pubdate),
    pages: flat(j?.pages),
    price: flat(j?.price),
    score: j?.rating?.value !== undefined ? String(j.rating.value) : '',
    scoreCount: j?.rating?.count !== undefined ? String(j.rating.count) : '',
    url: String(j?.url ?? `https://book.douban.com/subject/${sid}/`).trim(),
    coverUrl: String(j?.cover_url ?? j?.pic?.large ?? '').trim(),
    category: pickCategoryTag(await fetchBookTags(sid, deps), title, author),
    isbn: await fetchIsbnFromPage(sid, deps),
  };
}

// ---------- 写回（缺失才填，豆瓣链接恒写修正脏值；复用影院 updateFrontmatterFields） ----------

/** EPUB 书：bookshelf.json BsMark.douban 包写回（逐字段缺失才填、url 恒写）——
 *  不是 md 没处写 frontmatter；rebuildItems 覆盖并入后借书卡台账消费 */
/** EPUB 书：bookshelf.json BsMark.douban 包写回（逐字段缺失才填、url 恒写）——
 *  不是 md 没处写 frontmatter；rebuildItems 覆盖并入后借书卡台账消费。
 *  currentCategory = 条目现有分类（weave subjects[0]）：非空则分类不回填（缺失才填）。 */
export async function applyDoubanFieldsMark(app: any, key: string, info: DoubanBookInfo, currentCategory?: string | null): Promise<void> {
  if (!key) return;
  const filePath = storageFile('bookshelf.json');
  await enqueueFileTask(filePath, async () => {
    const data = await jsonFileStore<Record<string, unknown>>(filePath, { defaultValue: {}, app }).read();
    const raw = data[key];
    const mark: Record<string, unknown> =
      raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : raw === true ? { fav: true } : {};
    const prev = (mark.douban && typeof mark.douban === 'object' ? mark.douban : {}) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...prev };
    const put = (k: string, v: string, ifMissing = true) => {
      if (!v) return;
      const cur = prev[k];
      const missing = cur === undefined || String(cur).trim() === '';
      if (ifMissing ? missing : true) next[k] = v;
    };
    put('press', info.press);
    put('pubDate', info.pubDate);
    put('translator', info.translator);
    put('isbn', info.isbn);
    put('score', info.score);
    put('scoreCount', info.scoreCount);
    put('url', info.url, false); // 修正脏值
    if (!currentCategory || !currentCategory.trim()) put('category', info.category); // 分类缺失才回填
    mark.douban = next;
    data[key] = mark;
    await jsonFileStore<Record<string, unknown>>(filePath, { defaultValue: {}, app }).write(data);
  });
}

/** md 书：frontmatter 字段写回（vault.process + updateFrontmatterFields 缺失才填）+ 封面
 *  downloadBinary（CONFIG/BOOK/<书名>/douban-cover.jpg，cover 键缺失才填） */
export async function applyDoubanFieldsMd(app: any, file: { path: string }, info: DoubanBookInfo, hasCover: boolean): Promise<void> {
  const fields: Record<string, FmFieldSpec> = {
    作者: { value: info.author, ifMissing: true },
    出版社: { value: info.press, ifMissing: true },
    出版时间: { value: info.pubDate, ifMissing: true },
    译者: { value: info.translator, ifMissing: true },
    isbn: { value: info.isbn, ifMissing: true },
    页数: { value: info.pages, ifMissing: true },
    定价: { value: info.price, ifMissing: true },
    豆瓣评分: { value: info.score, ifMissing: true },
    评分人数: { value: info.scoreCount, ifMissing: true },
    豆瓣链接: info.url, // string = 已有则原地更新（修正脏值）
    category: { value: info.category, ifMissing: true }, // 分类缺失才用豆瓣标签回填
  };
  if (!hasCover) fields['cover'] = { value: 'douban-cover.jpg', ifMissing: true };
  const realFile = app.vault.getAbstractFileByPath(file.path);
  if (!realFile) return;
  await app.vault.process(realFile, (c: string) => updateFrontmatterFields(c, fields));
}

/** md 封面下载（CONFIG/BOOK/<书名>/douban-cover.jpg；文件已存在跳过）。
 *  opts 可改落点目录与文件名（EPUB 补全封面落 EPUB COVER/<title>.jpg，2026-12-06 补）。 */
export async function downloadBookCover(
  deps: DoubanBookDeps,
  title: string,
  coverUrl: string,
  opts: { dir?: string; filename?: string } = {}
): Promise<boolean> {
  if (!coverUrl) return false;
  const dir = opts.dir ?? `CONFIG/BOOK/${title}`;
  const path = `${dir}/${opts.filename ?? 'douban-cover.jpg'}`;
  const buf = await deps.downloadBinary(coverUrl, doubanHeaders('https://book.douban.com/', { doubanCookie: deps.doubanCookie } as never));
  if (!buf) return false;
  try {
    await deps.mkdir(dir);
    await deps.writeBinary(path, buf);
    return true;
  } catch {
    return false;
  }
}

/** EPUB 书的 marks 回写封面路径（resolveEpubCoverPath 第一顺位认它；issue 574 系列） */
export async function applyDoubanCoverPathMark(app: any, key: string, coverPath: string): Promise<void> {
  if (!key || !coverPath) return;
  const filePath = storageFile('bookshelf.json');
  await enqueueFileTask(filePath, async () => {
    const data = await jsonFileStore<Record<string, unknown>>(filePath, { defaultValue: {}, app }).read();
    const raw = data[key];
    const mark: Record<string, unknown> = raw && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : {};
    mark.coverPath = coverPath;
    data[key] = mark;
    await jsonFileStore<Record<string, unknown>>(filePath, { defaultValue: {}, app }).write(data);
  });
}

// ---------- 运行时 deps（requestUrl + vault adapter；影院 douban-queue 同款构造） ----------

// ---------- Node https 直连备用通道（ADR-0291 修订 2；桌面端专属） ----------
// requestUrl 在个别机器上对豆瓣域名整条抛错（2026-11-08 用户实测：curl 全通、插件恒
// 「网络不通」——Electron 网络栈/代理/证书的组合故障，无法远程复现）。桌面端 Obsidian
// 带 Node（window.require），https 模块直连绕开 requestUrl 全部怪癖；移动端没有 Node，
// 保持 requestUrl 单通道。gzip 明确关（Accept-Encoding: identity，Node 不自动解压）。

/** Node 直连结果：null = 传输层失败（连不上/超时——真网络问题）；{status, text} = HTTP 有响应 */
type NodeHttpResult = { status: number; text: string | null } | null;

function nodeHttpsGet(url: string, headers: Record<string, string>, timeoutMs = 20000): Promise<NodeHttpResult> {
  return new Promise((resolve) => {
    try {
      const req = (window as any).require('https') as typeof import('https');
      const u = new URL(url);
      const r = req.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method: 'GET',
          headers: { ...headers, 'Accept-Encoding': 'identity' },
        },
        (res) => {
          // 3xx 跟一跳（豆瓣端点偶发 301 到规范化域名）；手动取 Location，Node 不自动跟
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
            const loc = res.headers.location;
            res.resume();
            if (loc) {
              nodeHttpsGet(new URL(loc, url).toString(), headers, timeoutMs).then(resolve);
              return;
            }
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode || 0, text: Buffer.concat(chunks).toString('utf8') }));
          res.on('error', () => resolve(null));
        }
      );
      r.setTimeout(timeoutMs, () => { r.destroy(); resolve(null); });
      r.on('error', () => resolve(null));
      r.end();
    } catch {
      resolve(null);
    }
  });
}

/** Node https 二进制 GET（封面下载的 Node 优先通道；形状同 nodeHttpsGet，返回 ArrayBuffer） */
function nodeHttpsGetBinary(url: string, headers: Record<string, string>, timeoutMs = 20000): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    try {
      const req = (window as any).require('https') as typeof import('https');
      const u = new URL(url);
      const r = req.request(
        {
          hostname: u.hostname,
          port: u.port || 443,
          path: u.pathname + u.search,
          method: 'GET',
          headers: { ...headers, 'Accept-Encoding': 'identity' },
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
            const loc = res.headers.location;
            res.resume();
            if (loc) {
              nodeHttpsGetBinary(new URL(loc, url).toString(), headers, timeoutMs).then(resolve);
              return;
            }
          }
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) { resolve(null); return; }
            const buf = Buffer.concat(chunks);
            const ab = new ArrayBuffer(buf.length);
            new Uint8Array(ab).set(buf);
            resolve(ab);
          });
          res.on('error', () => resolve(null));
        }
      );
      r.setTimeout(timeoutMs, () => { r.destroy(); resolve(null); });
      r.on('error', () => resolve(null));
      r.end();
    } catch {
      resolve(null);
    }
  });
}

/** 桌面端判定（口径同 settings-main-schema isDesktopShell：window.require 可用） */
function hasNodeHttp(): boolean {
  try {
    return typeof window !== 'undefined' && typeof (window as any).require === 'function';
  } catch {
    return false;
  }
}

// ---------- 诊断轨迹（ADR-0291 排障批；插件存储内环形缓冲，最近 30 条） ----------
// 只经 jsonFileStore 契约写（D3 合规）。排障结束后整文件删除即可。

async function debugLog(entry: Record<string, unknown>): Promise<void> {
  try {
    const filePath = storageFile('bookshelf-debug.json');
    await enqueueFileTask(filePath, async () => {
      const data = await jsonFileStore<{ items?: unknown[] }>(filePath, { defaultValue: {} }).read();
      const items = Array.isArray(data.items) ? data.items : [];
      items.push({ t: new Date().toISOString().slice(11, 23), ...entry });
      await jsonFileStore<{ items?: unknown[] }>(filePath, { defaultValue: {} }).write({ items: items.slice(-30) });
    });
  } catch { /* 诊断日志失败不影响主流程 */ }
}

export function bookDepsFromSettings(app: any): DoubanBookDeps {
  const s = (tryGetSettings() ?? {}) as Record<string, unknown>;
  const adapter = (app?.vault as unknown as { adapter?: { writeBinary?: (p: string, d: ArrayBuffer) => Promise<void>; mkdir?: (p: string) => Promise<void> } })?.adapter;
  // 2026-11-08 实测：豆瓣 suggest/rexxar 对 UA 不敏感（curl 无 UA 也 200）——**不发自定义
  // User-Agent**（requestUrl 对受限头的处理是故障面；Electron 自带 UA 豆瓣照收）。
  // throw:false：HTTP 错误状态（403/418 风控）不再抛错，返回 null 交 probe 层归「blocked」；
  // 真网络异常（DNS/socket）让 requestUrl 的 throw **上抛**——probe 层 catch 归「network」，
  // 两种失败模式语义分开（此前统一吞成 null，403 也报「网络不通」，误导排查）。
  // **Node 直连兜底（修订 2）**：requestUrl 抛错且桌面端有 Node → https 直连重试一次——
  // 个别机器上 Electron 网络栈对豆瓣整条抛错（用户实测），绕开即可用；两者都失败才认败。
  // **桌面端 Node 直连优先（修订 3，2026-11-09）**：用户配了 Cookie 仍被风控——怀疑
  // requestUrl（Electron 会话）不原样发自定义 Cookie 头（会话 Cookie 罐接管/剥离），
  // 登录态根本到不了豆瓣。桌面端有 Node，https 直连的请求头**逐字原样**发出（与 curl
  // 等价，实测 200），故桌面端直接 Node 优先、requestUrl 只做移动端与 Node 异常时的
  // 兜底——Cookie 从此真的能生效。
  const nodeFirst = hasNodeHttp();
  const cookieLen = typeof s.cinemaDoubanCookie === 'string' ? s.cinemaDoubanCookie.trim().length : 0;
  const httpGet: HttpGet = async (url, headers) => {
    const h = { ...(headers || {}) };
    const t0 = Date.now();
    const short = url.replace(/^https:\/\//, '').split('?')[0];
    if (nodeFirst) {
      const r = await nodeHttpsGet(url, h);
      if (r !== null) {
        void debugLog({ kind: 'http', via: 'node', url: short, status: r.status, ms: Date.now() - t0, cookieLen });
        return r.status >= 200 && r.status < 300 ? r.text : null;
      }
      void debugLog({ kind: 'http', via: 'node-fail', url: short, status: 'transport-null', ms: Date.now() - t0, cookieLen });
      // Node 直连失败（连不上/超时）→ requestUrl 兜底（throw:false 语义不变）
    }
    let status: number | string = 'throw';
    try {
      const res = await requestUrl({ url, method: 'GET', headers: h, throw: false });
      status = res.status;
      void debugLog({ kind: 'http', via: 'reqUrl', url: short, status, ms: Date.now() - t0, cookieLen });
      return res.status >= 200 && res.status < 300 ? res.text : null;
    } catch (e) {
      void debugLog({ kind: 'http', via: 'reqUrl', url: short, status: 'throw', err: String((e as Error)?.message || e).slice(0, 120), ms: Date.now() - t0, cookieLen });
      throw e;
    }
  };
  const downloadBinary: DownloadBinary = async (url, headers) => {
    if (nodeFirst) {
      const buf = await nodeHttpsGetBinary(url, { ...(headers || {}) });
      if (buf !== null) return buf;
    }
    const res = await requestUrl({ url, method: 'GET', headers: { ...(headers || {}) }, responseType: 'arrayBuffer', throw: false } as any);
    return res.status >= 200 && res.status < 300 ? (res.arrayBuffer as ArrayBuffer) : null;
  };
  return {
    httpGet,
    downloadBinary,
    writeBinary: async (path, data) => {
      if (!adapter?.writeBinary) throw new Error('adapter.writeBinary 不可用');
      await adapter.writeBinary(path, data);
    },
    mkdir: async (path) => {
      await adapter?.mkdir?.(path);
    },
    doubanCookie: typeof s.cinemaDoubanCookie === 'string' ? s.cinemaDoubanCookie.trim() : '',
  };
}

// ---------- 单本编排 ----------

/** 编排层最小条目面（真 BookshelfItem 天然兼容） */
export interface BookshelfItemLike {
  title: string;
  isEpub: boolean;
  file?: { path: string } | null;
  epubVaultPath?: string | null;
  cover?: string | null;
  doubanUrl?: string | null;
  /** 现有分类（EPUB 分类回填判据：缺失才填；md 侧 frontmatter 缺失判断在写回内） */
  category?: string | null;
}

/** 单本补全（md/EPUB 同口）：检索 → 唯一命中直取 / 多候选交 UI 确认（ambiguous）→
 *  详情 → 写回（md frontmatter + 封面；EPUB BsMark.douban）。
 *  失败语义（ADR-0291 修订）：HTTP 失败/登录墙 = blocked（风控话术 + Cookie 建议）；
 *  真网络异常（DNS/socket，requestUrl 上抛）= network（检查网络话术）——此前 403 被
 *  requestUrl 抛错吞成 null 统一报「网络不通」，误导排查（2026-11-08 用户实测踩坑）。 */
export async function fillBookDouban(app: any, it: BookshelfItemLike, deps: DoubanBookDeps, sid?: string): Promise<DoubanBookOutcome> {
  try {
    let candidates: DoubanBookCandidate[] = [];
    if (sid) {
      candidates = [{ sid, title: it.title, author: '', year: '', pic: '' }];
    } else {
      const q = await queryBookCandidates(it.title, deps);
      if (q.kind !== 'hit') return { ok: false, reason: q.kind };
      if (q.candidates.length === 1) {
        candidates = q.candidates;
      } else {
        return { ok: false, reason: 'ambiguous', candidates: q.candidates };
      }
    }
    const info = await fetchBookSubject(candidates[0].sid, it.title, deps);
    if (!info) return { ok: false, reason: 'blocked' }; // HTTP 4xx/5xx 或登录墙 = 风控
    if (it.isEpub) {
      await applyDoubanFieldsMark(app, it.epubVaultPath || '', info, it.category);
      /* EPUB 补全封面（2026-12-06 补：此前 EPUB 分支只补文字不下载封面，借书卡恒「无封面」）。
         落 CONFIG/BOOK/EPUB COVER/<title>.jpg（resolveEpubCoverPath 候选位）+ 回写 mark.coverPath 双保险。 */
      if (!it.cover && info.coverUrl) {
        const filename = `${it.title}.jpg`;
        const ok = await downloadBookCover(deps, it.title, info.coverUrl, {
          dir: 'CONFIG/BOOK/EPUB COVER',
          filename,
        });
        if (ok) await applyDoubanCoverPathMark(app, it.epubVaultPath || '', `CONFIG/BOOK/EPUB COVER/${filename}`);
      }
    } else if (it.file) {
      await applyDoubanFieldsMd(app, it.file, info, Boolean(it.cover));
      if (!it.cover && info.coverUrl) await downloadBookCover(deps, it.title, info.coverUrl);
    }
    return { ok: true, info };
  } catch {
    return { ok: false, reason: 'network' }; // requestUrl 上抛 = 真网络异常（DNS/socket 断）
  }
}

// ---------- 批量补全（串行防风控；影院批量口径同值） ----------

/** 批量条目间隔 ms：影院实测（2026-10-31，带登录 cookie + Chrome UA）2~4s 随机间隔
 *  连续几十次不触发风控，取安全区上沿 4s */
export const BOOK_FILL_GAP_MS = 4000;
/** 被风控拦截后的退避时长：豆瓣软拒绝窗口实测「以分钟计」，停一拍再试能救回大半 */
export const BOOK_FILL_BLOCK_BACKOFF_MS = 45000;

export async function fillShelfDouban(
  app: any,
  items: BookshelfItemLike[],
  deps: DoubanBookDeps,
  onProgress?: (done: number, total: number, title: string) => void,
  shouldStop?: () => boolean
): Promise<{ filled: number; blocked: number; notfound: number; ambiguous: number }> {
  const targets = items.filter((it) => !it.doubanUrl);
  let filled = 0;
  let blocked = 0;
  let notfound = 0;
  let ambiguous = 0;
  for (let i = 0; i < targets.length; i++) {
    if (shouldStop?.()) break;
    const it = targets[i];
    onProgress?.(i, targets.length, it.title);
    const r = await fillBookDouban(app, it, deps);
    if (r.ok) filled++;
    else if (r.reason === 'blocked') {
      blocked++;
      await sleep(BOOK_FILL_BLOCK_BACKOFF_MS);
    } else if (r.reason === 'ambiguous') {
      ambiguous++; // 批量不弹候选：同名书交单本手动（弹窗确认）
    } else notfound++;
    if (i < targets.length - 1) await sleep(BOOK_FILL_GAP_MS);
  }
  onProgress?.(targets.length, targets.length, '');
  return { filled, blocked, notfound, ambiguous };
}
