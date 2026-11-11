/**
 * 内容首页（home 域）入口：懒加载初始化 + 打开/关闭 + 卸载。
 * ADR-0093：旧入口页 launcher 已退役删除，本域为唯一入口首页。
 */
import type { App } from 'obsidian';
import { H, resetHomeState } from './state';
import { createOverlay, showOverlay, closeOverlay, registerEscapeHandler, unregisterEscapeHandler, unmountPanelResize } from './ui';

// 记账命令转发器（ADR-0292）：main.ts 命令表消费（与 openHome 同一出口，磁贴/命令面板同路）
export { runAccounting } from './accounting';

let initialized = false;

/** 幂等初始化（懒加载）：仅记录 app 引用 */
function ensureHome(app: App): void {
  if (initialized) return;
  initialized = true;
  H.appRef = app;
}

/**
 * 打开内容首页（命令 bz-home-open，toggle 语义；issue 290 三分支）：
 *  - 显示中 → 关闭（隐藏保留 DOM，重开秒显）；
 *  - 隐藏保留中 → 复用同一 DOM：原地秒显上次渲染 + 立即动态刷新时间线；
 *  - 从未创建 → 首次：同步出骨架（秒开），数据异步汇入。
 */
export function openHome(app: App): void {
  ensureHome(app);
  if (H.currentOverlay) {
    if (H.overlayVisible) {
      closeOverlay();
      return;
    }
    showOverlay();
    return;
  }
  registerEscapeHandler();
  createOverlay(app);
}

/**
 * 启动后台预热（ADR-0295）：idle 时在后台跑一遍「快照回读 + 全量采集」，把 H.river 暖好——
 * 用户之后任何时刻打开首页都直接出内容，骨架屏只属于「预热也没赶上」的极端情况。
 * 实测动机：启动风暴窗口里整条采集链 8s（空闲 0.16s），同窗口里等骨架就是用户报的「打开首页等 30 秒」。
 *
 * 只填不改：面板从未创建（H.currentOverlay 为 null）才落 H——用户先开了首页就由
 * ui.refreshRiverAndRender 的刷新链全权接管，预热结果整体丢弃（含快照回读），零竞态写入。
 * 快照回读在前（毫秒级，先暖一手），全量采集在后（风暴窗口里本身就要数秒，后台跑无感）；
 * 采集成功后回写快照，供下一次冷启动兜底。失败静默——打开首页时的正常采集是天然兜底。
 * 调用方：main.ts 首屏空闲（requestIdleCallback / 8s 兜底，游戏库 startupSync 同款范式），
 * 卸载旗标由调用方把关（C13）。
 */
export async function prewarmHome(app: App): Promise<void> {
  ensureHome(app);
  try {
    const { loadRiverSnapshot, saveRiverSnapshot } = await import('./snapshot');
    const snap = await loadRiverSnapshot(app);
    if (snap && !H.currentOverlay && !H.river) H.river = snap;

    const [{ collectRiver }, { loadHomeOrder }] = await Promise.all([
      import('./river'),
      import('./order'),
    ]);
    const [river, order] = await Promise.all([collectRiver(app), loadHomeOrder(app)]);
    if (!H.currentOverlay) {
      if (!H.river) H.river = river;
      H.order = order;
    }
    await saveRiverSnapshot(app, river);
  } catch (e) {
    console.warn('bz 首页：预热失败（打开首页时的正常采集兜底）:', e);
  }
}

/** 卸载清理（main.ts onunload 调用） */
export function unloadHome(): void {
  initialized = false;
  unregisterEscapeHandler();
  unmountPanelResize(); // 缩放句柄随卸载摘除：模块级句柄不随 DOM 移除自清，漏摘会让重开后的新面板被「已挂」误判跳过
  if (H.currentOverlay) {
    H.currentOverlay.remove();
    H.currentOverlay = null;
  }
  resetHomeState();
}
