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
  pad2,
  type NewsItem,
  type NewslogCache,
} from './data';
import { createNewsHttpGet, fetchFromSources } from './fetch';
import {
  diaryKeyOf,
  isNewsInDiary,
  titleKeyOf,
  readExistingNewsKeys,
  writeNewsToDiary,
} from './diary-write';
import {
  collectCategoryOptions,
  collectNews,
  defaultCollectCategory,
} from './collect-write';
import { openNewslogSettings } from './settings';

interface PanelRefs {
  root: HTMLElement;
  meta: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  count: HTMLElement;
  writeBtn: HTMLButtonElement;
  collectBtn: HTMLButtonElement;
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
  /** 本次会话已收集的条目 id（面板打开期间标记；收集本身已落盘） */
  collected: Set<string>;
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

function timeLabel(it: NewsItem): string {
  const d = new Date(it.publishedAt);
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return it.isYesterday ? `昨日 ${hm}` : hm;
}

function visibleItems(state: PanelState): NewsItem[] {
  return state.cache.items.filter((it) => !isNewsInDiary(it, state.presentKeys));
}

/** 面板主体（分组 + 条目）；导出供测试 */
export function renderNewslogBody(
  body: HTMLElement,
  items: readonly NewsItem[],
  opts: {
    emptyText: string;
    /** 渲染在最前的提示行（如「N 条已在日记中，已隐藏」；空 = 不渲染） */
    prependNote?: string;
    selected?: ReadonlySet<string>;
    collected?: ReadonlySet<string>;
    onToggle?: (id: string, checked: boolean) => void;
    onCollect?: (item: NewsItem) => void;
  }
): void {
  body.replaceChildren();
  if (opts.prependNote) {
    body.appendChild(el('div', 'bz-newslog-note', opts.prependNote));
  }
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
      list.appendChild(renderItem(it, selected.has(it.id), !!opts.collected?.has(it.id), opts.onToggle, opts.onCollect));
    }
    sec.appendChild(list);
    body.appendChild(sec);
  }
}

function renderItem(
  it: NewsItem,
  checked: boolean,
  collected: boolean,
  onToggle?: (id: string, checked: boolean) => void,
  onCollect?: (item: NewsItem) => void
): HTMLElement {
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
  const meta = el('div', 'bz-newslog-item-meta', `${it.source} · ${timeLabel(it)}`);
  if (collected) meta.appendChild(el('span', 'bz-newslog-collected', '已收集'));
  main.appendChild(meta);
  if (it.summary) main.appendChild(el('div', 'bz-newslog-item-sum', it.summary));
  row.appendChild(main);

  const acts = el('div', 'bz-newslog-item-acts');
  if (onCollect) {
    const collect = el('button', 'bz-newslog-collect-one', '收集') as HTMLButtonElement;
    collect.type = 'button';
    collect.addEventListener('click', (ev) => {
      ev.stopPropagation();
      onCollect(it);
    });
    acts.appendChild(collect);
  }
  if (it.content) {
    /* 正文（2026-12-06）：面板内直接读——展开/收起条目内联正文块（不跳浏览器） */
    const read = el('button', 'bz-newslog-read-one', '正文') as HTMLButtonElement;
    read.type = 'button';
    const body = el('div', 'bz-newslog-item-body');
    body.textContent = it.content;
    body.hidden = true;
    read.addEventListener('click', (ev) => {
      ev.stopPropagation();
      body.hidden = !body.hidden;
      read.textContent = body.hidden ? '正文' : '收起';
    });
    acts.appendChild(read);
    row.dataset.newslogHasBody = '1';
    row.appendChild(body);
  }
  if (it.url) {
    const link = document.createElement('a');
    link.className = 'bz-newslog-item-link';
    link.href = it.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '原文';
    acts.appendChild(link);
  }
  row.appendChild(acts);

  row.addEventListener('click', (ev) => {
    const target = ev.target as HTMLElement;
    // 正文块内点击（阅读中）不切换选中——只有按钮/链接/复选框与正文阅读区以外才触发
    if (target.closest('a,button,input,.bz-newslog-item-body')) return;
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
  refs.collectBtn.hidden = n === 0;
  refs.collectBtn.disabled = state.writing;
  refs.collectBtn.textContent = `收集到日常收集（${n}）`;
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
  renderNewslogBody(refs.body, items, {
    emptyText: emptyTextFor(state),
    // 已过滤提示放最前（renderNewslogBody 会 replaceChildren，先塞会被清掉）
    prependNote: filtered > 0 ? `${filtered} 条已在日记中，已隐藏` : '',
    selected: state.selected,
    collected: state.collected,
    onToggle: (id, checked) => {
      if (checked) state.selected.add(id);
      else state.selected.delete(id);
      updateFoot(state);
      const row = refs.body.querySelector<HTMLElement>(`[data-newslog-id="${id}"]`);
      row?.classList.toggle('is-selected', checked);
      const box = row?.querySelector<HTMLInputElement>('.bz-newslog-check');
      if (box) box.checked = checked;
    },
    onCollect: (it) => openCollectDialog(state, [it]),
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
    for (const it of items) {
      state.presentKeys.add(diaryKeyOf(it));
      // 标题键恒收（同事件异 URL 的多源条目也会被标题去重）
      state.presentKeys.add(titleKeyOf(it.title));
    }
    const written = new Set(items.map((it) => diaryKeyOf(it)));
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

function openCollectDialog(state: PanelState, items: NewsItem[]): void {
  const opts = collectCategoryOptions();
  if (!opts.length) {
    notice('日常收集还没有分类，先去日常收集设置里添加', 'warning');
    return;
  }
  let category = defaultCollectCategory();
  const root = el('div', 'bz-newslog-collect');
  root.appendChild(el('div', 'bz-newslog-collect-title', '收集到日常收集'));
  root.appendChild(el('div', 'bz-newslog-collect-sub', items.length === 1 ? items[0].title : `已选 ${items.length} 条`));
  root.appendChild(el('div', 'bz-newslog-collect-label', '选择分类'));
  const chips = el('div', 'bz-newslog-collect-chips');
  const chipBtns: HTMLButtonElement[] = [];
  for (const o of opts) {
    const b = el('button', 'bz-newslog-chip' + (o.name === category ? ' is-on' : ''), o.name) as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', () => {
      category = o.name;
      for (const x of chipBtns) x.classList.toggle('is-on', x.textContent === category);
    });
    chipBtns.push(b);
    chips.appendChild(b);
  }
  root.appendChild(chips);
  root.appendChild(el('div', 'bz-newslog-collect-label', '收集理由（可留空）'));
  const reason = document.createElement('textarea');
  reason.className = 'bz-newslog-collect-reason';
  reason.rows = 3;
  reason.placeholder = '为什么收这条？会附在条目后面';
  root.appendChild(reason);

  const actions = el('div', 'bz-newslog-collect-actions');
  let close: () => void = () => {};
  const cancel = el('button', 'bz-newslog-collect-cancel', '取消') as HTMLButtonElement;
  cancel.type = 'button';
  cancel.addEventListener('click', () => close());
  const ok = el('button', 'bz-newslog-collect-ok', items.length === 1 ? '收集' : '收集全部') as HTMLButtonElement;
  ok.type = 'button';
  ok.addEventListener('click', async () => {
    ok.disabled = true;
    try {
      const res = await collectNews(state.app, items, category, reason.value);
      if (!res) {
        notice('收集失败：没有可写入的分类', 'warning');
        ok.disabled = false;
        return;
      }
      for (const it of items) state.collected.add(it.id);
      notice(`已收集 ${res.count} 条到「${res.category}」`, 'success');
      close();
      if (!state.disposed) render(state);
    } catch (e) {
      notifyActionError(e, '收集到日常收集');
      ok.disabled = false;
    }
  });
  actions.append(cancel, ok);
  root.appendChild(actions);

  const modal = uiModal({ content: root, maxWidth: 460, className: 'bz-newslog-dialog', autofocus: false });
  close = modal.close;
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
  // 关闭钮常驻（移动端真全屏后遮罩不可点，没有它手机上关不掉）
  const closeBtn = el('button', 'bz-newslog-close', '×') as HTMLButtonElement;
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', '关闭新闻记录');
  closeBtn.addEventListener('click', () => state.close());
  actions.appendChild(closeBtn);
  const settingsBtn = el('button', 'bz-newslog-settings', '设置') as HTMLButtonElement;
  settingsBtn.type = 'button';
  settingsBtn.setAttribute('aria-label', '新闻记录设置');
  settingsBtn.addEventListener('click', () => openNewslogSettings());
  actions.appendChild(settingsBtn);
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
  refs.collectBtn = el('button', 'bz-newslog-collect-batch', '收集到日常收集') as HTMLButtonElement;
  refs.collectBtn.type = 'button';
  refs.collectBtn.hidden = true;
  refs.collectBtn.addEventListener('click', () => {
    const items = visibleItems(state).filter((it) => state.selected.has(it.id));
    if (items.length) openCollectDialog(state, items);
  });
  refs.foot.appendChild(refs.collectBtn);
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
    collected: new Set(),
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
