/**
 * 旧总账导入（ADR-0304 决策 2）：QuickAdd 宏的 记账总账.json → storage/accounting.json。
 *
 * 语义 = **幂等并集合并**，不是迁移清空：
 *  - 流水/资金变动/待扣款按 `id` 去重补缺——重跑安全（宏退役前漏记的几笔再导一次不重复）；
 *  - 账户余额与持仓**只在首次导入**（bz 无任何数据）时搬；重跑不动余额——旧账新流水的
 *    余额效果宁可缺、不可盖（bz 侧切换后的变动是更新的事实），缺口由总览「调整余额」补；
 *  - 旧总账冻结：只读一次（fileIfExists + readJsonIfExists 裸路径，缺失不建文件），
 *    绝不写 `CONFIG/SCRIPTS/记账/` 下任何字节。
 * 导入口径消毒：'undefined'/'null' 字符串值剥成缺失（旧数据实测 paymentPlatform/spendingType 有残留）。
 */
import { fileIfExists, readJsonIfExists } from '../recap/aggregate';
import { mutateAccounting } from './data';
import type {
  AccountingData,
  AccountingRecord,
  PendingDeduction,
  StockPosition,
  TransferRecord,
} from './types';

/** QuickAdd 记账宏的数据文件（只读导入源；宏是它唯一写者，冻结后无人写） */
export const LEGACY_LEDGER_PATH = 'CONFIG/SCRIPTS/记账/记账总账.json';

/* ---------- 消毒（纯函数） ---------- */

/** 旧数据的字符串脏值：'undefined'/'null'/空串 → undefined（宏模板字符串落盘的残留） */
export function cleanStr(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim();
  if (!s || s === 'undefined' || s === 'null') return undefined;
  return s;
}

/** 旧数据的数字脏值：非有限数 → undefined */
export function cleanNum(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function cleanRecord(r: Record<string, unknown>): AccountingRecord {
  const out: AccountingRecord = { id: String(r.id) };
  const s = (k: string): void => {
    const v = cleanStr(r[k]);
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  };
  const n = (k: string): void => {
    const v = cleanNum(r[k]);
    if (v !== undefined) (out as unknown as Record<string, unknown>)[k] = v;
  };
  (['timestamp', 'date', 'category', 'itemName', 'subCategory', 'place', 'paymentPlatform', 'paymentMethod', 'paymentChannel', 'spendingType', 'notes', 'deductedDate', 'deductedAccount', 'cancelledDate', 'cancelReason'] as const).forEach(s);
  (['unitPrice', 'totalPrice', 'amount'] as const).forEach(n);
  if (r.isDelayedPayment === true) out.isDelayedPayment = true;
  if (r.deducted === true) out.deducted = true;
  if (r.cancelled === true) out.cancelled = true;
  if (r.installmentInfo && typeof r.installmentInfo === 'object') out.installmentInfo = r.installmentInfo as AccountingRecord['installmentInfo'];
  if (r.stockTransaction && typeof r.stockTransaction === 'object') out.stockTransaction = r.stockTransaction as AccountingRecord['stockTransaction'];
  return out;
}

function cleanTransfer(r: Record<string, unknown>): TransferRecord | null {
  const id = typeof r.id === 'string' ? r.id : '';
  if (!id) return null;
  const t: TransferRecord = {
    id,
    timestamp: cleanStr(r.timestamp) ?? '',
    date: cleanStr(r.date) ?? '',
    fromAccount: cleanStr(r.fromAccount) ?? '',
    toAccount: cleanStr(r.toAccount) ?? '',
    amount: cleanNum(r.amount) ?? 0,
    type: 'record',
  };
  const type = cleanStr(r.type);
  if (type) t.type = type as TransferRecord['type'];
  const notes = cleanStr(r.notes);
  if (notes !== undefined) t.notes = notes;
  if (typeof r.recordId === 'string' && r.recordId) t.recordId = r.recordId;
  const fb = cleanNum(r.fromAccountBalance);
  if (fb !== undefined) t.fromAccountBalance = fb;
  const tb = cleanNum(r.toAccountBalance);
  if (tb !== undefined) t.toAccountBalance = tb;
  return t;
}

function cleanPending(r: Record<string, unknown>): PendingDeduction | null {
  const id = typeof r.id === 'string' ? r.id : '';
  if (!id) return null;
  const status = r.status === 'deducted' || r.status === 'cancelled' ? r.status : 'pending';
  const p: PendingDeduction = {
    id,
    recordId: typeof r.recordId === 'string' ? r.recordId : '',
    date: cleanStr(r.date) ?? '',
    itemName: cleanStr(r.itemName) ?? '',
    amount: cleanNum(r.amount) ?? 0,
    paymentMethod: cleanStr(r.paymentMethod) ?? '未知',
    createdAt: cleanStr(r.createdAt) ?? '',
    status,
  };
  (['category', 'subCategory', 'place', 'notes', 'spendingType', 'deductedDate', 'deductedAccount', 'cancelledDate', 'cancelReason'] as const).forEach((k) => {
    const v = cleanStr(r[k]);
    if (v !== undefined) (p as unknown as Record<string, unknown>)[k] = v;
  });
  if (r.installmentInfo && typeof r.installmentInfo === 'object') p.installmentInfo = r.installmentInfo as PendingDeduction['installmentInfo'];
  return p;
}

/** 旧总账顶层形状（只取导入要用的段；其余——settings/budgets/派生缓存——不进 bz） */
export interface LegacyLedger {
  records?: unknown[];
  transferRecords?: unknown[];
  pendingDeductions?: unknown[];
  currentAssets?: Record<string, unknown>;
  stockPositions?: { stocks?: Record<string, unknown> } | null;
  categories?: { 收入?: string[]; 支出?: string[] } | null;
  shoppingSubcategories?: Record<string, string[]> | null;
  spendingTypes?: unknown[] | null;
}

/* ---------- 并集合并（纯函数，node 可测） ---------- */

export interface MergeResult {
  data: AccountingData;
  addedRecords: number;
  addedTransfers: number;
  addedPendings: number;
  /** 首次导入（bz 原来无任何数据）= 余额与持仓也搬 */
  firstImport: boolean;
  /** 重跑时旧账里有比上次导入新的流水（余额没跟着搬，UI 据此提示） */
  legacyHasNewer: boolean;
}

/** id 并集合并：把 legacy 的干净条目补进 current（已有 id 原样保留，绝不清空 bz 侧数据） */
export function mergeLegacy(current: AccountingData, legacy: LegacyLedger): MergeResult {
  const firstImport = current.records.length === 0 && current.transferRecords.length === 0 && current.pendingDeductions.length === 0;

  const data: AccountingData = {
    ...current,
    records: [...current.records],
    transferRecords: [...current.transferRecords],
    pendingDeductions: [...current.pendingDeductions],
  };

  // --- 流水（按 id 补缺） ---
  const haveRecords = new Set(data.records.map((r) => r.id));
  let addedRecords = 0;
  for (const raw of legacy.records ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const rec = cleanRecord(raw as unknown as Record<string, unknown>);
    if (haveRecords.has(rec.id)) continue;
    haveRecords.add(rec.id);
    data.records.push(rec);
    addedRecords++;
  }

  // --- 资金变动（按 id 补缺） ---
  const haveTransfers = new Set(data.transferRecords.map((t) => t.id));
  let addedTransfers = 0;
  for (const raw of legacy.transferRecords ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const t = cleanTransfer(raw as Record<string, unknown>);
    if (!t || haveTransfers.has(t.id)) continue;
    haveTransfers.add(t.id);
    data.transferRecords.push(t);
    addedTransfers++;
  }

  // --- 待扣款（按 id 补缺） ---
  const havePendings = new Set(data.pendingDeductions.map((p) => p.id));
  let addedPendings = 0;
  for (const raw of legacy.pendingDeductions ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const p = cleanPending(raw as unknown as Record<string, unknown>);
    if (!p || havePendings.has(p.id)) continue;
    havePendings.add(p.id);
    data.pendingDeductions.push(p);
    addedPendings++;
  }

  // --- 重跑检测：旧账里有比上次导入新的流水 ---
  const importedAtTs = data.importedAt ? Date.parse(data.importedAt) : NaN;
  let legacyHasNewer = false;
  if (!firstImport && Number.isFinite(importedAtTs)) {
    for (const r of data.records.slice(data.records.length - addedRecords)) {
      const ts = r.timestamp ? Date.parse(r.timestamp) : NaN;
      if (Number.isFinite(ts) && ts > importedAtTs) {
        legacyHasNewer = true;
        break;
      }
    }
  }

  // --- 余额与持仓：只在首次导入搬（重跑不动，见文件头） ---
  if (firstImport) {
    const accounts: Record<string, number> = {};
    for (const [name, v] of Object.entries(legacy.currentAssets ?? {})) {
      const n = cleanNum(v);
      if (n !== undefined) accounts[name] = n;
    }
    data.accounts = accounts;
    const stocks: Record<string, StockPosition> = {};
    const rawStocks = legacy.stockPositions?.stocks ?? {};
    for (const [key, v] of Object.entries(rawStocks)) {
      if (v && typeof v === 'object') stocks[key] = v as unknown as StockPosition;
    }
    data.stocks = stocks;
    if (legacy.categories?.收入?.length || legacy.categories?.支出?.length) {
      data.categories = {
        收入: legacy.categories.收入 ?? [],
        支出: legacy.categories.支出 ?? [],
      };
    }
    if (legacy.shoppingSubcategories) data.subcategories = { ...legacy.shoppingSubcategories };
    if (legacy.spendingTypes?.length) {
      const types = legacy.spendingTypes.map((t) => cleanStr(t)).filter((t): t is string => !!t);
      if (types.length) data.spendingTypes = types;
    }
  }

  data.importedAt = new Date().toISOString();
  return { data, addedRecords, addedTransfers, addedPendings, firstImport, legacyHasNewer };
}

/* ---------- IO 缝（唯一读旧总账的地方） ---------- */

/** 读旧总账（只读契约）：文件缺失 / 坏 JSON → null（「没接过记账」与「读不了」同口径） */
export async function readLegacyLedger(app: import('obsidian').App): Promise<LegacyLedger | null> {
  try {
    if (!fileIfExists(app, LEGACY_LEDGER_PATH)) return null;
    const json = (await readJsonIfExists(app, LEGACY_LEDGER_PATH)) as LegacyLedger | undefined;
    return json && typeof json === 'object' ? json : null;
  } catch {
    return null;
  }
}

/** 导入结果（UI 通知用） */
export interface ImportOutcome extends MergeResult {}

/**
 * 旧总账 → bz 存储：串行段内并集合并（幂等可重跑，见文件头）。
 * 旧总账缺失 → null（无话可说）；写盘的是 bz 自己的 accounting.json，旧文件零触碰。
 */
export async function runLegacyImport(
  app: import('obsidian').App,
  legacy?: LegacyLedger | null
): Promise<ImportOutcome | null> {
  const source = legacy === undefined ? await readLegacyLedger(app) : legacy;
  if (!source) return null;
  return mutateAccounting((current) => {
    const res = mergeLegacy(current, source);
    Object.assign(current, res.data);
    return res;
  });
}
