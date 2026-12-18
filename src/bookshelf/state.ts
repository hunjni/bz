/**
 * 书架墙（bookshelf）域状态：模块级可变对象 M（与 cinema 域同构但独立）。
 * 并存式新域：与旧 library 域数据同源（书库目录 md + weave-data.json EPUB 条目），
 * 不改数据格式；日后旧 library 域删除后本域独立承担书库 UI。
 */
import type { App, TFile } from 'obsidian';
import { tryGetSettings } from '../core/settings-provider';

/** 书目条目（md 书与 EPUB 聚合条目统一形状；status 为派生展示态） */
export interface BookshelfItem {
  file: TFile | null;
  title: string;
  author: string;
  /** 分类（md 书 frontmatter category，未写回落「未分类」；EPUB 无分类 null，展示层兜底） */
  category: string | null;
  /** 封面 vault 路径（相对路径由解析时补 CONFIG/BOOK 前缀；无封面 null） */
  cover: string | null;
  bookReview: string | null;
  readingDate: string | null;
  completionDate: string | null;
  /** 起读 / 读完的精确时刻（'YYYY-MM-DD HH:mm:ss'，只有 EPUB 有；md 书只有日期）。
   *  readingDate / completionDate 保持日期口径不动（排序、状态派生、阅读报告都按日），
   *  精确值只给首页时间线按分钟落位。 */
  readingAt?: string | null;
  completedAt?: string | null;
  /** 阅读进度 0-100（已读恒 100） */
  progress: number;
  /** 阅读时长展示文本（frontmatter readingTimeFormat / EPUB 派生「N小时M分」） */
  readingTimeFormat: string | null;
  /** 总阅读时长毫秒（EPUB aggregate 有；md 书无则 0） */
  readingTimeMs: number;
  highlights: number;
  thinks: number;
  /** 字数（md 书 frontmatter wordCount；EPUB 无则 0）——书脊厚度量（issue 218） */
  wordCount: number;
  /** 页数（md 书 frontmatter pages；EPUB 无则 0）——详情台账展示 */
  pages: number;
  /** 好书珍藏标记（ADR-0287；与阅读状态正交——任何状态都可珍藏。
   *  落盘 = 数据目录 bookshelf.json，键口径见 data.ts bookKey；rebuildItems 统一并入） */
  favorite: boolean;
  /** 珍藏理由（ADR-0289；珍藏动作弹窗必填收口，取消珍藏即清；无理由的存量珍藏为 null） */
  favReason: string | null;
  /** 中途弃读日（ADR-0289；bookshelf.json 标记，rebuildItems 并入；非弃读为 null。
   *  弃读标记**优先于**三态派生——status 由 rebuildItems 改写为「弃读」） */
  abandonedDate: string | null;
  /** 弃读理由（ADR-0289 弹窗必填；改回在读即整段撤掉，再弃读重新收） */
  abandonedReason: string | null;
  /** 豆瓣补全字段（ADR-0291）：md 书 = frontmatter 中文键直读；EPUB = BsMark.douban 覆盖并入
   *  （bookshelf.json，不是 md 没处写）。未补全为 null */
  publisher: string | null;
  pubDate: string | null;
  translator: string | null;
  isbn: string | null;
  doubanScore: string | null;
  doubanCount: string | null;
  /** 豆瓣条目链接（补全判据——批量扫描以此判定「缺豆瓣信息的书」） */
  doubanUrl: string | null;
  /** 我的评分（ADR-0315）：1~10 整数，**仅已读**可打；md = frontmatter 中文键「评分」
   *  （与影院个人评分同名同制，真相在 md），EPUB = BsMark.rating（bookshelf.json）。
   *  与豆瓣评分（外部）相对、与珍藏（质性标记）正交。未打分 null */
  myScore: number | null;
  /** 派生展示态：未读 / 在读 / 已读 / 弃读（弃读为 bookshelf.json 标记覆盖态，ADR-0289） */
  status: string;
  /** true = Weave 数据驱动的 EPUB 条目（ADR-0013 口径） */
  isEpub: boolean;
  /** EPUB 深链源标识（跳转读书笔记/原文用；md 书 null） */
  epubVaultPath: string | null;
}

/** 侧栏/抽屉筛选视图（'fav' = 好书珍藏、'abandoned' = 弃读——状态值并列单选；
 *  珍藏仍是标记不是状态，弃读是第 4 个阅读状态（ADR-0289）） */
export type SideId = 'all' | 'reading' | 'unread' | 'done' | 'abandoned' | 'fav';

/** 排序键（对应 SORT_LABEL；issue 218 书脊墙三档 + ADR-0287「在读优先」缺省档 + ADR-0288「进度优先」档。
 *  注意 'progress' 是已退役的存量设置值（旧选项名，applyDefaultView 映射到 time），
 *  新档键名用 'progress-first' 避开——存量值不得被新排序劫持） */
export type SortKey = 'reading-first' | 'progress-first' | 'recent' | 'time' | 'title';

/** 面板内视图（读书报告内嵌化拍板：报告不再是独立弹窗，而是面板内的一个视图） */
export type BookshelfView = 'shelf' | 'report';

export interface BookshelfState {
  currentOverlay: HTMLElement | null;
  items: BookshelfItem[];
  /** 当前筛选（全部/在读/未读/已读/好书珍藏；侧栏与移动抽屉共用） */
  side: SideId;
  /** 分类筛选（'all' = 全部；与状态正交；值 = category 或「未分类」，左栏与移动抽屉共用） */
  catFilter: string;
  sortMode: SortKey;
  /** 搜索框关键字（墙头工具行单一输入框） */
  searchKeyword: string;
  searchDebounceTimer: ReturnType<typeof setTimeout> | null;
  appRef: App | null;
  /** 面板内当前视图：书架列表 / 阅读分析报告（重开面板保持；unload 复位） */
  view: BookshelfView;
}

export const M: BookshelfState = {
  currentOverlay: null,
  items: [],
  side: 'all',
  catFilter: 'all',
  sortMode: 'reading-first',
  searchKeyword: '',
  searchDebounceTimer: null,
  appRef: null,
  view: 'shelf',
};

/**
 * 打开面板时的默认视图接线（issue 194）：每次冷开读设置，非法值回落。
 * 排序旧值零感知迁移（issue 218）：date/author → recent、progress → time、title 沿用。
 * 与收藏本 openPanel 同语义：设置是「下次打开的初始值」，面板内改选为会话内临时态。
 * 回落口径单源（深审 eff E5/func S1）：分类筛选同归设置口径（恒复位 all）——
 * 否则「设置改了默认筛选 × 残留分类」交叉窄筛开局，墙只剩交集像「书丢了」；
 * 会话残留只留 searchKeyword + view 两项（重开有回写/高亮兜底可见）。
 */
export function applyDefaultView(): void {
  const s = tryGetSettings() as Record<string, unknown>;
  const side = s.bookshelfDefaultSide;
  M.side = side === 'reading' || side === 'unread' || side === 'done' || side === 'abandoned' ? side : 'all';
  M.catFilter = 'all';
  const sort = s.bookshelfSortMode;
  if (sort === 'reading-first') M.sortMode = 'reading-first';
  else if (sort === 'progress-first') M.sortMode = 'progress-first'; // ADR-0288
  else if (sort === 'title') M.sortMode = 'title';
  // 'time'=现行选项值（issue 218 三档）；'progress'=存量旧值。票 3 修：选项值 'time' 此前不被
  // 消费端认得，选「时长最长」实际按最近排
  else if (sort === 'time' || sort === 'progress') M.sortMode = 'time';
  // 'recent' 是合法显式选项（ADR-0287 起不再是缺省，但用户可显式选回）——必须尊重
  else if (sort === 'recent') M.sortMode = 'recent';
  // 缺失/未知（含 recent 旧别名 date/author——迁移后不存在，属安全网）→ 当前缺省档
  // （与上面 side 非法值回落缺省 'all' 同原则；ADR-0287）
  else M.sortMode = 'reading-first';
}

/** 测试/重建用：整体重置模块状态 */
export function resetBookshelfState(): void {
  M.currentOverlay = null;
  M.items = [];
  M.side = 'all';
  M.catFilter = 'all';
  M.sortMode = 'reading-first';
  M.searchKeyword = '';
  M.searchDebounceTimer = null;
  M.appRef = null;
  M.view = 'shelf';
}
