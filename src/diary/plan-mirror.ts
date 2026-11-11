/**
 * 日记「完成情况跟踪 / 代办事项」↔ PlanFlow 今日打卡 双向同步（ADR-0297，票 18 续）。
 *
 * 三节分工（用户拍板）：
 *  - `## 完成情况跟踪` = 计划**大项**（父行：运动、阅读、笔记复习…）
 *  - `## 代办事项` = 计划**子项**（floor>0 量化行：文献复习 5篇（实 7篇）、拉升 1次…）
 *  - `# 日常行为记录` = 备忘录投影（ADR-0122 换靶至此，见 memo/diary-sync）
 *
 * 同步机制：
 *  - **计划 → 日记（文本权威）**：监听计划笔记 modify + 打开日记对账，两节整节重绘——
 *    行文本（含「实 7篇」→「实 8篇」）跟计划走，计划里没有的行两边都不造；
 *  - **日记 → 计划（定点回写）**：监听日记 modify，diff 勾选翻转（lastSeen 快照，备忘录
 *    反向同步同款范式）→ `core.setPlanCheckState` 只翻计划笔记对应行的勾选括号——不增删行、
 *    不改文本、不碰其它小节（ADR-0132 契约修订为「只读 + 勾选态定点回写」）；
 *  - **回声抑制**：自己写的改动到达时快照已刷新 → 零动作；首次见到当天只建快照不动作
 *    （防启动误翻）；手改双方并发 = 后写者赢；
 *  - **不联动**（Q3=A）：勾大项不带动子项，子项全勾不自动勾大项（PlanFlow 面板的完成观感
 *    它自己会算）；反向同步只认**今天**（历史日记改动不回写，对账只管展示）。
 *
 * 写盘全部走同路径串行队列（键 = 日文件 / 计划文件路径），与备忘录投影、写作内页互斥；
 * 备忘录反向同步只看 `# 日常行为记录`，本域只动跟踪/代办两节，互不越界。
 */
import { moment } from 'obsidian';
import type { TAbstractFile, TFile } from 'obsidian';
import { notice } from '../core/notice';
import { getApp } from '../core/app';
import { enqueueFileTask } from '../core/storage';
import {
  buildPlanMirrorSplit,
  parsePoolTaskTexts,
  parsePoolTasks,
  planAnnualNotePath,
  planDailyNotePath,
  planTaskPoolPath,
  setPlanCheckState,
  setPoolCheckState,
  type PlanMirrorRow,
} from '../core/plan-note';
import { DIARY_DIRECTORY } from './config';
import { ACTIVITY_HEADING, PLAN_TRACK_HEADING, TODO_HEADING, editSectionLines, insertBlockIntoSection } from './section-write';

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

/** 原节尾若留了空行（模板空表形态），替换后保留一个空行再接后继标题 */
function withTrailingBlank(sectionLines: string[], block: string[]): string[] {
  return sectionLines.length > 0 && sectionLines[sectionLines.length - 1].trim() === ''
    ? [...block, '']
    : block;
}

/**
 * 剥投影行包装（清重比对用）：行为记录里的残留行多为编号投影形态
 * `9. 量价典型股票盘口分析（4.13 上升节节放量）-08:30`，镜像集里是剥净的纯文本——
 * 比对前先剥 `N. ` 序号前缀与 `-HH:mm` 时间后缀，否则精确匹配永不命中、残留永不清。
 */
function unwrapProjectionText(s: string): string {
  return s.trim().replace(/^\d+\.\s*/, '').replace(/-\d{2}:\d{2}$/, '').trim();
}

/**
 * 双节替换变换（纯函数，node 可测）：跟踪节 ← 大项，代办节 ← todoRows
 * （= 今日打卡量化子项 + 任务池今日任务，调用方合并好）。
 * 代办节重绘前先抢救：节内住着的非镜像行（手写行 / **历史日记的备忘录投影**——迁移只在
 * 今天跑，历史文件的投影没人搬）**搬**去日常行为记录；同时**清重**——行为记录里已有的、
 * 文本在本次镜像集内的行（此前的 PlanFlow 章节投影被误抢救的残留）删除——它们会在
 * 代办事项以正确形态重现，留着就是双份。
 * track 节缺失返回 { missing: true }（日程序骨架不完整，调用方按 no-section 处理，不代建）。
 */
export function applyMirrorSections(
  content: string,
  parents: PlanMirrorRow[],
  todoRows: Array<{ text: string; checked: boolean }>,
  poolAllTexts: Set<string> = new Set()
): { content: string; changed: boolean; missing: boolean; evicted: string[] } {
  const trackLines = parents.map(rowLine);
  const todoLines = todoRows.map(rowLine);

  let working = content;
  let changed = false;

  let trackFound = false;
  const resTrack = editSectionLines(working, PLAN_TRACK_HEADING, (sectionLines) => {
    trackFound = true;
    const next = withTrailingBlank(sectionLines, trackLines);
    return sameLines(sectionLines, next) ? null : next;
  });
  if (!trackFound) return { content, changed: false, missing: true, evicted: [] };
  working = resTrack.content;
  changed = changed || resTrack.changed;

  const todoTexts = new Set(todoRows.map((r) => r.text));
  const evicted: string[] = [];
  let todoFound = false;
  const resTodo = editSectionLines(working, TODO_HEADING, (sectionLines) => {
    todoFound = true;
    for (const l of sectionLines) {
      const m = l.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
      if (m && m[2].trim() && !todoTexts.has(m[2].trim())) evicted.push(m[2].trim());
    }
    const next = todoLines; // 整节重绘 = 纯镜像行；抢救行已另存，此处不留
    return sameLines(sectionLines, next) ? null : next;
  });
  working = resTodo.content;
  changed = changed || resTodo.changed;
  if (evicted.length > 0 || todoTexts.size > 0) {
    // 行为记录清重 + 抢救写入：与镜像集同文本的行是误抢残留（会以正确形态回代办事项），删；
    // 非镜像行（备忘录票据/手写行）抢救成未勾行落活动节（权威态在 memo.json/用户手里）
    let cleaned = working;
    if (todoTexts.size > 0) {
      const resClean = editSectionLines(cleaned, ACTIVITY_HEADING, (sectionLines) => {
        const kept = sectionLines.filter((l) => {
          const m = l.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
          if (!m) return true;
          // 投影行（带 N. 前缀 / -HH:mm 后缀）剥包装后比对；纯文本行直接比对。
          // 镜像集（当日）+ 任务池全量（顺延到别的日期的任务，历史日记的投影残留也能认领）
          const bare = unwrapProjectionText(m[2]);
          return !(todoTexts.has(bare) || poolAllTexts.has(bare) ||
                   todoTexts.has(m[2].trim()) || poolAllTexts.has(m[2].trim()));
        });
        return kept.length === sectionLines.length ? null : kept;
      });
      if (resClean.changed) changed = true;
      cleaned = resClean.content;
    }
    if (evicted.length > 0) {
      cleaned = insertBlockIntoSection(
        cleaned,
        ACTIVITY_HEADING,
        evicted.map((t) => `- [ ] ${t}`).join('\n'),
        { createIfNotFound: true }
      ).content;
    }
    working = cleaned;
  }
  if (!todoFound && todoLines.length > 0) {
    // 兜底：无代办节（非模板骨架的旧文件）→ 现场建节（文末追加，与日程规划补写同款语义；
    // 真实骨架恒有该节，此路径只在老文件上触发）
    working = insertBlockIntoSection(working, TODO_HEADING, todoLines.join('\n'), {
      createIfNotFound: true,
    }).content;
    changed = true;
  }

  return { content: working, changed, missing: false, evicted };
}

// ===== 模块状态：日记侧勾选快照（反向 diff 与回声抑制） =====

const TRACK_TAG = 'track';
const TODO_TAG = 'todo';
const SNAP_SEP = '\u0000';

let diarySnap = new Map<string, boolean>();
let diarySnapDate = '';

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
}

// ===== 计划 → 日记（文本权威；整节重绘） =====

/**
 * 对账一天：读同日期计划笔记（+ 年度计划 goals 定义）→ 大项/子项拆分 → 双节替换写回日记。
 * 计划缺失/为空、日记缺失/无跟踪节，一律不动日记一个字节（结果见 PlanMirrorOutcome）。
 * 写盘入日文件串行队列；快照在任务内随最终内容刷新（回声抑制的锚点）。
 */
export async function syncPlanMirror(date: string): Promise<PlanMirrorOutcome> {
  const app = getApp();
  const pf = app.vault.getAbstractFileByPath(planDailyNotePath(date)) as TFile | null;
  if (!pf) return 'missing-plan';
  let dailyMd = '';
  try {
    dailyMd = await app.vault.read(pf);
  } catch {
    return 'missing-plan';
  }
  // 年度计划只供 goals 定义（子项判定）；缺失/读失败退化为全大项，不阻断
  let annualMd = '';
  const af = app.vault.getAbstractFileByPath(planAnnualNotePath(date)) as TFile | null;
  if (af) {
    try {
      annualMd = await app.vault.read(af);
    } catch {
      annualMd = '';
    }
  }
  // 任务池（章节任务源，ADR-0297 补记）：缺失/读失败 → 代办事项只剩量化子项，不阻断
  let poolMd = '';
  const tf = app.vault.getAbstractFileByPath(planTaskPoolPath(date)) as TFile | null;
  if (tf) {
    try {
      poolMd = await app.vault.read(tf);
    } catch {
      poolMd = '';
    }
  }
  const split = buildPlanMirrorSplit(dailyMd, annualMd);
  // 代办事项 = 打卡量化子项在前 + 任务池今日到期任务在后（文本 Set 去重保序）
  const seen = new Set<string>();
  const todoRows: Array<{ text: string; checked: boolean }> = [];
  for (const r of [...split.children, ...parsePoolTasks(poolMd, date)]) {
    if (seen.has(r.text)) continue;
    seen.add(r.text);
    todoRows.push(r);
  }
  if (split.parents.length === 0 && todoRows.length === 0) return 'empty-plan';

  const path = diaryPath(date);
  const df = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!df) return 'no-diary';
  return enqueueFileTask(path, async () => {
    let existing: string;
    try {
      existing = await app.vault.read(df);
    } catch {
      clearDiarySnap();
      return 'no-diary' as const;
    }
    const res = applyMirrorSections(existing, split.parents, todoRows, parsePoolTaskTexts(poolMd));
    if (res.missing) {
      clearDiarySnap();
      return 'no-section' as const;
    }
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

/** 反向 diff：日记两节勾选态 vs 快照 → 待翻转清单（键 = 展示文本） */
export function diffDiaryFlips(
  content: string,
  snap: Map<string, boolean>
): Array<{ text: string; checked: boolean }> {
  const flips: Array<{ text: string; checked: boolean }> = [];
  const seen = new Set<string>();
  const collect = (tag: string, heading: string): void => {
    for (const r of checkboxRows(content, heading)) {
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
 * → 定点回写计划笔记。计划缺失/行匹配不上时静默放弃（快照照刷，不反复重试）。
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
  const flips = diffDiaryFlips(content, diarySnap);
  snapshotDiary(date, content);
  if (flips.length === 0) return;

  // 回写两个落点：翻转项先试任务池（章节任务），再试今日打卡（大项/量化子项）——
  // 文本不撞（章节是书名+章节名，子项含配额字样），命中即止。各自入各自文件的队列。
  const planPath = planDailyNotePath(date);
  const poolPath = planTaskPoolPath(date);
  const pf = app.vault.getAbstractFileByPath(planPath) as TFile | null;
  const tf = app.vault.getAbstractFileByPath(poolPath) as TFile | null;
  try {
    if (pf) {
      await enqueueFileTask(planPath, async () => {
        let dailyMd: string;
        try {
          dailyMd = await app.vault.read(pf);
        } catch {
          return;
        }
        let working = dailyMd;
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
    if (tf) {
      await enqueueFileTask(poolPath, async () => {
        let poolMd: string;
        try {
          poolMd = await app.vault.read(tf);
        } catch {
          return;
        }
        let working = poolMd;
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

/** vault modify 分流：日记改动走反向 diff，计划笔记改动走正向对账（各自去抖） */
function onVaultModify(file: TAbstractFile): void {
  if (!file) return;
  const today = todayStr();
  if (file.path === diaryPath(today)) {
    debounce('diaryMod', 300, () => void processDiaryModify(today));
    return;
  }
  if (file.path === planDailyNotePath(today) || file.path === planTaskPoolPath(today)) {
    // 打卡笔记 / 任务池（PlanFlow UI 勾章节任务落任务.md）→ 正向对账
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
 * vault modify（日记反向 + 计划正向）+ active-leaf-change（打开对账）。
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
