/**
 * 批量移出复习计划弹窗（自 bz fork 移植 2026-11-05，票 320；BZG 皮 = core uiModal 壳 +
 * 本域 styles.css 的 bz-review-batch-pop 规则）：可勾选清单范式——复选框默认全不选 +
 * 表头全选联动（半选 indeterminate）+ 底部按钮实时计数、0 禁用、danger 档。
 * 执行 = removeItemsForUndo 单次读改写落盘 + 监听目录内未排除路径写排除名单（防自动加回，
 * 记录本次新增）+ 染色回退 + notifyUndo 批量撤销（原序插回 + 仅解除本次新增排除）。
 * 按效率整改 5（bz 口径）：逐条勾选本身即明确表态，不再二次确认；无搜索框。
 * 挂起条目（文件缺失）同单条口径参与勾选与全选（灰态标「挂起」）。
 * 阶段筛选（2026-11-15）：清单顶部十档 chips（第 1~10 阶段，口径单源 batch-stage.ts /
 * round.ts currentStageOf——FSRS 与阶梯末档同归第 10 阶段，不看轮次）多选过滤可见集：
 * 过滤只改行的可见性，勾选状态跨过滤保留，「移出 N 条」按全部已勾计数（含不可见的），
 * 「全选」只作用于当前可见集；0 条档灰态禁用，间隔提示走 FSRS_FIRST_TEXTS 悬浮。
 */
import type { App } from 'obsidian';
import { notice, notifyUndo, notifySaveError } from '../core/notice';
import { uiModal, uiDialogActions } from '../core/ui';
import { currentStageOf } from './round';
import { matchStageFilter, stageChipCounts, stageChipLabel, stageChipTitle } from './batch-stage';
import type { ReviewDataManager } from './data';

/** 批量移出执行：一次落盘 → 监听目录写排除名单 → 染色回退 → 撤销兜底（原序插回 + 仅解除本次新增排除） */
async function executeBatchRemove(
  app: App,
  dataManager: ReviewDataManager,
  paths: string[]
): Promise<void> {
  try {
    // 以实际移除者为准（弹窗打开期间计划可能被会话/自动加入改动；返回值为计划序快照，供撤销原序插回）
    const removed = await dataManager.removeItemsForUndo(paths);
    if (!removed.length) {
      notice('所选条目已不在复习计划中', 'info');
      return;
    }
    const { reviewWatcher, uiManager } = await import('./index');
    const watcher = reviewWatcher;
    // 仅监听目录内且尚未排除的路径落名单（防自动加回；记录本次新增，撤销只解除这些）
    const newlyExcluded = watcher
      ? removed.map((i) => i.filePath).filter((p) => watcher.isWatched(p) && !watcher.isExcluded(p))
      : [];
    if (watcher && newlyExcluded.length) await watcher.excludePaths(newlyExcluded);
    const { reviewApp } = await import('./app');
    await reviewApp.applyReviewStyles(app);
    await uiManager?.refreshPanel();
    // ticket 141 通病 1（bz 口径）：原条目（含阶段/排期/历史）按计划序原样插回，进度不丢
    notifyUndo(`已移出 ${removed.length} 条复习记录`, () => {
      void (async () => {
        try {
          await dataManager.restoreItems(removed);
          if (watcher) for (const p of newlyExcluded) await watcher.removeExcludedNote(p);
          await reviewApp.applyReviewStyles(app);
          await uiManager?.refreshPanel();
        } catch (e) {
          notifySaveError(e, '撤销移出复习条目');
        }
      })();
    });
  } catch (e) {
    notifySaveError(e, '批量移出复习条目');
  }
}

/**
 * 批量移出弹窗：罗列计划内全部条目（含挂起），单选/全选后一次移出。
 * 命令 bz-review-batch-remove / 首页菜单「批量移出复习计划」共用入口。
 */
export async function openReviewBatchRemove(app: App, dataManager: ReviewDataManager): Promise<void> {
  const items = await dataManager.loadItems();
  if (!items.length) {
    notice('复习计划暂无条目', 'info');
    return;
  }

  const body = document.createElement('div');
  body.className = 'bz-review-batch';

  const missing = items.filter((i) => i.isMissing).length;
  const sum = document.createElement('div');
  sum.className = 'bz-review-batch-sum';
  sum.textContent = `计划内共 ${items.length} 条${missing ? `（含挂起 ${missing} 条）` : ''}；移出后可在通知里一键撤销。`;
  body.appendChild(sum);

  // 阶段筛选 chips（十档快照计数；多选过滤可见集，0 条档灰态禁用）——文案/口径单源 batch-stage.ts
  const selected = new Set<number>();
  const rows: HTMLLabelElement[] = [];
  const stages = document.createElement('div');
  stages.className = 'bz-review-batch-stages';
  for (const { stage, count } of stageChipCounts(items)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'bz-review-batch-stage';
    chip.textContent = `${stageChipLabel(stage)} (${count})`;
    chip.title = stageChipTitle(stage);
    chip.disabled = count === 0;
    if (count === 0) chip.classList.add('is-empty');
    chip.setAttribute('aria-pressed', 'false');
    chip.addEventListener('click', () => {
      const on = !selected.has(stage);
      if (on) selected.add(stage);
      else selected.delete(stage);
      chip.classList.toggle('is-on', on);
      chip.setAttribute('aria-pressed', String(on));
      applyFilter();
    });
    stages.appendChild(chip);
  }
  body.appendChild(stages);

  const head = document.createElement('label');
  head.className = 'bz-review-batch-head';
  const all = document.createElement('input');
  all.type = 'checkbox';
  all.className = 'bz-review-batch-all';
  const allLabel = document.createElement('span');
  allLabel.textContent = '全选';
  head.appendChild(all);
  head.appendChild(allLabel);
  body.appendChild(head);

  const list = document.createElement('div');
  list.className = 'bz-review-batch-list';
  const boxes: HTMLInputElement[] = [];
  for (const item of items) {
    const row = document.createElement('label');
    row.className = 'bz-review-batch-row' + (item.isMissing ? ' is-missing' : '');
    row.dataset.stage = String(currentStageOf(item));
    rows.push(row);
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'bz-review-batch-check';
    box.value = item.filePath;
    boxes.push(box);
    const name = document.createElement('span');
    name.className = 'bz-review-batch-name';
    name.textContent = item.isMissing ? `${item.name}（挂起）` : item.name;
    name.title = item.filePath;
    row.appendChild(box);
    row.appendChild(name);
    list.appendChild(row);
  }
  body.appendChild(list);

  const { close } = uiModal({
    content: body,
    maxWidth: 480,
    head: true,
    title: '批量移出复习计划',
    className: 'bz-review-batch-pop',
  });

  const actions = uiDialogActions({
    okText: '移出 0 条',
    okTone: 'danger',
    onOk: () => {
      const chosen = boxes.filter((b) => b.checked).map((b) => b.value);
      if (!chosen.length) return;
      close();
      void executeBatchRemove(app, dataManager, chosen);
    },
    onCancel: () => close(),
  });
  actions.okBtn.id = 'bz-review-batch-ok';
  // 过滤只改可见集：勾选跨过滤保留，「移出 N 条」按全部已勾计数；「全选」只作用于可见集
  const applyFilter = (): void => {
    for (let i = 0; i < rows.length; i++) rows[i].hidden = !matchStageFilter(items[i], selected);
    syncOk();
  };
  const syncOk = (): void => {
    const n = boxes.filter((b) => b.checked).length;
    actions.okBtn.disabled = n === 0;
    const label = actions.okBtn.querySelector('span') || actions.okBtn;
    label.textContent = `移出 ${n} 条`;
    const vis = boxes.filter((_, i) => !rows[i].hidden);
    const checkedVis = vis.filter((b) => b.checked).length;
    all.checked = vis.length > 0 && checkedVis === vis.length;
    all.indeterminate = checkedVis > 0 && checkedVis < vis.length;
  };
  for (const b of boxes) b.addEventListener('change', syncOk);
  all.addEventListener('change', () => {
    for (let i = 0; i < boxes.length; i++) {
      if (!rows[i].hidden) boxes[i].checked = all.checked;
    }
    syncOk();
  });
  syncOk();
  body.appendChild(actions.row);
}
