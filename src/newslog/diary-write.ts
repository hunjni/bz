/**
 * 新闻记录 → 当天日记（ADR-0309 / issue 577）。
 *
 * 落点与电脑技能一致：`# 新闻联播内容记录`（标题文字匹配、层级无关），六类 `##` 二级标题，
 * 条目 `- [标题](url) —— 摘要`；只追加到对应分类块末尾，不动其他小节/分类。
 * 去重窗口由调用方合并「当天 + 前一天」小节的键后传入。
 *
 * 纯函数（appendNewsToDiary / collectDiaryNewsKeys）+ 写盘薄壳（writeNewsToDiary）。
 */

import { DIARY_DIRECTORY } from '../diary/config';
import { diaryTemplateSeed } from '../diary/daily';
import { writeDiarySection, type SectionBlockPlaced } from '../diary/section-write';
import {
  NEWS_CATEGORIES,
  normalizeTitle,
  normalizeUrl,
  yesterdayStr,
  localDateStr,
  type NewsCategory,
  type NewsItem,
} from './data';

/** 落点小节标题文字（电脑技能同款；面板/去重共用） */
export const NEWS_SECTION_TITLE = '新闻联播内容记录';
/** 新建小节时使用的标题形态 */
export const NEWS_HEADING = `# ${NEWS_SECTION_TITLE}`;

const HEADING_RE = /^(#{1,6})[\t ]+(.*?)[\t ]*$/;

function headingOf(line: string): { level: number; text: string } | null {
  const m = HEADING_RE.exec(line);
  return m ? { level: m[1].length, text: m[2] } : null;
}

/** 新闻小节范围（行号半开区间）；无则 null */
export function locateNewsSection(lines: readonly string[]): { start: number; end: number } | null {
  let start = -1;
  let level = 6;
  for (let i = 0; i < lines.length; i++) {
    const h = headingOf(lines[i]);
    if (!h) continue;
    if (start < 0) {
      if (h.text === NEWS_SECTION_TITLE) { start = i; level = h.level; }
      continue;
    }
    if (h.level <= level) return { start, end: i };
  }
  return start < 0 ? null : { start, end: lines.length };
}

/** 分类块范围（限定在新闻小节内）；无则 null */
function locateCategory(lines: readonly string[], sec: { start: number; end: number }, cat: NewsCategory): { start: number; end: number } | null {
  for (let i = sec.start + 1; i < sec.end; i++) {
    const h = headingOf(lines[i]);
    if (!h || h.text !== cat) continue;
    let end = sec.end;
    for (let j = i + 1; j < sec.end; j++) {
      const nh = headingOf(lines[j]);
      if (nh && nh.level <= h.level) { end = j; break; }
    }
    return { start: i, end };
  }
  return null;
}

/** 条目去重键（URL 规范化优先；无 URL 用标题） */
export function diaryKeyOf(it: Pick<NewsItem, 'url' | 'title'>): string {
  const u = normalizeUrl(it.url);
  return u ? `url:${u}` : `title:${normalizeTitle(it.title)}`;
}

/** 条目是否已在该键集里：URL 命中或标题命中都算（同事件多源 URL 不同但标题相同）。 */
export function isNewsInDiary(it: Pick<NewsItem, 'url' | 'title'>, keys: ReadonlySet<string>): boolean {
  const u = normalizeUrl(it.url);
  if (u && keys.has(`url:${u}`)) return true;
  return keys.has(`title:${normalizeTitle(it.title)}`);
}

/** 标题去重键（`title:` 前缀；ui 层写后回填 presentKeys 用） */
export function titleKeyOf(title: string): string {
  return `title:${normalizeTitle(title)}`;
}

/** 从日记原文的新闻小节提取已有条目键（URL + 标题双收；无小节 → 空集） */
export function collectDiaryNewsKeys(text: string): Set<string> {
  const keys = new Set<string>();
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const sec = locateNewsSection(lines);
  if (!sec) return keys;
  for (let i = sec.start + 1; i < sec.end; i++) {
    const line = lines[i].trim();
    if (!line.startsWith('-')) continue;
    const link = /\]\(([^)\s]+)\)/.exec(line);
    if (link) keys.add(`url:${normalizeUrl(link[1])}`);
    const title = /^-\s*(?:\[([^\]]+)\]|([^——（(]+))/.exec(line);
    const t = title ? (title[1] || title[2] || '') : '';
    if (t.trim()) keys.add(`title:${normalizeTitle(t)}`);
  }
  return keys;
}

/** 单条 → 日记行（有链接用 markdown；无链接降级带来源） */
export function newsDiaryLine(it: NewsItem): string {
  const title = String(it.title || '').replace(/[[\]]/g, '').trim() || '（无标题）';
  const summary = String(it.summary || '').trim();
  if (it.url) {
    return summary
      ? `- [${title}](${it.url}) —— ${summary}`
      : `- [${title}](${it.url})`;
  }
  const tail = summary ? ` —— ${summary}` : '';
  return `- ${title}${tail}（来源：${it.source || '未知'}）`;
}

export interface AppendNewsResult {
  content: string;
  added: number;
  skipped: number;
}

/** 把分类条目插到新闻小节内（已有分类块 → 块尾；缺失 → 按固定顺序落位/文末建节） */
function insertCategoryLines(content: string, cat: NewsCategory, lines: string[]): string {
  if (!lines.length) return content;
  const rows = content.replace(/\r\n?/g, '\n').split('\n');
  const sec = locateNewsSection(rows);
  if (!sec) {
    const blocks = [
      `## ${cat}`,
      '',
      ...lines,
    ].join('\n');
    const head = rows.join('\n').replace(/\s+$/, '');
    return `${head ? `${head}\n\n` : ''}${NEWS_HEADING}\n\n${blocks}\n`;
  }
  const block = locateCategory(rows, sec, cat);
  if (block) {
    let at = block.end;
    while (at > block.start + 1 && rows[at - 1].trim() === '') at--;
    const ins = [...lines];
    if (at < block.end) ins.push('');
    rows.splice(at, 0, ...ins);
    return rows.join('\n');
  }
  // 缺失分类：插在「固定顺序里排在它后面的第一个已存在分类」之前；否则小节末尾
  const idx = NEWS_CATEGORIES.indexOf(cat);
  let at = sec.end;
  for (const later of NEWS_CATEGORIES.slice(idx + 1)) {
    const b = locateCategory(rows, sec, later);
    if (b) { at = b.start; break; }
  }
  const ins: string[] = [];
  if (at > 0 && rows[at - 1].trim() !== '') ins.push('');
  ins.push(`## ${cat}`, '', ...lines);
  if (at < rows.length && rows[at].trim() !== '') ins.push('');
  rows.splice(at, 0, ...ins);
  return rows.join('\n');
}

/**
 * 纯函数：日记原文 + 候选条目 → 新原文（按六类顺序逐类插入；已有键跳过）。
 * existingKeys 供「前一天小节」等外部去重集合并入。
 */
export function appendNewsToDiary(
  content: string,
  items: readonly NewsItem[],
  existingKeys: ReadonlySet<string> = new Set()
): AppendNewsResult {
  const seen = new Set<string>(existingKeys);
  // 本文件已有条目的键也算（同日多次写入幂等）
  for (const k of collectDiaryNewsKeys(content)) seen.add(k);

  const byCat = new Map<NewsCategory, string[]>();
  let added = 0;
  let skipped = 0;
  for (const it of items) {
    const urlKey = it.url ? `url:${normalizeUrl(it.url)}` : '';
    const titleKey = `title:${normalizeTitle(it.title)}`;
    if ((urlKey && seen.has(urlKey)) || seen.has(titleKey)) { skipped++; continue; }
    if (urlKey) seen.add(urlKey);
    seen.add(titleKey);
    const arr = byCat.get(it.category) || [];
    arr.push(newsDiaryLine(it));
    byCat.set(it.category, arr);
    added++;
  }
  let next = content;
  for (const cat of NEWS_CATEGORIES) {
    const lines = byCat.get(cat);
    if (lines && lines.length) next = insertCategoryLines(next, cat, lines);
  }
  return { content: next, added, skipped };
}

/** 读当天 + 前一天日记的新闻条目键（面板隐藏已记录候选用） */
export async function readExistingNewsKeys(app: any, now: number = Date.now()): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const date of [localDateStr(now), yesterdayStr(now)]) {
    try {
      const f = app?.vault?.getAbstractFileByPath?.(`${DIARY_DIRECTORY}/${date}.md`);
      if (!f) continue;
      const text = await app.vault.read(f);
      for (const k of collectDiaryNewsKeys(text)) keys.add(k);
    } catch {
      /* 单日读失败忽略 */
    }
  }
  return keys;
}

/** **当天**日记是否已有新闻条目（启动补抓的「今天已记」判据；昨天不算） */
export async function hasNewsToday(app: any, now: number = Date.now()): Promise<boolean> {
  try {
    const f = app?.vault?.getAbstractFileByPath?.(`${DIARY_DIRECTORY}/${localDateStr(now)}.md`);
    if (!f) return false;
    return collectDiaryNewsKeys(await app.vault.read(f)).size > 0;
  } catch {
    return false;
  }
}

export interface DiaryWriteResult {
  path: string;
  created: boolean;
  added: number;
  skipped: number;
  placed: SectionBlockPlaced;
}

/** 写盘薄壳：当天日文件（缺失按日记模板铺骨架）+ 前一天小节去重 */
export async function writeNewsToDiary(
  app: any,
  items: readonly NewsItem[],
  now: number = Date.now()
): Promise<DiaryWriteResult> {
  const dateStr = localDateStr(now);
  let extraKeys = new Set<string>();
  try {
    const prevPath = `${DIARY_DIRECTORY}/${yesterdayStr(now)}.md`;
    const prev = app?.vault?.getAbstractFileByPath?.(prevPath);
    if (prev) extraKeys = collectDiaryNewsKeys(await app.vault.read(prev));
  } catch {
    /* 前一天读不到不影响当天写入 */
  }
  let added = 0;
  let skipped = 0;
  const res = await writeDiarySection(
    app,
    dateStr,
    (existing) => {
      const out = appendNewsToDiary(existing, items, extraKeys);
      added = out.added;
      skipped = out.skipped;
      return { content: out.content, placed: 'section' as SectionBlockPlaced };
    },
    { seedWhenMissing: diaryTemplateSeed(dateStr) }
  );
  return { path: res.path, created: res.created, added, skipped, placed: res.placed };
}
