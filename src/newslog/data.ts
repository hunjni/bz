/**
 * 新闻记录（newslog 域）数据纯层（ADR-0309 / issue 576）。
 *
 * 职责：六类分类、内置 RSS 源清单、候选条目形状、URL/标题去重、24h 窗口与缓存归一。
 * 零 DOM、零网络、零 vault 写（store 薄壳在文件末尾用 core/jsonFileStore）。
 * 依赖方向（ADR-0002）：core ← data ← fetch/ui。
 */

import { jsonFileStore, storageFile } from '../core/storage';
import { tryGetSettings } from '../core/settings-provider';

/** 数据文件名（默认数据根 = 插件 storage/，ADR-0270） */
export const NEWSLOG_JSON = 'newslog.json';

export function newslogPath(): string {
  return storageFile(NEWSLOG_JSON);
}

/* ---------- 分类（六类，顺序固定；与日记二级标题、面板分组一一对应） ---------- */

export const NEWS_CATEGORIES = ['国内时政', '国际', '财经', '科技', '社会', '生活文化'] as const;
export type NewsCategory = (typeof NEWS_CATEGORIES)[number];

export function isNewsCategory(v: unknown): v is NewsCategory {
  return typeof v === 'string' && (NEWS_CATEGORIES as readonly string[]).includes(v);
}

/* ---------- 源与条目 ---------- */

export interface NewsSource {
  /** 源名（面板/日记来源标注） */
  name: string;
  /** RSS/Atom 地址 */
  url: string;
  /** 归属分类（一源一类；综合源按其主要倾向归一类） */
  category: NewsCategory;
  /** 缺省 true */
  enabled?: boolean;
}

export interface NewsItem {
  /** 稳定 id（规范化 URL 或标题的短哈希） */
  id: string;
  title: string;
  url: string;
  /** 纯文本摘要（≤80 字；与标题相同则留空） */
  summary: string;
  /** 正文纯文本（RSS content:encoded/description 全文；≤2000 字。2026-12-06 加：
   *  面板内可直接读正文，不再只有「原文」外链。旧缓存无此字段 = 无正文，兼容） */
  content?: string;
  /** 源名 */
  source: string;
  category: NewsCategory;
  /** 发布时间毫秒；解析失败不入库 */
  publishedAt: number;
  /** 发布时间落在本地「昨天」 */
  isYesterday: boolean;
}

export interface NewslogCache {
  version: 1;
  /** 最近一轮成功抓取的时间（0 = 从未成功） */
  fetchedAt: number;
  /** 抓取当天（YYYY-MM-DD，本地时区）；跨天即失效 */
  date: string;
  items: NewsItem[];
}

export const NEWSLOG_CACHE_VERSION = 1;
/** 抓取窗口：最近 24 小时（含昨晚，昨日条目标「昨日」） */
export const NEWS_WINDOW_MS = 24 * 60 * 60 * 1000;
/** 每类候选上限默认值 / 设置边界 */
export const DEFAULT_PER_CATEGORY = 10;
export const PER_CATEGORY_MIN = 5;
export const PER_CATEGORY_MAX = 20;

/**
 * 内置源（2026-12-06 实测当天可用；人民网 RSS 2025-06 冻结、新浪 RSS 2018 停更、
 * 36氪/虎嗅/财新/三联/观察者/RSSHub 反爬或不通，均不预置）。
 * 用户在设置页可增删改；清空设置 = 回落本表。
 */
export const DEFAULT_NEWS_SOURCES: ReadonlyArray<NewsSource> = [
  { name: '中新网·国内', url: 'https://www.chinanews.com.cn/rss/china.xml', category: '国内时政' },
  { name: '中新网·滚动', url: 'https://www.chinanews.com.cn/rss/scroll-news.xml', category: '国内时政' },
  { name: '中新网·国际', url: 'https://www.chinanews.com.cn/rss/world.xml', category: '国际' },
  { name: '中新网·财经', url: 'https://www.chinanews.com.cn/rss/finance.xml', category: '财经' },
  { name: '华尔街见闻', url: 'https://dedicated.wallstreetcn.com/rss.xml', category: '财经' },
  { name: 'IT之家', url: 'https://www.ithome.com/rss/', category: '科技' },
  { name: '少数派', url: 'https://sspai.com/feed', category: '科技' },
  { name: '中新网·社会', url: 'https://www.chinanews.com.cn/rss/society.xml', category: '社会' },
  { name: '中新网·文化', url: 'https://www.chinanews.com.cn/rss/culture.xml', category: '生活文化' },
  { name: '中新网·体育', url: 'https://www.chinanews.com.cn/rss/sports.xml', category: '生活文化' },
  { name: '界面新闻', url: 'https://a.jiemian.com/index.php?m=article&a=rss', category: '生活文化' },
];

/* ---------- 时间与日期 ---------- */

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 本地时区 YYYY-MM-DD */
export function localDateStr(ts: number | Date = Date.now()): string {
  const d = ts instanceof Date ? ts : new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 前一天日期文本（去重窗口用） */
export function yesterdayStr(ts: number = Date.now()): string {
  const d = new Date(ts);
  d.setDate(d.getDate() - 1);
  return localDateStr(d);
}

/* ---------- URL / 标题归一与去重 ---------- */

/** URL 规范化：去 fragment、utm_* 等跟踪参数、末尾斜杠；解析失败原样 trim */
export function normalizeUrl(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    u.hash = '';
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key) || key === 'spm' || key === 'share_token') u.searchParams.delete(key);
    }
    if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.slice(0, -1);
    return u.toString();  } catch {
    return s;
  }
}

/** 标题归一（去空白、全角空格；小写用于比较） */
export function normalizeTitle(raw: string): string {
  return String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 短哈希（djb2，稳定、无需 crypto；碰撞概率对百条量级可忽略） */
export function shortHash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

export function itemId(url: string, title: string): string {
  const key = normalizeUrl(url) || normalizeTitle(title);
  return shortHash(key);
}

/**
 * 去重：URL 规范化后相同，或标题归一后相同（同一事件多源只留一条，先到先得——
 * 调用方按「源权威度 / 时间」排好序再传）。空标题且空 URL 的条目丢弃。
 */
export function dedupeItems(items: readonly NewsItem[]): NewsItem[] {
  const seenUrl = new Set<string>();
  const seenTitle = new Set<string>();
  const out: NewsItem[] = [];
  for (const it of items) {
    if (!it || (!it.url && !it.title)) continue;
    const u = normalizeUrl(it.url);
    const t = normalizeTitle(it.title);
    if ((u && seenUrl.has(u)) || (t && seenTitle.has(t))) continue;
    if (u) seenUrl.add(u);
    if (t) seenTitle.add(t);
    out.push(it);
  }
  return out;
}

/* ---------- 截图窗口 / 分类截断 / 排序 ---------- */

/** 24h 窗口过滤（未来 10 分钟内的时钟偏移容忍；无有效时间戳丢弃） */
export function withinWindow(items: readonly NewsItem[], now: number = Date.now(), windowMs = NEWS_WINDOW_MS): NewsItem[] {
  const since = now - windowMs;
  const future = now + 10 * 60 * 1000;
  return items.filter((it) => Number.isFinite(it.publishedAt) && it.publishedAt >= since && it.publishedAt <= future);
}

/** 按时间倒序 */
export function sortByTimeDesc(items: readonly NewsItem[]): NewsItem[] {
  return [...items].sort((a, b) => b.publishedAt - a.publishedAt);
}

/** 每类截断（保持全局时间倒序；未列出的分类不追加） */
export function capPerCategory(items: readonly NewsItem[], cap: number = DEFAULT_PER_CATEGORY): NewsItem[] {
  const raw = Math.round(Number(cap));
  const limit = Number.isFinite(raw) ? Math.max(1, raw) : DEFAULT_PER_CATEGORY;
  const counts = new Map<NewsCategory, number>();
  const out: NewsItem[] = [];
  for (const it of items) {
    const n = counts.get(it.category) || 0;
    if (n >= limit) continue;
    counts.set(it.category, n + 1);
    out.push(it);
  }
  return out;
}

export function clampPerCategory(n: unknown): number {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_PER_CATEGORY;
  return Math.min(PER_CATEGORY_MAX, Math.max(PER_CATEGORY_MIN, v));
}

/** 六类分组（固定顺序；空类也返回，面板据此渲染空态） */
export function groupByCategory(items: readonly NewsItem[]): Array<{ category: NewsCategory; items: NewsItem[] }> {
  return NEWS_CATEGORIES.map((category) => ({ category, items: items.filter((it) => it.category === category) }));
}

/* ---------- 源清单归一（设置消费） ---------- */

/** 设置里的源清单 → 有效源；空/非法回落内置表；非法分类丢弃；同 URL 去重 */
export function normalizeSources(raw: unknown): NewsSource[] {
  if (!Array.isArray(raw)) return DEFAULT_NEWS_SOURCES.map((s) => ({ ...s }));
  const out: NewsSource[] = [];
  const seen = new Set<string>();
  for (const e of raw) {
    if (!e || typeof e !== 'object') continue;
    const name = String((e as any).name || '').trim();
    const url = String((e as any).url || '').trim();
    const category = (e as any).category;
    if (!name || !url || !isNewsCategory(category)) continue;
    const key = normalizeUrl(url);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, url, category, enabled: (e as any).enabled !== false });
  }
  return out.length ? out : DEFAULT_NEWS_SOURCES.map((s) => ({ ...s }));
}

/** 当前生效源（设置键 newslogSources；空 = 内置表） */
export function getNewsSources(): NewsSource[] {
  const s = tryGetSettings() as Record<string, unknown> | null;
  return normalizeSources(s?.newslogSources);
}

/** 当前每类候选条数（设置键 newslogPerCategory） */
export function getPerCategory(): number {
  const s = tryGetSettings() as Record<string, unknown> | null;
  return clampPerCategory(s?.newslogPerCategory);
}

/* ---------- 缓存归一 ---------- */

export function emptyCache(): NewslogCache {
  return { version: NEWSLOG_CACHE_VERSION, fetchedAt: 0, date: '', items: [] };
}

function normalizeItem(raw: any): NewsItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const title = String(raw.title || '').trim();
  const url = String(raw.url || '').trim();
  const category = raw.category;
  const publishedAt = Number(raw.publishedAt);
  if ((!title && !url) || !isNewsCategory(category) || !Number.isFinite(publishedAt)) return null;
  return {
    id: String(raw.id || itemId(url, title)),
    title,
    url,
    summary: String(raw.summary || '').trim(),
    source: String(raw.source || '').trim(),
    category,
    publishedAt,
    isYesterday: raw.isYesterday === true,
  };
}

/** 盘上缓存归一（坏字段丢弃；不是对象 → 空缓存） */
export function normalizeCache(raw: unknown): NewslogCache {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyCache();
  const o = raw as any;
  const items = Array.isArray(o.items) ? o.items.map(normalizeItem).filter(Boolean) as NewsItem[] : [];
  return {
    version: NEWSLOG_CACHE_VERSION,
    fetchedAt: Number(o.fetchedAt) || 0,
    date: typeof o.date === 'string' ? o.date : '',
    items,
  };
}

/** 当天缓存是否可直接复用（同一天且抓取过） */
export function cacheUsable(cache: NewslogCache, now: number = Date.now()): boolean {
  return cache.date === localDateStr(now) && cache.fetchedAt > 0;
}

/* ---------- 存储薄壳 ---------- */

/** 生产存储（默认数据根；app 注入便于测试/域传参） */
export function newslogStore(app?: any) {
  return jsonFileStore<NewslogCache>(newslogPath(), {
    defaultValue: () => emptyCache(),
    app,
  });
}
