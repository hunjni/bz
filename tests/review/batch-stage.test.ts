// @vitest-environment node
/**
 * 批量移出·阶段筛选纯函数（batch-stage.ts）：十档快照计数——FSRS 与阶梯末档（stage 9）
 * 同归第 10 档、不看轮次（第 2 轮第 n 阶段与第 1 轮同档）、挂起条目按记录阶段参与、空档占位；
 * chip 文案与悬浮间隔提示（FSRS_FIRST_TEXTS 单源）；可见集命中判据。
 */
import { describe, expect, it } from 'vitest';
import { matchStageFilter, stageChipCounts, stageChipLabel, stageChipTitle } from '../../src/review/batch-stage';
import type { ReviewItem } from '../../src/review/data';

function item(partial: Partial<ReviewItem> & { filePath: string }): ReviewItem {
  return {
    id: 'x',
    name: partial.filePath,
    reviewStart: '2026-11-01T00:00:00.000Z',
    stage: 0,
    phase: 'ladder',
    stability: 1,
    difficulty: 0.3,
    reviewHistory: [],
    totalReviews: 0,
    averageConfidence: 0,
    nextReviewDate: null,
    lastReviewed: null,
    lastDifficulty: null,
    completed: false,
    ...partial,
  } as ReviewItem;
}

describe('stageChipCounts（十档快照）', () => {
  it('阶梯档 stage+1 落位；FSRS（stage 9）与阶梯末档同归第 10 档；空档占位', () => {
    const chips = stageChipCounts([
      item({ filePath: 'a.md', stage: 0 }), // 第 1 阶段
      item({ filePath: 'b.md', stage: 2 }), // 第 3 阶段
      item({ filePath: 'c.md', stage: 3 }), // 第 4 阶段
      item({ filePath: 'd.md', stage: 9, phase: 'ladder' }), // 阶梯末档 → 第 10 档
      item({ filePath: 'e.md', stage: 9, phase: 'fsrs', stability: 2, difficulty: 5 }), // FSRS → 第 10 档
    ]);
    expect(chips).toHaveLength(10);
    expect(chips[0]).toEqual({ stage: 1, count: 1 });
    expect(chips[2]).toEqual({ stage: 3, count: 1 });
    expect(chips[3]).toEqual({ stage: 4, count: 1 });
    expect(chips[9]).toEqual({ stage: 10, count: 2 });
    expect(chips[1]).toEqual({ stage: 2, count: 0 }); // 空档也占位
  });
  it('不看轮次：第 2 轮第 n 阶段与第 1 轮同档；挂起条目按记录阶段参与', () => {
    const chips = stageChipCounts([
      item({ filePath: 'r1.md', stage: 3, round: 1 }),
      item({ filePath: 'r2.md', stage: 3, round: 2 }),
      item({ filePath: 'g.md', stage: 1, isMissing: true }),
    ]);
    expect(chips[3]).toEqual({ stage: 4, count: 2 });
    expect(chips[1]).toEqual({ stage: 2, count: 1 });
  });
});

describe('chip 文案', () => {
  it('「第 n 阶段」+ 悬浮固定间隔；第 10 档说明阶梯末档与 FSRS 动态间隔', () => {
    expect(stageChipLabel(4)).toBe('第 4 阶段');
    expect(stageChipTitle(1)).toBe('固定间隔 1m');
    expect(stageChipTitle(4)).toBe('固定间隔 1d');
    expect(stageChipTitle(9)).toBe('固定间隔 60d');
    expect(stageChipTitle(10)).toContain('120d');
    expect(stageChipTitle(10)).toContain('FSRS');
  });
});

describe('matchStageFilter（可见集判据）', () => {
  it('空集 = 全量；多选档命中；FSRS/阶梯末档同档命中', () => {
    const ladder4 = item({ filePath: 'a.md', stage: 3 });
    const fsrs = item({ filePath: 'b.md', stage: 9, phase: 'fsrs', stability: 2, difficulty: 5 });
    const s1 = item({ filePath: 'c.md', stage: 0 });
    expect(matchStageFilter(ladder4, new Set())).toBe(true);
    expect(matchStageFilter(ladder4, new Set([4]))).toBe(true);
    expect(matchStageFilter(ladder4, new Set([4, 10]))).toBe(true);
    expect(matchStageFilter(fsrs, new Set([10]))).toBe(true);
    expect(matchStageFilter(fsrs, new Set([4]))).toBe(false);
    expect(matchStageFilter(s1, new Set([4, 10]))).toBe(false);
  });
});
