/**
 * 复习双链徽章（ADR-0298）：笔记里指向复习条目的 `[[双链]]` 后面挂一枚小字徽章
 * （`2/10` / `2/10 · 2轮` / `深度` / `星/2`），不改笔记原文一个字。
 *
 * 三条边界（都是拍过板的）：
 *  - **落屏不落笔**：只在链元素上写 `data-bz-badge` 属性，显示交给 CSS `::after`；
 *    源 md 不动，取消复习自动消失。
 *  - **别名链与嵌入不标**：`[[x|叫法]]` 的显示文本是用户自己的措辞，尾巴挂徽章会打断语流；
 *    `![[x]]` 是整篇嵌入，更没有「链名」可挂。判据见 isAliasLink。
 *  - **阅读视图 + 实时预览都覆盖**：阅读视图走 Markdown post processor；编辑视图（Live Preview）
 *    不跑 post processor，改由 MutationObserver 观察编辑器 DOM，在 Obsidian 重绘链后把属性补回去
 *    （只改属性、不往 contenteditable 里插节点，避免干扰光标与输入）。不引 CM6 扩展。
 *
 * 刷新路径：评级 / 加入 / 移出 / 重开一轮 → scheduleReviewBadgeRefresh()（防抖后重读
 * review.json，就地改链属性），不整篇重渲染；新开的笔记由 post processor / DOM 观察自然命中。
 * 条目快照只读（本模块不写 review.json），文件不存在（挂起）的条目一律不标。
 */
import type { App, MarkdownPostProcessorContext, Plugin } from 'obsidian';
import { tryGetSettings } from '../core/settings-provider';
import { onDomainEvent } from '../core/domain-bus';
import { ReviewDataManager, type ReviewItem } from './data';
import { linkBadgeState, linkBadgeText } from './round';

const PATH_ATTR = 'data-bz-review-path';
/** 徽章是挂在链上的属性 + CSS ::after —— 阅读视图与实时预览（编辑视图）同一套，
 *  不往正文里插节点（编辑器的 contenteditable 里插 DOM 会干扰光标/输入） */
const BADGE_ATTR = 'data-bz-badge';
const STATE_ATTR = 'data-bz-state';
/** 渲染时记下所在文件的路径（快照晚到补装饰时用它解析，空 sourcePath 在真机不可靠） */
const SRC_ATTR = 'data-bz-src';

let appRef: App | null = null;
let snapshot = new Map<string, ReviewItem>();
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let registered = false;
let loadStarted = false;

/** 开关（缺省开；显式 false 才关——与 reviewTreeBadge 互不影响） */
function enabled(): boolean {
  const s = tryGetSettings() as any;
  return !s || s.reviewLinkBadge !== false;
}

/** 用一份条目快照替换内存映射（调用方通常刚 loadItems 过，免二次读盘） */
export function setReviewBadgeSnapshot(items: ReviewItem[]): void {
  const map = new Map<string, ReviewItem>();
  for (const item of items) {
    if (!item?.filePath || item.isMissing) continue;
    map.set(item.filePath, item);
  }
  snapshot = map;
  refreshRenderedBadges();
  sweepRenderedLinks();
}

/** 懒加载：**不在插件启动链上读盘**——首个渲染块/首次刷新才读一次 review.json
 *  （已有快照时不再读：调用方刚 loadItems 过，二次读盘纯浪费） */
function ensureLoaded(): void {
  if (!appRef || loadStarted) return;
  loadStarted = true;
  if (snapshot.size > 0) return;
  void reloadReviewBadges();
}

/** 重读 review.json 后刷新（打开中的阅读视图无需重渲染） */
export async function reloadReviewBadges(): Promise<void> {
  if (!appRef) return;
  loadStarted = true;
  try {
    const items = await new ReviewDataManager(appRef).loadItems();
    setReviewBadgeSnapshot(items);
  } catch (e) {
    // 数据文件读失败：保持旧快照，不打断渲染（下次评级/打开再试）
    console.warn('[review] 双链徽章快照读取失败：', (e as Error)?.message || e);
  }
}

/** 写操作后的统一刷新入口（防抖：连续评级/批量加入只读一次盘） */
export function scheduleReviewBadgeRefresh(delayMs = 200): void {
  if (!appRef) return;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    void reloadReviewBadges();
  }, delayMs);
}

/** 双链显示文本是否用户别名（别名链不标；标题链 `[[x#h]]` 显示成 `x > h` 仍算正常链） */
export function isAliasLink(displayText: string, rawHref: string): boolean {
  const txt = displayText.trim();
  if (!txt) return false;
  if (txt === rawHref) return false;
  if (rawHref.includes('#')) {
    const headingDisplay = rawHref.replace('#', ' > ');
    if (txt === headingDisplay) return false;
  }
  // `[[folder/Note]]` Obsidian 一般显示全 linktext；个别环境只显示 basename，两种都放行
  const base = rawHref.split('/').pop() || rawHref;
  if (txt === base) return false;
  return true;
}

/** 从 data-href 取可解析的 linkpath（去标题锚点；带 `|别名` 的旧格式一并截断） */
export function linkpathOf(rawHref: string): string {
  const noAlias = rawHref.split('|')[0];
  return noAlias.split('#')[0].trim();
}

/** 解析链接目标 → vault 路径；解析不了返回 null */
function resolvePath(app: App | null, linkpath: string, sourcePath: string): string | null {
  const mc: any = (app as any)?.metadataCache;
  if (!mc || typeof mc.getFirstLinkpathDest !== 'function' || !linkpath) return null;
  const dest = mc.getFirstLinkpathDest(linkpath, sourcePath || '');
  return dest?.path || null;
}

/** 当前活动文件路径：实时预览的链上没有 post processor 给的 sourcePath，
 *  按活动文件兜底（同名多文件时可能歧义，命中复习条目即可，概率极低） */
function activeSourcePath(): string {
  try {
    return (appRef as any)?.workspace?.getActiveFile?.()?.path || '';
  } catch {
    return '';
  }
}

/** 给一个已渲染的双链挂徽章属性（幂等；CSS ::after 负责显示） */
function applyBadge(el: HTMLElement, item: ReviewItem): void {
  el.setAttribute(PATH_ATTR, item.filePath);
  el.setAttribute(BADGE_ATTR, linkBadgeText(item));
  el.setAttribute(STATE_ATTR, linkBadgeState(item));
}

function clearBadge(el: HTMLElement): void {
  el.removeAttribute(PATH_ATTR);
  el.removeAttribute(BADGE_ATTR);
  el.removeAttribute(STATE_ATTR);
}

/** 单条链的装饰判定（post processor / 扫屏 / 编辑器观察共用；alias、嵌入、已挂一律跳过） */
function decorateOne(anchor: HTMLAnchorElement, sourcePath: string): void {
  if (anchor.closest('.internal-embed')) return; // 嵌入链不标
  if (anchor.hasAttribute(BADGE_ATTR)) return; // 已挂
  if (sourcePath) anchor.setAttribute(SRC_ATTR, sourcePath);
  else sourcePath = anchor.getAttribute(SRC_ATTR) || activeSourcePath();
  const raw = anchor.getAttribute('data-href') || anchor.getAttribute('href') || '';
  if (!raw || raw.startsWith('http')) return;
  // 手写坏链（含裸 %）不能让整个渲染块抛错
  let href = raw;
  try { href = decodeURIComponent(raw); } catch { /* 保留原文 */ }
  if (isAliasLink(anchor.textContent || '', href)) return;
  const linkpath = linkpathOf(href);
  // 先按所在文件解析；拿不到再按 linktext 全局解析（空 sourcePath 在个别环境直接 null）
  const path = resolvePath(appRef, linkpath, sourcePath) || resolvePath(appRef, linkpath, '');
  if (!path) return;
  const item = snapshot.get(path);
  if (item) applyBadge(anchor, item);
}

/** 一个渲染块里的全部内链（阅读视图 post processor 入口） */
export function decorateReviewLinks(el: HTMLElement, ctx: Pick<MarkdownPostProcessorContext, 'sourcePath'>): void {
  if (!enabled()) return;
  ensureLoaded();
  for (const anchor of Array.from(el.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
    decorateOne(anchor, ctx.sourcePath);
  }
}

/** 已渲染徽章就地更新；条目已移出计划/文件缺失则摘除 */
function refreshRenderedBadges(): void {
  for (const anchor of Array.from(document.querySelectorAll<HTMLElement>('[data-bz-badge]'))) {
    const item = snapshot.get(anchor.getAttribute(PATH_ATTR) || '');
    if (!item || !enabled()) {
      clearBadge(anchor);
      continue;
    }
    applyBadge(anchor, item);
  }
}

/** 实时预览里有些版本的内链只有 `.cm-hmd-internal-link` 外壳、没有内层 <a>：
 *  用外壳上的 href/data-href 解析；都没有就退回显示文本（别名链多半解析不到，自然不标）。 */
function decorateCmLink(el: HTMLElement): void {
  if (el.closest('.internal-embed')) return;
  const raw = el.getAttribute('data-href') || el.getAttribute('href') || '';
  let href = raw;
  if (raw) {
    try { href = decodeURIComponent(raw); } catch { /* 保留原文 */ }
    if (isAliasLink(el.textContent || '', href)) return;
  }
  const linkpath = raw ? linkpathOf(href) : (el.textContent || '').trim();
  if (!linkpath) return;
  const src = activeSourcePath();
  const path = resolvePath(appRef, linkpath, src) || resolvePath(appRef, linkpath, '');
  if (!path) return;
  const item = snapshot.get(path);
  if (item) applyBadge(el, item);
}

/** 扫屏补装饰（快照晚到 / 实时预览里编辑器重绘后重挂；in-place 属性，不插节点） */
function sweepRenderedLinks(): void {
  if (!enabled()) return;
  for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>('a.internal-link'))) {
    if (anchor.hasAttribute(BADGE_ATTR)) {
      const item = snapshot.get(anchor.getAttribute(PATH_ATTR) || '');
      if (item) applyBadge(anchor, item);
      else clearBadge(anchor);
      continue;
    }
    decorateOne(anchor, '');
  }
  // 实时预览兜底：没有内层 <a> 的 .cm-hmd-internal-link 外壳
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('.cm-hmd-internal-link'))) {
    if (el.querySelector('a.internal-link')) continue; // 有 <a> 的由上面处理
    if (el.hasAttribute(BADGE_ATTR)) {
      const item = snapshot.get(el.getAttribute(PATH_ATTR) || '');
      if (item) applyBadge(el, item);
      else clearBadge(el);
      continue;
    }
    decorateCmLink(el);
  }
}

let observer: MutationObserver | null = null;
let sweepTimer: ReturnType<typeof setTimeout> | null = null;

/** 实时预览（编辑视图）不跑 Markdown post processor：观察编辑器 DOM，
 *  Obsidian 每次重绘链后把徽章属性补回去（只改属性、不插节点；防抖合并高频输入）。 */
function scheduleSweep(delayMs = 80): void {
  if (sweepTimer) return;
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    sweepRenderedLinks();
  }, delayMs);
}

function startDomObserver(plugin: Plugin): void {
  if (observer) return;
  observer = new MutationObserver(() => scheduleSweep());
  // 只看结构/文本变化：我们自己的属性写入不会再触发（不观察 attributes）
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  if (typeof (plugin as any).register === 'function') {
    plugin.register(() => {
      observer?.disconnect();
      observer = null;
    });
  }
}

/**
 * 挂载入口（main.ts onload 调用）：注册 post processor + 编辑器 DOM 观察 + 订阅复习域事件。
 * 与 ensureReview 解耦——到期提醒关着、面板没开过也照常工作（只读 review.json）。
 */
export function registerReviewLinkBadges(app: App, plugin: Plugin): void {
  if (registered) return;
  registered = true;
  appRef = app;
  // 测试替身（tests 里的 plugin mock）不实现 Component 注册面：有就挂，没有就只留数据面
  if (typeof (plugin as any).registerMarkdownPostProcessor === 'function') {
    plugin.registerMarkdownPostProcessor((el, ctx) => decorateReviewLinks(el, ctx));
  }
  // 评级/加入/移出都会经域事件总线广播（review:rated / added / removed）；重开一轮在 UI 侧显式刷
  const off = onDomainEvent('review', () => scheduleReviewBadgeRefresh());
  if (typeof (plugin as any).register === 'function') plugin.register(off);
  startDomObserver(plugin);
  // 首屏就把快照读起来：视图随后渲染时直接命中，不必等「晚到扫屏」那条兜底
  void reloadReviewBadges();
}

/** 测试隔离：清快照/定时器/观察器/注册态（不断插件级监听——测试各例自建 App） */
export function __resetReviewLinkBadgesForTests(app: App | null = null): void {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (sweepTimer) clearTimeout(sweepTimer);
  refreshTimer = null;
  sweepTimer = null;
  observer?.disconnect();
  observer = null;
  registered = false;
  appRef = app;
  loadStarted = false;
  snapshot = new Map();
}
