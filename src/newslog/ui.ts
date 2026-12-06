/**
 * 新闻记录（newslog 域）面板（ADR-0309 / issue 576–578）。
 *
 * 全屏面板（移动端真全屏：根挂 .bz-panel-mtop），按六类分组展示当天候选；
 * 抓取结果当天缓存，重复打开不重抓，「刷新」强制重抓。
 * 577：逐条复选框 → 写入当天日记（已在日记中的候选默认不展示）。
 * 578：行内「收集」/底部「批量收集」→ 日常收集（分类 + 理由）。
 */

import { notifyActionError, notice } from '../core/notice';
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
  normalizeTitle,
  normalizeUrl,
  type NewsItem,
  type NewslogCache,
} from './data';
import { createNewsHttpGet, fetchFromSources } from './fetch';
import {
  diaryKeyOf,
  readExistingNewsKeys,
  writeNewsToDiary,
} from './diary-write';

interface PanelRefs {
  root: HTMLElement;
  meta: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  count: HTMLElement;
  writeBtn: HTMLButtonElement;
  refreshBtn: HTMLButtonElement;
}

interface PanelState {
  app: any;
  refs: PanelRefs;
  cache: NewslogCache;
  loading: boolean;
  writing: boolean;
  failed: string[];
  /** 勾选中的条目 id */
  selected: Set<string>;
  /** 当天 + 前一天日记里已有的条目键 */
  presentKeys: Set<string>;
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

function inDiary(it: NewsItem, keys: ReadonlySet<string>): boolean {
  return keys.has(`title:${normalizeTitle(it.title)}`) || (!!it.url && keys.has(`url:${normalizeUrl(it.url)}`));
}

function visibleItems(state: PanelState): NewsItem[] {
  return state.cache.items.filter((it) => !inDiary(it, state.presentKeys));
}

/** 面板主体（分组 + 条目）；导出供测试 */
export function renderNewslogBody(
  body: HTMLElement,
  items: readonly NewsItem[],
  opts: {
    emptyText: string;
    selected?: ReadonlySet<string>;
    onToggle?: (id: string, checked: boolean) => void;
  }
): void {
  body.replaceChildren();
  if (!items.length) {
    body.appendChild(el('div', 'bz-newslog-empty', opts.emptyText));
    return;
  }
  const selected = opts.selected ?? new Set<string>();
  for (const group of groupByCategory(items)) {
    if (!group.items.length) continue;
    const sec = el('section', 'bz-newslog-group');
    const head = el('div', 'bz-newslog-group-head');
    head.appendChild(el('span', 'bz-newslog-group-name', group.category));
    head.appendChild(el('span', 'bz-newslog-group-count', String(group.items.length)));
    sec.appendChild(head);
    const list = el('div', 'bz-newslog-list');
    for (const it of group.items) {
      list.appendChild(renderItem(it, selected.has(it.id), opts.onToggle));
    }
    sec.appendChild(list);
    body.appendChild(sec);
  }
}

function renderItem(it: NewsItem, checked: boolean, onToggle?: (id: string, checked: boolean) => void): HTMLElement {
  const row = el('article', 'bz-newslog-item' + (checked ? ' is-selected' : ''));
  row.dataset.newslogId = it.id;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.className = 'bz-newslog-check';
  box.checked = checked;
  box.setAttribute('aria-label', `选择：${it.title}`);
  box.addEventListener('change', () => onToggle?.(it.id, box.checked));
  row.appendChild(box);

  const main = el('div', 'bz-newslog-item-main');
  main.appendChild(el('div', 'bz-newslog-item-title', it.title));
  main.appendChild(el('div', 'bz-newslog-item-meta', `${it.source} · ${timeLabel(it)}`));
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

  row.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    if (target.closest('a,button,input')) return;
    const next = !box.checked;
    box.checked = next;
    onToggle?.(it.id, next);
  });
  return row;
}

function emptyTextFor(state: PanelState): string {
  if (state.loading) return '正在抓取当天的新闻…';
  if (state.cache.items.length && !visibleItems(state).length) return '今天的候选都已写入日记。';
  if (state.failed.length && !state.cache.items.length) return '新闻源全部抓取失败，可能是网络问题。稍后点「刷新」重试。';
  return '今天还没有抓到新闻。点「刷新」重试，或到设置里检查新闻源。';
}

function updateFoot(state: PanelState): void {
  const { refs } = state;
  const n = state.selected.size;
  refs.count.textContent = n ? `已选 ${n} 条` : `共 ${visibleItems(state).length} 条候选`;
  refs.writeBtn.disabled = state.writing || n === 0;
  refs.writeBtn.textContent = state.writing ? '写入中…' : `写入日记${n ? `（${n}）` : ''}`;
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
  refs.foot.hidden = false;
  updateFoot(state);

  const items = visibleItems(state);
  const filtered = cache.items.length - items.length;
  refs.body.replaceChildren();
  if (filtered > 0) {
    refs.body.appendChild(el('div', 'bz-newslog-note', `${filtered} 条已在日记中，已隐藏`));
  }
  renderNewslogBody(refs.body, items, {
    emptyText: emptyTextFor(state),
    selected: state.selected,
    onToggle: (id, checked) => {
      if (checked) state.selected.add(id);
      else state.selected.delete(id);
      updateFoot(state);
      const row = refs.body.querySelector<HTMLElement>(`[data-newslog-id="${id}"]`);
      row?.classList.toggle('is-selected', checked);
      const box = row?.querySelector<HTMLInputElement>('.bz-newslog-check');
      if (box) box.checked = checked;
    },
  });
}

async function syncPresentKeys(state: PanelState): Promise<void> {
  try {
    state.presentKeys = await readExistingNewsKeys(state.app);
  } catch {
    state.presentKeys = new Set();
  }
  // 选择集收敛到仍可见的条目
  const visibleIds = new Set(visibleItems(state).map((it) => it.id));
  for (const id of [...state.selected]) if (!visibleIds.has(id)) state.selected.delete(id);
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
    await syncPresentKeys(state);
    if (state.disposed) return;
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
    await syncPresentKeys(state);
    if (state.disposed) return;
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
  state.selected.clear();
  await syncPresentKeys(state);
  if (state.disposed) return;
  render(state);
  try {
    await store.write(next);
  } catch (e) {
    console.warn('[bz] 新闻记录缓存写入失败（不影响本次查看）:', (e as Error)?.message || e);
  }
}

async function writeSelected(state: PanelState): Promise<void> {
  if (state.writing || state.disposed) return;
  const items = visibleItems(state).filter((it) => state.selected.has(it.id));
  if (!items.length) return;
  state.writing = true;
  render(state);
  try {
    const res = await writeNewsToDiary(state.app, items);
    const written = new Set(items.map((it) => diaryKeyOf(it)));
    for (const it of items) {
      if (it.url) state.presentKeys.add(`url:${normalizeUrl(it.url)}`);
      state.presentKeys.add(`title:${normalizeTitle(it.title)}`);
    }
    state.cache.items = state.cache.items.filter((it) => !written.has(diaryKeyOf(it)));
    state.selected.clear();
    try {
      await newslogStore(state.app).write(state.cache);
    } catch {
      /* 缓存写失败不影响日记已落盘 */
    }
    notice(
      `已写入日记 ${res.added} 条${res.skipped ? `，跳过 ${res.skipped} 条（已存在）` : ''}`,
      'success'
    );
  } catch (e) {
    notifyActionError(e, '写入日记');
  } finally {
    state.writing = false;
    if (!state.disposed) render(state);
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
  refs.count = el('span', 'bz-newslog-count', '共 0 条候选');
  refs.foot.appendChild(refs.count);
  refs.writeBtn = el('button', 'bz-newslog-write', '写入日记') as HTMLButtonElement;
  refs.writeBtn.type = 'button';
  refs.writeBtn.disabled = true;
  refs.writeBtn.addEventListener('click', () => void writeSelected(state));
  refs.foot.appendChild(refs.writeBtn);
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
    writing: false,
    failed: [],
    selected: new Set(),
    presentKeys: new Set(),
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
