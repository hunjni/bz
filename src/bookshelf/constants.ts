/**
 * 书库（bookshelf）域常量：状态标签/排序键。
 * 数据语义色（状态/统计 accent）一律消费设计 token（--bz-success/--bz-brand/--bz-text-*），
 * 不写裸色——与组件库 tokens.css 同源（数据语义色域内引用 token）。
 */
import type { SortKey } from './state';

/** 状态中文标签（BookshelfItem.status 值；域内 STATUS_COLORS 键用，不作公共 API） */
const STATUS_UNREAD = '未读';
const STATUS_READING = '在读';
const STATUS_DONE = '已读';
const STATUS_ABANDONED = '弃读';

/** 状态 → 展示色 token 映射（徽章/色点/统计条用；css 变量名不带 var() 包裹，由调用处内联） */
export const STATUS_COLORS: Record<string, string> = {
  [STATUS_UNREAD]: 'var(--bz-text-3)',
  [STATUS_READING]: 'var(--bz-brand)',
  [STATUS_DONE]: 'var(--bz-success)',
  [STATUS_ABANDONED]: 'var(--bz-warning)',
};

/** 排序键 → 展示文案（书脊墙工具行；issue 218 三档 + ADR-0287「在读优先」缺省 + ADR-0288「进度优先」）。
 *  对象键序即 segmented 展示序。 */
export const SORT_LABEL: Record<SortKey, string> = {
  'reading-first': '在读优先',
  'progress-first': '进度优先',
  recent: '最近读完',
  time: '时长最长',
  title: '书名',
};

/** 桌面头行/弹窗图标（lucide 名） */
export const ICON = {
  report: 'bar-chart-3',
  close: 'x',
  fav: 'star',
  done: 'check',
  open: 'book-open',
  abandon: 'book-x',
  unabandon: 'undo-2',
  douban: 'cloud-download',
  review: 'pen-line',
  /** 打分（ADR-0315）：star-half 与珍藏的 star 区分语义 */
  score: 'star-half',
  category: 'tags',
} as const;

/** 空态/搜索空态图标（lucide） */
export const EMPTY_BOOKS_ICON = 'library-big';
export const EMPTY_SEARCH_ICON = 'search-x';
/** B9：状态筛空态（区别于搜索空态的图标语义） */
export const EMPTY_FILTER_ICON = 'funnel';
