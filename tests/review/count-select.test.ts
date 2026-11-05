// @vitest-environment node
/**
 * 按数量复习选篇算法测试（自 bz fork 移植 2026-11-05，count.ts 纯函数）：
 * 优先池次序（待重做 FIFO→逾期→今天到期）、跨池去重、剩余名额 历史:新 配比、
 * 阶段分桶轮转、当天已复习/已完成排除、候选计数。
 */
import { describe, expect, it } from 'vitest';
import {
  eligibleCount,
  isReviewedToday,
  selectCountReview,
  stageBucket,
  endOfLocalDay,
  isUnderFolder,
  type CountPickKind,
} from '../../src/review/count';
import type { ReviewItem } from '../../src/review/data';

const NOW = new Date('2026-11-05T12:00:00');
const iso = (d: Date | string | number): string => new Date(d).toISOString();
const hoursAgo = (h: number): string => iso(NOW.getTime() - h * 3600_000);
const hoursLater = (h: number): string => iso(NOW.getTime() + h * 3600_000);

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

describe('基础口径', () => {
  it('stageBucket：刚学/短期/中期/长期分界', () => {
    expect(stageBucket(0)).toBe('刚学');
    expect(stageBucket(2)).toBe('刚学');
    expect(stageBucket(3)).toBe('短期');
    expect(stageBucket(6)).toBe('短期');
    expect(stageBucket(7)).toBe('中期');
    expect(stageBucket(9)).toBe('中期');
    expect(stageBucket(10)).toBe('长期');
  });
  it('isReviewedToday：本地自然日', () => {
    expect(isReviewedToday(item({ filePath: 'a', lastReviewed: hoursAgo(1) }), NOW)).toBe(true);
    expect(isReviewedToday(item({ filePath: 'a', lastReviewed: hoursAgo(25) }), NOW)).toBe(false);
    expect(isReviewedToday(item({ filePath: 'a' }), NOW)).toBe(false);
  });
  it('isUnderFolder / endOfLocalDay', () => {
    expect(isUnderFolder('卡片盒/笔记盒', '卡片盒/笔记盒/子/a.md')).toBe(true);
    expect(isUnderFolder('卡片盒/笔记盒', '卡片盒/其他/a.md')).toBe(false);
    const eod = endOfLocalDay(NOW);
    expect(eod.getHours()).toBe(23);
    expect(eod.getMinutes()).toBe(59);
  });
});

describe('eligibleCount（候选上限）', () => {
  it('排除当天已复习与已完成；新文件恒入选', () => {
    const items = [
      item({ filePath: 'f/today.md', lastReviewed: hoursAgo(1) }),
      item({ filePath: 'f/done.md', completed: true }),
      item({ filePath: 'f/ok.md', nextReviewDate: hoursLater(48) }),
    ];
    const files = ['f/today.md', 'f/done.md', 'f/ok.md', 'f/new1.md', 'f/new2.md'];
    expect(eligibleCount(files, items, NOW)).toBe(3); // ok + 两个新文件
  });
});

describe('selectCountReview（选篇算法）', () => {
  const kinds = (picks: { kind: CountPickKind }[]): CountPickKind[] => picks.map((p) => p.kind);

  it('优先池次序：待重做 → 逾期 → 今天到期（跨池去重；待重做为昨日遗留——当天已复习的本身就被排除）', () => {
    const items = [
      item({ filePath: 'f/overdue.md', nextReviewDate: hoursAgo(3) }),
      item({ filePath: 'f/redo.md', nextReviewDate: hoursAgo(26), pendingRedo: true, lastReviewed: hoursAgo(25) }),
      item({ filePath: 'f/duetoday.md', nextReviewDate: hoursLater(3) }),
    ];
    const files = ['f/overdue.md', 'f/redo.md', 'f/duetoday.md'];
    const picks = selectCountReview(files, items, 3, NOW);
    expect(kinds(picks)).toEqual(['redo', 'overdue', 'due-today']);
  });

  it('同一篇同时逾期+待重做 → 只以 redo 计一次', () => {
    const items = [item({ filePath: 'f/both.md', nextReviewDate: hoursAgo(30), pendingRedo: true, lastReviewed: hoursAgo(25) })];
    const picks = selectCountReview(['f/both.md'], items, 5, NOW);
    expect(picks).toHaveLength(1);
    expect(picks[0].kind).toBe('redo');
  });

  it('剩余名额按 历史:新 配比拆分（70:30 → 3 篇剩 2 历史 1 新）', () => {
    const items = [
      item({ filePath: 'f/h1.md', stage: 1, nextReviewDate: hoursLater(48) }),
      item({ filePath: 'f/h2.md', stage: 5, nextReviewDate: hoursLater(48) }),
      item({ filePath: 'f/h3.md', stage: 8, nextReviewDate: hoursLater(48) }),
    ];
    const files = ['f/h1.md', 'f/h2.md', 'f/h3.md', 'f/n1.md', 'f/n2.md', 'f/n3.md', 'f/n4.md'];
    const picks = selectCountReview(files, items, 5, NOW, 70); // 无优先池 → 5 个剩余名额：3 历史 2 新
    expect(picks.filter((p) => p.kind === 'stage')).toHaveLength(3);
    expect(picks.filter((p) => p.kind === 'new')).toHaveLength(2);
  });

  it('一侧不足另一侧补齐：无新文件时全部给历史', () => {
    const items = [
      item({ filePath: 'f/h1.md', nextReviewDate: hoursLater(48) }),
      item({ filePath: 'f/h2.md', nextReviewDate: hoursLater(48) }),
    ];
    const picks = selectCountReview(['f/h1.md', 'f/h2.md'], items, 2, NOW);
    expect(kinds(picks)).toEqual(['stage', 'stage']);
  });

  it('历史侧阶段分桶轮转：刚学/短期交替而非按桶清空', () => {
    const items = [
      item({ filePath: 'f/a1.md', stage: 0, nextReviewDate: hoursLater(24) }),
      item({ filePath: 'f/a2.md', stage: 1, nextReviewDate: hoursLater(25) }),
      item({ filePath: 'f/b1.md', stage: 4, nextReviewDate: hoursLater(26) }),
      item({ filePath: 'f/b2.md', stage: 5, nextReviewDate: hoursLater(27) }),
    ];
    const files = ['f/a1.md', 'f/a2.md', 'f/b1.md', 'f/b2.md'];
    const picks = selectCountReview(files, items, 4, NOW);
    expect(picks.map((p) => p.bucket)).toEqual(['刚学', '短期', '刚学', '短期']);
  });

  it('当天已复习的入计划条目不入选（新文件不受影响）', () => {
    const items = [item({ filePath: 'f/done.md', lastReviewed: hoursAgo(1) })];
    const picks = selectCountReview(['f/done.md', 'f/new.md'], items, 2, NOW);
    expect(kinds(picks)).toEqual(['new']);
  });

  it('count ≤ 0 → 空数组；挂起条目不参与（其路径本就不在实际候选文件清单里）', () => {
    expect(selectCountReview(['f/a.md'], [], 0, NOW)).toEqual([]);
    const missing = item({ filePath: 'f/m.md', nextReviewDate: hoursAgo(30) });
    missing.isMissing = true;
    // 真实口径：候选 files 来自 vault 扫描，挂起路径不在其中；计划里的挂起条目也不进任何池
    const picks = selectCountReview(['f/real.md'], [missing], 3, NOW);
    expect(picks.map((p) => p.kind)).toEqual(['new']);
  });
});
