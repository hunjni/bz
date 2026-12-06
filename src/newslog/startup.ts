/**
 * 新闻记录启动补抓（ADR-0309 决策 8 / issue 579）。
 *
 * 手机端 App 关闭后没有执行环境，不做后台定时：启动后延迟一拍检查——
 * 开启提示、今天日记还没有新闻、当天也没有抓过缓存 → 静默抓一轮；
 * 有候选才弹带「去勾选」的通知，全失败/已记录全部静默。
 */

import { notify, type NoticeOptions } from '../core/notice';
import { tryGetSettings } from '../core/settings-provider';
import {
  NEWSLOG_CACHE_VERSION,
  cacheUsable,
  localDateStr,
  getNewsSources,
  getPerCategory,
  newslogStore,
  normalizeCache,
  type NewslogCache,
} from './data';
import { createNewsHttpGet, fetchFromSources, type NewsHttpGet } from './fetch';
import { isNewsInDiary, readExistingNewsKeys } from './diary-write';
import { openNewslogPanel } from './ui';

/** 纯判据：是否该在启动时补抓（提示关闭 / 当天已抓过 / 今天已记过 都不抓） */
export function shouldStartupFetch(input: { autoPrompt: boolean; cacheUsable: boolean; hasRecorded: boolean }): boolean {
  return input.autoPrompt && !input.cacheUsable && !input.hasRecorded;
}

export interface StartupNewslogDeps {
  /** 测试注入固定时间 */
  now?: number;
  /** 测试注入 fake 抓取 */
  httpGet?: NewsHttpGet;
  /** 测试注入通知 */
  notifyFn?: (msg: string, opts?: NoticeOptions) => void;
}

/**
 * 启动补抓入口（main.ts onLayoutReady 延迟调用）。
 * 不抛错：任何失败只 console.warn，等用户手动打开面板重试。
 */
export async function startupNewslogPrompt(app: any, deps: StartupNewslogDeps = {}): Promise<void> {
  const now = deps.now ?? Date.now();
  const settings = tryGetSettings() as Record<string, unknown>;
  if (settings.newslogAutoPrompt === false) return;
  try {
    const store = newslogStore(app);
    const cache = normalizeCache(await store.read());
    if (cacheUsable(cache, now)) return;

    const keys = await readExistingNewsKeys(app, now);
    if (!shouldStartupFetch({ autoPrompt: true, cacheUsable: false, hasRecorded: keys.size > 0 })) return;

    const res = await fetchFromSources(getNewsSources(), deps.httpGet ?? createNewsHttpGet(), now, getPerCategory());
    if (res.succeeded === 0) return;
    const next: NewslogCache = {
      version: NEWSLOG_CACHE_VERSION,
      fetchedAt: now,
      date: localDateStr(now),
      items: res.items,
    };
    try {
      await store.write(next);
    } catch (e) {
      console.warn('[bz] 新闻记录启动缓存写入失败:', (e as Error)?.message || e);
    }
    const pending = res.items.filter((it) => !isNewsInDiary(it, keys));
    if (!pending.length) return;
    const n = pending.length < 10 ? String(pending.length) : '多条';
    (deps.notifyFn ?? notify)(`今日新闻已就绪，${n} 条待勾选`, {
      type: 'info',
      title: '新闻记录',
      dedupeKey: 'newslog-ready',
      action: { label: '去勾选', onClick: () => openNewslogPanel(app) },
    });
  } catch (e) {
    console.warn('[bz] 新闻记录启动补抓失败（已静默，等手动打开）:', (e as Error)?.message || e);
  }
}
