// @vitest-environment node
/**
 * 三维分类纯函数测试（自 bz fork 票 298/ADR-0128 移植，2026-11-05）：
 * 组合键解析/标签/条目筛选命中。
 */
import { describe, expect, it } from 'vitest';
import { CATEGORY_LABELS, URGENCY_LABELS, CLASSIFY_COMBO_KEYS, comboOf, comboLabel, matchesCombo } from '../../src/memo/classify';

describe('三维分类', () => {
  it('标签表与 8 组合键', () => {
    expect(CATEGORY_LABELS).toEqual({ must: '必须', want: '想要' });
    expect(URGENCY_LABELS).toEqual({ urgent: '紧急', not: '不紧急' });
    expect(CLASSIFY_COMBO_KEYS).toHaveLength(8);
    expect(CLASSIFY_COMBO_KEYS[0]).toBe('must-important-urgent');
    expect(CLASSIFY_COMBO_KEYS[7]).toBe('want-minor-not');
  });

  it('comboOf：组合键 → 三元组；非组合键返回 null', () => {
    expect(comboOf('must-important-urgent')).toEqual({ category: 'must', priority: 'important', urgency: 'urgent' });
    expect(comboOf('want-minor-not')).toEqual({ category: 'want', priority: 'minor', urgency: 'not' });
    expect(comboOf('priority')).toBeNull(); // 纯排序键
    expect(comboOf('due')).toBeNull();
    expect(comboOf('bad-bad-bad')).toBeNull();
    expect(comboOf('must-important')).toBeNull(); // 两段
  });

  it('comboLabel：「必须/重要/紧急」式', () => {
    expect(comboLabel('must-important-urgent')).toBe('必须/重要/紧急');
    expect(comboLabel('want-minor-not')).toBe('想要/次要/不紧急');
  });

  it('matchesCombo：三维等值命中；非组合键恒 true', () => {
    const item = { category: 'must', priority: 'important', urgency: 'urgent' };
    expect(matchesCombo(item, 'must-important-urgent')).toBe(true);
    expect(matchesCombo(item, 'must-important-not')).toBe(false); // urgency 不匹配
    expect(matchesCombo(item, 'want-important-urgent')).toBe(false); // category 不匹配
    expect(matchesCombo(item, 'priority')).toBe(true); // 纯排序键不过滤
    expect(matchesCombo(item, 'all')).toBe(true);
  });
});
