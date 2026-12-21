/* ============================================================
 * bz 共享层 · 移动端可视视口高度（src/core/viewport.ts）
 *
 * 解决的问题：手机软键盘弹出时，`100vh` **不会收缩**——它等于布局视口高度
 * （含被键盘占据的区域）。所有移动端真全屏面板（.bz-panel-mtop，13 域）都用
 * `height: 100vh` 定高，于是键盘一弹出，面板底部的输入条（memo composer /
 * secondbrain 问答框 / smartcat 聊天框）就被顶到键盘底下，输入时看不见自己
 * 在打什么。
 *
 * `dvh`（dynamic viewport height）能表达「随键盘收缩的视口高度」，但：
 *   1) Obsidian 移动端 WebView 内核版本不齐，`dvh` 不一定可用；
 *   2) `dvh` 只在键盘动画结束后才稳定，有抖动。
 * 故采用「CSS `dvh` 打底 + JS `visualViewport` 精修」的双保险：
 *   - CSS：`.bz-panel-mtop { height: 100dvh }`（components.css），现代内核直接正确；
 *   - JS：本模块把 `visualViewport.height` 写进 `--bz-vvh`，CSS 变量在支持时
 *         覆盖 `dvh`，并额外扣除键盘占去的底部安全区（见 syncMobileViewport）。
 *
 * 触发时机：`visualViewport` 的 `resize`（键盘弹出/收起、旋屏、浏览器地址栏收放）
 * 与 `scroll`（iOS 上键盘弹出只发 scroll 不发 resize）。全站只挂一个 document
 * 级监听（非面板级），面板开关不重复注册。
 * 本模块另兼两件与软键盘直接相关的小事（同走这一组监听生命周期）：移动端「退后台
 * 清粘焦点」与「回前台键盘助推」（见 onVisibility / onFocusBoost / tryNativeKeyboardShow
 * ——切 App 回来 IME 不重新挂接的两段规避，后者托 Capacitor 原生桥）。
 *
 * 与 `src/smartcat/interaction.ts` 的关系：那里有一套 UA 判定 + visualViewport
 * 监听，但它服务的是小橘气泡的拖拽定位（把猫抬到键盘上方），与本模块的
 * 「面板高度随键盘收缩」是两个诉求，未强行合并，避免动到小橘的行为单源。
 * ============================================================ */

import { isMobileEnv } from './mobile';

/** --bz-vvh 在 :root 上的变量名（components.css 的 .bz-panel-mtop 消费） */
export const VVH_VAR = '--bz-vvh';

/** 视口高度夹取下限（px）：低于此值视为内核上报异常，忽略该帧 */
const MIN_VVH = 120;

type Cleanup = () => void;

let cleanup: Cleanup | null = null;

/**
 * 同步一次可视视口高度到 `--bz-vvh`。
 * 未挂载 / 无 visualViewport 时是安全的 no-op（CSS 侧 `100dvh` 兜底）。
 */
export function syncMobileViewport(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  if (!h || h < MIN_VVH) return;
  // 写 px（不写 100vh 之类）：CSS 变量最终要被 calc() 消费，必须带单位且可结算
  document.documentElement.style.setProperty(VVH_VAR, `${Math.round(h)}px`);
}

/**
 * 挂载移动端视口监听（幂等：重复调用只会重挂一次监听，不叠加）。
 * 在 `main.ts` onload 调用一次即可；桌面端调用也无害（内联高度被媒体查询挡在
 * 桌面之外，且 desktop 下 visualViewport 不随软键盘变化）。
 *
 * @returns 解除监听的函数；重复调用时返回同一个解绑器
 */
export function bindMobileViewport(): Cleanup {
  if (cleanup) return cleanup;
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    cleanup = () => {};
    return cleanup;
  }

  const vv = window.visualViewport;
  addEventListenerSafe(vv, 'resize', syncMobileViewport);
  addEventListenerSafe(vv, 'scroll', syncMobileViewport);
  // 兜底：个别内核 visualViewport 事件不全，window resize / orientationchange 也同步一次
  window.addEventListener('resize', syncMobileViewport);
  window.addEventListener('orientationchange', syncMobileViewport);
  // 退后台清粘焦点 + 回前台键盘助推（见 onVisibility / onFocusBoost）：Android 切 App 后
  // IME 不重新挂接的两段规避——DOM 焦点层清干净 + 原生桥强制唤起
  document.addEventListener('visibilitychange', onVisibility);
  document.addEventListener('focusin', onFocusBoost);
  syncMobileViewport();

  cleanup = () => {
    removeEventListenerSafe(vv, 'resize', syncMobileViewport);
    removeEventListenerSafe(vv, 'scroll', syncMobileViewport);
    window.removeEventListener('resize', syncMobileViewport);
    window.removeEventListener('orientationchange', syncMobileViewport);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('focusin', onFocusBoost);
    document.documentElement.style.removeProperty(VVH_VAR);
    cleanup = null;
  };
  return cleanup;
}

/**
 * visibilitychange 双分支：
 * - 退后台（hidden）：清粘焦点。切走 App 时 Android 收起软键盘，但 WebView 里的 input
 *   焦点还残留着——回来后点的若是「已持焦输入框」，浏览器不再派发 focus 事件，IME 便
 *   不重新挂接。退后台瞬间 blur 掉，回来后任意一次点击都是新手势 + 新 focus。
 * - 回前台（visible）：记时间戳，供 onFocusBoost 的助推窗口判定。
 * 仅移动端（桌面 Alt-Tab 回来不该丢输入焦点）；只碰 input/textarea，不动 contenteditable
 * （CM 编辑器的焦点模型自洽，且 Obsidian 桌面/移动编辑器都不该被插件清焦点）。
 */
function onVisibility(): void {
  if (!isMobileEnv()) return;
  if (document.hidden) {
    const el = document.activeElement;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur();
  } else {
    lastResumeAt = Date.now();
  }
}

/** 回前台键盘助推窗口（ms）：切回来后头一会儿的输入聚焦都托原生桥兜底 */
const RESUME_BOOST_MS = 15_000;
let lastResumeAt = 0;

/**
 * 回前台后的 input 聚焦助推（2026-12-21 用户报障第 3 段）：退后台清粘焦点治好了「点已持焦
 * 框没反应」，但实测切 App 回来后点**另一个**输入框（focus 正常派发）IME 仍不挂——WebView
 * 的输入连接在回前台时卡死，DOM 层够不着。这是插件手里唯一的原生层把手：Obsidian 移动端
 * 跑在 Capacitor 宿主里，聚焦时直接调原生 Keyboard.show() 强制唤起软键盘，绕开卡死的
 * 挂接流程。只在回前台 RESUME_BOOST_MS 窗口内生效（日常聚焦 IME 本来就正常，不叠加干预）；
 * 桥不存在（桌面/非 Capacitor 宿主）一律静默零影响。
 */
function onFocusBoost(e: FocusEvent): void {
  if (!isMobileEnv()) return;
  if (lastResumeAt === 0 || Date.now() - lastResumeAt > RESUME_BOOST_MS) return;
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) tryNativeKeyboardShow();
}

/** 托 Capacitor 桥调原生 Keyboard.show()（多代桥形态都探一遍），失败静默 */
function tryNativeKeyboardShow(): void {
  try {
    const w = window as unknown as {
      Capacitor?: {
        Plugins?: { Keyboard?: { show?: () => unknown } };
        plugins?: { Keyboard?: { show?: () => unknown } };
      };
    };
    const kb = w.Capacitor?.Plugins?.Keyboard ?? w.Capacitor?.plugins?.Keyboard;
    const shown = kb?.show?.call(kb);
    if (shown && typeof (shown as Promise<void>).catch === 'function') {
      (shown as Promise<void>).catch(() => { /* 原生层拒绝：静默 */ });
    }
  } catch { /* 无桥环境：静默 */ }
}

/** 解绑（unload 时调用；未挂载时 no-op） */
export function unbindMobileViewport(): void {
  cleanup?.();
}

type EventTargetLike = { addEventListener?: (t: string, l: EventListenerOrEventListenerObject) => void } | null | undefined;

function addEventListenerSafe(target: EventTargetLike, type: string, listener: () => void): void {
  target?.addEventListener?.(type, listener as EventListener);
}

function removeEventListenerSafe(target: EventTargetLike, type: string, listener: () => void): void {
  const removable = target as { removeEventListener?: (t: string, l: EventListenerOrEventListenerObject) => void } | null | undefined;
  removable?.removeEventListener?.(type, listener as EventListener);
}
