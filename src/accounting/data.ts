/**
 * 记账域数据层（ADR-0304）：storage/accounting.json 唯一属主。
 *
 * jsonFileStore（缺失建初始值、损坏留档重建）+ enqueueFileTask（同文件读改写串行，
 * D1 可靠写契约原语 1）——所有「读→改→写」必须走 mutateAccounting，别裸 read+write。
 * 路径经 storageFile('accounting.json')（ADR-0270 数据根；init 可覆写 base 供测试）。
 */
import { storageFile, jsonFileStore, enqueueFileTask } from '../core/storage';
import type { JsonFileStore } from '../core/storage';
import { fileIfExists, readJsonIfExists } from '../recap/aggregate';
import { emptyAccountingData } from './types';
import type { AccountingData } from './types';

/** 数据文件名（storage 根下；与旧总账 CONFIG/SCRIPTS/记账/记账总账.json 零混淆） */
const DATA_FILE = 'accounting.json';

let filePath: string | null = null;
let store: JsonFileStore<AccountingData> | null = null;

/** 初始化（幂等；base 供测试/特殊数据根覆写）。不传 base = storageDir() 现算。 */
export function initAccountingStore(base?: string): void {
  const p = base ?? storageFile(DATA_FILE);
  if (store && filePath === p) return;
  filePath = p;
  store = jsonFileStore<AccountingData>(p, { defaultValue: emptyAccountingData });
}

function ensureStore(): JsonFileStore<AccountingData> {
  if (!store) initAccountingStore();
  return store!;
}

/** 数据文件路径（设置面板展示用） */
export function accountingFilePath(): string {
  if (!filePath) initAccountingStore();
  return filePath!;
}

/** 读取（缺失/损坏由 store 兜底：建初始值 / 留档重建） */
export async function loadAccounting(): Promise<AccountingData> {
  return ensureStore().read();
}

/** 整体写（一般别直接用——走 mutateAccounting 保证串行） */
export async function saveAccounting(data: AccountingData): Promise<void> {
  await ensureStore().write(data);
}

/**
 * 串行读改写：任务里拿到读到的现值，改完返回（数据层内部已整体写回）。
 * 任务抛错只上抛该调用方，不写盘、不堵队列。
 */
export async function mutateAccounting<T>(fn: (data: AccountingData) => T | Promise<T>): Promise<T> {
  const s = ensureStore();
  return enqueueFileTask(accountingFilePath(), async () => {
    const current = await s.read();
    const result = await fn(current);
    await s.write(current);
    return result;
  });
}

/** 形状兜底：载入后把缺段补齐（导入/手改文件后的自愈；不深改条目内容） */
export function normalizeAccountingData(data: AccountingData): AccountingData {
  const base = emptyAccountingData();
  return {
    ...base,
    ...data,
    records: Array.isArray(data?.records) ? data.records : [],
    transferRecords: Array.isArray(data?.transferRecords) ? data.transferRecords : [],
    pendingDeductions: Array.isArray(data?.pendingDeductions) ? data.pendingDeductions : [],
    accounts: data?.accounts && typeof data.accounts === 'object' ? data.accounts : {},
    stocks: data?.stocks && typeof data.stocks === 'object' ? data.stocks : {},
    categories: {
      收入: Array.isArray(data?.categories?.收入) ? data.categories.收入 : base.categories.收入,
      支出: Array.isArray(data?.categories?.支出) ? data.categories.支出 : base.categories.支出,
    },
    subcategories: data?.subcategories && typeof data.subcategories === 'object' ? data.subcategories : {},
    spendingTypes: Array.isArray(data?.spendingTypes) && data.spendingTypes.length ? data.spendingTypes : base.spendingTypes,
    customMethods: Array.isArray(data?.customMethods) ? data.customMethods : [],
  };
}

/* ---------- 只读读缝（首页采集链用；绝不建文件） ---------- */

/**
 * 只读载入（jsonFileStore 的 read 缺失会建初始值文件——首页 river 采集的只读契约
 * 不允许这个副作用，所以采集链走 fileIfExists + readJsonIfExists 裸路径，
 * 与旧 ADR-0292 读总账同款口径：缺失/坏 JSON → null，磁贴回落副题、卡片整卡不出）。
 */
export async function readAccountingIfExists(app: import('obsidian').App): Promise<AccountingData | null> {
  try {
    const p = accountingFilePath();
    if (!fileIfExists(app, p)) return null;
    const json = (await readJsonIfExists(app, p)) as AccountingData | undefined;
    if (!json || typeof json !== 'object') return null;
    return normalizeAccountingData(json);
  } catch {
    return null;
  }
}
