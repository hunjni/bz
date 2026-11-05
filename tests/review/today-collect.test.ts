// @vitest-environment jsdom
/**
 * 今日已复习收集测试（自 bz fork 移植 2026-11-05，today.ts collectTodayReviewed 纯函数）：
 * 当天筛选、次数（reviewHistory 当天条数 + 缺失兜底 1）、最后评级、倒序、挂起标记。
 */
import { describe, expect, it } from 'vitest';
import { collectTodayReviewed } from '../../src/review/today';
import type { ReviewItem } from '../../src/review/data';

const NOW = new Date('2026-11-05T12:00:00');
const iso = (d: Date | string | number): string => new Date(d).toISOString();
const hoursAgo = (h: number): string => iso(NOW.getTime() - h * 3600_000);

function item(partial: Partial<ReviewItem> & { filePath: string }): ReviewItem {
  return {
    id: 'x',
    name: partial.filePath,
    reviewStart: hoursAgo(100),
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

describe('collectTodayReviewed', () => {
  it('只收今天复习过的；次数 = reviewHistory 当天条数；按 lastReviewed 倒序', () => {
    const items = [
      item({
        filePath: 'a.md',
        lastReviewed: hoursAgo(1),
        lastDifficulty: 'good',
        reviewHistory: [
          { timestamp: hoursAgo(1), stage: 2, rating: 'good' },
          { timestamp: hoursAgo(2), stage: 1, rating: 'hard' },
        ],
      }),
      item({ filePath: 'b.md', lastReviewed: hoursAgo(25) }), // 昨天：不收
    ];
    const out = collectTodayReviewed(items, NOW);
    expect(out).toHaveLength(1);
    expect(out[0].filePath).toBe('a.md');
    expect(out[0].countToday).toBe(2);
    expect(out[0].lastRating).toBe('good');
    expect(out[0].isMissing).toBe(false);
  });

  it('历史缺失按 1 兜底；挂起条目带 isMissing 标记且照收', () => {
    const a = item({ filePath: 'a.md', lastReviewed: hoursAgo(1), lastDifficulty: 'easy' });
    a.isMissing = true;
    const out = collectTodayReviewed([a], NOW);
    expect(out[0].countToday).toBe(1);
    expect(out[0].isMissing).toBe(true);
  });

  it('倒序：最近复习的在最前', () => {
    const out = collectTodayReviewed(
      [
        item({ filePath: 'early.md', lastReviewed: hoursAgo(5) }),
        item({ filePath: 'late.md', lastReviewed: hoursAgo(1) }),
      ],
      NOW
    );
    expect(out.map((e) => e.filePath)).toEqual(['late.md', 'early.md']);
  });
});
