/**
 * 复习轮次（ADR-0298）：第 1 轮 = 阶梯 0→9；走完阶梯进 FSRS 后，只有手动
 * 「重新开始一轮」才进第 2 轮（stage 归零、phase 回 ladder、roundPending=true，
 * 第一次评级前显示 `*`）。本模块只放文案/状态纯函数，落盘在 data.ts。
 *
 * 为什么单开一层：面板 tag、卡片右上角、双链徽章、历史弹窗四处都要同一套文案，
 * 各写一遍必然漂移（文案规则本身有状态组合：pending / fsrs / 阶梯 × 轮次）。
 */
import type { ReviewItem } from './data';

/** 轮次规整：缺省/脏值一律读作第 1 轮（存量数据零迁移） */
export function roundOf(item: { round?: number }): number {
  const n = Number(item.round);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/** 本轮已开、还没复习过（重置后的 `*` 态） */
export function isRoundPending(item: { roundPending?: boolean }): boolean {
  return item.roundPending === true;
}

/** 当前阶梯级号（面板/徽章统一口径：stage 0 → 第 1 阶段） */
export function currentStageOf(item: { currentStage?: number; stage?: number }): number {
  return item.currentStage ?? (item.stage ?? 0) + 1;
}

/** 面板轮次 tag 文案：第 1 轮不挂（省噪音），重置后 `* / N`，第 2 轮起「第N轮」 */
export function roundTagText(item: { round?: number; roundPending?: boolean }): string | null {
  if (isRoundPending(item)) return `*/${roundOf(item)}`;
  const r = roundOf(item);
  return r > 1 ? `第${r}轮` : null;
}

/** 双链徽章文案（贴用户口径：阶段/轮）：4/1 = 第 1 轮第 4 阶段；星/2 = 第 2 轮已开未复习；
 *  FSRS 深度复习阶段固定 10 级，显示 10/1；完成显示「已完成」。 */
export function linkBadgeText(
  item: Pick<ReviewItem, 'round' | 'roundPending' | 'phase' | 'stage' | 'completed'> & { currentStage?: number }
): string {
  const r = roundOf(item);
  if (isRoundPending(item)) return `*/${r}`;
  if (item.completed) return '已完成';
  // FSRS 时 currentStage 恒 10（阶梯已爬满），读作「第 10 阶段 / 第 N 轮」
  return `${currentStageOf(item)}/${r}`;
}

/** 双链徽章状态类：沿用文件树四色（蓝=初学 黄=中阶 绿=高阶/深度 红=逾期，完成=绿） */
export function linkBadgeState(
  item: Pick<ReviewItem, 'phase' | 'stage' | 'completed' | 'nextReviewDate'> & { currentStage?: number },
  now: Date = new Date()
): 'is-done' | 'is-overdue' | 'is-late' | 'is-mid' | 'is-new' {
  if (item.completed) return 'is-done';
  const next = item.nextReviewDate ? new Date(item.nextReviewDate) : null;
  if (next && !isNaN(next.getTime()) && now > next) return 'is-overdue';
  if (item.phase === 'fsrs') return 'is-late';
  const stage = currentStageOf(item);
  if (stage <= 2) return 'is-new';
  if (stage <= 6) return 'is-mid';
  return 'is-late';
}
