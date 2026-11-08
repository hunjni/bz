/**
 * 首页面板本体拖拽排序（ADR-0293，2026-11-08 用户拍板）：入口行/瓦片尾部拖柄按住起拖，
 * 邻居让位、松手即落盘（无确认按钮，拖错了再拖回）——推翻 2026-09-10「本页不做编辑交互」
 * 的旧拍板（styles.css 旧注记「拖拽排序已撤」随之摘除）。
 *
 * 与 entry-editor.ts 同一套 Pointer 范式（跟手 transform + 邻居让位），三点不同——
 *  ① 起拖点**只在拖柄**（行本体是点击执行/右键菜单的高频面，柄把「点」和「拖」正交）：
 *     桌面 hover 显现、移动常显（styles.css），两端都不需要长按仲裁——按柄即拖。
 *  ② 落点经 ui.applyEntryReorder 走 shared.reorderSynced：拖一次两端同步。
 *  ③ 滚动冲突在源头掐死：拖柄 touch-action:none——手势起点一次性裁决（E 修复教训：
 *     进行中的手势中途改 touch-action 不生效；这里起点即柄，静态声明安全），非 passive
 *     touchmove 拦滚动只作双保险。
 *
 * 行本体既有语义零碰，守卫分四处：
 *  - 柄上的 click 不执行域命令（ui.ts 点行直达委托里排除 data-home-grip）；
 *  - 柄上的长按不弹抽屉/菜单（ui.attachRowMenu 的 longPressFilter 让位，判据同 GRIP_SEL）；
 *  - 拖拽落点后的补发 click 整体吞一次（防松手误开域面板，swallowNextClick）；
 *  - 按住柄不动的 OS 长按菜单：行级 contextmenu 在拖拽上下文存在时拦下（含触屏长按）。
 *  事件挂载随手势加摘（window 监听 pointerdown 时挂、endDrag 摘，blur 兜底同摘），
 *  行随 renderAll 全量重建、监听挂在新行上——无累积面。
 */

/** 起拖阈值（px）：与 entry-editor 同款 */
const DRAG_PX = 10;
/** 让位动画类（邻居行反向位移一格；过渡在 styles.css） */
const SHIFT_CLS = 'bz-home-row-shift';
/** 拖拽中浮起类 */
const DRAG_CLS = 'bz-home-row-drag';
/** 拖柄命中锚点（markup 单源 = render.gripHtml；长按让位判据同用，导出给 ui.ts） */
export const GRIP_SEL = '[data-home-grip]';

export interface PanelDragOpts {
  /** 作用端（entries 列 = desk、tiles 列 = mob；透传给 onDrop） */
  scope: 'desk' | 'mob';
  /** 可排序行（同容器、按 DOM 序、全部可见——entries/tiles 只渲染可见域） */
  rows: HTMLElement[];
  /** 松手落点：id 被拖到可见序 toIndex（to === from 不回调） */
  onDrop: (scope: 'desk' | 'mob', id: string, toIndex: number) => void;
}

interface DragCtx {
  el: HTMLElement;
  scope: PanelDragOpts['scope'];
  rows: HTMLElement[];
  onDrop: PanelDragOpts['onDrop'];
  startY: number;
  /** 一行的高度步长（含间距） */
  step: number;
  from: number;
  to: number;
  total: number;
  active: boolean;
}

let drag: DragCtx | null = null;

/** 触屏双保险：touch-action:none 已在起点拦滚动，这里拖拽上下文存在即拦死万一 */
function onTouchMove(e: TouchEvent): void {
  if (drag && e.cancelable) e.preventDefault();
}

/** 邻居让位：把除被拖行外的所有可排序行，按「是否落在被拖区间内」设定反向位移 */
function applyShift(c: DragCtx): void {
  for (let i = 0; i < c.total; i++) {
    if (i === c.from) continue;
    const el = c.rows[i];
    if (!el) continue;
    let shift = 0;
    if (c.to > c.from && i > c.from && i <= c.to) shift = -1;
    else if (c.to < c.from && i >= c.to && i < c.from) shift = 1;
    if (shift) {
      el.style.transform = `translateY(${shift * c.step}px)`;
      el.classList.add(SHIFT_CLS);
    } else {
      el.style.transform = '';
      el.classList.remove(SHIFT_CLS);
    }
  }
}

/** 掐断本次拖拽（不落盘）；落点由 onUp 负责 */
function endDrag(): void {
  const c = drag;
  drag = null;
  if (!c) return;
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onUp);
  window.removeEventListener('touchmove', onTouchMove);
  window.removeEventListener('blur', endDrag);
  c.el.classList.remove(DRAG_CLS);
  c.el.style.transform = '';
  // 邻居行归位（取消路径靠这里；落点路径 renderAll 重建 DOM 顺带清零）
  for (const el of c.rows) {
    el.style.transform = '';
    el.classList.remove(SHIFT_CLS);
  }
}

function onMove(e: PointerEvent): void {
  const c = drag;
  if (!c) return;
  const dy = e.clientY - c.startY;
  if (!c.active) {
    if (Math.abs(dy) < DRAG_PX) return;
    c.active = true;
    c.el.classList.add(DRAG_CLS);
  }
  // 已进入拖拽：吃掉后续默认行为（滚动/选择），行才跟得住
  if (e.cancelable) e.preventDefault();
  const to = Math.max(0, Math.min(c.from + Math.round(dy / c.step), c.total - 1));
  c.to = to;
  c.el.style.transform = `translateY(${(to - c.from) * c.step}px)`;
  applyShift(c);
}

function onUp(): void {
  const c = drag;
  if (!c) return;
  const { active, to, from, el, scope, onDrop } = c;
  const id = el.dataset.homeGo || '';
  endDrag();
  if (!active || to === from || !id) return;
  swallowNextClick();
  onDrop(scope, id, to);
}

/** 吞掉拖拽落点后的补发 click（一次性、捕获层、自清）：松手瞬间浏览器派发的 click 不得
 *  命中行本体的「点行直达」（用户拖完不想顺手打开域面板）。一次性吞完即摘，真实后续点击放行 */
function swallowNextClick(): void {
  const swallow = (e: MouseEvent): void => {
    cleanup();
    e.stopPropagation();
    e.preventDefault();
  };
  const cleanup = () => window.removeEventListener('click', swallow, true);
  window.addEventListener('click', swallow, true);
  setTimeout(cleanup, 400);
}

/**
 * 给一行挂拖拽（pointerdown 只认拖柄）：rows = 同容器全部可排序行（邻居让位集合）。
 * 行级 contextmenu 在拖拽上下文存在时拦下——按住柄不动的 OS 长按菜单不弹（触屏真机
 * 会先弹选择框，拖拽根本起不来，entry-editor 同款守卫）；拖拽上下文不存在（右键点柄）
 * 放行原生菜单，不抢域菜单/浏览器的既有语义。
 */
export function attachPanelDrag(el: HTMLElement, opts: PanelDragOpts): void {
  const rows = opts.rows;
  const total = rows.length;
  el.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button) return; // 右键留给域菜单
    if (drag) return; // 手势已在途：忽略第二指针，不让旧上下文被顶掉
    if (!(e.target as HTMLElement).closest?.(GRIP_SEL)) return; // 只认拖柄
    const from = rows.indexOf(el);
    if (from < 0 || total < 2) return;
    let step = (rows[0]?.offsetHeight ?? 40) + 6;
    if (rows.length >= 2) {
      const d = rows[1].offsetTop - rows[0].offsetTop;
      if (d > 0) step = d;
    }
    drag = {
      el, scope: opts.scope, rows, onDrop: opts.onDrop,
      startY: e.clientY, step, from, to: from, total, active: false,
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    // 拖拽中断兜底（切窗口/切端）：随手势挂摘，不累积
    window.addEventListener('blur', endDrag);
  });
  el.addEventListener('contextmenu', (e) => {
    if (drag) e.preventDefault();
  });
}
