/**
 * 新闻记录（newslog 域）抓取层（ADR-0309 / issue 576）。
 *
 * 纯逻辑 + 依赖注入（httpGet）：生产通道 = core/http 的 requestUrl 适配（桌面/移动同源、
 * 免 CORS）；测试注入 fake。每源独立失败，不拖垮整轮。
 * 口径：最近 24h → 按发布时间倒序 → URL/标题双去重 → 每类截断。
 */

import { httpGetText, requestUrlAsFetch } from '../core/http';
import { decodeXmlEntities, parseRssXml, type RssItem } from '../core/rss';
import {
  NEWS_WINDOW_MS,
  capPerCategory,
  dedupeItems,
  itemId,
  localDateStr,
  sortByTimeDesc,
  withinWindow,
  type NewsCategory,
  type NewsItem,
  type NewsSource,
} from './data';

export type NewsHttpGet = (url: string) => Promise<string | null>;

/** 单源超时（与剪藏本抓取同档） */
export const NEWS_FETCH_TIMEOUT_MS = 15000;

const HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

/** 生产 HTTP 通道：requestUrl 适配 + 15s 超时；非 2xx/网络错/超时 → null */
export function createNewsHttpGet(): NewsHttpGet {
  const impl = requestUrlAsFetch();
  return (url) => httpGetText(url, { timeoutMs: NEWS_FETCH_TIMEOUT_MS, headers: HEADERS, fetchImpl: impl });
}

/** HTML/实体 → 单行纯文本（去脚本样式、剥标签、压实空白） */
export function plainText(raw: string, limit = 80): string {
  const s = String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  const decoded = decodeXmlEntities(s).replace(/\s+/g, ' ').trim();
  return decoded.length > limit ? `${decoded.slice(0, limit)}…` : decoded;
}

/** 单条 RSS 条目 → 候选（时间无效/无标题无链接 → null） */
export function toNewsItem(
  feed: NewsSource,
  it: RssItem | null,
  now: number = Date.now(),
  windowMs = NEWS_WINDOW_MS
): NewsItem | null {
  if (!it) return null;
  const title = plainText(it.title, 120);
  const url = String(it.link || it.guid || '').trim();
  if (!title && !url) return null;
  const ts = it.pubDate ? Date.parse(it.pubDate) : NaN;
  if (!Number.isFinite(ts)) return null;
  if (ts < now - windowMs || ts > now + 10 * 60 * 1000) return null;
  const rawSummary = plainText(it.summary || it.content, 80);
  const summary = rawSummary && rawSummary !== title ? rawSummary : '';
  /* 正文（2026-12-06）：RSS content:encoded/description 的完整纯文本，条目内阅读用。
     源只给摘要时就等于摘要；≤2000 字防缓存体积失控 */
  const content = plainText(it.content || it.summary, 2000);
  return {
    id: itemId(url, title),
    title: title || url,
    url,
    summary,
    content,
    source: feed.name,
    category: feed.category as NewsCategory,
    publishedAt: ts,
    isYesterday: localDateStr(ts) !== localDateStr(now),
  };
}

export interface SourceFetchResult {
  feed: NewsSource;
  /** null = 请求失败/坏响应 */
  xml: string | null;
}

/** 纯函数：一批「源 → XML」结果 → 候选（过滤、排序、去重、每类截断） */
export function buildCandidates(
  fetched: readonly SourceFetchResult[],
  now: number = Date.now(),
  perCategory = 10,
  windowMs = NEWS_WINDOW_MS
): NewsItem[] {
  const all: NewsItem[] = [];
  for (const r of fetched) {
    if (!r.xml) continue;
    for (const it of parseRssXml(r.xml)) {
      const item = toNewsItem(r.feed, it, now, windowMs);
      if (item) all.push(item);
    }
  }
  const inWindow = withinWindow(all, now, windowMs);
  return capPerCategory(dedupeItems(sortByTimeDesc(inWindow)), perCategory);
}

export interface FetchRoundResult {
  items: NewsItem[];
  /** 失败源名（面板/通知用） */
  failed: string[];
  /** 成功拉到 XML 的源数 */
  succeeded: number;
}

/** 串行拉取启用的源（少量源，串行即可避免手机端瞬时并发过多；单源失败不中断） */
export async function fetchFromSources(
  sources: readonly NewsSource[],
  httpGet: NewsHttpGet,
  now: number = Date.now(),
  perCategory = 10
): Promise<FetchRoundResult> {
  const enabled = sources.filter((s) => s.enabled !== false);
  const results: SourceFetchResult[] = [];
  const failed: string[] = [];
  for (const feed of enabled) {
    const xml = await httpGet(feed.url);
    if (!xml) failed.push(feed.name);
    results.push({ feed, xml });
  }
  const succeeded = results.filter((r) => r.xml).length;
  return { items: buildCandidates(results, now, perCategory), failed, succeeded };
}
