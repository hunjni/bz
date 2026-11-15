/**
 * 批量移出·阶段筛选纯函数（2026-11-15）：弹窗顶部十档 chips 的口径单源，batch-ui 只做 DOM 接线。
 * - 档位 = currentStageOf（round.ts 单源：stage+1）——FSRS 条目 stage 恒 9，与阶梯末档（120d）
 *   同归第 10 阶段，与面板「阶段 n/10」、双链徽章 n/轮 同口径；不看轮次，第 2 轮第 n 阶段与第 1 轮同档。
 * - 过滤只改可见集：selected 空 = 全量；「移出 N 条」按全部已勾（含过滤后不可见的）计数、
 *   「全选」只作用于可见集——这两条口径由 batch-ui 落 DOM，本模块只给判据。
 */
import { FSRS_FIRST_TEXTS, TOTAL_STAGES } from './fsrs';
import { currentStageOf } from './round';
import type { ReviewItem } from './data';

/** 十档 chips 快照（打开弹窗时算一次；count=0 的档由 UI 灰态禁用） */
export function stageChipCounts(items: ReadonlyArray<ReviewItem>): { stage: number; count: number }[] {
  const counts = new Array<number>(TOTAL_STAGES).fill(0);
  for (const item of items) {
    const s = currentStageOf(item);
    if (s >= 1 && s <= TOTAL_STAGES) counts[s - 1]++;
  }
  return counts.map((count, i) => ({ stage: i + 1, count }));
}

/** chip 文案：第 n 阶段 */
export function stageChipLabel(stage: number): string {
  return `第 ${stage} 阶段`;
}

/** chip 悬浮提示：阶梯档给固定间隔表（FSRS_FIRST_TEXTS），第 10 档说明阶梯末档 + FSRS 动态间隔 */
export function stageChipTitle(stage: number): string {
  return stage < TOTAL_STAGES
    ? `固定间隔 ${FSRS_FIRST_TEXTS[stage - 1]}`
    : '阶梯末档 120d；进入 FSRS 后间隔由算法动态计算';
}

/** 可见集判据：selected 空 = 不筛（全量可见） */
export function matchStageFilter(item: ReviewItem, selected: ReadonlySet<number>): boolean {
  return selected.size === 0 || selected.has(currentStageOf(item));
}
