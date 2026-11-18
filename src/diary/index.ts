/**
 * 日记本（diary）域入口（ADR-0115：回忆墙升格正名，issue 256）
 *
 * 懒加载（ADR-0003）：ensureDiary 幂等初始化（模块标记 + 控制器单例 + 写链路弹窗 DOM）；
 * 命令 bz-diary-open / bz-diary-write 由 main.ts COMMANDS 裸注册（ADR-0004），onunload 调 unloadDiary。
 * 数据：只读聚合 `我的/日记` + 影视 + 信 + 书（./data），写链路经 ./store 写层（守卫 + 串行队列），
 *       媒体走 vault getResourcePath。
 *
 * 接口契约（main.ts 依赖）：
 * - ensureDiary(app)    懒加载幂等初始化
 * - openDiary(app)      打开日记本主窗口（ensure 后调 controller.show()）
 * - openDiaryWrite(app) 写日记命令回调（ensure 后摊开册子并摆出写作内页）
 * - prewarmDiary(app, isUnloaded) 启动后台预热墙数据（仅数据，不建 DOM，ADR-0003 兼容）
 * - unloadDiary()       卸载清理（幂等）
 */
import type { App } from 'obsidian';
import { DiaryAppController } from './ui';
import { loadWallEntries, invalidateWallCache } from './data';
import { needsFolderSetup } from '../core/folder-setup';
import {
  REVIEW_TAG,
  REVIEW_TEMPLATE,
  openPlanPicker,
  openTodayDiary,
  runTaskCheck,
  ensureDiaryEditorMenu,
} from './daily';
import { REVIEW_HEADING } from './section-write';
import { openActivityCapture } from './quick-capture';

let initialized = false;
let prewarmed = false;
let controller: DiaryAppController | null = null;

function getController(): DiaryAppController {
  if (!controller) {
    controller = DiaryAppController.getInstance();
  }
  return controller;
}

/** 懒加载幂等初始化（ADR-0003）：控制器（面板 DOM 由 show() 惰性创建；条目动作全在书内，无 body 级浮层） */
export async function ensureDiary(_app: App): Promise<void> {
  if (initialized) return;
  initialized = true;
  getController();
}

/** 打开日记本主窗口（命令回调；ensure 后 show——controller.show 内部惰性创建 DOM） */
export function openDiary(app: App): void {
  void ensureDiary(app).then(() => getController().show());
}

/** 写日记命令回调（bz-diary-write）：ensure 后摊开册子，排好了就在书上摆出写作内页 */
export function openDiaryWrite(app: App): void {
  // 未配置日记文件夹 → 摊开册子（那时书上是引导纸），别让人对着一张写不成字的空纸
  if (needsFolderSetup('diary')) {
    openDiary(app);
    return;
  }
  void ensureDiary(app).then(() => {
    getController().openWrite();
  });
}

/**
 * 每日触动点记录命令回调（bz-diary-review，自 bz fork 移植 2026-11-04）：
 * 写作内页 preset——预选「触动点」贴纸 + 预填三段模板，落点路由 `# 当日触动点`
 * （缺失则写时文末新建；块首行 `## 🪞 HH:mm`，多条按时间往下堆）。
 */
export function openDiaryReview(app: App): void {
  if (needsFolderSetup('diary')) {
    openDiary(app);
    return;
  }
  void ensureDiary(app).then(() => {
    getController().openWrite({ tags: [REVIEW_TAG], content: REVIEW_TEMPLATE, section: REVIEW_HEADING });
  });
}

/** 日程规划命令回调（bz-diary-plan）：当日/明日流程框 → 按日记模板建档/补规划段 */
export function openDiaryPlan(_app: App): void {
  void openPlanPicker();
}

/** 日常行为记录命令回调（bz-diary-activity-capture）：单行快录 → 今天日记小节插行 */
export function openDiaryActivityCapture(_app: App): void {
  openActivityCapture();
}

// 打开今日日记 / 当天任务完成情况 / 编辑器右键入口：daily.ts 直通（main.ts 命令表用）
export { openTodayDiary, runTaskCheck, ensureDiaryEditorMenu };
// 三节镜像（ADR-0301）：手动同步 / 一次性整理命令 + 打开监听生命周期，main.ts 直通用
export {
  syncPlanMirrorToday,
  openPlanMirrorRebuildDialog,
  ensureDiaryPlanMirror,
  unloadDiaryPlanMirror,
} from './plan-mirror';

/** 启动后台预热墙数据（②）：仅 loadWallEntries 填数据缓存，不建 DOM/不实例化控制器——
 *  ADR-0003 兼容（UI 仍懒加载，不拖慢启动关键路径）。幂等；延迟一拍到浏览器空闲再读。
 *  isUnloaded 为真（插件在延迟窗口内被禁用）时不预热，防幽灵加载（C13 同 ensureSecondBrainOnReady）。
 *  失败静默：预热只是加速，真正打开时 loadAndRender 会自行重读并呈现错误态。 */
export function prewarmDiary(app: App, isUnloaded: () => boolean = () => false): void {
  if (prewarmed) return;
  // 未配置日记文件夹：没有可扫的目录，预热只会去扫老路径（返回空）——直接跳过，
  // 且不置 prewarmed，用户配好之后下一次调用仍能预热
  if (needsFolderSetup('diary')) return;
  prewarmed = true;
  const run = (): void => {
    if (isUnloaded()) return;
    void loadWallEntries(app).catch((e) => console.warn('[diary] 后台预热失败:', e));
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(run, 0));
  } else {
    setTimeout(run, 0);
  }
}

/** 卸载清理（main.ts onunload 调用；未初始化调用为幂等空清理）。
 *  D15：本域面板与浮层都是书自己 DOM 的一部分（controller.cleanup 一并摘），body 上不再常驻任何壳。 */
export function unloadDiary(): void {
  if (controller) controller.cleanup();
  controller = null;
  initialized = false;
  prewarmed = false;
  invalidateWallCache(); // ②：复位墙数据缓存 + 摘域事件失效订阅，重新启用插件时重新预热
}
