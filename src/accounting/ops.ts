/**
 * 记账资金动作（ADR-0305；语义对照 QuickAdd 宏逐条移植，宏名 → 本域函数）：
 *  - addRecord        ← addRecord（宏 记账.js:525）：延迟扣款判定 → 待扣款拆条（分期按期数），
 *                       即时支付先验余额再扣款并写变动；
 *  - transferFunds    ← transferAssets（宏 :1490）：验余额 → 双账户挪 → 'transfer' 变动；
 *  - adjustBalance    ← quickSetCurrentAssets（宏 :1181）：调余额 + 'quick_adjust' 变动 + 对账记录条目；
 *  - deductPendings   ← processSingleDeduction / processBatchDeductions（宏 :3197/:3361）：
 *                       选账户扣余额 → 待扣与原流水回填 deducted → 'delayed_deduction'/'batch_delayed_deduction' 变动；
 *  - cancelPending    ← cancelSingleDeduction（宏 :3713）：待扣标 cancelled，不动余额；
 *  - deleteRecord     ← clearSingleRecord + reverseAssetBalance（宏 :915/:350）：
 *                       删流水 + 回滚余额/持仓 + 清关联待扣。
 *
 * 纪律：每个动作整体进 mutateAccounting 串行段（读→改→写一气呵成）；支出侧余额不足在
 * 动**任何数据之前**先抛（宏是先落记录再验余额、失败留下孤记录——bz 不抄这个 bug）。
 */
import { mutateAccounting } from './data';
import { isInvestmentRecord } from './stats';
import { DELAYED_PAYMENT_METHODS } from './types';
import type {
  AccountMap,
  AccountingData,
  AccountingRecord,
  PendingDeduction,
  StockPosition,
  TransferRecord,
} from './types';

/** 记录/变动/待扣共用的短 id（宏 generateId 同款形态：时间+随机 base36，20 字） */
export function genId(now = Date.now()): string {
  let s = now.toString(36);
  const rnd = 'abcdefghijklmnopqrstuvwxyz0123456789';
  while (s.length < 20) s += rnd[Math.floor(Math.random() * rnd.length)];
  return s;
}

/** 本地日 'YYYY-MM-DD' */
export function todayKey(d = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 是否延迟扣款支付方式（与宏逐字对齐，见 types.DELAYED_PAYMENT_METHODS） */
export function isDelayedMethod(method?: string): boolean {
  return !!method && (DELAYED_PAYMENT_METHODS as readonly string[]).includes(method);
}

/* ---------- 自定义项（录入「＋ 自定义…」，永久保留，2026-11-28 用户要求） ---------- */

function cleanCustomName(raw: string): string {
  const s = (raw ?? '').trim();
  if (!s) throw new Error('名字不能为空');
  if (s.length > 30) throw new Error('名字太长了（30 字以内）');
  return s;
}

/** 新增自定义主分类（收入/支出各自一册） */
export async function addCustomCategory(mode: '支出' | '收入', raw: string): Promise<string> {
  const name = cleanCustomName(raw);
  return mutateAccounting((data) => {
    const list = data.categories[mode];
    if (!list.includes(name)) list.push(name);
    return name;
  });
}

/** 新增自定义子分类（挂主分类下；下次联想即见） */
export async function ensureSubcategory(main: string, raw: string): Promise<string> {
  const name = cleanCustomName(raw);
  return mutateAccounting((data) => {
    const list = data.subcategories[main] ?? [];
    if (!list.includes(name)) data.subcategories[main] = [...list, name];
    return name;
  });
}

/** 新增自定义支付方式（如「拼多多月付」；不在延迟扣款清单里 = 即时支付，走资金账户） */
export async function addCustomMethod(raw: string): Promise<string> {
  const name = cleanCustomName(raw);
  return mutateAccounting((data) => {
    data.customMethods = data.customMethods ?? [];
    if (!data.customMethods.includes(name) && !(DELAYED_PAYMENT_METHODS as readonly string[]).includes(name)) {
      data.customMethods.push(name);
    }
    return name;
  });
}

/** 新增自定义资金账户（真账户：余额 0 起步，转账/调余额/总览口径与普通账户一致） */
export async function addCustomAccount(raw: string): Promise<string> {
  const name = cleanCustomName(raw);
  return mutateAccounting((data) => {
    if (data.accounts[name] === undefined) data.accounts[name] = 0;
    return name;
  });
}

/* ---------- 录入 ---------- */

export interface NewRecordInput {
  date: string; // 'YYYY-MM-DD'（发生日，可补记）
  category: '支出' | '收入';
  itemName: string;
  amount: number;
  subCategory?: string;
  unitPrice?: number;
  totalPrice?: number;
  place?: string;
  paymentPlatform?: string;
  paymentMethod?: string;
  paymentChannel?: string;
  spendingType?: string;
  notes?: string;
  /** 免息分期（仅分期付款）：录入即按期数拆成多条待扣款 */
  installment?: { period: number; amountPerPeriod: number };
  stockTransaction?: AccountingRecord['stockTransaction'];
}

/** 资金变动行构造（余额快照随写随记，与宏同形） */
function transferOf(
  data: AccountingData,
  base: Omit<TransferRecord, 'fromAccountBalance' | 'toAccountBalance'>
): TransferRecord {
  const t: TransferRecord = { ...base };
  if (t.fromAccount !== '外部') t.fromAccountBalance = data.accounts[t.fromAccount] ?? 0;
  else t.fromAccountBalance = '外部';
  if (t.toAccount !== '外部') t.toAccountBalance = data.accounts[t.toAccount] ?? 0;
  else t.toAccountBalance = '外部';
  return t;
}

function applyBalance(data: AccountingData, account: string, delta: number): void {
  data.accounts[account] = (data.accounts[account] ?? 0) + delta;
}

/** 记一笔。余额不足（即时支出）抛 Error，任何数据不落。 */
export async function addRecord(input: NewRecordInput): Promise<AccountingRecord> {
  if (!input.date || !input.itemName || !input.category || !Number.isFinite(input.amount) || input.amount === 0) {
    throw new Error('日期、物品名、收支与金额都是必填');
  }
  const delayed = isDelayedMethod(input.paymentMethod);
  const ts = new Date().toISOString();
  const id = genId();

  return mutateAccounting((data) => {
    // --- 先验后写：即时支出要求账户余额足够（收入/延迟扣款不验） ---
    if (!delayed && input.category === '支出') {
      const account = input.paymentChannel || input.paymentMethod || '';
      if (account && !(data.accounts[account] !== undefined && data.accounts[account] >= input.amount)) {
        const bal = data.accounts[account] ?? 0;
        throw new Error(`资金账户「${account}」余额不足（当前 ${(bal).toFixed(2)}，需 ${input.amount.toFixed(2)}）`);
      }
    }

    const record: AccountingRecord = {
      id,
      timestamp: ts,
      date: input.date,
      category: input.category,
      itemName: input.itemName,
      subCategory: input.subCategory,
      unitPrice: input.unitPrice,
      totalPrice: input.totalPrice,
      amount: input.amount,
      place: input.place,
      paymentPlatform: input.paymentPlatform,
      paymentMethod: input.paymentMethod,
      paymentChannel: input.paymentChannel,
      spendingType: input.spendingType ?? undefined,
      notes: input.notes ?? '',
      isDelayedPayment: delayed,
      deducted: false,
      deductedDate: null,
      deductedAccount: null,
      cancelled: false,
      cancelledDate: null,
      cancelReason: null,
      installmentInfo: input.installment
        ? { type: '免息分期', period: input.installment.period, amountPerPeriod: input.installment.amountPerPeriod }
        : null,
      stockTransaction: input.stockTransaction ?? null,
    };
    data.records.push(record);

    // 股票交易：持仓表联动（宏 buyStock/sellStock 同式；现金侧走下面的即时扣/入账路径——
    // 股票买卖的 paymentChannel 就是「股票」账户）。卖出按均价减仓，清仓删键。
    if (record.stockTransaction) {
      const tx = record.stockTransaction;
      const key = `${tx.stockCode}-${tx.stockName}`;
      const cur = data.stocks[key];
      if (tx.type === 'buy') {
        const qty = (cur?.totalQuantity ?? 0) + (tx.quantity ?? 0);
        const cost = (cur?.totalCost ?? 0) + (tx.totalAmount ?? input.amount);
        data.stocks[key] = {
          stockCode: tx.stockCode,
          stockName: tx.stockName,
          totalQuantity: qty,
          totalCost: cost,
          averageCost: qty > 0 ? cost / qty : 0,
          purchaseHistory: cur?.purchaseHistory ?? [],
        };
      } else {
        const qty = (cur?.totalQuantity ?? 0) - (tx.quantity ?? 0);
        if (qty <= 0) delete data.stocks[key];
        else if (cur) {
          const soldCost = cur.averageCost * (tx.quantity ?? 0);
          data.stocks[key] = {
            ...cur,
            totalQuantity: qty,
            totalCost: cur.totalCost - soldCost,
          };
        }
      }
    }

    if (!delayed) {
      // 即时支付：收入进账 / 支出扣款（方向与账户口径与宏一致），写 'record' 变动
      const account =
        input.category === '收入' ? input.place || input.paymentChannel || '' : input.paymentChannel || input.paymentMethod || '';
      if (account) {
        const delta = input.category === '收入' ? input.amount : -input.amount;
        applyBalance(data, account, delta);
        data.transferRecords.push(
          transferOf(data, {
            id: genId(),
            timestamp: ts,
            date: input.date,
            fromAccount: input.category === '收入' ? '外部' : account,
            toAccount: input.category === '收入' ? account : '外部',
            amount: Math.abs(input.amount),
            notes: `记账${input.category}: ${input.itemName}${input.subCategory ? ' - ' + input.subCategory : ''}`,
            type: 'record',
            recordId: record.id,
          })
        );
      }
    } else {
      // 延迟扣款：进待扣列表（免息分期按期数拆条，宏同形）
      const mkPending = (itemName: string, amount: number, inst?: PendingDeduction['installmentInfo']): PendingDeduction => ({
        id: genId(),
        recordId: record.id,
        date: input.date,
        itemName,
        amount,
        paymentMethod: input.paymentMethod ?? '未知',
        category: input.category,
        subCategory: input.subCategory,
        place: input.place,
        notes: input.notes,
        spendingType: input.spendingType,
        createdAt: ts,
        status: 'pending',
        deductedDate: null,
        deductedAccount: null,
        cancelledDate: null,
        cancelReason: null,
        installmentInfo: inst ?? null,
      });
      if (input.installment) {
        const n = Math.max(1, Math.floor(input.installment.period));
        for (let i = 1; i <= n; i++) {
          data.pendingDeductions.push(
            mkPending(`${input.itemName} (第${i}期/共${n}期)`, input.installment.amountPerPeriod, {
              type: '免息分期',
              period: n,
              current: i,
              total: n,
              totalAmount: input.amount,
            })
          );
        }
      } else {
        data.pendingDeductions.push(mkPending(input.itemName, input.amount));
      }
    }

    // 智能默认（按收支分册记「上次用的值」）
    const slot = input.category === '收入' ? 'income' : 'expense';
    data.lastUsed = data.lastUsed ?? {};
    data.lastUsed[slot] = {
      subCategory: input.subCategory,
      paymentMethod: input.paymentMethod,
      paymentChannel: input.paymentChannel,
      spendingType: input.spendingType,
    };
    return record;
  });
}

/* ---------- 转账 / 调余额 ---------- */

export interface TransferInput {
  from: string;
  to: string;
  amount: number;
  date?: string;
  notes?: string;
}

/** 账户间转账。余额不足抛 Error。 */
export async function transferFunds(input: TransferInput): Promise<TransferRecord> {
  if (!input.from || !input.to || input.from === input.to) throw new Error('转出与转入必须是两个不同账户');
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('转账金额必须为正数');
  const ts = new Date().toISOString();
  const date = input.date || todayKey();
  return mutateAccounting((data) => {
    const bal = data.accounts[input.from] ?? 0;
    if (bal < input.amount) {
      throw new Error(`「${input.from}」余额不足（当前 ${bal.toFixed(2)}，需 ${input.amount.toFixed(2)}）`);
    }
    applyBalance(data, input.from, -input.amount);
    applyBalance(data, input.to, input.amount);
    const t = transferOf(data, {
      id: genId(),
      timestamp: ts,
      date,
      fromAccount: input.from,
      toAccount: input.to,
      amount: input.amount,
      notes: input.notes || '',
      type: 'transfer',
    });
    data.transferRecords.push(t);
    return t;
  });
}

export interface AdjustInput {
  account: string;
  /** 调整后的余额 */
  newBalance: number;
  itemName?: string;
  notes?: string;
  date?: string;
}

/** 调整余额（宏「快速设置资金」语义）：写 'quick_adjust' 变动 + 一条对账记录（收入负数=亏损）。
 *  股票账户例外（2026-11-30 用户要求）：差额记为**手续费**——券商扣的佣金税费让现金少于账面，
 *  就把现金改成实际数，差额进「手续费汇总」并计入亏损；现金调增记为手续费退回。
 *  返回撤销快照（调错了能原样退回）。 */
export async function adjustBalance(
  input: AdjustInput
): Promise<{ delta: number; record: AccountingRecord; snapshot: DeleteSnapshot }> {
  if (!input.account) throw new Error('缺少账户');
  if (!Number.isFinite(input.newBalance)) throw new Error('余额必须是数字');
  const ts = new Date().toISOString();
  const date = input.date || todayKey();
  return mutateAccounting((data) => {
    const old = data.accounts[input.account] ?? 0;
    const delta = input.newBalance - old;
    if (delta === 0) throw new Error('余额没有变化');
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    applyBalance(data, input.account, delta);
    const isStock = input.account === '股票';
    const itemName = input.itemName || (isStock
      ? (delta < 0 ? '股票手续费' : '手续费退回')
      : delta > 0 ? `${input.account}增值` : `${input.account}亏损`);
    const record: AccountingRecord = {
      id: genId(),
      timestamp: ts,
      date,
      category: '收入',
      subCategory: '投资',
      itemName,
      amount: delta,
      place: input.account,
      paymentChannel: input.account,
      paymentMethod: input.account,
      notes: input.notes || (isStock
        ? `手续费: 股票现金 从 ${old.toFixed(2)} 调整为 ${input.newBalance.toFixed(2)}，${delta < 0 ? `手续费 ${(-delta).toFixed(2)}` : `退回 ${delta.toFixed(2)}`}`
        : `余额调整: ${input.account} 从 ${old.toFixed(2)} 调整为 ${input.newBalance.toFixed(2)}，${delta > 0 ? '增加' : '减少'} ${Math.abs(delta).toFixed(2)}`),
      unitPrice: 0,
      totalPrice: delta,
      cancelled: false,
    };
    data.records.push(record);
    const t = transferOf(data, {
      id: genId(),
      timestamp: ts,
      date,
      fromAccount: delta > 0 ? '外部' : input.account,
      toAccount: delta > 0 ? input.account : '外部',
      amount: Math.abs(delta),
      notes: `${isStock ? '手续费' : '余额调整'}: ${itemName}`,
      type: 'quick_adjust',
      recordId: record.id,
    });
    data.transferRecords.push(t);
    return { delta, record, snapshot };
  });
}

/* ---------- 待扣款 ---------- */

export interface DeductResult {
  done: number;
  total: number;
  /** 扣款前的数据快照（notifyUndo 原样恢复） */
  snapshot: DeleteSnapshot;
}

export interface DeductOpts {
  /** 合并扣款（「以月为单位记总账、整体扣除」）：一笔变动扣总额，不逐笔写变动 */
  merged?: boolean;
  /** 合并那笔变动的备注（缺省自动生成「延迟扣款汇总: 花呗 N 笔」） */
  note?: string;
}

/** 扣款：把选中的待扣款从 account 扣掉（单笔与批量同走这里；type 按笔数区分，与宏一致）。
 *  merged = 整体扣除：余额只动一次、只写一条汇总变动，逐笔仍回填 deducted 状态。 */
export async function deductPendings(
  ids: string[],
  account: string,
  deductDate?: string,
  opts?: DeductOpts
): Promise<DeductResult> {
  if (!ids.length) throw new Error('没有选中要扣的账');
  if (!account) throw new Error('缺少扣款账户');
  const ts = new Date().toISOString();
  const date = deductDate || todayKey();
  const batch = ids.length > 1;
  return mutateAccounting((data) => {
    const list = data.pendingDeductions.filter((p) => ids.includes(p.id));
    if (!list.length) throw new Error('要扣的账已经不在待扣列表里');
    // 深拷贝：后续动作会原地改条目（如扣款回填 deducted）——浅拷贝数组挡不住，撤销会恢复到已改对象
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    // 先整单验余额（跑一遍总额），再逐笔落——批内中途破产不会留半截
    const need = list.reduce((s, p) => s + (Number(p.amount) || 0), 0);
    const bal = data.accounts[account] ?? 0;
    if (bal < need) {
      throw new Error(`「${account}」余额不足（当前 ${bal.toFixed(2)}，共需 ${need.toFixed(2)}）`);
    }
    let done = 0;
    let total = 0;
    for (const p of list) {
      const amount = Number(p.amount) || 0;
      total += amount;
      applyBalance(data, account, -amount);
      p.status = 'deducted';
      p.deductedDate = date;
      p.deductedAccount = account;
      const origin = data.records.find((r) => r.id === p.recordId);
      if (origin) {
        origin.deducted = true;
        origin.deductedDate = date;
        origin.deductedAccount = account;
      }
      if (!opts?.merged) {
        data.transferRecords.push(
          transferOf(data, {
            id: genId(),
            timestamp: ts,
            date,
            fromAccount: account,
            toAccount: '外部',
            amount,
            notes: `延迟扣款: ${p.itemName} (${p.paymentMethod})`,
            type: batch ? 'batch_delayed_deduction' : 'delayed_deduction',
            recordId: p.recordId,
          })
        );
      }
      done++;
    }
    if (opts?.merged) {
      // 一笔汇总变动（「记总账」的可见形态：账户明细里一条「延迟扣款汇总」）
      const methods = [...new Set(list.map((p) => p.paymentMethod))];
      data.transferRecords.push(
        transferOf(data, {
          id: genId(),
          timestamp: ts,
          date,
          fromAccount: account,
          toAccount: '外部',
          amount: need,
          notes: opts.note || `延迟扣款汇总: ${methods.join('/')} ${list.length} 笔`,
          type: batch ? 'batch_delayed_deduction' : 'delayed_deduction',
        })
      );
    }
    return { done, total, snapshot };
  });
}

/** 取消待扣款（不动余额；原流水保留——记了就是记了，只是不再扣） */
export async function cancelPending(id: string, reason?: string): Promise<boolean> {
  const today = todayKey();
  return mutateAccounting((data) => {
    const p = data.pendingDeductions.find((x) => x.id === id);
    if (!p || p.status !== 'pending') return false;
    p.status = 'cancelled';
    p.cancelledDate = today;
    p.cancelReason = reason || null;
    return true;
  });
}

/* ---------- 改金额（部分退款场景，2026-11-28 用户要求） ---------- */

export interface UpdateAmountResult {
  old: number;
  record: AccountingRecord;
  snapshot: DeleteSnapshot;
}

/* ---------- 改类别（批量归类，2026-11-28 用户要求） ---------- */

export interface UpdateCategoryResult {
  count: number;
  snapshot: DeleteSnapshot;
}

/** 批量改流水类别（subCategory 整串替换，'主分类' 或 '主分类 - 子分类'）。
 *  类别不碰钱：余额/待扣/变动全不动；统计（汇总/总览/报表）都是现算的，改完即按新类别走。 */
export async function updateRecordCategory(ids: string[], newSubCategory: string): Promise<UpdateCategoryResult> {
  const name = (newSubCategory ?? '').trim();
  if (!ids.length) throw new Error('没有选中要改的流水');
  if (!name) throw new Error('类别不能为空');
  return mutateAccounting((data) => {
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    let count = 0;
    for (const r of data.records) {
      if (!ids.includes(r.id)) continue;
      r.subCategory = name;
      count++;
    }
    if (!count) throw new Error('选中的流水已经不在了');
    return { count, snapshot };
  });
}

/** 修改一笔流水的记账金额（如部分退款后改小），返回快照供撤销。联动规则：
 *  - 待扣中的延迟扣款：pending.amount 同步改（还没扣，不动余额）；
 *  - 已扣的差额：按收支方向回滚/补扣到扣款账户（写 'record' 审计变动）；
 *  - 即时支付：差额直接进/出原资金账户（退款 = 加回）。
 * 分期与股票记录拒改（拆条/持仓联动复杂，取消重记更稳）。
 */
export async function updateRecordAmount(id: string, newAmount: number): Promise<UpdateAmountResult | null> {
  if (!Number.isFinite(newAmount) || newAmount <= 0) throw new Error('金额要大于 0（全额退款请直接删除这笔）');
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const record = data.records.find((r) => r.id === id);
    if (!record) return null;
    if (record.stockTransaction) throw new Error('股票交易记录不支持改金额（请删除后重记）');
    if (isStockHoldingRevalue(record)) throw new Error('持仓重估不支持改金额（改的是现金差额；请删除后用「更改金额」重做）');
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    const old = Number(record.amount) || 0;
    const delta = newAmount - old;
    if (delta === 0) throw new Error('金额没有变化');

    const linkedPending = data.pendingDeductions.find((p) => p.recordId === id);
    if (linkedPending?.installmentInfo && linkedPending.status === 'pending') {
      throw new Error('分期记录不支持改金额（请取消这条待扣后删除重记）');
    }

    record.amount = newAmount;
    record.unitPrice = newAmount;
    record.totalPrice = newAmount;

    const isIncome = record.category === '收入';
    let account = '';
    let needBalance = false;
    if (record.isDelayedPayment) {
      // 延迟扣款：待扣中的同步改金额（不动余额）；已扣的部分差额动扣款账户
      const pending = data.pendingDeductions.find((p) => p.recordId === id && p.status === 'pending');
      if (pending) pending.amount = newAmount;
      const deductedPendings = data.pendingDeductions.filter((p) => p.recordId === id && p.status === 'deducted');
      const deductedTotal = deductedPendings.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      if (record.deducted || deductedTotal > 0) {
        account = record.deductedAccount || deductedPendings[0]?.deductedAccount || record.paymentChannel || '';
        // 差额口径：已扣过的这笔，改金额后差额直接补扣/退回扣款账户（写审计变动）
        needBalance = true;
      }
    } else {
      account = isIncome ? record.place || record.paymentChannel || '' : record.paymentChannel || record.paymentMethod || '';
      needBalance = !!(account && data.accounts[account] !== undefined);
    }
    if (needBalance && account && delta !== 0) {
      applyBalance(data, account, isIncome ? delta : -delta);
      data.transferRecords.push(
        transferOf(data, {
          id: genId(),
          timestamp: ts,
          date: todayKey(),
          fromAccount: (isIncome ? delta < 0 : delta > 0) ? account : '外部',
          toAccount: (isIncome ? delta < 0 : delta > 0) ? '外部' : account,
          amount: Math.abs(delta),
          notes: `金额修改: ${record.itemName ?? ''} ${old.toFixed(2)}→${newAmount.toFixed(2)}（差额${delta > 0 ? '补' : '退'}）`,
          type: 'record',
          recordId: record.id,
        })
      );
    }
    return { old, record, snapshot };
  });
}

export interface UpdatePaymentResult {
  record: AccountingRecord;
  snapshot: DeleteSnapshot;
}

/** 修改一笔流水的支付方式/资金账户（选错就地修正，ADR-0310），返回快照供撤销。联动规则：
 *  - 即时支付换账户：旧账户回补、新账户扣减（收入反向）；直扣→延迟 = 撤账户扣减 + 进待扣列表；
 *  - 待扣未扣改支付方式：重分组不动余额；转直扣 = 撤待扣 + 即时扣；
 *  - 余额动了写一条 'record' 变动留痕（纯标签变化不写）；先验后写（新账户出钱先验余额，不足抛错零写入）。
 * 边界：已 cancelled、股票交易、分期记录、待扣已动（任一关联待扣非 pending）拒改；
 * 收入记录只改账户（收入侧表单本无支付方式，place=paymentChannel=paymentMethod=账户，宏同形）。
 */
export async function updateRecordPayment(
  id: string,
  input: { paymentMethod?: string; paymentChannel?: string }
): Promise<UpdatePaymentResult | null> {
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const record = data.records.find((r) => r.id === id);
    if (!record) return null;
    if (record.cancelled) throw new Error('已取消的记录不能改支付方式/账户');
    if (record.stockTransaction) throw new Error('股票交易记录不支持改支付方式/账户（请删除后重记）');
    if (record.installmentInfo) throw new Error('分期记录不支持改支付方式/账户（请删除后重记）');
    if (record.isDelayedPayment) {
      const pendings = data.pendingDeductions.filter((p) => p.recordId === id);
      if (pendings.length === 0 || pendings.some((p) => p.status !== 'pending')) {
        throw new Error('这笔待扣款已经动过（已扣/已取消），不支持改支付方式/账户');
      }
    }

    const isIncome = record.category === '收入';
    const newMethod = (input.paymentMethod ?? '').trim() || undefined;
    // 没传账户 = 保持现值（部分更新语义：UI 始终传两个字段，ops 要扛住只传一个）
    const newChannel =
      input.paymentChannel === undefined
        ? record.paymentChannel ?? ''
        : (input.paymentChannel ?? '').trim() || undefined;
    const newDelayed = isDelayedMethod(newMethod);
    const methodFinal = isIncome ? newChannel : newMethod;
    const wasDelayed = !!record.isDelayedPayment;

    if (
      (methodFinal ?? '') === (record.paymentMethod ?? '') &&
      (newChannel ?? '') === (record.paymentChannel ?? '') &&
      newDelayed === wasDelayed
    ) {
      throw new Error('支付方式/账户没有变化');
    }

    // 这笔流水实际动过钱的账户（直扣：支出 channel||method，收入 place||channel；待扣未扣 = 空）
    const oldAccount = wasDelayed
      ? ''
      : isIncome
        ? record.place || record.paymentChannel || ''
        : record.paymentChannel || record.paymentMethod || '';
    const newAccount = newDelayed ? '' : newChannel || newMethod || '';
    // 这笔记录对账户的余额增量（addRecord 同式：收入 +amount，支出 −amount；收入可为负 = 亏损）
    const delta = isIncome ? Number(record.amount) || 0 : -(Number(record.amount) || 0);
    const revertOld = !wasDelayed && !!oldAccount && (newDelayed || oldAccount !== newAccount);
    const applyNew = !newDelayed && !!newAccount && (wasDelayed || oldAccount !== newAccount);

    // 先验后写：新账户要出钱（delta<0）先验余额，不足整笔不落
    if (applyNew && delta < 0 && (data.accounts[newAccount] ?? 0) < -delta) {
      const bal = data.accounts[newAccount] ?? 0;
      throw new Error(`资金账户「${newAccount}」余额不足（当前 ${(bal).toFixed(2)}，需 ${(-delta).toFixed(2)}）`);
    }

    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });

    if (revertOld) applyBalance(data, oldAccount, -delta);
    if (applyNew) applyBalance(data, newAccount, delta);

    record.paymentMethod = methodFinal ?? undefined;
    record.paymentChannel = newChannel ?? undefined;
    if (isIncome) record.place = newChannel ?? undefined;
    record.isDelayedPayment = newDelayed;
    record.deducted = false;
    record.deductedDate = null;
    record.deductedAccount = null;

    if (newDelayed && !wasDelayed) {
      // 直扣→延迟：进待扣列表（单条；分期第一版拒改，无拆条）
      data.pendingDeductions.push({
        id: genId(),
        recordId: record.id,
        date: record.date ?? '',
        itemName: record.itemName ?? '',
        amount: Number(record.amount) || 0,
        paymentMethod: methodFinal ?? '未知',
        category: record.category,
        subCategory: record.subCategory,
        place: record.place,
        notes: record.notes,
        spendingType: record.spendingType,
        createdAt: ts,
        status: 'pending',
        deductedDate: null,
        deductedAccount: null,
        cancelledDate: null,
        cancelReason: null,
        installmentInfo: null,
      });
    } else if (wasDelayed && newDelayed) {
      // 延迟→延迟：重分组（待扣按支付方式分组，金额不动）
      for (const p of data.pendingDeductions) if (p.recordId === id) p.paymentMethod = methodFinal ?? '未知';
    } else if (wasDelayed && !newDelayed) {
      // 延迟→直扣：撤掉全部待扣（记录不再延迟）
      data.pendingDeductions = data.pendingDeductions.filter((p) => p.recordId !== id);
    }

    // 留痕：余额动了写一条 'record' 变动（纯标签变化不写）
    if (revertOld || applyNew) {
      const amt = Math.abs(delta);
      let fromAccount: string;
      let toAccount: string;
      if (revertOld && !applyNew) {
        // 直扣→延迟：撤掉原扣/入（方向随收支）
        fromAccount = delta < 0 ? '外部' : oldAccount;
        toAccount = delta < 0 ? oldAccount : '外部';
      } else if (applyNew && !revertOld) {
        // 延迟→直扣：新增扣/入（方向随收支）
        fromAccount = delta < 0 ? newAccount : '外部';
        toAccount = delta < 0 ? '外部' : newAccount;
      } else {
        // 直扣→直扣换账户：A→B 搬
        fromAccount = oldAccount;
        toAccount = newAccount;
      }
      data.transferRecords.push(
        transferOf(data, {
          id: genId(),
          timestamp: ts,
          date: todayKey(),
          fromAccount,
          toAccount,
          amount: amt,
          notes: `改支付方式/账户: ${record.itemName ?? ''}`,
          type: 'record',
          recordId: record.id,
        })
      );
    }

    return { record, snapshot };
  });
}

/* ---------- 股票·现金/持仓/卖出（2026-11-28 用户要求） ---------- */

/** 手工持仓的合成键（stocks 表内；无真实个股代码时持仓价值的落点） */
const MANUAL_HOLDING_KEY = 'MANUAL-手工持仓';

function manualHoldingCost(data: AccountingData): number {
  return Number(data.stocks[MANUAL_HOLDING_KEY]?.totalCost) || 0;
}

function bumpManualHolding(data: AccountingData, delta: number): void {
  const cur = manualHoldingCost(data);
  const next = cur + delta;
  if (next < 0) throw new Error(`持仓金额不能为负（当前 ${cur.toFixed(2)}，变动 ${delta.toFixed(2)}）`);
  data.stocks[MANUAL_HOLDING_KEY] = {
    stockCode: 'MANUAL',
    stockName: '手工持仓',
    totalQuantity: 0,
    totalCost: next,
    averageCost: 0,
    purchaseHistory: [],
  };
}

export interface StockAdjustResult {
  delta: number;
  record: AccountingRecord;
  snapshot: DeleteSnapshot;
}

/** 是否持仓重估流水（setStockHoldingValue 的产物，itemName 固定二值、用户无法自命名）：
 *  它只动持仓、不动现金——删除要走「还原持仓」的专属回滚，改金额要拒绝，
 *  都不能落进「收入记录」的现金冲账口径（2026-12-21 用户报障「删错账钱跑到现金」）。 */
export function isStockHoldingRevalue(rec: { itemName?: string }): boolean {
  return rec.itemName === '股票持仓增值' || rec.itemName === '股票持仓减值';
}

/**
 * 持仓金额调整为**目标值**：用户输入调整后的总金额，差额由程序算——正数记股票收入（增值）、
 * 负数记股票支出（减值）。语义与「调余额」一致（2026-11-30 用户要求；此前收「变动额」，
 * 人得自己算差，算错过一次就多出 154,513 的假增值）。
 * 差额落在手工持仓的价值桶里：不动现金、不写转账（收益归「股票收益」口径）。
 * 目标与现值差不足一分 → 返回 null（不写记录、不产生可撤销动作）。
 */
export async function setStockHoldingValue(target: number, note?: string): Promise<StockAdjustResult | null> {
  if (!Number.isFinite(target) || target < 0) throw new Error('调整后持仓金额不能为负');
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const total = stockManualHoldingCost(data);
    const manual = manualHoldingCost(data);
    const delta = Math.round((target - total) * 100) / 100;
    if (delta === 0) return null;
    // 差额只落在手工持仓桶：按代码买入的持仓成本不参与重估，手工桶也不能被减成负数
    if (manual + delta < -0.005) {
      throw new Error(`调整后金额不能低于 ${(total - manual).toFixed(2)}（按代码买入的持仓成本）`);
    }
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    bumpManualHolding(data, delta);
    const record: AccountingRecord = {
      id: genId(),
      timestamp: ts,
      date: todayKey(),
      category: '收入',
      subCategory: '投资',
      itemName: delta > 0 ? '股票持仓增值' : '股票持仓减值',
      amount: delta,
      place: '股票',
      paymentChannel: '股票',
      paymentMethod: '股票',
      notes: note || `持仓调整: ${delta > 0 ? '增值' : '减值'} ${Math.abs(delta).toFixed(2)}`,
      unitPrice: 0,
      totalPrice: delta,
      cancelled: false,
    };
    data.records.push(record);
    return { delta, record, snapshot };
  });
}

export interface SellResult {
  amount: number;
  /** 卖出时从持仓里真正减掉的金额（持仓余量不足时小于卖出额） */
  removedFromHolding: number;
  snapshot: DeleteSnapshot;
}

/** 卖出股票：输入卖出金额 → 加到股票现金，持仓等额减（余量不足减到 0）。
 *  写一条 stock_sell 变动（股票持仓 → 股票）作审计；汇总（现金+持仓）不变。 */
export async function sellStockHolding(amount: number, note?: string): Promise<SellResult> {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('卖出金额要大于 0');
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    const holding = manualHoldingCost(data);
    const removed = Math.min(amount, holding);
    if (data.accounts['股票'] === undefined) data.accounts['股票'] = 0;
    applyBalance(data, '股票', amount);
    if (removed > 0) bumpManualHolding(data, -removed);
    data.transferRecords.push(
      transferOf(data, {
        id: genId(),
        timestamp: ts,
        date: todayKey(),
        fromAccount: '股票持仓',
        toAccount: '股票',
        amount,
        notes: note || `卖出股票转现金${removed < amount ? `（持仓余量仅 ${removed.toFixed(2)}）` : ''}`,
        type: 'stock_sell',
        // 持仓侧真正减掉的数（持仓余量不足时小于 amount）：撤销这笔卖出时按它加回，不多抬持仓
        holdingDelta: removed,
      })
    );
    return { amount, removedFromHolding: removed, snapshot };
  });
}

export interface BuyResult {
  amount: number;
  snapshot: DeleteSnapshot;
}

/** 买入股票：输入买入金额 → 从股票现金扣除、持仓等额加；写一条 stock_buy 变动（股票 → 股票持仓）作审计。
 *  **不写任何盈亏流水**：买卖是现金与持仓之间的划转，汇总（现金+持仓）不变——盈亏只由持仓
 *  「更改金额」的重估与手续费产生（2026-11-30 用户要求）。现金不足抛错，零写入。 */
export async function buyStockHolding(amount: number, note?: string): Promise<BuyResult> {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('买入金额要大于 0');
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const cash = Number(data.accounts['股票']) || 0;
    if (amount > cash + 0.005) throw new Error(`股票现金不足（当前 ${cash.toFixed(2)}，需 ${amount.toFixed(2)}）`);
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    applyBalance(data, '股票', -amount);
    bumpManualHolding(data, amount);
    data.transferRecords.push(
      transferOf(data, {
        id: genId(),
        timestamp: ts,
        date: todayKey(),
        fromAccount: '股票',
        toAccount: '股票持仓',
        amount,
        notes: note || '现金转持仓',
        type: 'stock_buy',
        holdingDelta: amount,
      })
    );
    return { amount, snapshot };
  });
}

export interface ReverseFlowResult {
  kind: 'stock_buy' | 'stock_sell';
  amount: number;
  snapshot: DeleteSnapshot;
}

/** 撤销一笔买入/卖出划转——可逆范式的另一半：此前划转只能当场撤销，事后发现金额填错没有回滚入口。
 *  买入撤销 = 现金加回、持仓按当时加进去的数减回（持仓余量不足减到 0）；
 *  卖出撤销 = 持仓按当时减掉的数加回、现金等额减（现金已被转出则抛错，零写入）。
 *  只动这条划转本身，不碰盈亏流水；返回快照供 notifyUndo。找不到、或不是买卖划转 → null。 */
export async function reverseStockFlow(id: string): Promise<ReverseFlowResult | null> {
  return mutateAccounting((data) => {
    const idx = data.transferRecords.findIndex((t) => t.id === id);
    if (idx < 0) return null;
    const tr = data.transferRecords[idx];
    if (tr.type !== 'stock_buy' && tr.type !== 'stock_sell') return null;
    const amount = Number(tr.amount) || 0;
    const holdingSide = Number(tr.holdingDelta ?? amount) || 0;
    const cash = Number(data.accounts['股票']) || 0;
    if (tr.type === 'stock_sell' && amount > cash + 0.005) {
      throw new Error(`股票现金不足，撤不了这笔卖出（现金已被转出；当前 ${cash.toFixed(2)}）`);
    }
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    if (tr.type === 'stock_buy') {
      applyBalance(data, '股票', amount);
      const removed = Math.min(holdingSide, manualHoldingCost(data));
      if (removed > 0) bumpManualHolding(data, -removed);
    } else {
      applyBalance(data, '股票', -amount);
      if (holdingSide > 0) bumpManualHolding(data, holdingSide);
    }
    data.transferRecords.splice(idx, 1);
    return { kind: tr.type, amount, snapshot };
  });
}

/* ---------- 收入历史结转清理（2026-11-28 用户要求：收入归零重记） ---------- */

export interface IncomeConsolidateResult {
  removed: number;
  snapshot: DeleteSnapshot;
}

/** 收入历史结转：删掉全部收入类流水（普通收入 + 利息 + 投资盈亏锚，收入统计归零），
 *  账户余额/待扣/转款/支出明细一概不动；之后的收入明细按正确口径从零记录。 */
export async function consolidateIncomeHistory(): Promise<IncomeConsolidateResult> {
  return mutateAccounting((data) => {
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    let removed = 0;
    data.records = data.records.filter((r) => {
      const touch = r.category === '收入';
      if (touch) removed++;
      return !touch;
    });
    return { removed, snapshot };
  });
}
/* ---------- 转款明细修订/补录（2026-11-28 用户要求：历史对账，不动余额） ---------- */

export interface TransferEditResult {
  old: number;
  snapshot: DeleteSnapshot;
}

/** 改转款明细金额：只改记录本身（明细账修订），余额不动——历史差额用「调余额」对。 */
export async function updateTransferAmount(id: string, newAmount: number): Promise<TransferEditResult | null> {
  if (!Number.isFinite(newAmount) || newAmount <= 0) throw new Error('金额要大于 0');
  return mutateAccounting((data) => {
    const tr = data.transferRecords.find((x) => x.id === id);
    if (!tr) return null;
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    const old = Number(tr.amount) || 0;
    tr.amount = newAmount;
    return { old, snapshot };
  });
}

/** 删一笔流水明细（只删记录本身，余额/待扣/变动全不动，快照撤销）。
 *  与 deleteRecord（全链路回滚）的区别：适用于「这笔明细本身是错的/多余的，
 *  账户余额已是事实」的场景——删除后收入/支出统计归零，账户金额不变。 */
export async function deleteRecordDetailOnly(id: string): Promise<{ snapshot: DeleteSnapshot; itemName: string } | null> {
  return mutateAccounting((data) => {
    const idx = data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    const itemName = data.records[idx].itemName ?? '';
    data.records.splice(idx, 1);
    return { snapshot, itemName };
  });
}
/** 删转款明细：只删记录本身，余额不动（快照撤销）。 */
export async function deleteTransferRecord(id: string): Promise<{ snapshot: DeleteSnapshot } | null> {
  return mutateAccounting((data) => {
    const idx = data.transferRecords.findIndex((x) => x.id === id);
    if (idx < 0) return null;
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    data.transferRecords.splice(idx, 1);
    return { snapshot };
  });
}

export interface ManualTransferInput {
  direction: '转入' | '转出';
  /** 对手账户（转出时 = 钱去的账户；转入时 = 钱来的账户） */
  account: string;
  amount: number;
  date?: string;
  notes?: string;
}

/** 补录转款：只写一条 transfer 明细（余额不动）——补历史记录专用。
 *  notes 自动带「补录」前缀，与真实发生的转款区分。 */
export async function addManualTransfer(input: ManualTransferInput): Promise<TransferRecord> {
  if (!input.account) throw new Error('缺少对手账户');
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new Error('金额要大于 0');
  const ts = new Date().toISOString();
  const date = input.date || todayKey();
  return mutateAccounting((data) => {
    const t: TransferRecord = {
      id: genId(),
      timestamp: ts,
      date,
      fromAccount: input.direction === '转出' ? '股票' : input.account,
      toAccount: input.direction === '转出' ? input.account : '股票',
      amount: input.amount,
      notes: `补录: ${input.notes || ''}`.trim(),
      type: 'transfer',
    };
    data.transferRecords.push(t);
    return t;
  });
}
/* ---------- 股票历史明细结转清理（2026-11-28 用户要求） ---------- */

export interface ConsolidateResult {
  removedTransfers: number;
  removedRecords: number;
  /** 结转净转入（= 清理前的累计净转入，锁定差额法总盈亏不变） */
  netIn: number;
  /** 结转时的总盈亏（汇总 − 净转入，作为收益明细留存的那条锚定流水金额） */
  pnl: number;
  snapshot: DeleteSnapshot;
}

/** 股票历史明细结转：删掉股票相关的全部明细（转款变动 + 投资类流水），余额与持仓
 *  一概不动；用一条「期初结转」净转入锁定清理前的差额法总盈亏（汇总 − 净转入）。
 *  之后新明细从零实际记录，「明细汇总 vs 转账+总金额差额」两边可对账。 */
export async function consolidateStockHistory(): Promise<ConsolidateResult> {
  const ts = new Date().toISOString();
  return mutateAccounting((data) => {
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });
    // 1) 清理前的累计净转入（transfer 类型，与 stockTotalPnl 同口径）
    let netIn = 0;
    for (const tr of data.transferRecords) {
      if (tr.type !== 'transfer') continue;
      const amount = Number(tr.amount) || 0;
      if (tr.toAccount === '股票' && tr.fromAccount !== '股票') netIn += amount;
      else if (tr.fromAccount === '股票' && tr.toAccount !== '股票') netIn -= amount;
    }
    // 2) 删全部涉股转款变动（含 stock_buy/sell、补录）
    let removedTransfers = 0;
    data.transferRecords = data.transferRecords.filter((tr) => {
      const touch = tr.fromAccount === '股票' || tr.toAccount === '股票';
      if (touch) removedTransfers++;
      return !touch;
    });
    // 3) 删全部涉股投资流水（收入类调整/盈亏 + 买入记录），只删明细不动余额
    let removedRecords = 0;
    data.records = data.records.filter((r) => {
      const touch = isInvestmentRecord(r) && (r.place === '股票' || r.paymentChannel === '股票');
      if (touch) removedRecords++;
      return !touch;
    });
    // 4) 两条「期初结转」（2026-11-28 用户要求：收益明细里留下那个总盈亏当明细）：
    //    转款侧锁净转入；收益侧留一条总盈亏流水（差额法口径不受它影响——只看汇总−净转入，
    //    它的作用是收益明细不再是空表 + 流水口径参考值与总盈亏对齐）。重复执行幂等：
    //    上一轮的期初流水会被本轮步骤 2/3 删掉重写。
    if (netIn !== 0) {
      data.transferRecords.push({
        id: genId(),
        timestamp: ts,
        date: todayKey(),
        fromAccount: '外部',
        toAccount: '股票',
        amount: netIn,
        notes: '期初结转（历史明细清理，净转入合计）',
        type: 'transfer',
      });
    }
    const worth = (Number(data.accounts['股票']) || 0) + stockManualHoldingCost(data);
    const pnl = worth - netIn;
    if (pnl !== 0) {
      data.records.push({
        id: genId(),
        timestamp: ts,
        date: todayKey(),
        category: '收入',
        subCategory: '投资',
        itemName: '期初结转 · 总盈亏',
        amount: pnl,
        place: '股票',
        paymentChannel: '股票',
        paymentMethod: '股票',
        notes: `期初结转: 汇总 ${worth.toFixed(2)} − 净转入 ${netIn.toFixed(2)} = ${pnl.toFixed(2)}（锚定流水，请勿删除）`,
        unitPrice: 0,
        totalPrice: pnl,
        cancelled: false,
      });
    }
    return { removedTransfers, removedRecords, netIn, pnl, snapshot };
  });
}

/** 手工持仓的成本合计（结转用；stocks 表内 MANUAL 键 + 所有持仓成本） */
function stockManualHoldingCost(data: AccountingData): number {
  let sum = 0;
  for (const key of Object.keys(data.stocks ?? {})) {
    sum += Number(data.stocks[key]?.totalCost) || 0;
  }
  return sum;
}
/* ---------- 删除（单笔可逆） ---------- */

export interface DeleteSnapshot {
  records: AccountingRecord[];
  transferRecords: TransferRecord[];
  pendingDeductions: PendingDeduction[];
  accounts: AccountMap;
  stocks: Record<string, StockPosition>;
}

/** 删一笔流水：回滚余额/持仓、清关联待扣，返回快照供 notifyUndo 原样恢复 */
export async function deleteRecord(id: string): Promise<{ snapshot: DeleteSnapshot; record: AccountingRecord } | null> {
  const ts = new Date().toISOString();
  const today = todayKey();
  return mutateAccounting((data) => {
    const idx = data.records.findIndex((r) => r.id === id);
    if (idx < 0) return null;
    const record = data.records[idx];
    // 深拷贝：后续动作会原地改条目（如扣款回填 deducted）——浅拷贝数组挡不住，撤销会恢复到已改对象
    const snapshot: DeleteSnapshot = structuredClone({
      records: data.records,
      transferRecords: data.transferRecords,
      pendingDeductions: data.pendingDeductions,
      accounts: data.accounts,
      stocks: data.stocks,
    });

    // --- 股票交易：先回滚持仓与股票账户现金（宏 reverseAssetBalance 同式） ---
    if (record.stockTransaction) {
      const tx = record.stockTransaction;
      const key = `${tx.stockCode}-${tx.stockName}`;
      const amount = Math.abs(Number(record.amount) || 0);
      if (tx.type === 'buy') {
        // 买入删除：现金加回、持仓减除（剩余重算均价）
        applyBalance(data, '股票', amount);
        const stock = data.stocks[key];
        if (stock) {
          const remainQty = stock.totalQuantity - (tx.quantity ?? 0);
          if (remainQty <= 0) delete data.stocks[key];
          else {
            const remainCost = stock.totalCost - amount;
            data.stocks[key] = { ...stock, totalQuantity: remainQty, totalCost: remainCost, averageCost: remainCost / remainQty };
          }
        }
      } else {
        // 卖出删除：按盈亏方向还原现金，持仓恢复
        const amt = Number(record.amount) || 0;
        applyBalance(data, '股票', amt >= 0 ? -amt : Math.abs(amt));
        const restoredQty = (data.stocks[key]?.totalQuantity ?? 0) + (tx.quantity ?? 0);
        const restoredCost = (data.stocks[key]?.totalCost ?? 0) + (tx.costAmount ?? tx.totalAmount ?? 0);
        if (restoredQty > 0) {
          data.stocks[key] = {
            stockCode: tx.stockCode,
            stockName: tx.stockName,
            totalQuantity: restoredQty,
            totalCost: restoredCost,
            averageCost: restoredCost / restoredQty,
            purchaseHistory: data.stocks[key]?.purchaseHistory ?? [],
          };
        }
      }
    } else if (isStockHoldingRevalue(record)) {
      // 持仓重估删除（2026-12-21 用户报障「删了记错的持仓账，钱跑到现金里」）：重估只动持仓
      // 不动现金——回滚手工持仓成本、现金分文不动。此前落进下面的「收入删除」分支，把
      // place=股票 误当现金账户反向冲账（删一笔减值反而给现金加钱），且持仓从没还原——双错。
      bumpManualHolding(data, -(Number(record.amount) || 0));
    } else if (record.category === '收入') {
      // 收入删除：从入账账户扣回
      const account = record.place || record.paymentChannel || '';
      if (account && data.accounts[account] !== undefined) applyBalance(data, account, -(Number(record.amount) || 0));
    } else if (!record.isDelayedPayment) {
      // 即时支出删除：把扣掉的钱加回
      const account = record.paymentChannel || record.paymentMethod || '';
      if (account && data.accounts[account] !== undefined) applyBalance(data, account, Number(record.amount) || 0);
    }

    // --- 关联待扣款清理 ---
    const linked = data.pendingDeductions.filter((p) => p.recordId === id);
    for (const p of linked) {
      if (p.status === 'deducted' && p.deductedAccount) {
        // 已扣过的把扣掉的钱加回原账户
        applyBalance(data, p.deductedAccount, Number(p.amount) || 0);
      }
    }
    data.pendingDeductions = data.pendingDeductions.filter((p) => p.recordId !== id);
    if (linked.some((p) => p.status === 'deducted')) {
      const back = linked.filter((p) => p.status === 'deducted').reduce((s, p) => s + (Number(p.amount) || 0), 0);
      data.transferRecords.push(
        transferOf(data, {
          id: genId(),
          timestamp: ts,
          date: today,
          fromAccount: '外部',
          toAccount: linked[0].deductedAccount ?? '外部',
          amount: back,
          notes: `删除记录回滚: ${record.itemName ?? ''}`,
          type: 'undo_deduction',
          recordId: id,
        })
      );
    }

    data.records.splice(idx, 1);
    return { snapshot, record };
  });
}

/** 删除撤销：把快照原样放回（notifyUndo 回调用） */
export async function restoreDeleteSnapshot(snap: DeleteSnapshot): Promise<void> {
  await mutateAccounting((data) => {
    data.records = snap.records;
    data.transferRecords = snap.transferRecords;
    data.pendingDeductions = snap.pendingDeductions;
    data.accounts = snap.accounts;
    data.stocks = snap.stocks;
    return true;
  });
}
