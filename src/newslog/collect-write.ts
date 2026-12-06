/**
 * 新闻记录 → 日常收集（ADR-0309 / issue 578）。
 *
 * 不复刻收集的文件管线：分类清单与写盘全部走 collect 域（getCategories / captureToCategory），
 * 新闻只在「内容行」上做组装——`[标题](url) —— 摘要（收集理由：…）`。
 * 上次用过的分类记在设置键 newslogCollectCategory，分类被删/改名时回退第一项。
 */

import { getCategories } from '../collect/data';
import { captureToCategory, type CaptureResult } from '../collect/store';
import { saveSettings, tryGetSettings } from '../core/settings-provider';
import type { NewsItem } from './data';

export interface CollectCategoryOption {
  name: string;
  file: string;
}

/** 当前可选的日常收集分类 */
export function collectCategoryOptions(): CollectCategoryOption[] {
  return getCategories().map((c) => ({ name: c.name, file: c.file }));
}

/** 默认选中分类：上次用过且仍存在 → 它；否则第一项；无分类 → '' */
export function defaultCollectCategory(): string {
  const opts = collectCategoryOptions();
  if (!opts.length) return '';
  const saved = String((tryGetSettings() as Record<string, unknown>).newslogCollectCategory || '').trim();
  return opts.some((o) => o.name === saved) ? saved : opts[0].name;
}

/** 记住上次分类（静默落盘；失败不影响收集本身） */
export async function rememberCollectCategory(name: string): Promise<void> {
  if (!name) return;
  const s = tryGetSettings() as Record<string, unknown>;
  if (!s || s.newslogCollectCategory === name) return;
  s.newslogCollectCategory = name;
  try {
    await saveSettings();
  } catch {
    /* 设置写失败不回滚已写入的收集条目 */
  }
}

/** 收集理由压成单行（多余空白归一；空 → ''） */
export function normalizeReason(reason: string): string {
  return String(reason || '').replace(/\s+/g, ' ').trim();
}

/** 单条 → 收集内容行（不含时间戳；captureToCategory 会加） */
export function buildCollectContent(it: NewsItem, reason = ''): string {
  const title = String(it.title || '').replace(/[[\]]/g, '').trim() || '（无标题）';
  const summary = String(it.summary || '').trim();
  const why = normalizeReason(reason);
  const head = it.url ? `[${title}](${it.url})` : title;
  const body = summary ? `${head} —— ${summary}` : head;
  return why ? `${body}（收集理由：${why}）` : body;
}

export interface CollectWriteResult {
  path: string;
  created: boolean;
  count: number;
  category: string;
}

function resolveCategory(name: string): CollectCategoryOption | null {
  const opts = collectCategoryOptions();
  if (!opts.length) return null;
  return opts.find((o) => o.name === name) || opts.find((o) => o.name === defaultCollectCategory()) || opts[0];
}

/** 收集一批（同一分类、同一理由）；返回 null = 无分类/无可写内容 */
export async function collectNews(
  app: any,
  items: readonly NewsItem[],
  categoryName: string,
  reason = ''
): Promise<CollectWriteResult | null> {
  const cat = resolveCategory(categoryName);
  if (!cat || !items.length) return null;
  const content = items.map((it) => buildCollectContent(it, reason)).join('\n');
  const res: CaptureResult | null = await captureToCategory(app, cat, content);
  if (!res) return null;
  await rememberCollectCategory(cat.name);
  return { path: res.path, created: res.created, count: res.count, category: cat.name };
}
