/**
 * 新闻记录（newslog 域）入口（ADR-0309）。
 * 命令由 main.ts COMMANDS 表裸注册；本文件只导出回调与纯函数。
 */
import { getApp } from '../core/app';
import { openNewslogPanel } from './ui';

export { openNewslogPanel, closeNewslogPanel, refreshNewslog, renderNewslogBody } from './ui';
export { newslogSettingsSchema, openNewslogSettings, newslogSettingsSnapshot } from './settings';
export { shouldStartupFetch, startupNewslogPrompt } from './startup';
export type { StartupNewslogDeps } from './startup';
export {
  NEWS_CATEGORIES, NEWSLOG_JSON, DEFAULT_NEWS_SOURCES, DEFAULT_PER_CATEGORY,
  PER_CATEGORY_MIN, PER_CATEGORY_MAX, NEWS_WINDOW_MS,
  newslogPath, localDateStr, yesterdayStr, normalizeUrl, normalizeTitle, itemId,
  dedupeItems, withinWindow, sortByTimeDesc, capPerCategory, clampPerCategory,
  groupByCategory, normalizeSources, getNewsSources, getPerCategory,
  emptyCache, normalizeCache, cacheUsable, newslogStore,
} from './data';
export type { NewsCategory, NewsSource, NewsItem, NewslogCache } from './data';
export { plainText, toNewsItem, buildCandidates, fetchFromSources, createNewsHttpGet } from './fetch';
export type { NewsHttpGet, SourceFetchResult, FetchRoundResult } from './fetch';
export {
  NEWS_HEADING, NEWS_SECTION_TITLE, locateNewsSection, diaryKeyOf,
  collectDiaryNewsKeys, newsDiaryLine, appendNewsToDiary,
  readExistingNewsKeys, writeNewsToDiary,
} from './diary-write';
export type { AppendNewsResult, DiaryWriteResult } from './diary-write';
export {
  collectCategoryOptions, defaultCollectCategory, rememberCollectCategory,
  normalizeReason, buildCollectContent, collectNews,
} from './collect-write';
export type { CollectCategoryOption, CollectWriteResult } from './collect-write';

/** 命令入口：打开新闻记录面板 */
export function openNewslog(): void {
  openNewslogPanel(getApp());
}
