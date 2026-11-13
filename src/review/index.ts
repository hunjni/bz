/**
 * 复习计划入口（ticket 16 修正版：对齐源码 entry，含 4 快捷命令与完整事件监听）
 * 命令（review-*）由 main.ts 裸注册（含 review-mark-again/hard/good/easy）。
 */
import { stripMdExt } from '../core/utils';
import type { App } from 'obsidian';
import { notice, notifyActionError } from '../core/notice';
import { onDomainEvent, emitDomainEvent } from '../core/domain-bus';
import { ReviewDataManager } from './data';
import { ReviewWatcher } from './watch';
import { UIManager } from './ui';
import { reviewApp } from './app';
import { collectOutgoingLinks } from './links';
import { openQuizPanel, unloadQuizPanel } from './quiz-panel';
import { resetQuiz } from './quiz-core';
import { closeStatsModal } from './stats-ui';
import { unloadReviewAnalysis } from './analysis/index';
import { cancelActiveFlowDialog } from '../core/flow-dialog';
import { scheduleReviewBadgeRefresh } from './link-badge';
import type { Rating } from './fsrs';

let initialized = false;
export let dataManager: ReviewDataManager | null = null;
export let uiManager: UIManager | null = null;
export let reviewWatcher: ReviewWatcher | null = null;
let checkInterval: ReturnType<typeof setInterval> | null = null;
/** P3：2s 首查句柄（卸载时取消，防卸载后仍触发逾期检查） */
let firstCheckTimer: ReturnType<typeof setTimeout> | null = null;
/** P2：ensureReview 注册的全部退订函数（unload 统一调用，防卸载后监听残留双触发） */
let unsubscribers: (() => void)[] = [];

/** 原生事件注册即记账（把 offref 语义包装成退订函数：真实 Obsidian 与测试 mock 均按 ref 注销） */
function listen(source: any, event: string, cb: (...args: any[]) => void): void {
  const ref = source.on(event, cb);
  if (!ref) return;
  unsubscribers.push(() => source.offref?.(ref));
}

/** 总线订阅即记账（onDomainEvent 返回幂等退订函数，直接入账） */
function listenBus<E>(channel: string, cb: (evt: E) => void): void {
  unsubscribers.push(onDomainEvent(channel, cb));
}

/** 总线载荷 → watcher 方法签名所需的伪 TFile（仅路径派生字段，满足签名即可） */
function pseudoMdFile(path: string): any {
  const base = path.split('/').pop() || '';
  return { path, basename: stripMdExt(base), extension: 'md' };
}

/** 幂等初始化（对齐源码 entry：UI 构建 + 事件监听 + 2s 后首查 + 60s 周期） */
export function ensureReview(app: App): void {
  if (initialized) return;
  initialized = true;
  dataManager = new ReviewDataManager(app);
  // A11：注入共享单例（消除 reviewApp 自持/入口面板双实例并存；reviewApp.ensure 保留缺省兜底防独立调用时序）
  reviewApp.dataManager = dataManager;
  uiManager = new UIManager(app, dataManager);
  // item 12：R 展示与调度排期同口径——UI 层权重源接拟合权重 currentW()（拟合重算后自动生效）
  uiManager.wSource = () => reviewApp.currentW();
  reviewWatcher = new ReviewWatcher(app, dataManager);
  // ADR-0077：启动加载拟合参数（个人化记忆曲线优先，回退默认）
  void reviewApp.loadFitParams(app).catch(() => {});

  // P3：首查句柄入账，卸载时取消（2s 内禁用插件不再触发逾期检查/周期注册）
  firstCheckTimer = setTimeout(() => {
    firstCheckTimer = null;
    reviewApp.checkOverdueAndNotify();
    checkInterval = setInterval(() => reviewApp.checkOverdueAndNotify(), 60000);
    // ADR-0115 挪动兜底（自 bz 移植 2026-11-05）：启动收敛——上次会话被挪动（rename 丢失）的挂起条目按同名唯一接回
    void reviewWatcher?.relinkMissingByBasename();
  }, 2000);

  // 事件监听（metadataCache resolved / vault modify / workspace quit 保持原生订阅；
  // created/deleted/renamed 已迁域事件总线，见下方总线接线）
  listen(app.metadataCache as any, 'resolved', async () => {
    await reviewApp.applyReviewStyles(app);
  });
  listen(app.vault as any, 'modify', async (file: any) => {
    // F9：vault modify 高频路径改走单文件刷新（复用 60s 轮询快照/按需单读，不再每次保存任意 md 全量读）
    if (file.extension === 'md') await reviewApp.applyReviewStylesForFile(app, file);
  });
  // ticket 098：监听文件夹自动加入（created）+ 删除/改名/移动确认（deleted/renamed）——
  // 订域事件总线通用兜底通道（obsidian-adapter 恒发、仅 md，载荷见 src/core/obsidian-adapter.ts），
  // 目录过滤逻辑留在 ReviewWatcher 内部
  listenBus<{ path: string }>('vault:md-created', (evt) => {
    void reviewWatcher?.onVaultCreate(pseudoMdFile(evt.path));
  });
  listenBus<{ path: string }>('vault:md-deleted', (evt) => {
    reviewWatcher?.onVaultDelete(pseudoMdFile(evt.path));
  });
  listenBus<{ oldPath: string; newPath: string }>('vault:md-renamed', (evt) => {
    const file = pseudoMdFile(evt.newPath);
    file.oldPath = evt.oldPath;
    reviewWatcher?.onVaultRename(file, evt.oldPath);
  });
  listen(app.workspace as any, 'quit', () => {
    if (checkInterval) {
      clearInterval(checkInterval);
      checkInterval = null;
    }
  });
}

/** 打开复习面板（review-open-panel） */
export function openReviewPanel(app: App): void {
  ensureReview(app);
  uiManager?.showMain();
}

/** 复习计划分析报告（review-report）：独立命令，直接打开统计弹窗（ticket 174） */
export async function openReviewReport(app: App): Promise<void> {
  ensureReview(app);
  const { showStatsModal } = await import('./stats-ui');
  await showStatsModal(app, dataManager!);
}

/** 记忆分析特刊（bz-review-analysis）：全屏逐幕分析层（analysis/）——
 *  空库/无动画宿主/装配失败在层内回落经典统计弹层（press 降级口径） */
export async function openReviewAnalysis(app: App): Promise<void> {
  ensureReview(app);
  const mod = await import('./analysis/index');
  await mod.openReviewAnalysis(app);
}

/** 做题练习独立面板（bz-review-quiz-open，issue 362）：quiz-core 引擎 + 做题会话契约的
 *  直接消费壳——不进复习流程、不写排期（域内 feature 文件静态引入，unloadReview 统一收口）。 */
export function openQuizPractice(app: App): void {
  void openQuizPanel(app);
}

/** 加入复习计划（review-add-current）：默认取当前打开笔记；编辑器右键路径传入右键所在文件 */
export async function reviewAddCurrent(app: App, file?: { path: string; basename: string; extension: string } | null): Promise<void> {
  ensureReview(app);
  const target = file ?? app.workspace.getActiveFile();
  if (!target) {
    notice('请先打开一个笔记');
    return;
  }
  try {
    await reviewApp.addCurrentToReview(target as any);
    await uiManager!.refreshPanel();
    await reviewApp.applyReviewStyles(app);
  } catch (e: any) {
    // C9：动作失败提示走 notifyActionError 单源（白拿 onRetry 挂「重试」出口，效率整改 8）
    notifyActionError(e, '加入复习计划', { onRetry: () => void reviewAddCurrent(app, file) });
  }
}

/** 移出复习计划（review-remove-current）：A12/E1/C1——免前置确认直达 notifyUndo（效率整改 5）。
 *  2026-11-05 对齐 bz 票 321：统一走 remove.ts 的 removeItemWithUndo（排除名单联动 + 原样插回撤销）；
 *  不在计划中仅提示不动数据。命令/编辑器右键共用（file 传入右键所在文件）。 */
export async function reviewRemoveCurrent(app: App, file?: { path: string } | null): Promise<void> {
  ensureReview(app);
  const target = file ?? app.workspace.getActiveFile();
  if (!target) {
    notice('请先打开一个笔记');
    return;
  }
  const items = await dataManager!.loadItems();
  const item = items.find((i) => i.filePath === target.path);
  if (!item) {
    notice('该笔记不在复习计划中');
    return;
  }
  const { removeItemWithUndo } = await import('./remove');
  await removeItemWithUndo(app, dataManager!, item, () => {
    void uiManager?.refreshPanel();
  });
  // 行为流（issue 261）：移出复习计划入小橘行为流（review:removed）
  emitDomainEvent('review', { kind: 'removed', title: item.name });
}

/** 批量加入复习计划（bz-review-add-with-links，自 bz 移植 2026-11-05，ticket 170）：
 *  当前文档及其一级出链（正文 + frontmatter 链接）逐篇查重加入；已在计划中的跳过不动排期；
 *  当前文档已在计划中不中止（计入跳过）、出链照常处理；非 .md 整单拒绝；结束给一条汇总通知。 */
export async function reviewAddCurrentWithLinks(app: App, file?: { path: string; basename: string; extension: string } | null): Promise<void> {
  ensureReview(app);
  const target = file ?? app.workspace.getActiveFile();
  if (!target) {
    notice('请先打开一个笔记');
    return;
  }
  if (target.extension !== 'md') {
    notice('仅支持 Markdown 笔记加入复习计划', 'error');
    return;
  }
  const cache = (app.metadataCache as any)?.getFileCache?.(target) ?? null;
  const outgoing = collectOutgoingLinks(cache, target.path, (lp: string, from: string) =>
    (app.metadataCache as any).getFirstLinkpathDest(lp, from)
  );
  // 目标集合整体按路径去重（出链指回当前文档/互相重复时不重复计数）
  const seen = new Set<string>();
  const targets = [target, ...outgoing].filter((t) => !seen.has(t.path) && seen.add(t.path));
  const items = await dataManager!.loadItems();
  const existing = new Set(items.map((i) => i.filePath));
  const fresh = targets.filter((t) => !existing.has(t.path));
  const skipped = targets.length - fresh.length;
  let added = 0;
  if (fresh.length) {
    const r = await dataManager!.addItems(fresh.map((t) => ({ filePath: t.path, fileName: t.basename })));
    added = r.added;
    if (added > 0) scheduleReviewBadgeRefresh(); // ADR-0298：批量加入后双链徽章跟上
  }
  notice(
    added > 0 ? `已加入 ${added} 篇${skipped > 0 ? `，${skipped} 篇已在计划中跳过` : ''}` : `共 ${targets.length} 篇，均已在复习计划中`,
    added > 0 ? 'success' : 'info'
  );
  await uiManager!.refreshPanel();
  await reviewApp.applyReviewStyles(app);
}

/** 今日复习·按数量（bz-review-count，自 bz 移植 2026-11-05）：篇数弹窗 → 自动安排 → 逐篇做题 */
export function reviewCountStart(app: App): void {
  ensureReview(app);
  if (!dataManager) return;
  void import('./count-flow').then((m) => m.openCountReviewModal(app, dataManager!));
}

/** 今日已复习（bz-review-today，自 bz 移植 2026-11-05，ticket 276）：只读清单，点击强制阅读模式开原文 */
export async function openTodayReviewed(app: App): Promise<void> {
  ensureReview(app);
  const { showTodayReviewed } = await import('./today');
  await showTodayReviewed(app, dataManager!);
}

/** 批量移出复习计划（bz-review-batch-remove，自 bz 移植 2026-11-05，票 320）：勾选清单弹窗 */
export async function openReviewBatchRemove(app: App): Promise<void> {
  ensureReview(app);
  const mod = await import('./batch-ui');
  await mod.openReviewBatchRemove(app, dataManager!);
}

/** 编辑器右键菜单入口（自 bz 移植 2026-11-05，票 321 同款挂点；main.ts onload 调用，
 *  registerEvent 保证卸载自动清理）：右键所在文件直达 加入/移出/批量加入。 */
export function ensureReviewEditorMenu(plugin: any): void {
  try {
    plugin.registerEvent(
      (plugin.app as any).workspace.on('editor-menu', (menu: any, _editor: any, info: any) => {
        const file = info?.file;
        if (!file || file.extension !== 'md') return;
        const app = plugin.app as App;
        menu.addItem((item: any) =>
          item.setTitle('加入复习计划').setIcon('book-plus').onClick(() => void reviewAddCurrent(app, file))
        );
        menu.addItem((item: any) =>
          item.setTitle('移出复习计划').setIcon('book-minus').onClick(() => void reviewRemoveCurrent(app, file))
        );
        menu.addItem((item: any) =>
          item.setTitle('批量加入复习计划（含一级出链）').setIcon('link').onClick(() => void reviewAddCurrentWithLinks(app, file))
        );
        // 2026-11-05：手动排除入口（文件）——右键所在文件不再被监听文件夹自动收编
        menu.addItem((item: any) =>
          item
            .setTitle('加入复习排除名单')
            .setIcon('shield-off')
            .onClick(() => void reviewExcludeFile(app, file.path, file.basename))
        );
      })
    );
  } catch {
    /* 注册失败静默（不影响命令入口） */
  }
}

/** 手动把文件加入复习排除名单（编辑器右键入口）：已在名单（含位于排除文件夹下）仅提示。 */
export async function reviewExcludeFile(app: App, path: string, name?: string): Promise<void> {
  ensureReview(app);
  const watcher = reviewWatcher;
  if (!watcher) return;
  if (watcher.isExcluded(path)) {
    notice('该文件已在排除名单中');
    return;
  }
  await watcher.excludePaths([path]);
  notice(`已加入排除名单：${name || path}`, 'success');
}

/** 跳转逾期复习（bz-review-overdue；R12 动宾式更名前为「复习（跳转逾期）」） */
export async function reviewJumpOverdue(app: App): Promise<void> {
  ensureReview(app);
  await reviewApp.autoJumpOverdue();
}

/** 开始复习（进入复习流程）：跳过逾期 → 出题/复习循环（review-start） */
export async function reviewStart(app: App): Promise<void> {
  ensureReview(app);
  await reviewApp.autoJumpOverdue();
}

/** 选择复习难度（bz-review-rate；R12 动宾式更名前为「复习（选择难度）」） */
export async function reviewMarkDialog(app: App): Promise<void> {
  ensureReview(app);
  const file = app.workspace.getActiveFile();
  if (!file) {
    notice('请先打开一个笔记');
    return;
  }
  const items = await dataManager!.loadItems();
  const item = items.find((i) => i.filePath === file.path);
  if (!item) {
    notice('该笔记不在复习计划中');
    return;
  }
  if (item.completed) {
    notice('该笔记已完成全部复习');
    return;
  }
  uiManager?.showDifficultyDialog(item, async (diff) => {
    await reviewApp.markReview(file.path, diff as Rating);
    await reviewApp.applyReviewStyles(app);
  });
}

/** 快捷标记（review-mark-again/hard/good/easy） */
export async function reviewMarkRating(app: App, rating: Rating): Promise<void> {
  ensureReview(app);
  const file = app.workspace.getActiveFile();
  if (!file) {
    notice('请先打开一个笔记');
    return;
  }
  const items = await dataManager!.loadItems();
  const item = items.find((i) => i.filePath === file.path);
  if (!item) {
    notice('该笔记不在复习计划中');
    return;
  }
  if (item.completed) {
    notice('该笔记已完成全部复习');
    return;
  }
  await reviewApp.markReview(file.path, rating);
  await reviewApp.applyReviewStyles(app);
}

/** 卸载清理 */
export function unloadReview(): void {
  initialized = false;
  if (firstCheckTimer) {
    clearTimeout(firstCheckTimer);
    firstCheckTimer = null;
  }
  if (checkInterval) {
    clearInterval(checkInterval);
    checkInterval = null;
  }
  // P3：终止 reviewLoop 1s 轮询 + 释放单例 dataManager（插件禁用后不得继续读盘/持旧 app 引用）
  reviewApp.stopReviewLoops();
  reviewApp.dataManager = null;
  // A3/U3：浮层与会话态清场——统计/历史弹窗（closeStatsModal 内部连带 closeTimeline）、
  // 在途 flow-dialog（难度弹窗已迁 flow-dialog 形态，main onunload 亦调，幂等）、
  // 文件树染色回退、进度通知收起、diff 记忆清空（禁用→再启用后存量逾期重新提醒）
  closeStatsModal();
  cancelActiveFlowDialog();
  reviewApp.revertReviewStyles();
  if (reviewApp._reviewNotice?.el?.isConnected) reviewApp._reviewNotice.hide();
  reviewApp._reviewNotice = null;
  reviewApp._notifiedOverdue.clear();
  // 做题练习独立面板（issue 362）：会话在途契约强制收口 + 面板 DOM/ESC 层摘除
  unloadQuizPanel();
  // 记忆分析特刊层（analysis/）：引擎/监听/ESC 句柄随域卸载收口（幂等）
  unloadReviewAnalysis();
  // F6：quiz-core 单例 initialized/ai 复位——禁用→再启用后 ensureQuiz 重建 AI/设置引用（否则旧配置常驻）
  resetQuiz();
  // P2：全部退订函数统一调用（原生 offref + 总线退订），防卸载后旧监听残留（再 ensure 后事件双触发）
  for (const off of unsubscribers) {
    try {
      off();
    } catch (e) {
      /* 单个注销失败不阻断其余清理 */
    }
  }
  unsubscribers = [];
  uiManager?.destroy();
  uiManager = null;
  dataManager = null;
  reviewWatcher?.destroy();
  reviewWatcher = null;
}
