/**
 * 日记「完成情况跟踪」= PlanFlow 今日打卡的只读投影（ADR-0296，票 18）。
 *
 * 维护不变量：**日记 `## 完成情况跟踪` 小节 ≡ 同日期 PlanFlow 每日笔记「## ✅ 今日打卡」小节
 * 的保真投影**（父行顶格 + 量化子行缩进两格，父行勾选态 = 父勾或子全勾，见 core/plan-note）。
 * 手抄时代的漂移（实例行、旧勾选态、计划里没有的行）在首次对账时整节统一。
 *
 * 只读契约：对 PlanFlow 侧（每日笔记 + 年度计划）零写入——勾选权威在 PlanFlow，日记里的勾
 * 是投影，下次对账被计划状态覆盖（用户拍板，Q2）；不破 ADR-0132/票 304 只读接入。
 * 小节归属：整节归镜像——日记手加行会被清掉，要加事项去计划侧加（用户拍板，Q6）。
 *
 * 三个时机（Q4/Q9 拍板）：
 *  1. 日记建档后（daily.ts planDiary / openTodayDiary）—— 当次补齐；
 *  2. 打开日记时（workspace active-leaf-change，按文件日期对账同日期计划）—— 历史日记开一次清一次账；
 *  3. 手动命令 bz-diary-plan-sync（当天，带通知兜底）。
 * 不做实时监听：计划改了重开日记即见（unchanged 短路，重复同步零写入零噪音）。
 *
 * 写盘走 diary 域 section-write 同一条串行队列（键 = 日文件路径），与备忘录投影/写作内页互斥；
 * memo 反向同步只认 `## 代办事项` 小节，本镜像只动 `## 完成情况跟踪`，互不越界。
 */
import { moment } from 'obsidian';
import type { TFile } from 'obsidian';
import { notice } from '../core/notice';
import { getApp } from '../core/app';
import { enqueueFileTask } from '../core/storage';
import { buildPlanMirrorBlock, planAnnualNotePath, planDailyNotePath } from '../core/plan-note';
import { DIARY_DIRECTORY } from './config';
import { PLAN_TRACK_HEADING, editSectionLines } from './section-write';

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

/** 小节行与镜像块是否逐行一致（含行尾空白归一，避免尾随空行差异反复触发重写） */
function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((l, i) => l.trimEnd() === b[i]);
}

/**
 * 对账一天：读同日期计划笔记（+ 年度计划 goals 定义）→ 渲染镜像块 → 整节替换写回日记。
 * 计划缺失/为空、日记缺失/无小节，一律不动日记一个字节（结果见 PlanMirrorOutcome）。
 * 写盘入日文件串行队列；异常向上抛（调用方决定提示口径）。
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
  // 年度计划只供 goals 定义（父/子判定）；缺失/读失败退化为平铺，不阻断
  let annualMd = '';
  const af = app.vault.getAbstractFileByPath(planAnnualNotePath(date)) as TFile | null;
  if (af) {
    try {
      annualMd = await app.vault.read(af);
    } catch {
      annualMd = '';
    }
  }
  const block = buildPlanMirrorBlock(dailyMd, annualMd);
  if (block.lines.length === 0) return 'empty-plan';

  const path = diaryPath(date);
  const df = app.vault.getAbstractFileByPath(path) as TFile | null;
  if (!df) return 'no-diary';
  return enqueueFileTask(path, async () => {
    let existing: string;
    try {
      existing = await app.vault.read(df);
    } catch {
      return 'no-diary' as const;
    }
    let found = false;
    const res = editSectionLines(existing, PLAN_TRACK_HEADING, (sectionLines) => {
      found = true;
      // 原节尾若留了空行（模板空表形态），替换后保留一个空行再接后继标题
      const keepTrailingBlank = sectionLines.length > 0 && sectionLines[sectionLines.length - 1].trim() === '';
      const next = keepTrailingBlank ? [...block.lines, ''] : block.lines;
      return sameLines(sectionLines, next) ? null : next;
    });
    if (!found) return 'no-section' as const;
    if (!res.changed) return 'unchanged' as const;
    await app.vault.modify(df, res.content);
    return 'synced' as const;
  });
}

/** 手动命令回调（bz-diary-plan-sync）：对今天对账，各结果都有人话提示 */
export async function syncPlanMirrorToday(): Promise<void> {
  const date = moment().format('YYYY-MM-DD');
  try {
    const out = await syncPlanMirror(date);
    if (out === 'synced') notice(`已同步 ${date} 完成情况跟踪（来自今日计划打卡）`, 'success');
    else if (out === 'unchanged') notice('完成情况跟踪已是最新，无需同步');
    else if (out === 'missing-plan') notice(`未找到 ${date} 的今日计划笔记（PlanFlow 每日笔记），小节未动`);
    else if (out === 'empty-plan') notice('今日计划还没有打卡项，小节未动');
    else if (out === 'no-diary') notice(`${date} 日记不存在，请先建日记或日程规划`);
    else notice(`日记里没有「完成情况跟踪」小节，可先跑一次日程规划补三段`);
  } catch (e) {
    console.error('[diary-plan-mirror] 手动同步失败', e);
    notice('同步完成情况跟踪失败，请查看控制台', 'error');
  }
}

// ===== 打开日记触发（时机 2） =====

/** 日记文件名即日期：`2026-11-11.md` */
const DIARY_DATE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.md$/;

let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/** 去抖后的对账：静默路径（成功不响通知，失败只落控制台——打开日记是高频动作，别刷屏） */
function syncQuiet(date: string): void {
  void syncPlanMirror(date).catch((e) => console.error('[diary-plan-mirror] 打开对账失败', e));
}

function onActiveLeafChange(): void {
  const app = getApp();
  const f: { path: string } | null = (app.workspace as any).getActiveFile?.() ?? null;
  if (!f) return;
  const name = f.path.split('/').pop() ?? '';
  if (!DIARY_DATE_FILE_RE.test(name)) return;
  if (!f.path.startsWith(DIARY_DIRECTORY + '/')) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    syncQuiet(name.slice(0, 'YYYY-MM-DD'.length));
  }, 500);
}

/**
 * 挂「打开日记即对账」监听（main.ts onLayoutReady 调用；registerEvent 保证卸载自动清理）。
 * 首次挂载顺带对今天对一次账（Obsidian 启动若恢复了日记页签，active-leaf-change 不保证再发）。
 */
export function ensureDiaryPlanMirror(plugin: any): void {
  try {
    plugin.registerEvent(
      (plugin.app as any).workspace.on('active-leaf-change', () => onActiveLeafChange())
    );
  } catch (e) {
    /* 注册失败静默：镜像还有建档/手动两个时机兜着 */
    console.warn('[diary-plan-mirror] 打开监听注册失败', e);
    return;
  }
  syncQuiet(moment().format('YYYY-MM-DD'));
}

/** 卸载清理（main.ts onunload 调用；registerEvent 已自动摘监听，这里只收尾去抖定时器） */
export function unloadDiaryPlanMirror(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
}
