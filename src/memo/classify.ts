/**
 * 三维分类纯函数层（自 bz fork 票 298/ADR-0128 移植，2026-11-05）：
 * 类别（must 必须 / want 想要）× 优先级（important 重要 / minor 次要）× 紧急度
 * （urgent 紧急 / not 不紧急）。编辑器 uiChoice 与面板分类下拉共用同表，防两处文案漂移。
 * 零 DOM/vault 依赖（node 可测）。
 */
import type { MemoItem } from './types';

/** 类别/紧急度标签表 */
export const CATEGORY_LABELS: Record<string, string> = { must: '必须', want: '想要' };
export const URGENCY_LABELS: Record<string, string> = { urgent: '紧急', not: '不紧急' };

/** 分类下拉的组合键（8 组合，类别→优先级→紧急度字典序；末尾再拼按到期/按创建两个纯排序项） */
export const CLASSIFY_COMBO_KEYS: string[] = ['must', 'want'].flatMap((c) =>
  ['important', 'minor'].flatMap((p) => ['urgent', 'not'].map((u) => `${c}-${p}-${u}`))
);

/** 组合键 → 三元组；非组合键（all/due/created）或含未知取值返回 null */
export function comboOf(mode: string): { category: string; priority: string; urgency: string } | null {
  const parts = mode.split('-');
  if (parts.length !== 3) return null;
  const [category, priority, urgency] = parts;
  if (!CATEGORY_LABELS[category] || !URGENCY_LABELS[urgency]) return null;
  if (priority !== 'important' && priority !== 'minor') return null;
  return { category, priority, urgency };
}

/** 组合键 → 下拉标签（「必须/重要/紧急」式） */
export function comboLabel(key: string): string {
  const c = comboOf(key)!;
  return `${CATEGORY_LABELS[c.category]}/${c.priority === 'important' ? '重要' : '次要'}/${URGENCY_LABELS[c.urgency]}`;
}

/** 条目是否命中三维组合筛选（mode 非组合键 → 恒 true 不过滤） */
export function matchesCombo(it: Pick<MemoItem, 'category' | 'priority' | 'urgency'>, mode: string): boolean {
  const combo = comboOf(mode);
  if (!combo) return true;
  return it.category === combo.category && it.priority === combo.priority && it.urgency === combo.urgency;
}
