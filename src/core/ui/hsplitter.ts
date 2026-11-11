/* ============================================================
 * bz 组件库 · 横向分割条拖拽（src/core/ui/hsplitter.ts）
 * ADR-0295：备忘录双栏（未完成上块 / 已完成下块）——uiVSplitter（issue 222）
 * 的行方向兄弟：拖动改**下块**定高（bottom.style.height，契约：下块为
 * height 驱动的定高块，CSS 给默认高），上块弹性吸收剩余空间。
 * 交互口径与 uiVSplitter 全同：
 *   触屏（coarse pointer）不挂载：返回空转句柄 + 隐藏样式（.bz-hsplit 的
 *   pointer:coarse 媒体查询兜底），移动端布局不受影响；
 *   拖拽收尾吞终端 click（同 uiResizable / uiVSplitter：mouseup 落列表行/
 *   遮罩时 click 派发公共祖先，误触发行点击/点遮罩关闭）；
 *   尺寸记忆：可选 persist——restore() 由宿主在面板可见后调用
 *   （display:none 容器 clientHeight=0 无法钳制，挂载时机不可靠），
 *   拖动后防抖 300ms save() 落盘；flush() 立即落尾值；detach 未落尾值
 *   立即补存（口径同 uiResizable / uiVSplitter / ADR-0094）；
 *   意图高 × 渲染高分离（半屏挤压修复，口径同 uiResizable）：落盘与记忆
 *   走意图高 wantH（只钳 minBottom 下限，不掺容器高度）；渲染时才按容器
 *   可用高钳制（clampH）——半屏下拖到容器上限，记下的仍是拖拽原始值，
 *   恢复全屏后不被挤压小值锁死。
 * ============================================================ */
import { swallowNextClick } from '../dom';

/** 尺寸记忆钩子（可选）：load 恢复下块高 / save 防抖落盘（键由调用域自定义） */
export interface BzHSplitterPersist {
  /** restore() 时读回记忆高度（无记忆返回 null → 走 CSS 默认高） */
  load?(): number | null;
  /** 高度变化后防抖 300ms 落盘（detach 时未落的尾值立即补调） */
  save?(h: number): void;
}

export interface BzHSplitterOpts {
  /** 上块（弹性吸收剩余空间，仅用于钳制下限） */
  top: HTMLElement;
  /** 下块（拖动时改写 height 的定高块） */
  bottom: HTMLElement;
  /** 上块最小高 px（默认 160） */
  minTop?: number;
  /** 下块最小高 px（默认 96） */
  minBottom?: number;
  /** 拖拽结束回调（高度已钳制；调方即时布局联动用） */
  onChange?: (h: number) => void;
  /** 尺寸记忆（可选；不传行为不变） */
  persist?: BzHSplitterPersist;
}

/** 创建横向分割条（返回 el 由调用方插入两块之间），返回 { el, restore, flush, detach } */
export function uiHSplitter(opts: BzHSplitterOpts): {
  el: HTMLElement;
  /** 面板可见后调用：读回记忆高度并钳制应用（幂等；无记忆/容器零高 no-op） */
  restore: () => void;
  /** 立即落盘待存的防抖尾值（清除计时器；无待存值 no-op） */
  flush: () => void;
  detach: () => void;
} {
  const bottom = opts.bottom;
  const minBottom = opts.minBottom ?? 96;
  const minTop = opts.minTop ?? 160;
  const persist = opts.persist;

  const el = document.createElement('div');
  el.className = 'bz-hsplit';
  el.setAttribute('role', 'separator');
  el.setAttribute('aria-orientation', 'horizontal');
  el.title = '拖动调整两块高度';

  const isCoarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
  if (isCoarse) {
    // 触屏无块高拖拽（媒体查询同时 display:none）；空转句柄保持调用方代码路径统一
    return { el, restore: () => {}, flush: () => {}, detach: () => {} };
  }

  let dragging = false;
  let startY = 0;
  let startH = 0;

  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** 意图高（落盘口径）：只钳 minBottom 下限，不受容器可用高污染——
   *  半屏下拖到容器上限也不把挤压值写进记忆 */
  let wantH = 0;
  /** 最近一次实际应用的渲染高（同值短路去重） */
  let lastRender = 0;
  let restored = false;

  /** 当前容器可用高度（分条自身占位扣除）；容器未就位返回 0 */
  const availH = (): number => {
    const parent = bottom.parentElement;
    if (!parent) return 0;
    return parent.clientHeight - el.offsetHeight;
  };

  /** 钳制：[minBottom, 容器 - minTop]；容器未就位（0）时只兜下限 */
  const clampH = (h: number): number => {
    const avail = availH();
    const max = avail > 0 ? avail - minTop : Number.POSITIVE_INFINITY;
    return Math.min(Math.max(h, minBottom), Math.max(minBottom, max));
  };

  const applyH = (h: number): void => {
    bottom.style.height = h + 'px';
  };

  const debSave = (h: number): void => {
    if (!persist?.save) return;
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persist.save?.(h);
    }, 300);
  };

  /** 面板可见后调用：读回记忆高度并钳制应用（幂等） */
  const restore = (): void => {
    if (restored || !persist?.load || !el.isConnected) return;
    if (availH() <= 0) return; // 容器不可见（display:none）不钳制不应用
    const saved = persist.load();
    restored = true;
    if (saved != null && saved > 0) {
      wantH = Math.max(saved, minBottom); // 意图值只兜下限；容器挤压留给 clampH
      const h = clampH(wantH);
      applyH(h);
      lastRender = h;
    }
  };

  const onDragMove = (e: MouseEvent): void => {
    // C12 同款：宿主离场自摘 document 级监听（判下块——拖拽的作用对象）——
    // detach 契约不变，忘调时下一次全局事件自愈
    if (!bottom.isConnected) {
      document.removeEventListener('mousemove', onDragMove);
      document.removeEventListener('mouseup', onMouseUp);
      return;
    }
    if (!dragging) return;
    e.preventDefault();
    const raw = startH + (e.clientY - startY);
    // 意图值记原始拖拽值——必须先于渲染短路更新：触顶后继续拖时渲染高恒等于
    // lastRender，若短路先行 wantH 会停在首次触顶帧，落盘退化回容器上限（挤压渲染值）
    wantH = Math.max(raw, minBottom);
    debSave(wantH);
    const h = clampH(raw); // 渲染照旧按容器钳（上块弹性吸收不溢出）
    if (h === lastRender) return;
    lastRender = h;
    applyH(h);
    if (opts.onChange) opts.onChange(h);
  };

  const onMouseDown = (e: MouseEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = true;
    startY = e.clientY;
    startH = bottom.getBoundingClientRect().height;
    el.classList.add('is-drag');
    // 拖拽期间禁选中（鼠标可能压在列表文本上）
    document.body.style.userSelect = 'none';
  };

  const onMouseUp = (): void => {
    if (!bottom.isConnected) {
      document.removeEventListener('mousemove', onDragMove);
      document.removeEventListener('mouseup', onMouseUp);
      return;
    }
    if (!dragging) return;
    dragging = false;
    el.classList.remove('is-drag');
    document.body.style.userSelect = '';
    // 终端 click 是拖拽残影（落条目卡/遮罩会误触行点击/关面板），吞掉
    swallowNextClick();
  };

  document.addEventListener('mousemove', onDragMove);
  el.addEventListener('mousedown', onMouseDown);
  document.addEventListener('mouseup', onMouseUp);

  const flush = (): void => {
    if (persistTimer === null) return;
    clearTimeout(persistTimer);
    persistTimer = null;
    if (persist?.save && wantH > 0) persist.save(wantH);
  };

  return {
    el,
    restore,
    flush,
    detach: () => {
      flush();
      document.removeEventListener('mousemove', onDragMove);
      el.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
      el.classList.remove('is-drag');
    },
  };
}
