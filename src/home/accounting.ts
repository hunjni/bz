/**
 * 记账（QuickAdd 宏「消费记录」）首页接入层（ADR-0292）。
 *
 * 边界（ADR-0292 全文）：QuickAdd 宏是记账功能与数据的**唯一写者**——功能全在 vault 的
 * `CONFIG/SCRIPTS/记账/记账.js`（宏主菜单：记账/数据报告/现有资金/清除），bz 不做录入 UI，
 * 本模块只做两件事：
 *  1. **只读**总账 `记账总账.json`：供首页磁贴计数 / 快照卡 / 时间线聚合
 *     （fileIfExists + readJsonIfExists 裸路径——不能用 jsonFileStore，它缺文件会自动建）；
 *  2. 命令转发 `bz-home-accounting-run`：运行时按选择器名解析 QuickAdd 注册的命令——
 *     `quickadd:choice:<uuid>` 的 uuid 是用户机器本地的（重建宏就变），不能写死进仓库。
 *
 * 两个时间口径（ADR-0292，分家不混用）：`timestamp` = **记账动作日**（磁贴笔数/时间线
 * 聚合/自动打卡）；`date` = **消费发生日**（可补记；快照卡「今日消费/本月支出」）。
 * `cancelled` 记录是「已撤销」，任何口径都不计。
 */
import type { App } from 'obsidian';
import { notice } from '../core/notice';
import { localDayKey } from '../core/utils';
import { fileIfExists, readJsonIfExists } from '../recap/aggregate';

/** QuickAdd 记账宏的数据文件（脚本侧写死路径的镜像；唯一写者在宏，本侧只读） */
export const LEDGER_PATH = 'CONFIG/SCRIPTS/记账/记账总账.json';
/** QuickAdd 选择器名（vault 的 data.json：「日常时间记录 → 消费记录」） */
export const ACCOUNTING_CHOICE_NAME = '消费记录';

/** 总账记录的最小读取面（字段缺省容忍：宏侧 schema 演进不炸首页） */
export interface LedgerRecord {
  /** 消费发生日 'YYYY-MM-DD'（可补记；快照卡金额口径） */
  date?: unknown;
  /** 记账动作时刻（ISO 串；磁贴笔数/时间线/自动打卡口径） */
  timestamp?: unknown;
  /** '收入' | '支出' */
  category?: unknown;
  itemName?: unknown;
  /** 实付金额（缺了退 totalPrice） */
  amount?: unknown;
  totalPrice?: unknown;
  cancelled?: unknown;
}

/**
 * 读总账记录（只读契约）：文件缺失 / 坏 JSON / `records` 不是数组 → null——
 * 「没接过记账」与「读不了」同口径静默回落（磁贴回落副题、卡片整卡不出、时间线零事件）。
 */
export async function readLedgerRecords(app: App): Promise<LedgerRecord[] | null> {
  try {
    if (!fileIfExists(app, LEDGER_PATH)) return null;
    const json = (await readJsonIfExists(app, LEDGER_PATH)) as { records?: unknown } | undefined;
    if (!json || !Array.isArray(json.records)) return null;
    return json.records as LedgerRecord[];
  } catch {
    return null;
  }
}

/* ---------- 纯函数（node 可测；两个时间口径在这里分家） ---------- */

/** 计入任何统计：未取消（cancelled = 已撤销，钱的任何口径都不算） */
export function isCountable(r: LedgerRecord): boolean {
  return !!r && typeof r === 'object' && r.cancelled !== true;
}

/** 实付金额：amount 优先、缺了退 totalPrice；非有限数 → 0 */
export function recordAmount(r: LedgerRecord): number {
  const n = Number(r?.amount ?? r?.totalPrice);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

/** 记账动作时刻（毫秒；timestamp 缺失/不可解析 → null，宁缺勿假） */
export function actionTsOf(r: LedgerRecord): number | null {
  const raw = r?.timestamp;
  const t = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** 记账动作日 'YYYY-MM-DD'（timestamp → 本地日键；拿不到 → null） */
export function actionDayOf(r: LedgerRecord): string | null {
  const t = actionTsOf(r);
  return t === null ? null : localDayKey(t);
}

/** 消费发生日 'YYYY-MM-DD'（date 字段须是合法日串；补记的历史消费归它发生那天） */
export function spendDayOf(r: LedgerRecord): string | null {
  const s = typeof r?.date === 'string' ? r.date.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/** 某动作日的记账笔数（cancelled 不计） */
export function countActionDay(records: LedgerRecord[], day: string): number {
  let n = 0;
  for (const r of records) {
    if (isCountable(r) && actionDayOf(r) === day) n++;
  }
  return n;
}

/** 某消费日的支出合计（category==='支出'；cancelled 不计） */
export function sumSpendOnDay(records: LedgerRecord[], day: string): number {
  let sum = 0;
  for (const r of records) {
    if (isCountable(r) && String(r?.category ?? '') === '支出' && spendDayOf(r) === day) {
      sum += recordAmount(r);
    }
  }
  return sum;
}

/** 某消费月的支出合计（'YYYY-MM' 前缀匹配；cancelled 不计） */
export function sumSpendInMonth(records: LedgerRecord[], yearMonth: string): number {
  let sum = 0;
  for (const r of records) {
    const day = spendDayOf(r);
    if (isCountable(r) && String(r?.category ?? '') === '支出' && day !== null && day.slice(0, 7) === yearMonth) {
      sum += recordAmount(r);
    }
  }
  return sum;
}

/** 最近 n 笔（按动作时刻降序；cancelled 不计；无时刻的记录不进） */
export function recentRecords(records: LedgerRecord[], n: number): LedgerRecord[] {
  return records
    .filter((r) => isCountable(r) && actionTsOf(r) !== null)
    .sort((a, b) => actionTsOf(b)! - actionTsOf(a)!)
    .slice(0, Math.max(0, n));
}

/** 按记账动作日聚合（时间线一天一条用；cancelled 不计）：
 *  天键 → { ts: 当天最后一笔时刻, count, spend（这天记下的支出合计）, income（收入合计） }。
 *  时间线报的是「这天记了什么」（动作口径）——补记的历史消费归它发生那天的快照卡，两边不混。 */
export function aggregateByActionDay(
  records: LedgerRecord[],
): Map<string, { ts: number; count: number; spend: number; income: number }> {
  const perDay = new Map<string, { ts: number; count: number; spend: number; income: number }>();
  for (const r of records) {
    if (!isCountable(r)) continue;
    const ts = actionTsOf(r);
    if (ts === null) continue;
    const day = localDayKey(ts);
    const cur = perDay.get(day);
    const amount = recordAmount(r);
    if (cur) {
      cur.count += 1;
      if (ts > cur.ts) cur.ts = ts;
      if (String(r.category ?? '') === '支出') cur.spend += amount;
      else if (String(r.category ?? '') === '收入') cur.income += amount;
    } else {
      perDay.set(day, {
        ts,
        count: 1,
        spend: String(r.category ?? '') === '支出' ? amount : 0,
        income: String(r.category ?? '') === '收入' ? amount : 0,
      });
    }
  }
  return perDay;
}

/* ---------- 命令转发（bz-home-accounting-run 的本体） ---------- */

/** 宏主菜单四项的子功能直达名（与脚本侧 mainFunctions 同字——脚本按字认领，别改字面） */
export type AccountingSubFlow = '记账' | '数据报告' | '现有资金' | '清除历史数据';
/** 脚本侧直达钩子读的标记键（globalThis；脚本 accountingMain 头部读完即清） */
export const ACCOUNTING_SUB_FLAG = '__BZ_ACCOUNTING_SUB__';

/**
 * 运行时解析 QuickAdd 注册的消费记录命令：QuickAdd 给 `command: true` 的选择器注册
 * `quickadd:choice:<uuid>`（uuid 机器本地随机），命令名 = 选择器名（Obsidian addCommand
 * 在面板显示时带插件名前缀「QuickAdd: …」）。精确前缀名优先，退而求其次认「名字以
 * 选择器名收尾」的那条；QuickAdd 未启用 / 宏不在 → null。
 */
export function resolveAccountingCommand(app: App): string | null {
  const cmds = (app as { commands?: { commands?: Record<string, { name?: string }> } })?.commands?.commands;
  if (!cmds) return null;
  const exact = `QuickAdd: ${ACCOUNTING_CHOICE_NAME}`;
  let loose: string | null = null;
  for (const [id, c] of Object.entries(cmds)) {
    if (!id.startsWith('quickadd:choice:')) continue;
    const name = String(c?.name ?? '').trim();
    if (name === exact) return id;
    if (!loose && name.endsWith(ACCOUNTING_CHOICE_NAME)) loose = id;
  }
  return loose;
}

/**
 * 磁贴 / 命令面板 / 右键菜单共用入口：转发 QuickAdd 消费记录宏（解析不到出通知，不崩）。
 * 带 `sub` = 子功能直达（首页右键四项，ADR-0292 补记）：执行前先放
 * `globalThis.__BZ_ACCOUNTING_SUB__`，宏主入口（记账.js accountingMain 头部钩子）读到即
 * 跳过主菜单直进对应子功能（脚本读完即清；**未打补丁的旧脚本无视标记，回落主菜单**——
 * 优雅降级，bz 侧无需感知脚本版本）。转发失败时把还没被读走的标记撤掉，免得下一次
 * 开主菜单被旧标记劫持进子功能。
 */
export function runAccounting(app: App, sub?: AccountingSubFlow): void {
  const id = resolveAccountingCommand(app);
  if (!id) {
    notice('没找到 QuickAdd 的「消费记录」命令，请确认 QuickAdd 已启用且宏存在', 'warning');
    return;
  }
  if (sub) (globalThis as Record<string, unknown>)[ACCOUNTING_SUB_FLAG] = sub;
  const clearStaleFlag = (): void => {
    if (!sub) return;
    const g = globalThis as Record<string, unknown>;
    if (g[ACCOUNTING_SUB_FLAG] === sub) g[ACCOUNTING_SUB_FLAG] = undefined;
  };
  try {
    const ret = (app as unknown as { commands: { executeCommandById(id: string): unknown } }).commands.executeCommandById(id);
    if (ret && typeof (ret as Promise<unknown>).catch === 'function') {
      void (ret as Promise<unknown>).catch(() => {
        clearStaleFlag();
        notice('记账程序没能启动', 'warning');
      });
    }
  } catch {
    clearStaleFlag();
    notice('记账程序没能启动', 'warning');
  }
}
