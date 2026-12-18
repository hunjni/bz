/**
 * 书架墙（bookshelf）域数据层：书库 md 书目解析 / EPUB(weave-data) 条目 / 统计。
 * 复刻迁移自旧 src/library/items.ts（同语义、独立实现；新旧域并存互不依赖）。
 * - md 书：书库目录（bookshelfFolderPath 空 = 运行时回落旧 libraryFolderPath 存量值）下 frontmatter tags 含 bookTag（旧键存量值）的笔记
 * - EPUB 书：Weave 插件 settings.dataPath（ticket 65；bz 侧无独立路径设置键，缺省回落
 *   CONFIG/STORAGE）下的 weave-data.json 聚合（ADR-0013 口径；与旧域同源同格式）
 * - status 派生：readingDate && !completionDate → 在读；都有 → 已读；否则未读
 * 筛选/排序管道在渲染纯层 shared.ts（ADR-0104）；本文件不依赖渲染层（深审 arch A1）。
 */
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { saveSettings, tryGetSettings } from '../core/settings-provider';
import { localDayKey } from '../core/utils';
import { notice } from '../core/notice';
import { storageFile, jsonFileStore, enqueueFileTask, diskPathExists } from '../core/storage';
import type { BookshelfItem } from './state';
import { M } from './state';
const WEAVE_PLUGIN_ID = 'weave-epub-reader';
/** Weave 阅读数据文件名（EPUB 自动刷新按此后缀识别 json 通道；index.ts 引用） */
export const WEAVE_DATA_FILE = 'weave-data.json';
const COVER_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];

/** 书库文件夹：新设置键优先。
 *  - 旧键 libraryFolderPath 已随 library 域退役，但老库 data.json 里可能只剩它：
 *    这里**一次性把它写进新键**（2026-10-30）——只读不回写的话新键恒空，老用户会被
 *    当成「还没配置书库」挨一次引导，而他明明早就有个书架。
 *  - 两键都没有 = 未配置，返回空串（目录缺省不再回落字面量「书库」）。 */
export function resolveFolderPath(): string {
  // tryGetSettings：未注入提供者（测试/早期调用）时返回空对象，不抛
  const s = tryGetSettings() as Record<string, unknown>;
  const cur = typeof s.bookshelfFolderPath === 'string' ? s.bookshelfFolderPath.trim() : '';
  if (cur) return cur.replace(/^\/+|\/+$/g, '');
  const legacy = typeof s.libraryFolderPath === 'string' ? s.libraryFolderPath.trim() : '';
  if (legacy) {
    s.bookshelfFolderPath = legacy;
    void saveSettings(); // 迁移落盘；未注入提供者时静默（下次进来再迁一次，幂等）
    return legacy.replace(/^\/+|\/+$/g, '');
  }
  return '';
}

/** 书标签：bookTag 键已随 library 域退役从接口删除——运行时读存量值（零感知迁移），缺省 'book' */
export function resolveBookTag(): string {
  const s = tryGetSettings() as Record<string, unknown>;
  return typeof s.bookTag === 'string' && s.bookTag.trim() ? s.bookTag.trim() : 'book';
}

/**
 * 收录谓词（深审 RR-A1 路线 A 供数面单源）：路径是否落在书库目录内。
 * 两形态同权：目录前缀（`书库/…`）与目录本身是单个 md 笔记（`书库.md`）；
 * 三处消费点同刀收敛——scanMarkdownBooks 回落分支、reading-report getAllBookNotes、
 * bookshelf/index 自动刷新 schedule（RR-F7 单文件形态由此补齐）。
 */
export function isBookshelfPath(path: string, folderPath: string): boolean {
  return path === `${folderPath}.md` || path.startsWith(`${folderPath}/`);
}

function parseStatus(readingDate: string | null, completionDate: string | null): string {
  if (readingDate && !completionDate) return '在读';
  if (readingDate && completionDate) return '已读';
  return '未读';
}

/** md 书阅读时长毫秒（issue 226 修书脊全同高）：frontmatter `readingTime`（毫秒数）直读；
 *  缺了再解析 `readingTimeFormat`——中文「N小时M分/N分」或 weave 英文「NhMmSs」双格式。
 *  深审 RR-A1/RR-F5 供数面导出：reading-report 统计层同源消费（时长口径两侧恒等）。 */
export function parseReadingTimeMs(fm: Record<string, unknown> | undefined | null): number {
  const raw = Number(fm?.readingTime);
  if (Number.isFinite(raw) && raw > 0) return Math.round(raw);
  const fmt = String(fm?.readingTimeFormat ?? '').trim();
  if (!fmt) return 0;
  let ms = 0;
  for (const m of fmt.matchAll(/(\d+(?:\.\d+)?)\s*(小时|h|分|min|m|秒|s)/gi)) {
    const v = parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    if (unit === '小时' || unit === 'h') ms += v * 3600000;
    else if (unit === '分' || unit === 'min' || unit === 'm') ms += v * 60000;
    else ms += v * 1000;
  }
  return Math.round(ms);
}

/** 我的评分钳制（ADR-0315）：1~10 整数才收；0、小数、越界、非数一律归 null（宁缺毋错——
 *  「没打分」与「烂到 0 分」共用 0 会打架，故 0 不是合法分值） */
function clampScore(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 10) return null;
  return n;
}

/** md 书目解析（同步；metadataCache frontmatter） */
export function parseBookFile(file: TFile, app: App, folderPath: string, bookTag: string): BookshelfItem | null {
  const metadata = app.metadataCache.getFileCache(file);
  const fm = metadata?.frontmatter;
  if (!fm) return null;
  let tags = fm.tags;
  if (!tags) return null;
  if (!Array.isArray(tags)) tags = [tags];
  if (!tags.includes(bookTag)) return null;

  const title = file.basename;
  const author = fm.author?.toString() || '未知作者';
  const category = fm.category?.toString() || '未分类';
  let cover = fm.cover ? fm.cover.toString() : null;
  if (cover && !cover.includes('/')) {
    cover = `CONFIG/BOOK/${title}/${cover}`;
  }
  const bookReview = fm.bookReview ? fm.bookReview.toString() : null;
  const readingDate = fm.readingDate ? fm.readingDate.toString() : null;
  const completionDate = fm.completionDate ? fm.completionDate.toString() : null;
  const progress = fm.readingProgress !== undefined ? Number(fm.readingProgress) || 0 : 0;
  const readingTimeFormat = fm.readingTimeFormat?.toString() || null;
  const highlights = Number(fm.highlights) || 0;
  const thinks = Number(fm.thinks) || 0;

  return {
    file,
    title,
    author,
    category,
    cover,
    bookReview,
    readingDate,
    completionDate,
    // md 书的 frontmatter 只有日期，没有精确实刻；readingAt/completedAt 留空
    // 深审 func F5：上下界都钳——frontmatter 手滑负数会出「-5%」书脊/进度条
    progress: Math.max(0, Math.min(100, progress)),
    readingTimeFormat,
    readingTimeMs: parseReadingTimeMs(fm),
    highlights,
    thinks,
    // 书脊厚度量（issue 218）：字数（缺省 0，UI 层回退批注密度）
    wordCount: Number(fm.wordCount) || 0,
    pages: Number(fm.pages) || 0,
    // 豆瓣补全字段（ADR-0291）：frontmatter 中文键直读（douban-fetcher 写侧同键）
    publisher: fm['出版社']?.toString() || null,
    pubDate: fm['出版时间']?.toString() || null,
    translator: fm['译者']?.toString() || null,
    isbn: fm.isbn?.toString() || null,
    doubanScore: fm['豆瓣评分']?.toString() || null,
    doubanCount: fm['评分人数']?.toString() || null,
    doubanUrl: /^https?:\/\//.test(String(fm['豆瓣链接'] ?? '')) ? String(fm['豆瓣链接']) : null,
    // 我的评分（ADR-0315）：中文键「评分」与影院个人评分同名同制（1~10 整数），宁缺毋错
    myScore: clampScore(fm['评分']),
    favorite: false, // rebuildItems 统一并入 bookshelf.json 标记（珍藏/弃读）
    favReason: null,
    abandonedDate: null,
    abandonedReason: null,
    status: parseStatus(readingDate, completionDate),
    isEpub: false,
    epubVaultPath: null,
  };
}

/** 扫描书库目录，构建 md 书目列表（不落 M；调用方负责装载）。
 *  B10：目录对象存在时 TFolder 递归直取（大 vault 免全量遍历），否则回落全量过滤。 */
export function scanMarkdownBooks(app: App): BookshelfItem[] {
  const folderPath = resolveFolderPath();
  const bookTag = resolveBookTag();
  const folder = app.vault.getAbstractFileByPath(folderPath) as { children?: any[] } | null;
  const files: any[] = [];
  if (folder && Array.isArray(folder.children)) {
    const stack = [...folder.children];
    while (stack.length) {
      const cur = stack.pop() as any;
      if (Array.isArray(cur?.children)) stack.push(...cur.children);
      else if (cur?.extension === 'md') files.push(cur);
    }
  } else {
    // 回落：目录对象缺失（目录不存在/目录本身是单个 md 笔记）时全量过滤
    // （收录谓词单源 isBookshelfPath：目录前缀 + 目录本身单文件两形态，RR-A1 收敛）
    files.push(...app.vault.getMarkdownFiles().filter((f) => isBookshelfPath(f.path, folderPath)));
  }
  const items: BookshelfItem[] = [];
  for (const file of files) {
    try {
      const item = parseBookFile(file, app, folderPath, bookTag);
      if (item) items.push(item);
    } catch (e) {
      console.warn('处理书目文件失败:', file.path, e);
    }
  }
  return items;
}

// ===== EPUB 书目条目（ADR-0013 口径；数据与旧 library 域同源） =====

/** 归一化 Weave 数据目录：去首尾斜杠，空值回落 CONFIG/STORAGE */
function normalizeWeaveDataPath(value?: string): string {
  const raw = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  return raw || 'CONFIG/STORAGE';
}

/** 解析 Weave 阅读数据目录：读 Weave 插件 settings.dataPath（ticket 65 语义），缺省回落 CONFIG/STORAGE */
export function resolveWeaveDataPath(app: App): string {
  const plugins = (app as any).plugins?.plugins;
  const fromWeave = plugins?.[WEAVE_PLUGIN_ID]?.settings?.dataPath;
  return normalizeWeaveDataPath(fromWeave);
}

function isVaultImageFile(app: App, path: string): boolean {
  const file = (app as any).vault?.getAbstractFileByPath?.(path);
  return Boolean(file) && /\.(png|jpe?g|gif|webp)$/i.test((file as any).name || path);
}

function resolveEpubCoverPath(app: App, meta: any): string | null {
  const coverPath = typeof meta?.coverPath === 'string' ? meta.coverPath.trim() : '';
  if (coverPath && isVaultImageFile(app, coverPath)) return coverPath;
  const title = typeof meta?.title === 'string' ? meta.title.trim() : '';
  if (title) {
    for (const ext of COVER_EXTENSIONS) {
      const candidate = `CONFIG/BOOK/EPUB COVER/${title}.${ext}`;
      if (isVaultImageFile(app, candidate)) return candidate;
    }
  }
  return null;
}

/** 阅读时长毫秒 → 「N小时M分」展示格式（无时长 null；与旧域同文案） */
export function formatReadingTime(totalReadTimeMs: number | undefined): string | null {
  const totalMinutes = Math.round((Number(totalReadTimeMs) || 0) / 60000);
  if (totalMinutes <= 0) return null;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return minutes > 0 ? `${hours}小时${minutes}分` : `${hours}小时`;
  return `${minutes}分`;
}

function toDateTime(timestamp: number | undefined): string | null {
  if (!Number.isFinite(timestamp) || !timestamp) return null;
  const d = new Date(timestamp as number);
  const p2 = (n: number) => String(n).padStart(2, '0');
  // 本地时刻，与 localNow() 同格式：首页时间线按分钟落位用（日期口径仍走 readingDate/completionDate）
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function toDateString(timestamp: number | undefined): string | null {
  if (!Number.isFinite(timestamp) || !timestamp) return null;
  // 本地时区 YYYY-MM-DD（原 UTC 切片会在时区边界偏移一天，audit H；core localDayKey 转发壳）
  return localDayKey(timestamp as number);
}

/** 单本 EPUB 聚合 → 书架条目（缺 title/vaultPath 跳过）
 *  深审 RR-A1 供数面：progress 归一 / subjects 分类 / readingDate 生成三件为共享纯函数，
 *  reading-report buildEpubBookNoteEntry 同源消费（同输入恒同输出，契约对照测试锁死）。 */

/** B6：progress 归一按 CONTEXT 契约（ticket 081/ADR-0034，与 smartcat libraryWeaveDiff 同口径）：
 *  Weave 上报 0-1 小数（1.0=读完 → 100）；>1 为旧版 0-100 口径直接取整（钳 100） */
export function epubProgress(rawPercent: number | undefined): number {
  const raw = typeof rawPercent === 'number' ? rawPercent : 0;
  return raw > 1
    ? Math.min(100, Math.round(raw))
    : Math.round(Math.max(0, Math.min(1, raw)) * 100);
}

/** B11：分类接 Weave 元数据 subjects[0]（issue 221/ADR-0099）；无则置 null（kwFilter 搜「未分类」不误命中 EPUB） */
export function epubCategory(meta: any): string | null {
  const subjects: unknown[] = Array.isArray(meta?.subjects) ? meta.subjects : [];
  return typeof subjects[0] === 'string' && subjects[0].trim() ? subjects[0].trim() : null;
}

/** readingDate 生成（深审 RR-F4 单源）：progress > 0 才带阅读日期——进度重置为 0 的重读书
 *  两侧一致判「未读」，不再「报告按 readingDate 计在读、书架墙按 progress 判未读」分叉 */
export function epubReadingDate(progress: number, lastReadTime: number | undefined): string | null {
  return progress > 0 ? toDateString(lastReadTime) : null;
}

function buildEpubItem(app: App, aggregate: any): BookshelfItem | null {
  const meta = aggregate?.meta;
  const fileRef = aggregate?.file;
  const reading = aggregate?.reading;
  const notes = aggregate?.notes;
  const stats = reading?.stats;
  const vaultPath = typeof fileRef?.vaultPath === 'string' ? fileRef.vaultPath.trim() : '';
  const title = typeof meta?.title === 'string' ? meta.title.trim() : '';
  if (!vaultPath || !title) return null;

  const rawPercent = typeof reading?.position?.percent === 'number' ? reading.position.percent : 0;
  const progress = epubProgress(rawPercent);
  const lastReadTime = Number.isFinite(stats?.lastReadTime) ? stats.lastReadTime : 0;
  const completedTime = Number.isFinite(stats?.completedTime) ? stats.completedTime : 0;
  const totalReadTimeMs = Number.isFinite(stats?.totalReadTime) ? stats.totalReadTime : 0;

  const readingDate = epubReadingDate(progress, lastReadTime);
  const completionDate = toDateString(completedTime);

  const vaultFile = app?.vault?.getAbstractFileByPath?.(vaultPath);
  const epubCategoryValue = epubCategory(meta);
  return {
    file: vaultFile instanceof TFile ? vaultFile : null,
    title,
    author: typeof meta?.author === 'string' && meta.author.trim() ? meta.author.trim() : '未知作者',
    category: epubCategoryValue,
    cover: resolveEpubCoverPath(app, meta),
    bookReview: null,
    // 我的评分（ADR-0315）：EPUB 缺省 null，rebuildItems 从 BsMark.rating 并入
    myScore: null,
    readingDate,
    completionDate,
    readingAt: progress > 0 ? toDateTime(lastReadTime) : null,
    completedAt: toDateTime(completedTime),
    progress,
    readingTimeFormat: formatReadingTime(totalReadTimeMs),
    readingTimeMs: totalReadTimeMs,
    highlights: Array.isArray(notes?.highlights) ? notes.highlights.length : 0,
    thinks: Array.isArray(notes?.excerpts) ? notes.excerpts.length : 0,
    wordCount: 0,
    pages: 0,
    // 豆瓣补全字段（ADR-0291）：EPUB 由 BsMark.douban 在 rebuildItems 覆盖并入
    publisher: null,
    pubDate: null,
    translator: null,
    isbn: null,
    doubanScore: null,
    doubanCount: null,
    doubanUrl: null,
    favorite: false, // rebuildItems 统一并入 bookshelf.json 标记（珍藏/弃读）
    favReason: null,
    abandonedDate: null,
    abandonedReason: null,
    status: completionDate ? '已读' : progress > 0 ? '在读' : '未读',
    isEpub: true,
    epubVaultPath: vaultPath,
  };
}

/** 读侧损坏已告警旗标（深审 arch A3：损坏降级一次性告警；恢复正常后复位） */
let weaveCorruptWarned = false;

/** 读 weave-data.json 聚合（缺失/解析失败返回 []）。
 *  静默语义两侧区分（深审 arch A3）：写侧 mutateWeaveBook 损坏静默 false 是「weave
 *  不在时零侵入」契约；读侧静默吞掉则是排查黑洞——EPUB 区静默清空与「从未用过
 *  Weave」不可区分，故损坏（json 存在但读/解析失败）降级为空时给一次性告警。 */
export async function readWeaveAggregates(app: App): Promise<any[]> {
  const dataPath = resolveWeaveDataPath(app);
  const dataFilePath = `${dataPath}/${WEAVE_DATA_FILE}`;
  const file = app?.vault?.getAbstractFileByPath?.(dataFilePath);
  if (!file) return [];
  let parsed: any;
  try {
    parsed = JSON.parse(await app.vault.adapter.read(dataFilePath));
  } catch (e) {
    console.warn('weave-data.json 读取/解析失败，EPUB 条目降级为空:', dataFilePath, e);
    if (!weaveCorruptWarned) {
      weaveCorruptWarned = true;
      notice('weave 阅读数据文件损坏，书库 EPUB 条目暂时无法显示', 'warning');
    }
    return [];
  }
  const books = parsed?.books;
  if (!books || typeof books !== 'object') return [];
  weaveCorruptWarned = false; // 恢复正常：下次再损坏可再次告警
  return Object.values(books);
}

/** EPUB 条目（异步；缺文件返回 []） */
export async function loadEpubItems(app: App): Promise<BookshelfItem[]> {
  const aggregates = await readWeaveAggregates(app);
  const items: BookshelfItem[] = [];
  for (const aggregate of aggregates) {
    const item = buildEpubItem(app, aggregate);
    if (item) items.push(item);
  }
  return items;
}

/** 有评 EPUB 书目（issue 587，日记书页数据口）：loadEpubItems + 标记表并回 bookReview 的
 *  **轻量纯读取**组合——不动 M.items（与 rebuildItems 的全量重建不同，供跨域消费方安全调用，
 *  home/river 直调 scan+load 不碰状态的同款取舍）。只回 bookReview 非空的书，合并口径与
 *  rebuildItems 的 EPUB 书评并回一致（单源在这边，消费方不重复实现） */
export async function loadReviewedEpubBooks(app: App): Promise<BookshelfItem[]> {
  const [items, marks] = await Promise.all([loadEpubItems(app), readBookMarks(app)]);
  for (const it of items) {
    const mark = marks.get(it.epubVaultPath || '');
    if (mark?.review) it.bookReview = mark.review;
    if (mark?.rating) it.myScore = mark.rating; // ADR-0315：评分随口带出（书票/全文纸显示）
  }
  return items.filter((it) => it.bookReview);
}

/** 重建在途序号（audit I）：并发 rebuild 只有最新一次落袋——旧快照（同步扫描结果）晚到时
 *  不得回写覆盖新数据；参照 library ui 的 bookNotesLoadSeq 先例 */
let rebuildSeq = 0;

// ---------- 好书珍藏 / 中途弃读（ADR-0287/0289；与 favorites 域「收藏本」无关，域内自有标记） ----------
// 落盘 = 数据目录 bookshelf.json（Record<键, BsMark>）：md 书键 = 文件路径、EPUB 键 =
// epubVaultPath（与 shared.ts itemId 同口径，契约对照测试锁死）。不写 frontmatter——
// EPUB 不是 md 没处写；也不写 weave-data.json——那是 Weave 的数据契约（fork-weave-src 043），
// 越界写会被 Weave 侧升级踩掉。书删除/改名后键悬挂：读侧容忍（墙上看不见即可，盘上不清理，
// 书回来还能用）。
// ADR-0289 条目升级：true → BsMark 对象（fav/favReason/abandoned/abandonedDate/abandonedReason）。
// 读侧兼容旧布尔（true 归一为 {fav:true}），写侧恒写对象形态；两形态并存由归一吸收，无需迁移。

/** 条目标记（bookshelf.json 值形态）：珍藏与弃读互不排斥（正交标记），各有独立理由 */
export interface BsMark {
  fav?: boolean;
  favReason?: string;
  abandoned?: boolean;
  /** 弃读日（localDayKey，动作当天；不改 frontmatter 的 readingDate——起读史料不动） */
  abandonedDate?: string;
  abandonedReason?: string;
  /** 豆瓣补全信息（ADR-0291；EPUB 书不是 md 没处写 frontmatter，落标记文件随条目走。
   *  逐字段缺失才填、url 恒写——douban-fetcher applyDoubanFieldsMark 写侧） */
  douban?: {
    press?: string;
    pubDate?: string;
    translator?: string;
    isbn?: string;
    score?: string;
    scoreCount?: string;
    url?: string;
    /** 分类候选（豆瓣 tags 回填；rebuildItems 只在条目无分类（weave subjects 缺）时并入） */
    category?: string;
  };
  /** 用户手动分类（ADR-0292）：借书卡/书脊菜单「调整分类」写——**用户手选永远优先**，
   *  rebuildItems 对 EPUB 直接覆盖（weave subjects 与豆瓣回填都让位）；md 书走
   *  frontmatter（数据源真相在 md），不落此处 */
  userCategory?: string;
  /** EPUB 书评（2026-12-18 口径反转，ADR-0308 补记）：借书卡/书脊菜单「写书评」落——
   *  EPUB 无 md 笔记进不了 frontmatter；不进镜像（review-mirror 只扫 我的/书籍 md）、
   *  暂不上藏书票（日记域数据源只扫 md，issue 587 挂账）。md 书不走此处（真相在 frontmatter） */
  review?: string;
  /** 我的评分（ADR-0315）：EPUB 落此处（md 走 frontmatter 中文键「评分」，真相在 md）；1~10 整数 */
  rating?: number;
}

/** 键保留谓词：mark 还有任何有效字段就留着键。2026-12-18 收紧——旧谓词只看 fav/abandoned，
 *  只有 douban/userCategory 的书一来回珍藏/弃读就被整键删掉（豆瓣/手选分类静默丢失）；
 *  review/rating（ADR-0315 评分）加入后同样受它保护 */
function markHasContent(mark: BsMark): boolean {
  return !!(mark.fav || mark.abandoned || mark.douban || mark.userCategory || mark.review || mark.rating);
}

/** 盘值归一：旧布尔 true → {fav:true}；对象原样（未知键透传，写时自愈收口） */
function normalizeMark(raw: unknown): BsMark {
  if (raw === true) return { fav: true };
  return raw && typeof raw === 'object' ? { ...(raw as BsMark) } : {};
}

/** 条目标记键（bookshelf.json 键口径；md=文件路径、EPUB=epubVaultPath。
 *  与渲染纯层 shared.ts 的 itemId 同源同语义——data.ts 不依赖渲染层（深审 arch A1），
 *  故此处独立实现，两侧恒等由 tests/bookshelf/data.test.ts 契约对照锁死 */
export function bookKey(it: Pick<BookshelfItem, 'file' | 'epubVaultPath'>): string {
  return it.file?.path ?? it.epubVaultPath ?? '';
}

function favStore(app: any) {
  return jsonFileStore<Record<string, unknown>>(storageFile('bookshelf.json'), { defaultValue: {}, app });
}

/** 标记表（键 → 归一 BsMark；缺失/损坏降级空表，损坏留档重建走 jsonFileStore 缺省语义）。
 *  读侧**不建文件**（news.json「文件缺失不建」同口径）——空库/从未标记过的库不落盘：
 *  home 时间线只读采集断言「不创建任何文件」（tests/home/river.test.ts），rebuildItems
 *  又被 timeline-collect 复用，读时建文件会破那条契约。索引与盘上两查（启动扫描窗口内索引滞后）。 */
export async function readBookMarks(app?: any): Promise<Map<string, BsMark>> {
  const filePath = storageFile('bookshelf.json');
  if (app?.vault) {
    if (!app.vault.getAbstractFileByPath(filePath) && !(await diskPathExists(app, filePath))) return new Map();
  }
  const data = await favStore(app).read();
  const out = new Map<string, BsMark>();
  for (const [k, raw] of Object.entries(data)) {
    const mark = normalizeMark(raw);
    if (markHasContent(mark)) out.set(k, mark);
  }
  return out;
}

/** 翻转珍藏标记（读改写整体入 per-path 串行队列，自写并发不互踩）。
 *  设为珍藏时带理由（必填，ADR-0289 弹窗收口）；取消珍藏清 fav/favReason，abandoned 侧不动。
 *  返回翻转后的终态。 */
export async function toggleBookFavorite(app: any, key: string, reason?: string): Promise<{ favorite: boolean; favReason: string | null }> {
  if (!key) return { favorite: false, favReason: null };
  const filePath = storageFile('bookshelf.json');
  return enqueueFileTask(filePath, async () => {
    const data = await favStore(app).read();
    const mark = normalizeMark(data[key]);
    if (mark.fav) {
      delete mark.fav;
      delete mark.favReason;
    } else {
      mark.fav = true;
      mark.favReason = String(reason ?? '').trim();
    }
    if (markHasContent(mark)) data[key] = mark;
    else delete data[key];
    await favStore(app).write(data);
    return { favorite: mark.fav === true, favReason: mark.fav ? mark.favReason || null : null };
  });
}

/** 设置/清除中途弃读（ADR-0289）：设置 = 记当天日期 + 必填理由；清除 = 整段撤掉（理由不留档，
 *  再弃读时弹窗重新收）——正面动作有理由、撤销动作无弹窗，两侧口径对称。 */
export async function setBookAbandoned(app: any, key: string, abandoned: boolean, reason?: string): Promise<void> {
  if (!key) return;
  const filePath = storageFile('bookshelf.json');
  await enqueueFileTask(filePath, async () => {
    const data = await favStore(app).read();
    const mark = normalizeMark(data[key]);
    if (abandoned) {
      mark.abandoned = true;
      mark.abandonedDate = localDayKey(Date.now());
      mark.abandonedReason = String(reason ?? '').trim();
    } else {
      delete mark.abandoned;
      delete mark.abandonedDate;
      delete mark.abandonedReason;
    }
    if (markHasContent(mark)) data[key] = mark;
    else delete data[key];
    await favStore(app).write(data);
  });
}

/** 手动调整分类（ADR-0292）：md 书写 frontmatter `category`（数据源真相在 md，用户显式
 *  动作直接覆盖——非缺失才填）；EPUB 书落 BsMark.userCategory（rebuildItems 覆盖并入，
 *  weave subjects 与豆瓣回填都让位）。内存条目由调用方同步（cinema「内存先行」）。 */
export async function setBookCategory(app: any, it: BookshelfItem, value: string): Promise<boolean> {
  const v = value.trim();
  if (!v) return false;
  if (it.isEpub) {
    if (!it.epubVaultPath) return false;
    const filePath = storageFile('bookshelf.json');
    await enqueueFileTask(filePath, async () => {
      const data = await favStore(app).read();
      const mark = normalizeMark(data[it.epubVaultPath || '']);
      mark.userCategory = v;
      data[it.epubVaultPath || ''] = mark;
      await favStore(app).write(data);
    });
    it.category = v;
    return true;
  }
  if (!it.file) return false;
  await app.fileManager.processFrontMatter(it.file, (fm: Record<string, unknown>) => {
    fm.category = v;
  });
  it.category = v;
  return true;
}

/** md 书标记读完（借书卡唯一写动作，issue 223「纯只读」拍板在此开一口：写 completionDate +
 *  readingProgress=100 进 frontmatter；EPUB 读完由 Weave 报 completedTime，不在此列）。
 *  内存条目同步改（落盘 → metadataCache 就绪是异步的，cinema ui.ts 同款「内存先行」） */
export async function markBookDone(app: App, it: BookshelfItem): Promise<boolean> {
  if (it.isEpub || !it.file) return false;
  const today = localDayKey(Date.now());
  await app.fileManager.processFrontMatter(it.file, (fm: Record<string, unknown>) => {
    fm.completionDate = today;
    fm.readingProgress = 100;
  });
  it.completionDate = today;
  it.progress = 100;
  it.status = '已读';
  return true;
}

/** 未读 → 开始阅读（ADR-0290，镜像 EPUB「打开即开始」语义）：md 书补写 readingDate=今天
 *  （EPUB 开书后 Weave 自动报进度派生起读，md 没有阅读器只能界面写）+ 内存翻在读；
 *  EPUB 无需写。只处理没写过的——completionDate 已在（脏数据半成品书）只开不写，
 *  状态交还原派生口径。 */
/** 书评写回（借书卡「写书评」入口 2026-12-06、书脊菜单入口 2026-12-18）：md 书
 *  processFrontMatter 直写 bookReview——此前的空白就是「从没有 UI 能写」造成的（issue 574
 *  系列）；EPUB 落 BsMark.review（同日口径反转，原「EPUB 无处可写」——标记表珍藏/弃读
 *  同款串行队列，见 setBookReviewMark）。内存条目同步改。空串 = 撤评：md 整段删键
 *  （parse 侧空值本就归 null）、EPUB 删字段。 */
export async function saveBookReview(app: App, it: BookshelfItem, review: string): Promise<boolean> {
  if (it.isEpub) {
    const ok = await setBookReviewMark(app, it, review);
    if (ok) it.bookReview = review || null;
    return ok;
  }
  if (!it.file) return false;
  await app.fileManager.processFrontMatter(it.file, (fm: Record<string, unknown>) => {
    if (review) fm.bookReview = review;
    else delete fm.bookReview;
  });
  it.bookReview = review || null;
  return true;
}

/** EPUB 标记表 read-modify-write 串行收口（书评/评分共用）：fn 改 mark，fn 后按
 *  markHasContent 决定保留或整键删 */
async function updateEpubMark(app: App, key: string, fn: (mark: BsMark) => void): Promise<void> {
  const filePath = storageFile('bookshelf.json');
  await enqueueFileTask(filePath, async () => {
    const data = await favStore(app).read();
    const mark = normalizeMark(data[key]);
    fn(mark);
    if (markHasContent(mark)) data[key] = mark;
    else delete data[key];
    await favStore(app).write(data);
  });
}

/** EPUB 书评落标记表：键 = epubVaultPath（珍藏/弃读同键口径），走 updateEpubMark 串行队列。
 *  不进镜像（review-mirror 只扫 我的/书籍 md）；藏书票已随 issue 587 对有评 EPUB 开放；
 *  借书卡引文区立即可见（内存同步在 saveBookReview 尾部）。空串 = 撤评：删字段，mark
 *  空了整键删 */
async function setBookReviewMark(app: App, it: BookshelfItem, review: string): Promise<boolean> {
  if (!it.epubVaultPath) return false;
  const key = it.epubVaultPath;
  await updateEpubMark(app, key, (mark) => {
    if (review) mark.review = review;
    else delete mark.review;
  });
  return true;
}

/** 我的评分写回（ADR-0315，借书卡/书脊菜单「打分」入口）：**仅已读**收分（1~10 整数，
 *  null = 撤分）。md 书 processFrontMatter 直写 frontmatter 中文键「评分」——与影院个人
 *  评分同名同制，真相在 md；EPUB 落 BsMark.rating（updateEpubMark 串行队列）。内存条目
 *  同步改。非已读/非法分值一律 false（UI 侧入口已按已读裁剪，这里是数据面兜底） */
export async function saveBookRating(app: App, it: BookshelfItem, score: number | null): Promise<boolean> {
  if (it.status !== '已读') return false;
  const v = score === null ? null : clampScore(score);
  if (score !== null && v === null) return false;
  if (it.isEpub) {
    if (!it.epubVaultPath) return false;
    const key = it.epubVaultPath;
    await updateEpubMark(app, key, (mark) => {
      if (v === null) delete mark.rating;
      else mark.rating = v;
    });
    it.myScore = v;
    return true;
  }
  if (!it.file) return false;
  await app.fileManager.processFrontMatter(it.file, (fm: Record<string, unknown>) => {
    if (v === null) delete fm['评分'];
    else fm['评分'] = v;
  });
  it.myScore = v;
  return true;
}

export async function startBookReading(app: App, it: BookshelfItem): Promise<void> {
  if (it.isEpub || !it.file || it.readingDate || it.completionDate) return;
  const today = localDayKey(Date.now());
  await app.fileManager.processFrontMatter(it.file, (fm: Record<string, unknown>) => {
    if (!fm.readingDate) fm.readingDate = today;
  });
  it.readingDate = today;
  it.status = it.completionDate ? '已读' : '在读';
}

/** 重建条目列表（md 同步 + EPUB/标记表异步并入；返回 promise 供 UI 层完成后统一渲染） */
export async function rebuildItems(app: App): Promise<BookshelfItem[]> {
  const seq = ++rebuildSeq;
  const mdItems = scanMarkdownBooks(app);
  const [epubItems, marks] = await Promise.all([loadEpubItems(app), readBookMarks(app)]);
  if (seq !== rebuildSeq) return M.items; // 过期在途重建：已被更新一次的重建取代
  const merged = [...mdItems, ...epubItems];
  // 标记覆盖（ADR-0287/0289/0291）：珍藏/理由并字段；弃读标记**优先于**三态派生——以用户
  // 最后一次显式动作为准（frontmatter 又有完成日期也照弃读显示）；豆瓣信息 EPUB 从
  // BsMark.douban 并入（md 已在 parseBookFile 从 frontmatter 直读）
  for (const it of merged) {
    const mark = marks.get(bookKey(it));
    it.favorite = mark?.fav === true;
    it.favReason = mark?.fav ? mark.favReason || null : null;
    if (mark?.abandoned) {
      it.abandonedDate = mark.abandonedDate || null;
      it.abandonedReason = mark.abandonedReason || null;
      it.status = '弃读';
    } else {
      it.abandonedDate = null;
      it.abandonedReason = null;
    }
    if (mark?.douban && it.isEpub) {
      const d = mark.douban;
      it.publisher = d.press || null;
      it.pubDate = d.pubDate || null;
      it.translator = d.translator || null;
      it.isbn = d.isbn || null;
      it.doubanScore = d.score || null;
      it.doubanCount = d.scoreCount || null;
      it.doubanUrl = /^https?:\/\//.test(String(d.url ?? '')) ? String(d.url) : null;
      // 分类回填（ADR-0291）：EPUB 现有分类来自 weave subjects[0]，缺失（null）才用
      // 豆瓣 tags 候选——weave 有分类的书不动
      if (!it.category && d.category) it.category = d.category;
    }
    // 用户手动分类（ADR-0292）：**永远优先**——EPUB 直接覆盖（weave subjects 与豆瓣
    // 回填都让位）；md 书 frontmatter 是数据源真相（UI 写侧已同步），不走此覆盖
    if (it.isEpub && mark?.userCategory) it.category = mark.userCategory;
    // EPUB 书评（2026-12-18，ADR-0308 补记）：标记表并入——不并回的话任何一次
    // weave-data 变更触发的 rebuild 都会把内存书评顶回 null（rebuildSeq 护栏只挡并发，不挡重扫）
    if (it.isEpub && mark?.review) it.bookReview = mark.review;
    // 我的评分（ADR-0315）：EPUB 从标记表并回（md 真相在 frontmatter「评分」，不走此处）
    if (it.isEpub && mark?.rating) it.myScore = mark.rating;
  }
  M.items.length = 0;
  M.items.push(...merged);
  return merged;
}
