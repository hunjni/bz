/**
 * 复习条目移出用例（自 bz fork 移植 2026-11-05，票 320/321 共用编排）：
 * 命令「移出复习计划」与面板抽屉「移出复习计划」同走此路径，保证单一语义。
 * removeItem → 监听目录内未排除路径写排除名单（与批量移出/删除联动同口径；记录本次新增，
 * 撤销只解除这些）→ 文件树染色回退 → notifyUndo 撤销（restoreItem 原样插回 + 解除本次新增排除）。
 * 效率整改 5（bz 口径）：接撤销兜底的删除不再二次确认。
 * BZG 适配：watcher/uiManager 用 index 单例（bz 原版每次 new，行为等价、省实例）。
 */
import type { App } from 'obsidian';
import { notifyUndo, notifySaveError } from '../core/notice';
import type { ReviewDataManager, ReviewItem } from './data';

export async function removeItemWithUndo(
  app: App,
  dataManager: ReviewDataManager,
  item: ReviewItem,
  onDone?: () => void
): Promise<void> {
  try {
    await dataManager.removeItem(item.filePath);
    const { reviewWatcher, uiManager } = await import('./index');
    const watcher = reviewWatcher;
    const newlyExcluded =
      watcher && watcher.isWatched(item.filePath) && !watcher.isExcluded(item.filePath)
        ? [item.filePath]
        : [];
    if (watcher && newlyExcluded.length) await watcher.excludePaths(newlyExcluded);
    const { reviewApp } = await import('./app');
    await reviewApp.applyReviewStyles(app);
    onDone?.();
    // ticket 141 通病 1（bz 口径）：原条目（含阶段/排期/历史）原样插回，进度不丢
    notifyUndo(`已移出「${item.name}」`, () => {
      void (async () => {
        try {
          await dataManager.restoreItem(item);
          if (watcher) for (const p of newlyExcluded) await watcher.removeExcludedNote(p);
          await reviewApp.applyReviewStyles(app);
          await uiManager?.refreshPanel();
          onDone?.();
        } catch (e) {
          notifySaveError(e, '移出复习条目');
        }
      })();
    });
  } catch (e) {
    notifySaveError(e, '移出复习条目');
  }
}
