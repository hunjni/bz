// @vitest-environment node
/**
 * 复习轮次文案/状态纯函数（ADR-0298）：六态徽章文案 + 四色状态 + 存量缺省。
 */
import { describe, it, expect } from 'vitest';
import { roundOf, isRoundPending, roundTagText, linkBadgeText, linkBadgeState } from '../../src/review/round';

const base = { round: 1, roundPending: false, phase: 'ladder' as const, stage: 1, completed: false, nextReviewDate: null as string | null };

describe('roundOf / isRoundPending', () => {
  it('存量缺省/脏值读作第 1 轮', () => {
    expect(roundOf({})).toBe(1);
    expect(roundOf({ round: 0 })).toBe(1);
    expect(roundOf({ round: -3 })).toBe(1);
    expect(roundOf({ round: NaN })).toBe(1);
    expect(roundOf({ round: 2.9 })).toBe(2);
  });

  it('roundPending 只有显式 true 才算', () => {
    expect(isRoundPending({})).toBe(false);
    expect(isRoundPending({ roundPending: false })).toBe(false);
    expect(isRoundPending({ roundPending: true })).toBe(true);
  });
});

describe('linkBadgeText（阶段/轮，六态）', () => {
  it('第 1 轮阶梯：阶段/1', () => {
    expect(linkBadgeText({ ...base, stage: 1, currentStage: 2 })).toBe('2/1');
    expect(linkBadgeText({ ...base, stage: 3, currentStage: 4 })).toBe('4/1');
  });

  it('第 2 轮起阶梯：阶段/轮', () => {
    expect(linkBadgeText({ ...base, round: 2, stage: 2 })).toBe('3/2');
  });

  it('第 1 轮 FSRS：阶梯已满 → 10/1', () => {
    expect(linkBadgeText({ ...base, phase: 'fsrs', stage: 9 })).toBe('10/1');
  });

  it('第 2 轮起 FSRS：10/轮', () => {
    expect(linkBadgeText({ ...base, phase: 'fsrs', stage: 9, round: 3 })).toBe('10/3');
  });

  it('重置后本轮未复习：星/N（优先于阶段）', () => {
    expect(linkBadgeText({ ...base, round: 2, roundPending: true, stage: 0 })).toBe('*/2');
    expect(linkBadgeText({ ...base, round: 2, roundPending: true, phase: 'fsrs' })).toBe('*/2');
  });

  it('已完成：优先显示完成，不带阶段', () => {
    expect(linkBadgeText({ ...base, completed: true, stage: 9, phase: 'fsrs' })).toBe('已完成');
  });
});

describe('linkBadgeState（四色沿用文件树）', () => {
  const now = new Date('2026-11-13T12:00:00Z');

  it('完成 > 逾期 > 相位/阶段', () => {
    expect(linkBadgeState({ ...base, completed: true, nextReviewDate: '2026-01-01T00:00:00Z' }, now)).toBe('is-done');
    expect(linkBadgeState({ ...base, nextReviewDate: '2026-11-12T00:00:00Z' }, now)).toBe('is-overdue');
    expect(linkBadgeState({ ...base, phase: 'fsrs', stage: 9, nextReviewDate: '2026-12-01T00:00:00Z' }, now)).toBe('is-late');
  });

  it('阶梯分档：1-2 初学 / 3-6 中阶 / 7+ 高阶', () => {
    expect(linkBadgeState({ ...base, stage: 1 }, now)).toBe('is-new');
    expect(linkBadgeState({ ...base, stage: 4 }, now)).toBe('is-mid');
    expect(linkBadgeState({ ...base, stage: 8 }, now)).toBe('is-late');
  });
});

describe('roundTagText（面板 tag）', () => {
  it('第 1 轮不挂；第 2 轮起「第N轮」；pending 时 `*/N`', () => {
    expect(roundTagText({ round: 1 })).toBeNull();
    expect(roundTagText({ round: 2 })).toBe('第2轮');
    expect(roundTagText({ round: 2, roundPending: true })).toBe('*/2');
  });
});
