// @vitest-environment node
/**
 * 书库豆瓣抓取测试（ADR-0291）：解析纯函数 / 检索两路链 / 详情扁平键解析 / 分类回填 /
 * ISBN 第三腿 / 写回「缺失才填」（md frontmatter + EPUB BsMark）/ 单本编排。
 * 夹具取自 2026-11-08 实测真实响应形状（小王子 subject 1084336）。
 */
import { describe, it, expect } from 'vitest';
import { MockVault, mockAppWithVault, parseFrontmatter } from '../mock-vault';
import { makeApp } from '../helpers/app';
import {
  parseBookSuggest, parseSubjectSearchData, parseIsbnFromHtml, pickCategoryTag, cleanBookQuery,
  queryBookCandidates, fetchBookSubject, fillBookDouban, applyDoubanFieldsMark,
  type DoubanBookDeps,
} from '../../src/bookshelf/douban-fetcher';

/** 实测 suggest 响应形状（小王子，UTF-8） */
const SUGGEST_JSON = JSON.stringify([
  { title: '小王子', url: 'https://book.douban.com/subject/1084336/', pic: 'https://img3.doubanio.com/view/subject/s/public/s1237549.jpg', author_name: '[法] 安东尼·德·圣-埃克苏佩里', year: '2003', type: 'b', id: '1084336' },
  { title: '电影小王子', url: 'https://movie.douban.com/subject/25774504/', pic: '', author_name: '', year: '2015', type: 'movie', id: '25774504' },
  { title: '小王子', url: 'https://music.douban.com/subject/1401863/', pic: '', author_name: '', year: '', type: 'music', id: '1401863' },
]);

/** subject_search 内嵌 __DATA__ 形状（防御式解析夹具；真条目形状待限流窗口过后以轨迹锁死） */
const SUBJECT_SEARCH_DATA = JSON.stringify({
  total: 15,
  count: 15,
  error_info: '',
  items: [
    { id: '1084336', title: '小王子', url: 'https://book.douban.com/subject/1084336/', img: 'https://img3.doubanio.com/view/subject/s/public/s1237549.jpg', author_name: ['[法] 安东尼·德·圣-埃克苏佩里', '马振骋'], year: '2003' },
    { id: '20443559', title: '小王子（另一个版本）', url: 'https://book.douban.com/subject/20443559/', img: '', author_name: '某人', year: '2013' },
  ],
  text: '小王子',
});
const SUBJECT_SEARCH_THROTTLED = JSON.stringify({ total: 0, count: 15, error_info: '搜索访问太频繁。', items: [], text: '小王子' });

/** 实测 rexxar 书籍详情扁平键（小王子 1084336 关键字段子集） */
const BOOK_SUBJECT_JSON = JSON.stringify({
  title: '小王子',
  author: ['[法] 安东尼·德·圣-埃克苏佩里'],
  translator: ['马振骋'],
  press: ['人民文学出版社'],
  pubdate: ['2003-8'],
  pages: ['97'],
  price: ['22.00元'],
  rating: { count: 805035, value: 9.1, star_count: 4.5 },
  cover_url: 'https://img3.doubanio.com/view/subject/l/public/s1237549.jpg',
  url: 'https://book.douban.com/subject/1084336/',
  tags: [],
  subtype: 'book',
});

const TAGS_JSON = JSON.stringify({ tags: ['小王子', '童话', '经典', '圣埃克苏佩里', '外国文学'] });
const ISBN_HTML = '<div id="info">出版社: 人民文学出版社<br/>ISBN: 9787020042494<br/>装帧</div>';

function mkDeps(over: Partial<DoubanBookDeps> & { routes?: Record<string, string> } = {}): DoubanBookDeps {
  const routes = over.routes ?? {};
  return {
    httpGet: async (url) => routes[url] ?? routes['*'] ?? null,
    downloadBinary: async () => null,
    writeBinary: async () => {},
    mkdir: async () => {},
    doubanCookie: over.doubanCookie,
  };
}

describe('豆瓣书籍解析纯函数（ADR-0291）', () => {
  it('parseBookSuggest：只留 type=b 书条目（影视/音乐滤掉），sid=id 直取', () => {
    const r = parseBookSuggest(SUGGEST_JSON);
    expect(r.length).toBe(1);
    expect(r[0].sid).toBe('1084336');
    expect(r[0].title).toBe('小王子');
    expect(r[0].author).toContain('圣-埃克苏佩里');
    expect(r[0].year).toBe('2003');
    expect(parseBookSuggest('not json')).toEqual([]);
    expect(parseBookSuggest('[]')).toEqual([]);
  });

  it('parseSubjectSearchData：items 防御式解析（数组 author_name join、id 直取）；「太频繁」归 throttled', () => {
    const r = parseSubjectSearchData(SUBJECT_SEARCH_DATA);
    expect(r.throttled).toBe(false);
    expect(r.candidates.length).toBe(2);
    expect(r.candidates[0].sid).toBe('1084336');
    expect(r.candidates[0].title).toBe('小王子');
    expect(r.candidates[0].author).toBe('[法] 安东尼·德·圣-埃克苏佩里 / 马振骋');
    expect(r.candidates[0].year).toBe('2003');
    expect(r.candidates[1].author).toBe('某人');
    const throttled = parseSubjectSearchData(SUBJECT_SEARCH_THROTTLED);
    expect(throttled.throttled).toBe(true);
    expect(throttled.candidates).toEqual([]);
    expect(parseSubjectSearchData('broken').candidates).toEqual([]);
  });

  it('parseIsbnFromHtml：详情页 HTML 首个 ISBN13', () => {
    expect(parseIsbnFromHtml(ISBN_HTML)).toBe('9787020042494');
    expect(parseIsbnFromHtml('登录墙 HTML 没有 ISBN')).toBe('');
    expect(parseIsbnFromHtml('978702004249 是 12 位不匹配')).toBe('');
  });

  it('pickCategoryTag：跳过书名本身与作者名片段，取首个真分类 tag', () => {
    expect(pickCategoryTag(['小王子', '童话', '经典', '圣埃克苏佩里', '外国文学'], '小王子', '[法] 安东尼·德·圣-埃克苏佩里')).toBe('童话');
    expect(pickCategoryTag([], 'x', '')).toBe('');
    expect(pickCategoryTag(['小王子'], '小王子', '')).toBe('');
  });

  it('cleanBookQuery：剥掉书名尾误贴的 ISBN（反查接口已废，尾缀只会搜不到）', () => {
    expect(cleanBookQuery('活着 9787506365437')).toBe('活着');
    expect(cleanBookQuery('小王子 ISBN:9787020042494')).toBe('小王子');
    expect(cleanBookQuery('普通书名')).toBe('普通书名');
  });
});

describe('检索链（ADR-0291 修订 5：suggest 全名→变体→重试→subject_search）', () => {
  it('suggest 命中即用；带副标题书名走变体重试；200+空数组交 subject_search 兜底', async () => {
    const hit = await queryBookCandidates('小王子', mkDeps({ routes: { 'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': SUGGEST_JSON } }));
    expect(hit.kind).toBe('hit');
    expect(hit.candidates[0].sid).toBe('1084336');
    // 软拒绝：suggest 恒空 → 2s 重试 → subject_search 兜底（限流未触发时返回候选）
    const fallback = await queryBookCandidates('小王子', mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': '[]',
      'https://book.douban.com/subject_search?search_text=%E5%B0%8F%E7%8E%8B%E5%AD%90&cat=1001': `<script>window.__DATA__=${SUBJECT_SEARCH_DATA};</script>`,
    } }));
    expect(fallback.kind).toBe('hit');
    expect(fallback.candidates[0].sid).toBe('1084336');
    // subject_search 报「搜索访问太频繁」→ blocked（限流话术）
    const throttled = await queryBookCandidates('小王子', mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': '[]',
      'https://book.douban.com/subject_search?search_text=%E5%B0%8F%E7%8E%8B%E5%AD%90&cat=1001': `<script>window.__DATA__=${SUBJECT_SEARCH_THROTTLED};</script>`,
    } }));
    expect(throttled.kind).toBe('blocked');
    // 登录墙 JSON（suggest 带 code）→ blocked
    const blocked = await queryBookCandidates('小王子', mkDeps({ routes: { '*': '{"code":99}' } }));
    expect(blocked.kind).toBe('blocked');
    // 全链空无拦 → notfound
    const none = await queryBookCandidates('不存在的书', mkDeps({ routes: { '*': '[]' } }));
    expect(none.kind).toBe('notfound');
  });

  it('suggest 空时主书名变体接手：全名（带副标题）不命中，变体命中', async () => {
    const asked: string[] = [];
    const deps = mkDeps();
    deps.httpGet = async (url) => {
      asked.push(decodeURIComponent(url));
      // 全名恒空；变体（剥副标题）命中
      return decodeURIComponent(url).includes('q=学会提问（') ? '[]' : JSON.stringify([{ title: '学会提问', type: 'b', id: '555', author_name: '', year: '2021', pic: '' }]);
    };
    const r = await queryBookCandidates('学会提问（原书第11版）', deps);
    expect(r.kind).toBe('hit');
    expect(r.candidates[0].sid).toBe('555');
    expect(asked.some((u) => u.includes('q=学会提问（原书第11版）'))).toBe(true);
    expect(asked.some((u) => u.includes('q=学会提问'))).toBe(true); // 变体查询发出过
  });

  it('检索键剥 ISBN 尾缀后请求（URL 内已编码）', async () => {
    let asked = '';
    const deps = mkDeps();
    deps.httpGet = async (url) => { asked = url; return SUGGEST_JSON; };
    await queryBookCandidates('活着 9787506365437', deps);
    expect(decodeURIComponent(asked)).toContain('q=活着');
    expect(asked).not.toContain('9787506365437');
  });
});

describe('详情解析（扁平键 + tags + ISBN 第三腿）', () => {
  it('fetchBookSubject：扁平键取字段 + rating 拆分 + 分类 tag + HTML ISBN', async () => {
    const deps = mkDeps({ routes: {
      'https://m.douban.com/rexxar/api/v2/subject/1084336': BOOK_SUBJECT_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/1084336/tags': TAGS_JSON,
      'https://book.douban.com/subject/1084336/': ISBN_HTML,
    } });
    const info = await fetchBookSubject('1084336', '小王子', deps);
    expect(info?.author).toBe('[法] 安东尼·德·圣-埃克苏佩里');
    expect(info?.translator).toBe('马振骋');
    expect(info?.press).toBe('人民文学出版社');
    expect(info?.pubDate).toBe('2003-8');
    expect(info?.pages).toBe('97');
    expect(info?.score).toBe('9.1');
    expect(info?.scoreCount).toBe('805035');
    expect(info?.category).toBe('童话');
    expect(info?.isbn).toBe('9787020042494');
    expect(info?.url).toContain('book.douban.com/subject/1084336');
    // 被风控（登录墙）→ null
    const blocked = await fetchBookSubject('1', 'x', mkDeps({ routes: { '*': '<html>墙</html>' } }));
    expect(blocked).toBeNull();
  });
});

describe('写回「缺失才填」（C8/C9 口径）', () => {
  it('md：processFrontmatter 缺失键才写、豆瓣链接恒更新；已有手工值不动', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\nauthor: 手填作者\ncategory: 历史\n豆瓣评分: 8.8\n---');
    const app = makeApp(vault);
    const file = { path: '书库/A.md' };
    const { applyDoubanFieldsMd } = await import('../../src/bookshelf/douban-fetcher');
    await applyDoubanFieldsMd(app, file, {
      sid: '1', title: 'A', author: '豆瓣作者', translator: '某某', press: '出版社X', pubDate: '2003-8',
      pages: '97', price: '22.00元', score: '9.1', scoreCount: '805035', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '外国文学', isbn: '9787020042494',
    }, true);
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(fm.author).toBe('手填作者'); // 已有手工值不覆盖
    expect(fm.category).toBe('历史'); // 分类已有不动
    expect(String(fm['豆瓣评分'])).toBe('8.8'); // 已有不动（数值串经 YAML 还原为数字，读侧 String 归一）
    expect(fm['出版社']).toBe('出版社X'); // 缺失才填
    expect(fm['出版时间']).toBe('2003-8');
    expect(fm['译者']).toBe('某某');
    expect(String(fm.isbn)).toBe('9787020042494'); // 纯数字 ISBN 经 YAML 还原为数字，读侧 String 归一
    expect(String(fm['评分人数'])).toBe('805035');
    expect(fm['豆瓣链接']).toBe('https://book.douban.com/subject/1/'); // 恒写（修正脏值）
  });

  it('EPUB：BsMark.douban 逐字段缺失才填、url 恒写；与 fav/abandoned 并存不互踩', async () => {
    const vault = new MockVault();
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({
      'books/x.epub': { fav: true, favReason: '好', abandoned: true },
    }));
    const app = mockAppWithVault(vault);
    await applyDoubanFieldsMark(app, 'books/x.epub', {
      sid: '1', title: 'X', author: '', translator: '译', press: '社', pubDate: '2020-1',
      pages: '', price: '', score: '8.5', scoreCount: '12345', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '', isbn: '9787000000002',
    });
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    const mark = raw['books/x.epub'];
    expect(mark.fav).toBe(true);
    expect(mark.favReason).toBe('好');
    expect(mark.abandoned).toBe(true);
    expect(mark.douban).toMatchObject({ press: '社', pubDate: '2020-1', translator: '译', score: '8.5', scoreCount: '12345', url: 'https://book.douban.com/subject/1/' });
    expect(mark.douban.pages).toBeUndefined(); // 空值不写
  });

  it('EPUB 分类回填（ADR-0291 补）：现有分类（weave subjects）缺失才写、有则不动', async () => {
    const vault = new MockVault();
    const app = mockAppWithVault(vault);
    // 无分类：回填进 mark.douban.category
    await applyDoubanFieldsMark(app, 'books/a.epub', {
      sid: '1', title: 'A', author: '', translator: '', press: '', pubDate: '',
      pages: '', price: '', score: '8', scoreCount: '1', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '外国文学', isbn: '',
    }, null);
    // 已有分类（weave subjects 给了）：不回填
    await applyDoubanFieldsMark(app, 'books/b.epub', {
      sid: '2', title: 'B', author: '', translator: '', press: '', pubDate: '',
      pages: '', price: '', score: '7', scoreCount: '2', url: 'https://book.douban.com/subject/2/',
      coverUrl: '', category: '科幻', isbn: '',
    }, '推理');
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['books/a.epub'].douban.category).toBe('外国文学');
    expect(raw['books/b.epub'].douban.category).toBeUndefined();
  });
});

describe('单本编排（fillBookDouban）', () => {
  const INFO_JSON = BOOK_SUBJECT_JSON;

  it('多候选 → ambiguous 交 UI 确认（带候选表）；唯一命中自动采用', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const multi = mkDeps({ routes: { 'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([
      { title: 'A', type: 'b', id: '1', author_name: '甲', year: '2001', pic: '' },
      { title: 'A', type: 'b', id: '2', author_name: '乙', year: '2009', pic: '' },
    ]) } });
    const r1 = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, multi);
    expect(r1.ok).toBe(false);
    if (!r1.ok && r1.reason === 'ambiguous') expect(r1.candidates.length).toBe(2);
    const single = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '1', author_name: '甲', year: '2001', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/1': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/1/tags': TAGS_JSON,
      'https://book.douban.com/subject/1/': ISBN_HTML,
    } });
    const r2 = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, single);
    expect(r2.ok).toBe(true);
    // 唯一命中已把豆瓣字段写进 frontmatter
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(String(fm['豆瓣评分'])).toBe('9.1');
  });

  it('sid 直取（候选确认后）跳过检索直接抓详情', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const deps = mkDeps({ routes: {
      'https://m.douban.com/rexxar/api/v2/subject/42': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/42/tags': '[]',
      'https://book.douban.com/subject/42/': ISBN_HTML,
    } });
    const r = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, deps, '42');
    expect(r.ok).toBe(true);
  });

  it('失败语义分家（ADR-0291 修订）：HTTP 4xx/登录墙 = blocked（风控话术），真网络异常 = network', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    // suggest 命中 + 详情 403（httpGet 返回 null = HTTP 错误状态，throw:false 语义）→ blocked
    const blockedDeps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '1', author_name: '', year: '', pic: '' }]),
      '*': '',
    } });
    const rBlocked = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, blockedDeps);
    expect(rBlocked).toMatchObject({ ok: false, reason: 'blocked' });
    // 真网络异常（httpGet 上抛 DNS 错）→ network
    const netDeps = mkDeps();
    netDeps.httpGet = async () => {
      throw new Error('getaddrinfo ENOTFOUND m.douban.com');
    };
    const rNet = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, netDeps);
    expect(rNet).toMatchObject({ ok: false, reason: 'network' });
  });

  it('EPUB：文字写 BsMark + 封面下载落 EPUB COVER/<title>.jpg 并回写 mark.coverPath（2026-12-06 补）', async () => {
    const vault = new MockVault();
    const app = makeApp(vault);
    const deps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=E': JSON.stringify([{ title: 'E', type: 'b', id: '9', author_name: '丙', year: '2017', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/9': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/9/tags': TAGS_JSON,
      'https://book.douban.com/subject/9/': ISBN_HTML,
    } });
    (deps as any).downloadBinary = async () => new Uint8Array([1, 2, 3]); // 封面下载成功
    (deps as any).mkdir = async () => {};
    (deps as any).writeBinary = async (p: string, buf: any) => { vault.files.set(p, `binary:${buf.length}`); };
    const r = await fillBookDouban(app, { title: 'E', isEpub: true, epubVaultPath: '书库/E.epub' }, deps);
    expect(r.ok).toBe(true);
    const coverFile = [...vault.files.keys()].find((k) => k.includes('EPUB COVER/E.jpg'));
    expect(coverFile).toBeTruthy();
    const marksPath = [...vault.files.keys()].find((k) => k.endsWith('bookshelf.json'))!;
    const marks = JSON.parse(vault.files.get(marksPath)!);
    expect(marks['书库/E.epub'].coverPath).toBe('CONFIG/BOOK/EPUB COVER/E.jpg');
    // 下载失败（binary null）→ 不回写、不误报
    const failDeps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=F': JSON.stringify([{ title: 'F', type: 'b', id: '8', author_name: '', year: '', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/8': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/8/tags': TAGS_JSON,
      'https://book.douban.com/subject/8/': ISBN_HTML,
    } });
    (failDeps as any).downloadBinary = async () => null;
    const r2 = await fillBookDouban(app, { title: 'F', isEpub: true, epubVaultPath: '书库/F.epub' }, failDeps);
    expect(r2.ok).toBe(true);
    expect([...vault.files.keys()].some((k) => k.includes('EPUB COVER/F.jpg'))).toBe(false);
  });

  it('批量补全（fillShelfDouban）：只扫缺豆瓣链接的书；单目标无间隔等待即完成', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const deps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '7', author_name: '', year: '', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/7': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/7/tags': '[]',
      'https://book.douban.com/subject/7/': ISBN_HTML,
    } });
    const { fillShelfDouban } = await import('../../src/bookshelf/douban-fetcher');
    const r = await fillShelfDouban(app, [
      { title: 'A', isEpub: false, file: { path: '书库/A.md' } },
      { title: '已有豆瓣', isEpub: false, file: { path: '书库/B.md' }, doubanUrl: 'https://book.douban.com/subject/9/' },
    ], deps);
    expect(r.filled).toBe(1);
    expect(r.notfound + r.blocked + r.ambiguous).toBe(0);
    expect(parseFrontmatter(vault.files.get('书库/A.md')!)!['豆瓣链接']).toBeTruthy();
    expect(vault.files.get('书库/B.md')).toBeUndefined(); // 已有豆瓣链接的书没被碰
  });
});
