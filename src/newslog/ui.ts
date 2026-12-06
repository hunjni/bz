/**
 * 新闻记录（newslog 域）面板（ADR-0309 / issue 576）。
 *
 * 全屏面板（移动端真全屏：根挂 .bz-panel-mtop），按六类分组展示当天候选；
 * 抓取结果当天缓存，重复打开不重抓，「刷新」强制重抓。
 * 勾选写日记（577）、收集（578）、设置与启动提示（579）在本文件上继续生长。
 */

import { notice } from '../core/notice';
import { uiModal } from '../core/ui/modal';
import {
  NEWSLOG_CACHE_VERSION,
  cacheUsable,
  emptyCache,
  getNewsSources,
  getPerCategory,
  groupByCategory,
  localDateStr,
  newslogStore,
  normalizeCache,
  type NewsItem,
  type NewslogCache,
} from './data';
import { createNewsHttpGet, fetchFromSources } from './fetch';

interface PanelRefs {
  root: HTMLElement;
  meta: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  refreshBtn: HTMLButtonElement;
}

interface PanelState {
  app: any;
  refs: PanelRefs;
  cache: NewslogCache;
  loading: boolean;
  failed: string[];
  close: () => void;
  disposed: boolean;
}

let current: PanelState | null = null;

function el(tag: string, cls: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function timeLabel(it: NewsItem): string {
  const d = new Date(it.publishedAt);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return it.isYesterday ? `昨日 ${hm}` : hm;
}

/** 面板主体（分组 + 条目）；导出供 577/578 复用与测试 */
export function renderNewslogBody(body: HTMLElement, items: readonly NewsItem[], emptyText: string): void {
  body.replaceChildren();
  if (!items.length) {
    const empty = el('div', 'bz-newslog-empty', emptyText);
    body.appendChild(empty);
    return;
  }
  for (const group of groupByCategory(items)) {
    if (!group.items.length) continue;
    const sec = el('section', 'bz-newslog-group');
    const head = el('div', 'bz-newslog-group-head');
    head.appendChild(el('span', 'bz-newslog-group-name', group.category));
    head.appendChild(el('span', 'bz-newslog-group-count', String(group.items.length)));
    sec.appendChild(head);
    const list = el('div', 'bz-newslog-list');
    for (const it of group.items) list.appendChild(renderItem(it));
    sec.appendChild(list);
    body.appendChild(sec);
  }
}

function renderItem(it: NewsItem): HTMLElement {
  const row = el('article', 'bz-newslog-item');
  const main = el('div', 'bz-newslog-item-main');
  main.appendChild(el('div', 'bz-newslog-item-title', it.title));
  const meta = el('div', 'bz-newslog-item-meta', `${it.source} · ${timeLabel(it)}`);
  main.appendChild(meta);
  if (it.summary) main.appendChild(el('div', 'bz-newslog-item-sum', it.summary));
  row.appendChild(main);
  if (it.url) {
    const link = document.createElement('a');
    link.className = 'bz-newslog-item-link';
    link.href = it.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '原文';
    row.appendChild(link);
  }
  return row;
}

function emptyTextFor(state: PanelState): string {
  if (state.loading) return '正在抓取当天的新闻…';
  if (state.failed.length && !state.cache.items.length) return '新闻源全部抓取失败，可能是网络问题。稍后点「刷新」重试。';
  return '今天还没有抓到新闻。点「刷新」重试，或到设置里检查新闻源。';
}

function render(state: PanelState): void {
  const { refs, cache } = state;
  const stamp = cache.fetchedAt ? new Date(cache.fetchedAt) : null;
  const updated = stamp ? `${pad2(stamp.getHours())}:${pad2(stamp.getMinutes())}` : '—';
  const failNote = state.failed.length ? ` · ${state.failed.length} 个源失败` : '';
  refs.meta.textContent = state.loading
    ? '正在抓取当天的新闻…'
    : `${cache.date || localDateStr()} · ${updated} 更新${failNote}`;
  refs.refreshBtn.disabled = state.loading;
  refs.refreshBtn.textContent = state.loading ? '抓取中…' : '刷新';
  refs.foot.textContent = `共 ${cache.items.length} 条候选`;
  renderNewslogBody(refs.body, cache.items, emptyTextFor(state));
}

async function load(state: PanelState, force: boolean): Promise<void> {
  if (state.disposed) return;
  const store = newslogStore(state.app);
  let cache: NewslogCache;
  try {
    cache = normalizeCache(await store.read());
  } catch {
    cache = emptyCache();
  }
  if (!force && cacheUsable(cache)) {
    state.cache = cache;
    state.failed = [];
    render(state);
    return;
  }
  state.loading = true;
  render(state);
  const now = Date.now();
  const res = await fetchFromSources(getNewsSources(), createNewsHttpGet(), now, getPerCategory());
  if (state.disposed) return;
  state.loading = false;
  state.failed = res.failed;
  if (res.succeeded === 0 && !res.items.length) {
    // 全失败：保留已有缓存（当天先前抓到的照旧可看），不推进 fetchedAt
    state.cache = cache;
    if (!cache.items.length) notice('新闻抓取失败：所有源都连不上，稍后重试', 'warning');
    render(state);
    return;
  }
  const next: NewslogCache = {
    version: NEWSLOG_CACHE_VERSION,
    fetchedAt: now,
    date: localDateStr(now),
    items: res.items,
  };
  state.cache = next;
  render(state);
  try {
    await store.write(next);
  } catch (e) {
    console.warn('[bz] 新闻记录缓存写入失败（不影响本次查看）:', (e as Error)?.message || e);
  }
}

function buildShell(state: PanelState, root: HTMLElement): void {
  const { refs } = state;
  refs.root = root;
  root.className = 'bz-newslog';

  const head = el('div', 'bz-newslog-head');
  const titleBox = el('div', 'bz-newslog-titlebox');
  titleBox.appendChild(el('div', 'bz-newslog-title', '新闻记录'));
  refs.meta = el('div', 'bz-newslog-meta', '正在准备…');
  titleBox.appendChild(refs.meta);
  head.appendChild(titleBox);

  const actions = el('div', 'bz-newslog-head-actions');
  refs.refreshBtn = el('button', 'bz-newslog-refresh', '刷新') as HTMLButtonElement;
  refs.refreshBtn.type = 'button';
  refs.refreshBtn.addEventListener('click', () => void load(state, true));
  actions.appendChild(refs.refreshBtn);
  head.appendChild(actions);
  root.appendChild(head);

  refs.body = el('div', 'bz-newslog-body');
  root.appendChild(refs.body);

  refs.foot = el('div', 'bz-newslog-foot');
  root.appendChild(refs.foot);
}

/** 打开新闻记录面板（重复打开 = 关旧开新） */
export function openNewslogPanel(app: any): void {
  if (current) current.close();
  const root = el('div', 'bz-newslog');
  let state: PanelState | null = null;
  const modal = uiModal({
    content: root,
    maxWidth: 760,
    className: 'bz-newslog-panel bz-panel-mtop',
    autofocus: false,
    onClose: () => {
      if (!state) return;
      state.disposed = true;
      if (current === state) current = null;
    },
  });
  state = {
    app,
    refs: {} as PanelRefs,
    cache: emptyCache(),
    loading: false,
    failed: [],
    close: modal.close,
    disposed: false,
  };
  buildShell(state, root);
  current = state;
  render(state);
  void load(state, false);
}

/** 关闭面板（卸载收口用；未打开 no-op） */
export function closeNewslogPanel(): void {
  if (!current) return;
  const state = current;
  current = null;
  state.disposed = true;
  state.close();
}

/** 面板开着时强制刷新（命令/外部触发用） */
export function refreshNewslog(): void {
  if (current) void load(current, true);
}
