/**
 * 备忘录（memo）域类型
 * 数据格式与 memo.json 零迁移（spec「数据格式总表」14 字段），与旧 memo 域共用同一数据文件。
 */
export interface MemoPosition {
  line: number;
  ch: number;
}

export interface MemoItem {
  id: string;
  title: string;
  scene: string;
  priority: string; // important | minor
  /** 类别（must 必须 / want 想要；2026-11-05 自 bz fork 票 298/ADR-0128 移植三维分类） */
  category: string;
  /** 紧急度（urgent 紧急 / not 不紧急；与 due 正交的手动标记） */
  urgency: string;
  created: string;
  completed: string | null;
  due: string | null;
  notePath: string | null;
  notePosition: MemoPosition | null;
  scriptName: string | null;
  courseName: string | null;
  coursePath: string | null;
  linkedNote: string | null;
  url: string | null;
}
