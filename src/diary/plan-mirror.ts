/**
 * 日记三节 ↔ PlanFlow 今日打卡（ADR-0301，替代 ADR-0296/0297 的抢救式镜像）。
 *
 * 三节分工（用户拍板，一一对应）：
 *  - `## 完成情况跟踪` = 计划**大项**：只放第一层计划行（复盘 / 阅读 / 笔记复习 / 日记 /
 *    运动 / 日常生活），勾选态与计划行 1:1；章节任务、次行、生活事项、量化子项一律不进。
 *  - `## 代办事项` = 计划**最末可勾叶**：有次行取次行（拉伸第1次…）、无次行取子项行
 *    （八段锦 1次）、生活事项取事项行（做卫生）、章节任务取任务池叶；复习另按当天已复习
 *    文档逐篇出行（只读事实镜像）。聚合行（拉伸 2次、文献复习 5篇（实 N篇））不进。
 *  - `# 日常行为记录` = 备忘录投影 + 活动快录，两类共用小节序号（见 activity-lines.ts）。
 *    计划行永远不进这一节——不搬、不抢救、不清重。
 *
 * 写盘模型：
 *  - **计划 → 日记（文本权威）**：监听计划笔记 / 年度计划 / 任务池 / review.json 变化 + 打开日记对账，
 *    两节整节重绘（跟踪节只重绘表格上方的镜像区，模板表格原样保留）；
 *  - **日记 → 计划（定点回写）**：diff 勾选翻转（快照 + 回声抑制）→ 只翻计划笔记 /
 *    任务池对应行的勾选括号；复习文档行只读（不参与 diff）；
 *  - 大项不级联、子项不合成：日记是镜像，不是操作台（级联去 PlanFlow 面板）。
 *
 * 历史脏数据由日常对账按格式清理（非备忘录/活动行的复选框行一律视为计划残留）；
 * 手动命令「整理某天三节」只是为没打开的日期提供入口。
 */
import { moment } from 'obsidian';
import type { TAbstractFile, TFile } from 'obsidian';
import { notice } from '../core/notice';
import { getApp } from '../core/app';
import { enqueueFileTask } from '../core/storage';
import {
  buildPlanMirrorModel,
  isPoolRowVisible,
  isShelvedPoolRow,
  parsePlanCheckinLines,
  parsePoolTaskTexts,
  parsePoolTasksAll,
  planAnnualNotePath,
  planDailyNotePath,
  planTaskPoolPath,
  setPlanCheckState,
  setPoolCheckState,
  type PlanMirrorModel,
  type PlanMirrorRow,
  type PoolTaskRow,
} from '../core/plan-note';
import { getReviewFilePath } from '../review/data';
import { storageFile } from '../core/storage';
import { tryGetSettings } from '../core/settings-provider';
import {
  buildProjectionLine,
  itemKey,
  parseProjectionLine,
} from '../memo/diary-projection';
import { uiInput } from '../core/ui/field';
import { uiModal } from '../core/ui/modal';
import { uiDialogActions } from '../core/ui/button';
import { DIARY_DIRECTORY } from './config';
import {
  ACTIVITY_HEADING,
  PLAN_TRACK_HEADING,
  TODO_HEADING,
  editSectionLines,
  insertBlockIntoSection,
} from './section-write';
import { normalizeActivityLines } from './activity-lines';
import type { CheckinAttribution } from './overview-stats';

/** 同步结果（调用方按需提示；自动路径只认 synced/错误） */
export type PlanMirrorOutcome =
  | 'synced' // 已写入（含首次清账）
  | 'unchanged' // 已是最新，零写入
  | 'missing-plan' // 计划笔记缺失（该日没建今日计划）→ 小节不动
  | 'empty-plan' // 计划笔记无打卡小节/无打卡行 → 小节不动
  | 'no-diary' // 日记文件不存在（建档时机负责建，镜像不代建）
  | 'no-section'; // 日记没有「完成情况跟踪」小节（旧文件没跑过日程规划补写）→ 不代建

function diaryPath(date: string): string {
  return `${DIARY_DIRECTORY}/${date}.md`;
}

function todayStr(): string {
  return moment().format('YYYY-MM-DD');
}

// ===== 纯函数层（node 可测） =====

/** 镜像行 → 日记清单行 */
function rowLine(row: PlanMirrorRow): string {
  return `- [${row.checked ? 'x' : ' '}] ${row.text}`;
}

/** 小节内复选框行收集（反向 diff 用；行文本已是无元数据形态，原样作键） */
function checkboxRows(content: string, heading: string): Array<{ text: string; checked: boolean }> {
  const out: Array<{ text: string; checked: boolean }> = [];
  editSectionLines(content, heading, (lines) => {
    for (const l of lines) {
      const m = l.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
      if (m) out.push({ checked: m[1].toLowerCase() === 'x', text: m[2].trim() });
    }
    return null;
  });
  return out;
}

/** 小节行与镜像块是否逐行一致（行尾空白归一，避免尾随空行差异反复触发重写） */
function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((l, i) => l.trimEnd() === b[i]);
}

/** 跟踪节重绘：只接管表格上方（无表格 = 整节）；表格（用户手填）原样保留 */
function rewriteTrackSection(section: string[], rows: string[]): string[] {
  const tableAt = section.findIndex((l) => l.trimStart().startsWith('|'));
  const tail = tableAt >= 0 ? section.slice(tableAt) : [];
  const next = [...rows];
  if (tail.length > 0) {
    next.push('');
    next.push(...tail);
  } else if (section.length > 0 && section[section.length - 1].trim() === '') {
    next.push('');
  }
  return next;
}

/** 代办节重绘：纯镜像行 + 「当天已勾过的任务池行」留在节内（完成记录不因勾选而消失） */
function rewriteTodoSection(
  section: string[],
  rows: string[],
  carryOverTexts: Set<string>
): string[] {
  const seen = new Set(rows.map((l) => l.replace(/^- \[[ xX]\]\s*/, '')));
  const carry: string[] = [];
  for (const l of section) {
    const m = l.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (!m || m[1].toLowerCase() !== 'x') continue;
    const text = m[2].trim();
    if (seen.has(text) || !carryOverTexts.has(text)) continue;
    seen.add(text);
    carry.push(text);
  }
  const trailing = section.length > 0 && section[section.length - 1].trim() === '' ? [''] : [];
  return [...rows, ...carry.map((t) => `- [x] ${t}`), ...trailing];
}

/** 备忘录投影形态（代办节里出现 = 早期版本遗留的备忘录投影，迁回日常行为记录） */
const MEMO_PROJECTION_RE = /^- \[[ xX]\] \d+\.\s*.+-\d{2}:\d{2}$/;

/** 把若干「无号备忘录行」追加到日常行为记录末尾（按 标题-时间 去重；缺节则建节） */
function appendMemoLinesToActivity(content: string, add: string[]): string {
  if (add.length === 0) return content;
  let found = false;
  const res = editSectionLines(content, ACTIVITY_HEADING, (section) => {
    found = true;
    const existing = new Set<string>();
    for (const l of section) {
      const p = l.match(/^- \[[ xX]\] (?:\d+\.\s*)?(.+)-(\d{2}:\d{2})$/);
      if (p) existing.add(`${p[1]}~${p[2]}`);
    }
    const lines = add.filter((l) => {
      const m = l.match(/^- \[[ xX]\] (.+)-(\d{2}:\d{2})$/);
      return !m || !existing.has(`${m[1]}~${m[2]}`);
    });
    if (lines.length === 0) return null;
    let at = section.length;
    while (at > 0 && section[at - 1].trim() === '') at--;
    const out = [...section];
    out.splice(at, 0, ...lines);
    return out;
  });
  if (res.changed) return res.content;
  if (found) return content;
  return insertBlockIntoSection(content, ACTIVITY_HEADING, add.join('\n'), { createIfNotFound: true }).content;
}

/**
 * 备忘录勾选态回填（纯函数）：日记里的备忘录投影行按 memo.json 的完成状态校正。
 * 目标态 = `completed` 且完成日 ≤ 日记日期（历史日记保持当天事实：那天没完成就不勾）。
 * 只动勾选括号，不增删行、不改标题/序号/时间。
 */
export function reconcileMemoChecks(
  lines: string[],
  states: Map<string, boolean>
): { lines: string[]; changed: boolean } {
  let changed = false;
  const out = lines.map((l) => {
    const p = parseProjectionLine(l);
    if (!p) return l;
    const target = states.get(`${p.title}-${p.time}`);
    if (target === undefined || target === p.checked) return l;
    changed = true;
    return buildProjectionLine(p.seq, p.title, p.time, target);
  });
  return { lines: out, changed };
}

/**
 * 三节重绘（纯函数，node 可测）：
 *  - 跟踪节缺失 → missing（日记骨架不完整，不代建）；
 *  - 代办节缺失 → 有叶子时文末建节（老文件兜底）；
 *  - 代办节里的备忘录投影行（旧版本遗留）→ 迁回日常行为记录（还原为无号行，由规范化统一编号）；
 *  - 日常行为记录：按格式清理计划残留 + 备忘录勾选态回填 + 两类行统一编号，手写散文原样保留。
 * 跟踪/代办两节**不再把计划行互相搬运**（ADR-0301 删除抢救/清重启发式）。
 */
export function applyMirrorSections(
  content: string,
  data: {
    parents: PlanMirrorRow[];
    leaves: PlanMirrorRow[];
    /** 计划行 / 任务池全量展示文本：日常行为记录里命中的复选框行视为残留删除 */
    planTexts?: Set<string>;
    /** 任务池全量展示文本：当天已勾的池任务行留在代办节作完成记录 */
    carryOverTexts?: Set<string>;
    /** memo.json 的「标题-HH:mm → 当天是否已完成」：校正备忘录投影行勾选态 */
    memoStates?: Map<string, boolean>;
  }
): { content: string; changed: boolean; missing: boolean } {
  let working = content;
  let changed = false;

  let trackFound = false;
  const resTrack = editSectionLines(working, PLAN_TRACK_HEADING, (section) => {
    trackFound = true;
    const next = rewriteTrackSection(section, data.parents.map(rowLine));
    return sameLines(section, next) ? null : next;
  });
  if (!trackFound) return { content, changed: false, missing: true };
  working = resTrack.content;
  changed = changed || resTrack.changed;

  const todoRows = data.leaves.map(rowLine);
  const migrated: string[] = [];
  let todoFound = false;
  const resTodo = editSectionLines(working, TODO_HEADING, (section) => {
    todoFound = true;
    for (const l of section) if (MEMO_PROJECTION_RE.test(l)) migrated.push(l);
    const next = rewriteTodoSection(section, todoRows, data.carryOverTexts ?? new Set());
    return sameLines(section, next) ? null : next;
  });
  working = resTodo.content;
  changed = changed || resTodo.changed;
  if (migrated.length > 0) {
    // 旧版本留在代办节的备忘录投影 → 还原成无号行迁回日常行为记录，由下面的规范化统一编号
    const add = migrated.map((l) => l.replace(/^(- \[[ xX]\] )\d+\.\s*/, '$1'));
    const next = appendMemoLinesToActivity(working, add);
    if (next !== working) {
      working = next;
      changed = true;
    }
  }
  if (!todoFound && todoRows.length > 0) {
    working = insertBlockIntoSection(working, TODO_HEADING, todoRows.join('\n'), {
      createIfNotFound: true,
    }).content;
    changed = true;
  }

  const resActivity = editSectionLines(working, ACTIVITY_HEADING, (section) => {
    let lines = section;
    let localChanged = false;
    if (data.memoStates && data.memoStates.size > 0) {
      const rec = reconcileMemoChecks(lines, data.memoStates);
      if (rec.changed) {
        lines = rec.lines;
        localChanged = true;
      }
    }
    // 该节语义已定死：只允许备忘录投影与活动行；其余复选框行 = 计划残留，一律清掉；
    // 两类行按文件顺序统一编号 1..N（新行插在末尾，顺序与时间自然一致）
    const r = normalizeActivityLines(lines, {
      aggressive: true,
      planTexts: data.planTexts,
      renumberAll: true,
    });
    if (r.changed) {
      lines = r.lines;
      localChanged = true;
    }
    return localChanged ? lines : null;
  });
  working = resActivity.content;
  changed = changed || resActivity.changed;

  return { content: working, changed, missing: false };
}

// ===== 复习文档行（review.json 事实源，只读） =====

/** 当天已复习文档行（去重、按首次复习时间升序） */
export interface ReviewDocRow {
  text: string;
  path: string;
  firstAt: number;
}

/** 时间戳 → 本地日期键 YYYY-MM-DD */
function localDayOf(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function stripMdExt(p: string): string {
  return p.replace(/\.md$/i, '');
}

/** 同名文档取最短可区分的路径后缀（重名才补目录；唯一时用纯文件名） */
function uniqueSuffix(fullNoExt: string, all: string[]): string {
  const segs = fullNoExt.split('/');
  for (let d = 1; d <= segs.length; d++) {
    const cand = segs.slice(-d).join('/');
    const hits = all.filter((p) => p === fullNoExt || p === cand || p.endsWith(`/${cand}`));
    if (hits.length === 1) return cand;
  }
  return fullNoExt;
}

/**
 * 从 review.json 条目抽「date 当天复习过的文档」（纯函数）：reviewHistory 的本地日命中即算，
 * 同篇当天多次复习合并一行（按当天首次复习时间升序）。
 */
export function reviewDocRowsForDate(items: any[], date: string): ReviewDocRow[] {
  const byPath = new Map<string, number>();
  for (const item of items ?? []) {
    const path = typeof item?.filePath === 'string' ? item.filePath : '';
    if (!path) continue;
    for (const h of item.reviewHistory ?? []) {
      if (!h || typeof h.timestamp !== 'string') continue;
      if (localDayOf(h.timestamp) !== date) continue;
      const ts = new Date(h.timestamp).getTime();
      if (isNaN(ts)) continue;
      const prev = byPath.get(path);
      if (prev === undefined || ts < prev) byPath.set(path, ts);
    }
  }
  const fulls = [...byPath.keys()].map(stripMdExt);
  return [...byPath.entries()]
    .map(([path, firstAt]) => ({ path, firstAt, fullNoExt: stripMdExt(path) }))
    .sort((a, b) => a.firstAt - b.firstAt)
    .map(({ path, firstAt, fullNoExt }) => ({
      path,
      firstAt,
      text: uniqueSuffix(fullNoExt, fulls),
    }));
}

/** 读 review.json → 当天文档行（只读；文件缺失/坏 JSON 静默返回空） */
async function readReviewDocRows(date: string): Promise<ReviewDocRow[]> {
  try {
    const raw = await getApp().vault.adapter.read(getReviewFilePath());
    const items = JSON.parse(raw);
    return Array.isArray(items) ? reviewDocRowsForDate(items, date) : [];
  } catch {
    return [];
  }
}

// ===== 叶子集合（计划叶子 + 任务池今日任务 + 复习文档） =====

/**
 * 合并今日叶子（纯函数）：按计划出现顺序分组——计划打卡叶 → 该计划的任务池叶 → 复习文档行
 * （复习文档落在带 review 模式的计划组内；该计划今天不在打卡区则不显示）。
 * 搁置书（planflow goals[].shelved，2026-12-18）：**未勾**叶整本退出代办事项（与 planflow
 * 今日打卡同口径）；当天已勾叶照常进（完成留痕不因搁置消失）。
 */
export function buildLeafRows(
  model: { leaves: PlanMirrorRow[]; planOrder: string[]; reviewPlans: string[]; shelvedByPlan?: Map<string, Set<string>> },
  pool: PoolTaskRow[],
  reviewDocs: string[],
  date: string
): PlanMirrorRow[] {
  const seen = new Set<string>();
  const out: PlanMirrorRow[] = [];
  const push = (text: string, checked: boolean, plan: string | null): void => {
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push({ text, checked, plan });
  };
  const reviewSet = new Set(model.reviewPlans);
  let reviewDone = false;
  for (const plan of model.planOrder) {
    const shelved = model.shelvedByPlan?.get(plan);
    for (const r of model.leaves) if (r.plan === plan) push(r.text, r.checked, plan);
    // 代办事项的章节行整行镜像（含计划标签/日期/完成时刻）——与 PlanFlow 任务池行一致
    for (const t of pool) {
      if (t.plan !== plan || !isPoolRowVisible(t, date)) continue;
      if (isShelvedPoolRow(t.text, shelved) && !(t.checked && t.completedAt === date)) continue;
      push(t.raw || t.text, t.checked, plan);
    }
    if (!reviewDone && reviewSet.has(plan)) {
      for (const d of reviewDocs) push(d, true, plan);
      reviewDone = true;
    }
  }
  return out;
}

/** 读 memo.json → 「标题-HH:mm → 该日是否已完成」（只读；完成日 ≤ 日记日期才算当天已完成） */
async function readMemoStates(date: string): Promise<Map<string, boolean>> {
  try {
    const s = tryGetSettings() as any;
    const path = storageFile('memo.json', (s && s.storagePath) || 'CONFIG/STORAGE');
    const raw = await getApp().vault.adapter.read(path);
    const data = JSON.parse(raw);
    const items = Array.isArray(data) ? data : data?.items ?? [];
    const out = new Map<string, boolean>();
    for (const it of items) {
      if (typeof it?.title !== 'string' || typeof it?.created !== 'string') continue;
      const done = typeof it.completed === 'string' ? it.completed : '';
      const day = /^\d{4}-\d{2}-\d{2}/.test(done) ? done.slice(0, 10) : localDayOf(done);
      out.set(itemKey(it.title, it.created), !!day && day <= date);
    }
    return out;
  } catch {
    return new Map();
  }
}

// ===== 模块状态：日记侧勾选快照（反向 diff 与回声抑制） =====

const TRACK_TAG = 'track';
const TODO_TAG = 'todo';
const SNAP_SEP = '\u0000';

let diarySnap = new Map<string, boolean>();
let diarySnapDate = '';
/** 复习文档行（只读）：不参与反向 diff */
let readOnlyTexts = new Set<string>();

const snapKey = (tag: string, text: string): string => `${tag}${SNAP_SEP}${text}`;

/** 从日记当前内容重建勾选快照（只收跟踪/代办两节的复选框行） */
function snapshotDiary(date: string, content: string): void {
  const next = new Map<string, boolean>();
  for (const r of checkboxRows(content, PLAN_TRACK_HEADING)) next.set(snapKey(TRACK_TAG, r.text), r.checked);
  for (const r of checkboxRows(content, TODO_HEADING)) next.set(snapKey(TODO_TAG, r.text), r.checked);
  diarySnap = next;
  diarySnapDate = date;
}

function clearDiarySnap(): void {
  diarySnap = new Map();
  diarySnapDate = '';
  readOnlyTexts = new Set();
}

// ===== 计划 → 日记（文本权威；整节重绘） =====

/**
 * 镜像输入（只读不写、不碰快照）：读同日期计划笔记 / 年度计划 / 任务池 / review.json
 * → 模型 + 任务池 + 今日叶子。计划笔记缺失/读失败 → null。
 * syncPlanMirror（写盘）与 readCheckinAttribution（打卡细项读侧，ADR-0314）共用同一条读路，
 * 保证「归属原料」与「写进日记的行」永远同源。
 */
async function readMirrorInputs(date: string): Promise<{
  dailyMd: string;
  poolMd: string;
  model: PlanMirrorModel;
  pool: PoolTaskRow[];
  leaves: PlanMirrorRow[];
  /** 复习文档行文本（只读行的只读名单来源） */
  reviewDocs: string[];
} | null> {
  const app = getApp();
  const pf = app.vault.getAbstractFileByPath(planDailyNotePath(date)) as TFile | null;
  if (!pf) return null;
  let dailyMd = '';
  try {
    dailyMd = await app.vault.read(pf);
  } catch {
    return null;
  }
  // 年度计划只供模式/父行判定；缺失/读失败退化，不阻断
  let annualMd = '';
  const af = app.vault.getAbstractFileByPath(planAnnualNotePath(date)) as TFile | null;
  if (af) {
    try {
      annualMd = await app.vault.read(af);
    } catch {
      annualMd = '';
    }
  }
  // 任务池（章节任务源）
  let poolMd = '';
  const tf = app.vault.getAbstractFileByPath(planTaskPoolPath(date)) as TFile | null;
  if (tf) {
    try {
      poolMd = await app.vault.read(tf);
    } catch {
      poolMd = '';
    }
  }
  const model = buildPlanMirrorModel(dailyMd, annualMd);
  const pool = parsePoolTasksAll(poolMd);
  const reviewDocs = model.reviewPlans.some((p) => model.planOrder.includes(p))
    ? (await readReviewDocRows(date)).map((r) => r.text)
    : [];
  const leaves = buildLeafRows(model, pool, reviewDocs, date);
  return { dailyMd, poolMd, model, pool, leaves, reviewDocs };
}

/**
 * 打卡细项归属读侧（ADR-0314，只读）：概览纸按家族拆「打卡勾/总」用的归属原料——
 * 家族顺序 / 家族显示名（父行原名带 emoji）/ 文本→家族归属对（叶子 + 全量任务池行，
 * 后者兜住「当天已勾后移出今日可见集」的 carry 行）。计划笔记缺失 → null（调用方全部落「其他」）。
 */
export async function readCheckinAttribution(date: string): Promise<CheckinAttribution | null> {
  const inputs = await readMirrorInputs(date);
  if (!inputs) return null;
  const { model, pool, leaves } = inputs;
  const displayNames: Record<string, string> = {};
  for (const p of model.parents) if (p.plan && !displayNames[p.plan]) displayNames[p.plan] = p.text;
  for (const plan of model.planOrder) if (!displayNames[plan]) displayNames[plan] = plan;
  const pairs: Array<{ text: string; plan: string }> = [];
  for (const l of leaves) if (l.plan) pairs.push({ text: l.text, plan: l.plan });
  for (const t of pool) {
    if (!t.plan) continue;
    pairs.push({ text: t.raw, plan: t.plan });
    if (t.text !== t.raw) pairs.push({ text: t.text, plan: t.plan });
  }
  return { planOrder: model.planOrder, displayNames, pairs };
}

/**
 * 对账一天：读同日期计划笔记 / 年度计划 / 任务池 / review.json / memo.json → 三节重绘写回日记。
 * 计划缺失/为空、日记缺失/无跟踪节，一律不动日记一个字节（结果见 PlanMirrorOutcome）。
 * 写盘入日文件串行队列；快照在任务内随最终内容刷新（回声抑制的锚点）。
 */
export async function syncPlanMirror(date: string): Promise<PlanMirrorOutcome> {
  const app = getApp();
  const inputs = await readMirrorInputs(date);
  if (!inputs) return 'missing-plan';
  const { dailyMd, poolMd, model, pool, leaves, reviewDocs } = inputs;
  const memoStates = await readMemoStates(date);
  if (model.parents.length === 0 && leaves.length === 0) return 'empty-plan';

  const path = diaryPath(date);
  const df = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!df) return 'no-diary';

  const planTexts = new Set<string>([
    ...model.parents.map((r) => r.text),
    ...leaves.map((r) => r.text),
    ...parsePlanCheckinLines(dailyMd)
      .filter((r) => r.plan !== null)
      .map((r) => r.text),
    ...parsePoolTaskTexts(poolMd),
  ]);

  return enqueueFileTask(path, async () => {
    let existing: string;
    try {
      existing = await app.vault.read(df);
    } catch {
      clearDiarySnap();
      return 'no-diary' as const;
    }
    const res = applyMirrorSections(existing, {
      parents: model.parents,
      leaves,
      planTexts,
      carryOverTexts: parsePoolTaskTexts(poolMd),
      memoStates,
    });
    if (res.missing) {
      clearDiarySnap();
      return 'no-section' as const;
    }
    readOnlyTexts = new Set(reviewDocs);
    if (!res.changed) {
      snapshotDiary(date, res.content);
      return 'unchanged' as const;
    }
    await app.vault.modify(df, res.content);
    snapshotDiary(date, res.content);
    return 'synced' as const;
  });
}

/** 静默对账（自动路径；成功不响通知，失败只落控制台——高频动作别刷屏） */
function syncQuiet(date: string): void {
  void syncPlanMirror(date).catch((e) => console.error('[diary-plan-mirror] 对账失败', e));
}

// ===== 日记 → 计划（勾选定点回写；只认今天） =====

/** 反向 diff：日记两节勾选态 vs 快照 → 待翻转清单（键 = 展示文本；复习文档行只读跳过） */
export function diffDiaryFlips(
  content: string,
  snap: Map<string, boolean>,
  readOnly: Set<string> = new Set()
): Array<{ text: string; checked: boolean }> {
  const flips: Array<{ text: string; checked: boolean }> = [];
  const seen = new Set<string>();
  const collect = (tag: string, heading: string): void => {
    for (const r of checkboxRows(content, heading)) {
      if (readOnly.has(r.text)) continue;
      const key = snapKey(tag, r.text);
      if (seen.has(key)) continue;
      seen.add(key);
      const prev = snap.get(key);
      if (prev !== undefined && prev !== r.checked) flips.push({ text: r.text, checked: r.checked });
    }
  };
  collect(TRACK_TAG, PLAN_TRACK_HEADING);
  collect(TODO_TAG, TODO_HEADING);
  return flips;
}

/**
 * 反向处理（日记 modify → 300ms 去抖后到这）：首见当天只建快照不动作；其后 diff 勾选翻转
 * → 定点回写计划笔记 / 任务池（只翻括号）。计划缺失/行匹配不上时静默放弃（快照照刷）。
 */
export async function processDiaryModify(date: string): Promise<void> {
  const app = getApp();
  if (date !== todayStr()) return; // 反向同步只认今天
  const path = diaryPath(date);
  const df = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!df) return;
  let content: string;
  try {
    content = await app.vault.read(df);
  } catch {
    return;
  }

  if (diarySnapDate !== date) {
    snapshotDiary(date, content);
    return;
  }
  const flips = diffDiaryFlips(content, diarySnap, readOnlyTexts);
  snapshotDiary(date, content);
  if (flips.length === 0) return;

  // 回写两个落点：翻转项先试计划笔记（大项/叶子/次行），再试任务池（章节任务）——
  // 文本不撞（章节是书名+章节名，计划行是计划/子项名），命中即止。
  const planPath = planDailyNotePath(date);
  const poolPath = planTaskPoolPath(date);
  try {
    const pf = app.vault.getAbstractFileByPath(planPath) as TFile | null;
    if (pf) {
      await enqueueFileTask(planPath, async () => {
        let working: string;
        try {
          working = await app.vault.read(pf);
        } catch {
          return;
        }
        let flipped = 0;
        for (const f of flips) {
          const r = setPlanCheckState(working, f.text, f.checked);
          if (r.flipped) {
            working = r.content;
            flipped++;
          }
        }
        if (flipped > 0) await app.vault.modify(pf, working);
      });
    }
    const tf = app.vault.getAbstractFileByPath(poolPath) as TFile | null;
    if (tf) {
      await enqueueFileTask(poolPath, async () => {
        let working: string;
        try {
          working = await app.vault.read(tf);
        } catch {
          return;
        }
        let flipped = 0;
        for (const f of flips) {
          const r = setPoolCheckState(working, date, f.text, f.checked);
          if (r.flipped) {
            working = r.content;
            flipped++;
          }
        }
        if (flipped > 0) await app.vault.modify(tf, working);
      });
    }
  } catch (e) {
    console.error('[diary-plan-mirror] 回写计划勾选失败', e);
  }
}

// ===== 监听与生命周期 =====

/** 日记文件名即日期：`2026-11-11.md` */
const DIARY_DATE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

const timers: Record<string, ReturnType<typeof setTimeout> | null> = {};

function debounce(key: string, ms: number, fn: () => void): void {
  if (timers[key]) clearTimeout(timers[key]);
  timers[key] = setTimeout(() => {
    timers[key] = null;
    fn();
  }, ms);
}

/** vault modify 分流：日记改动走反向 diff，计划/年度计划/任务池/复习事实改动走正向对账 */
function onVaultModify(file: TAbstractFile): void {
  if (!file) return;
  const today = todayStr();
  if (file.path === diaryPath(today)) {
    debounce('diaryMod', 300, () => void processDiaryModify(today));
    return;
  }
  if (
    file.path === planDailyNotePath(today) ||
    file.path === planAnnualNotePath(today) ||
    file.path === planTaskPoolPath(today) ||
    file.path === getReviewFilePath()
  ) {
    debounce('planMod', 300, () => syncQuiet(today));
  }
}

/** 打开日记即对账该日期（active-leaf-change；同日重复激活靠 unchanged 短路零成本） */
function onActiveLeafChange(): void {
  const app = getApp();
  const f: { path: string } | null = (app.workspace as any).getActiveFile?.() ?? null;
  if (!f) return;
  const name = f.path.split('/').pop() ?? '';
  if (!DIARY_DATE_FILE_RE.test(name)) return;
  if (!f.path.startsWith(DIARY_DIRECTORY + '/')) return;
  debounce('leaf', 500, () => syncQuiet(name.slice(0, 'YYYY-MM-DD'.length)));
}

/**
 * 挂监听（main.ts onLayoutReady 调用；registerEvent 保证卸载自动清理）：
 * vault modify（日记反向 + 计划/任务池/复习正向）+ active-leaf-change（打开对账）。
 * 首次挂载顺带对今天对一次账（Obsidian 启动若恢复了日记页签，事件不保证再发）。
 */
export function ensureDiaryPlanMirror(plugin: any): void {
  try {
    plugin.registerEvent((plugin.app as any).vault.on('modify', onVaultModify));
    plugin.registerEvent(
      (plugin.app as any).workspace.on('active-leaf-change', () => onActiveLeafChange())
    );
  } catch (e) {
    /* 注册失败静默：镜像还有建档/手动两个时机兜着 */
    console.warn('[diary-plan-mirror] 监听注册失败', e);
    return;
  }
  syncQuiet(todayStr());
}

/** 卸载清理（main.ts onunload 调用；registerEvent 已自动摘监听，这里收尾去抖定时器与快照） */
export function unloadDiaryPlanMirror(): void {
  for (const k of Object.keys(timers)) {
    if (timers[k]) clearTimeout(timers[k]);
    timers[k] = null;
  }
  clearDiarySnap();
}

/** 手动命令回调（bz-diary-plan-sync）：对今天对账，各结果都有人话提示 */
export async function syncPlanMirrorToday(): Promise<void> {
  const date = todayStr();
  try {
    const out = await syncPlanMirror(date);
    if (out === 'synced') notice(`已同步 ${date} 完成情况跟踪与代办事项（来自今日计划打卡）`, 'success');
    else if (out === 'unchanged') notice('完成情况跟踪与代办事项已是最新，无需同步');
    else if (out === 'missing-plan') notice(`未找到 ${date} 的今日计划笔记（PlanFlow 每日笔记），小节未动`);
    else if (out === 'empty-plan') notice('今日计划还没有打卡项，小节未动');
    else if (out === 'no-diary') notice(`${date} 日记不存在，请先建日记或日程规划`);
    else notice(`日记里没有「完成情况跟踪」小节，可先跑一次日程规划补三段`);
  } catch (e) {
    console.error('[diary-plan-mirror] 手动同步失败', e);
    notice('同步完成情况跟踪失败，请查看控制台', 'error');
  }
}

/** 一次性整理（命令 bz-diary-plan-rebuild 的落盘动作） */
async function rebuildDate(date: string): Promise<void> {
  try {
    const out = await syncPlanMirror(date);
    if (out === 'synced') notice(`已整理 ${date} 三节（计划残留清掉、活动行统一编号）`, 'success');
    else if (out === 'unchanged') notice(`${date} 三节已符合规则，无需改动`);
    else if (out === 'missing-plan') notice(`未找到 ${date} 的今日计划笔记，小节未动`);
    else if (out === 'empty-plan') notice(`${date} 计划没有打卡项，小节未动`);
    else if (out === 'no-diary') notice(`${date} 日记不存在`);
    else notice(`${date} 日记里没有「完成情况跟踪」小节，无法整理`);
  } catch (e) {
    console.error('[diary-plan-mirror] 整理失败', e);
    notice('整理三节失败，请查看控制台', 'error');
  }
}

/** 命令 bz-diary-plan-rebuild：输入日期（默认今天）→ 一次性按格式整理三节 */
export function openPlanMirrorRebuildDialog(): void {
  const body = document.createElement('div');
  body.className = 'bz-diary-capture';
  const input = uiInput({ placeholder: 'YYYY-MM-DD（默认今天）', value: todayStr() });
  body.appendChild(input);
  const hint = document.createElement('div');
  hint.className = 'bz-diary-capture-hint';
  hint.textContent = '只整理该日日记的「完成情况跟踪 / 代办事项 / 日常行为记录」三节；历史文件按当天计划重建前两节。';
  body.appendChild(hint);

  const { close } = uiModal({ content: body, maxWidth: 460, head: true, title: '整理某天三节' });
  const submit = (): void => {
    const date = input.value.trim() || todayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      notice('日期格式应为 YYYY-MM-DD', 'warning');
      return;
    }
    close();
    void rebuildDate(date);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    }
  });
  body.appendChild(uiDialogActions({ okText: '开始整理', onOk: submit, onCancel: () => close() }).row);
  setTimeout(() => input.focus(), 0);
}
