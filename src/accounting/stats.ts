/**
 * 记账统计纯函数（node 可测，不 import obsidian）——总览面板与首页挂点共用的唯一口径。
 *
 * 与宏「资金总览」对齐（ADR-0305 决策 3）：
 *  - 总资金 = Σ 账户余额 + Σ 持仓成本；股票账户价值 = currentAssets['股票'] + Σ 持仓成本；
 *    宏的 stockPositions.totalValue/cashBalance 是派生缓存（实测已分叉），bz 永远现算、不读缓存。
 *  - 待扣款 = status==='pending' 且未取消，按支付方式分（挂在支付方式上，不挂资金账户）。
 *  - 本月消费按资金账户（paymentChannel）分；两个时间口径分家（动作日/发生日，ADR-0292）。
 */
import type {
  AccountMap,
  AccountingData,
  AccountingRecord,
  PendingDeduction,
  StockPosition,
} from './types';

/* ---------- 基础判定 ---------- */

/** 计入任何统计：未撤销（cancelled = 已撤销，钱的任何口径都不算） */
export function isCountable(r: AccountingRecord): boolean {
  return !!r && typeof r === 'object' && r.cancelled !== true;
}

/** 实付金额：amount 优先、缺了退 totalPrice；非有限数 → 0 */
export function recordAmount(r: AccountingRecord): number {
  const n = Number(r?.amount ?? r?.totalPrice);
  return Number.isFinite(n) ? n : 0;
}

/** 记账动作时刻（毫秒；timestamp 缺失/不可解析 → null，宁缺勿假） */
export function actionTsOf(r: AccountingRecord): number | null {
  const raw = r?.timestamp;
  const t = typeof raw === 'number' ? raw : typeof raw === 'string' ? Date.parse(raw) : NaN;
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** 本地日键 'YYYY-MM-DD'（毫秒 → 本地日） */
export function localDayKey(ts: number): string {
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 记账动作日 'YYYY-MM-DD'（拿不到 → null） */
export function actionDayOf(r: AccountingRecord): string | null {
  const t = actionTsOf(r);
  return t === null ? null : localDayKey(t);
}

/** 消费发生日 'YYYY-MM-DD'（date 须是合法日串） */
export function spendDayOf(r: AccountingRecord): string | null {
  const s = typeof r?.date === 'string' ? r.date.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/* ---------- 资金面（总览：总资金 / 子账户） ---------- */

export interface StockAccountValue {
  /** 股票账户现金余额（currentAssets['股票']） */
  cash: number;
  /** Σ 持仓成本 */
  cost: number;
  /** 现金 + 持仓成本 = 股票账户价值 */
  value: number;
}

/** Σ 持仓成本（stocks 表的 totalCost 合计；空表 = 0） */
export function stockCostTotal(stocks: Record<string, StockPosition>): number {
  let sum = 0;
  for (const key of Object.keys(stocks ?? {})) {
    const c = Number(stocks[key]?.totalCost);
    if (Number.isFinite(c)) sum += c;
  }
  return sum;
}

/** 股票账户价值 = 现金余额 + Σ 持仓成本（现算，不读宏的缓存字段） */
export function stockAccountOf(accounts: AccountMap, stocks: Record<string, StockPosition>): StockAccountValue {
  const cash = Number(accounts?.['股票']) || 0;
  const cost = stockCostTotal(stocks);
  return { cash, cost, value: cash + cost };
}

/* ---------- 股票明细统计（转入/转出、盈利/亏损；2026-11-28 用户要求分段展示） ---------- */

export interface StockDetailStats {
  /** 真实转入合计（transfer/股票买卖回款等，不含 quick_adjust 市值调整） */
  transferIn: number;
  /** 真实转出合计（不含 quick_adjust） */
  transferOut: number;
  /** 余额调整·调增（quick_adjust：历史用「快速设置资金」对市值，不是真钱进出） */
  adjustIn: number;
  /** 余额调整·调减 */
  adjustOut: number;
  /** 交易盈亏·盈利（收入类流水正额，排除调整关联流水：如卖出实现盈利） */
  tradeProfit: number;
  /** 交易盈亏·亏损（收入类流水负额绝对值，排除调整关联） */
  tradeLoss: number;
}

/** 股票账户的三段统计（2026-11-28 用户纠错后定口径）：quick_adjust（「快速设置资金」
 *  对市值）既不是真钱进出也不是真实盈亏——单列「余额调整」，同时从资金流与盈亏两卡
 *  排除（排除依据 = 调整变动的 recordId 关联的收入流水）。盈亏看收入类流水（买入是
 *  「投资支出」不进盈亏）。全程对全量数据算，不受明细列表截断（60 条）影响。 */
export function stockDetailStats(
  records: AccountingRecord[],
  transfers: { fromAccount?: string; toAccount?: string; amount?: number; type?: string; recordId?: string }[]
): StockDetailStats {
  let transferIn = 0;
  let transferOut = 0;
  let adjustIn = 0;
  let adjustOut = 0;
  const adjustedRecordIds = new Set<string>();
  for (const t of transfers ?? []) {
    const amount = Number(t?.amount) || 0;
    if (t?.toAccount === '股票' && t?.fromAccount !== '股票') {
      if (t.type === 'quick_adjust') { adjustIn += amount; if (t.recordId) adjustedRecordIds.add(t.recordId); }
      else transferIn += amount;
    } else if (t?.fromAccount === '股票' && t?.toAccount !== '股票') {
      if (t.type === 'quick_adjust') { adjustOut += amount; if (t.recordId) adjustedRecordIds.add(t.recordId); }
      else transferOut += amount;
    }
  }
  let tradeProfit = 0;
  let tradeLoss = 0;
  for (const r of records ?? []) {
    if (!isCountable(r) || r.category !== '收入') continue;
    if (r.place !== '股票' && r.paymentChannel !== '股票') continue;
    if (adjustedRecordIds.has(r.id)) continue; // 调整关联的收入流水（「股票增值/亏损」）→ 已单列，不进盈亏
    const amount = recordAmount(r);
    if (amount >= 0) tradeProfit += amount;
    else tradeLoss += Math.abs(amount);
  }
  return { transferIn, transferOut, adjustIn, adjustOut, tradeProfit, tradeLoss };
}

export interface AccountRow {
  name: string;
  amount: number;
  /** 仅股票账户行：现金/持仓成本拆开显示 */
  stock?: { cash: number; cost: number };
}

/** 总览的账户行：只列有资金的（余额非 0），金额降序；股票账户行带持仓拆分。
 *  总资金含持仓（用户拍板 ADR-0305）：total = Σ 全部账户余额 + Σ 持仓成本。 */
export function accountRows(data: Pick<AccountingData, 'accounts' | 'stocks'>): {
  rows: AccountRow[];
  total: number;
} {
  const accounts = data?.accounts ?? {};
  const stock = stockAccountOf(accounts, data?.stocks ?? {});
  const rows: AccountRow[] = [];
  let total = 0;
  for (const name of Object.keys(accounts)) {
    const amount = Number(accounts[name]);
    if (!Number.isFinite(amount) || amount === 0) continue;
    if (name === '股票') {
      if (stock.value !== 0) rows.push({ name, amount: stock.value, stock: { cash: stock.cash, cost: stock.cost } });
      total += stock.value;
    } else {
      rows.push({ name, amount });
      total += amount;
    }
  }
  rows.sort((a, b) => b.amount - a.amount);
  return { rows, total };
}

/* ---------- 待扣款面（总览：按支付方式分） ---------- */

export interface PendingGroup {
  method: string;
  count: number;
  amount: number;
}

/** 未扣的待扣款（status==='pending' 且未取消），按支付方式分组，金额降序 */
export function pendingGroups(pendings: PendingDeduction[]): { groups: PendingGroup[]; total: number; count: number } {
  const byMethod = new Map<string, PendingGroup>();
  let total = 0;
  let count = 0;
  for (const p of pendings ?? []) {
    if (!p || p.status !== 'pending' || p.cancelledDate) continue;
    const method = String(p.paymentMethod ?? '未知');
    const amount = Number(p.amount) || 0;
    const cur = byMethod.get(method);
    if (cur) {
      cur.count += 1;
      cur.amount += amount;
    } else {
      byMethod.set(method, { method, count: 1, amount });
    }
    total += amount;
    count += 1;
  }
  const groups = [...byMethod.values()].sort((a, b) => b.amount - a.amount);
  return { groups, total, count };
}

/* ---------- 消费面（总览/快照卡：本月消费按资金账户分） ---------- */

/** 某消费日的支出合计（category==='支出'；cancelled 不计） */
export function sumSpendOnDay(records: AccountingRecord[], day: string): number {
  let sum = 0;
  for (const r of records ?? []) {
    if (isCountable(r) && r.category === '支出' && !isInvestmentRecord(r) && spendDayOf(r) === day) sum += recordAmount(r);
  }
  return sum;
}

/** 某消费日的支出笔数（口径与 sumSpendOnDay 同源；录入弹窗「今日已花」预览行用） */
export function countSpendOnDay(records: AccountingRecord[], day: string): number {
  let n = 0;
  for (const r of records ?? []) {
    if (isCountable(r) && r.category === '支出' && !isInvestmentRecord(r) && spendDayOf(r) === day) n++;
  }
  return n;
}

/** 某消费月（'YYYY-MM'）的支出合计 */
export function sumSpendInMonth(records: AccountingRecord[], yearMonth: string): number {
  let sum = 0;
  for (const r of records ?? []) {
    const day = spendDayOf(r);
    if (isCountable(r) && r.category === '支出' && !isInvestmentRecord(r) && day !== null && day.slice(0, 7) === yearMonth) {
      sum += recordAmount(r);
    }
  }
  return sum;
}

export interface ChannelSpend {
  channel: string;
  amount: number;
}

/** 某消费月的支出按资金账户（paymentChannel）分组，金额降序；缺渠道的归「未记账户」 */
export function monthSpendByChannel(records: AccountingRecord[], yearMonth: string): {
  groups: ChannelSpend[];
  total: number;
} {
  const byChannel = new Map<string, number>();
  let total = 0;
  for (const r of records ?? []) {
    const day = spendDayOf(r);
    if (!isCountable(r) || r.category !== '支出' || isInvestmentRecord(r) || day === null || day.slice(0, 7) !== yearMonth) continue;
    const channel = String(r.paymentChannel ?? '').trim() || '未记账户';
    const amount = recordAmount(r);
    byChannel.set(channel, (byChannel.get(channel) ?? 0) + amount);
    total += amount;
  }
  const groups = [...byChannel.entries()]
    .map(([channel, amount]) => ({ channel, amount }))
    .sort((a, b) => b.amount - a.amount);
  return { groups, total };
}

/**
 * 某月某支付渠道的支出流水（总览「本月消费」分组行点开看明细；口径与 monthSpendByChannel 同源）。
 * 用途是让人自己核对「本月消费」与「待扣款」为什么对不上：同一行里能看出哪些还没扣。
 */
export function channelMonthRecords(
  records: AccountingRecord[],
  channel: string,
  yearMonth: string
): AccountingRecord[] {
  return (records ?? []).filter((r) => {
    const day = spendDayOf(r);
    if (!isCountable(r) || r.category !== '支出' || isInvestmentRecord(r) || day === null) return false;
    if (day.slice(0, 7) !== yearMonth) return false;
    return (String(r.paymentChannel ?? '').trim() || '未记账户') === channel;
  });
}

/** 这笔流水还有没有「没扣」的延迟扣款（未扣的花呗之类）。
 *  只删明细会把待扣留成孤儿（2026-11-28 对账事故的残渣就是这样来的），UI 据此只给全链路删除。 */
export function hasOpenPending(recordId: string, pendings: PendingDeduction[]): boolean {
  return (pendings ?? []).some((p) => p.recordId === recordId && p.status === 'pending');
}

/* ---------- 消费汇总（年报/月报：总额 + 主分类明细；2026-11-28 用户要求） ---------- */

export interface CategorySpend {
  /** 主分类（subCategory '主 - 子' 的主段；空归「未分类」） */
  category: string;
  count: number;
  amount: number;
}

export interface SpendBreakdown {
  /** 期间总支出（含投资净亏损） */
  total: number;
  /** 期间总收入（含投资净盈余） */
  income: number;
  /** 消费主分类明细（金额降序；不含投资） */
  categories: CategorySpend[];
  /** 收入主分类明细（金额降序；不含投资盈亏） */
  incomeCategories: CategorySpend[];
  /** 投资支出 = 股票差额亏损 + 其他账户利息净亏损（各自落边后相加） */
  investExpense: number;
  /** 投资收入 = 股票差额盈余 + 其他账户利息净盈余（各自落边后相加） */
  investIncome: number;
  /** 股票差额盈亏（全量：汇总 − 累计净转入；正盈余负亏损） */
  stockPnl: number;
  /** 其他账户利息/增值期间净额（正盈余负亏损） */
  interestNet: number;
}

/** 主分类提取（无子分类杠的直接是分类名；空归「未分类」） */
function mainCategoryOf(r: AccountingRecord): string {
  const s = (r.subCategory ?? '').trim();
  if (!s) return '未分类';
  const i = s.indexOf(' - ');
  return i > 0 ? s.slice(0, i) : s;
}

function inPeriod(day: string | null, year: string, month?: string): boolean {
  if (day === null) return false;
  if (!day.startsWith(year)) return false;
  if (month && day.slice(5, 7) !== month) return false;
  return true;
}

/** 投资类流水（股票买卖/余额增值调整等）：不算消费也不算对照收入。
 *  判据 = 挂股票交易 或 主分类「投资」（宏时代的增值调整与买入都在这个分类下）。
 *  投资的钱与盈亏看股票明细的统计卡，不进消费汇总（2026-11-28 用户纠错）。 */
export function isInvestmentRecord(r: AccountingRecord): boolean {
  if (!r) return false;
  if (r.stockTransaction) return true;
  const s = (r.subCategory ?? '').trim();
  const main = s.includes(' - ') ? s.slice(0, s.indexOf(' - ')) : s;
  return main === '投资';
}

/** 期间消费汇总：总额 + 主分类明细（支出；cancelled 不计）+ 收入对照。
 *  month 缺省 = 全年；month = '01'..'12'。投资类流水不计入（见 isInvestmentRecord）。
 */
export function spendBreakdown(data: AccountingData, year: string, month?: string): SpendBreakdown {
  let total = 0;
  let income = 0;
  // 非股票账户的利息/增值流水（按期间净额，2026-11-28 用户确认：利息收入计入收入、
  // 亏损计入支出；与股票差额各自落边后相加）
  let interestNet = 0;
  const byCat = new Map<string, CategorySpend>();
  const byIncomeCat = new Map<string, CategorySpend>();
  for (const r of data.records ?? []) {
    if (!isCountable(r)) continue;
    const day = spendDayOf(r);
    if (!inPeriod(day, year, month)) continue;
    // 先判投资收益（与 spendMonths 同序）：非股票账户的利息/增值（含宏时代归「投资」
    // 分类的）按期间净额进利息桶；股票盈亏流水归差额法，两者都不进普通收支分类
    if (r.category === '收入' && isInvestPnlRecord(r)) {
      if (investPnlAccountOf(r) !== '股票') {
        interestNet += recordAmount(r);
      }
      continue;
    }
    if (isInvestmentRecord(r)) continue; // 投资本金类（买股）与股票盈亏流水 → 差额法
    const amount = recordAmount(r);
    const cat = mainCategoryOf(r);
    if (r.category === '支出') {
      total += amount;
      const cur = byCat.get(cat);
      if (cur) {
        cur.count += 1;
        cur.amount += amount;
      } else {
        byCat.set(cat, { category: cat, count: 1, amount });
      }
    } else if (r.category === '收入') {
      income += amount;
      const cur = byIncomeCat.get(cat);
      if (cur) {
        cur.count += 1;
        cur.amount += amount;
      } else {
        byIncomeCat.set(cat, { category: cat, count: 1, amount });
      }
    }
  }
  const categories = [...byCat.values()].sort((a, b) => b.amount - a.amount);
  const incomeCategories = [...byIncomeCat.values()].sort((a, b) => b.amount - a.amount);
  // 投资两行 = 股票差额法总盈亏（全量，不随年/月筛选变）+ 其他账户利息期间净额，各自落一边
  const stockPnl = stockTotalPnl(data).pnl;
  const investExpense = (stockPnl < 0 ? Math.abs(stockPnl) : 0) + (interestNet < 0 ? Math.abs(interestNet) : 0);
  const investIncome = (stockPnl > 0 ? stockPnl : 0) + (interestNet > 0 ? interestNet : 0);
  total += investExpense;
  income += investIncome;
  return { total, income, categories, incomeCategories, investExpense, investIncome, stockPnl, interestNet };
}

/** 各月金额（kind 口径：支出 = 普通支出 + 当月投资亏损落边；收入 = 普通收入 + 当月投资盈余落边）。
 *  股票与利息在月内各自独立算净额落边（按月各自独立，2026-11-28 拍板同源）。 */
export function spendMonths(records: AccountingRecord[], year: string, kind: '支出' | '收入' = '支出'): { month: string; total: number }[] {
  const byMonth = new Map<string, number>();
  const bump = (m: string, delta: number): void => {
    byMonth.set(m, (byMonth.get(m) ?? 0) + delta);
  };
  const stockByMonth = new Map<string, number>();
  const interestByMonth = new Map<string, number>();
  for (const r of records ?? []) {
    if (!isCountable(r)) continue;
    const day = spendDayOf(r);
    if (day === null || !day.startsWith(year)) continue;
    const m = day.slice(5, 7);
    if (r.category === '收入' && isInvestPnlRecord(r)) {
      const net = recordAmount(r);
      if (r.place === '股票' || r.paymentChannel === '股票') stockByMonth.set(m, (stockByMonth.get(m) ?? 0) + net);
      else interestByMonth.set(m, (interestByMonth.get(m) ?? 0) + net);
      continue;
    }
    if (isInvestmentRecord(r)) continue; // 本金类（买股）不进月份金额
    if (kind === '支出' && r.category === '支出') bump(m, recordAmount(r));
    if (kind === '收入' && r.category === '收入') bump(m, recordAmount(r));
  }
  // 投资按月各自落边
  for (const [m, net] of stockByMonth) bump(m, kind === '支出' ? (net < 0 ? net : 0) : net > 0 ? net : 0);
  for (const [m, net] of interestByMonth) bump(m, kind === '支出' ? (net < 0 ? net : 0) : net > 0 ? net : 0);
  return [...byMonth.entries()].filter(([, total]) => total !== 0).map(([month, total]) => ({ month, total })).sort((a, b) => a.month.localeCompare(b.month));
}

/** 流水里出现过的年份（降序；消费汇总的年份下拉用） */
export function spendYears(records: AccountingRecord[]): string[] {
  const years = new Set<string>();
  for (const r of records ?? []) {
    const day = spendDayOf(r);
    if (day) years.add(day.slice(0, 4));
  }
  return [...years].sort((a, b) => b.localeCompare(a));
}

/** 某期间某主分类下的收入流水明细（日期降序；收入明细弹窗用） */
export function spendIncomeCategoryRecords(
  records: AccountingRecord[],
  year: string,
  month: string | undefined,
  category: string
): AccountingRecord[] {
  return (records ?? [])
    .filter((r) => {
      if (!isCountable(r) || r.category !== '收入' || isInvestmentRecord(r)) return false;
      if (!inPeriod(spendDayOf(r), year, month)) return false;
      return mainCategoryOf(r) === category;
    })
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
}

/** 投资盈亏流水 = 收入类中的「投资性收益」：股票账户的增值/亏损调整与卖出盈亏，
 *  + 其他账户的利息（银行利息分类）与增值调整（余额宝/货币基金增值等）。
 *  亏损记投资支出、盈余记投资收入，按期间净额落一边（暂不含本金进出）。
 *  accountOf = 归属账户（place 优先，退 paymentChannel）；银行利息流水挂在收款账户名下。 */
export function isInvestPnlRecord(r: AccountingRecord): boolean {
  if (!r || r.category !== '收入') return false;
  const s = (r.subCategory ?? '').trim();
  const main = s.includes(' - ') ? s.slice(0, s.indexOf(' - ')) : s;
  return main === '银行利息' || isInvestmentRecord(r);
}

export function investPnlAccountOf(r: AccountingRecord): string {
  return (r.place && r.place !== '外部' ? r.place : '') || r.paymentChannel || '未知账户';
}

export interface InvestPnlStats {
  /** 期间净额（盈 + / 亏 −） */
  net: number;
  /** 按账户分组（净额降序） */
  byAccount: { account: string; amount: number; count: number }[];
  /** 期间全部盈亏流水（日期降序） */
  records: AccountingRecord[];
}

export function investPnlStats(records: AccountingRecord[], year: string, month?: string): InvestPnlStats {
  const list = (records ?? [])
    .filter((r) => {
      if (!isCountable(r) || !isInvestPnlRecord(r)) return false;
      return inPeriod(spendDayOf(r), year, month);
    })
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
  const byAccount = new Map<string, { account: string; amount: number; count: number }>();
  let net = 0;
  for (const r of list) {
    const amount = recordAmount(r);
    net += amount;
    const account = investPnlAccountOf(r);
    const cur = byAccount.get(account);
    if (cur) {
      cur.amount += amount;
      cur.count += 1;
    } else {
      byAccount.set(account, { account, amount, count: 1 });
    }
  }
  return {
    net,
    byAccount: [...byAccount.values()].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)),
    records: list,
  };
}

/** 某期间某账户的投资盈亏流水（账户汇总下钻用；日期降序） */
export function investPnlRecordsOf(
  records: AccountingRecord[],
  year: string,
  month: string | undefined,
  account: string
): AccountingRecord[] {
  return (records ?? [])
    .filter((r) => {
      if (!isCountable(r) || !isInvestPnlRecord(r)) return false;
      if (!inPeriod(spendDayOf(r), year, month)) return false;
      return investPnlAccountOf(r) === account;
    })
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
}

/** 股票总盈亏（差额法，2026-11-28 用户纠错后的权威口径）：
 *  总盈亏 = 当前汇总（现金+持仓） − 累计净转入（transfer 类真转款，含补录）。
 *  流水口径（盈利−亏损）会被历史「快速设置资金」对市值的调整污染——那些是对账
 *  操作不是真实盈亏；差额法直接回答「投进去的钱现在剩多少」。 */
export function stockTotalPnl(
  data: Pick<AccountingData, 'accounts' | 'stocks' | 'transferRecords'>
): { invested: number; worth: number; pnl: number } {
  const stock = stockAccountOf(data.accounts, data.stocks);
  let netIn = 0;
  for (const tr of data.transferRecords ?? []) {
    if (tr.type !== 'transfer') continue;
    const amount = Number(tr.amount) || 0;
    if (tr.toAccount === '股票' && tr.fromAccount !== '股票') netIn += amount;
    else if (tr.fromAccount === '股票' && tr.toAccount !== '股票') netIn -= amount;
  }
  return { invested: netIn, worth: stock.value, pnl: stock.value - netIn };
}

/* ---------- 手续费（股票现金的「更改金额」差额；2026-11-30 用户要求） ---------- */

/** 手续费流水：挂在股票账户 quick_adjust 变动上的对账记录，也就是现金「更改金额」的差额。
 *  认的是「挂在现金调整上」这个事实，不认名字——历史条目叫「股票亏损/股票增值」，新条目叫
 *  「股票手续费/手续费退回」。持仓「更改金额」的重估流水没有对应变动，不算手续费。日期降序。 */
export function stockFeeRecords(data: Pick<AccountingData, 'records' | 'transferRecords'>): AccountingRecord[] {
  const ids = new Set<string>();
  for (const t of data.transferRecords ?? []) {
    if (t?.type !== 'quick_adjust' || !t.recordId) continue;
    if (t.fromAccount !== '股票' && t.toAccount !== '股票') continue;
    ids.add(t.recordId);
  }
  return (data.records ?? [])
    .filter((r) => ids.has(r.id) && isCountable(r))
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
}

export interface StockPnlBreakdown {
  /** 盈利：正数流水之和 */
  profit: number;
  /** 亏损：负数流水之和 **+ 手续费合计**（手续费计入亏损，2026-11-30 用户要求） */
  loss: number;
  /** 手续费净额（正 = 付出去的；负 = 退回多于付出） */
  feeTotal: number;
  feeCount: number;
}

/** 股票收益页「流水口径」的拆分：盈利 / 亏损（含手续费）/ 手续费汇总。
 *  盈亏只有两个来源——持仓「更改金额」的重估差额与手续费；买入卖出是现金与持仓的划转，
 *  不产生流水、不进这里。 */
export function stockPnlBreakdown(data: AccountingData): StockPnlBreakdown {
  const fees = stockFeeRecords(data);
  const feeIds = new Set(fees.map((r) => r.id));
  let feeTotal = 0;
  for (const r of fees) feeTotal -= recordAmount(r);
  let profit = 0;
  let loss = 0;
  for (const r of stockPnlRecords(data.records)) {
    if (feeIds.has(r.id)) continue;
    const amount = recordAmount(r);
    if (amount >= 0) profit += amount;
    else loss += Math.abs(amount);
  }
  return { profit, loss: loss + feeTotal, feeTotal, feeCount: fees.length };
}

export interface StockPnlLedgerRow {
  rec: AccountingRecord;
  amount: number;
  /** 含期初在内的累计（这一行为止） */
  running: number;
  /** 是否期初基准行（itemName 含「期初结转」） */
  opening: boolean;
}

export interface StockPnlLedger {
  /** 期初基准合计（默认 0；账本里有「期初结转 · 总盈亏」锚定流水时即那笔） */
  opening: number;
  /** 全部盈亏流水（含期初），按日期升序 */
  rows: StockPnlLedgerRow[];
  /** 期初之后各笔的净增减 */
  detailSum: number;
  /** 全部累计 = opening + detailSum */
  final: number;
  /** 差额法总盈亏（权威口径） */
  total: number;
  /** 累计与总盈亏是否对平（差不足一分） */
  reconciles: boolean;
}

/**
 * 股票盈亏账本（2026-11-30 用户要求）：明细**以账本里的期初锚为起点**向上累加，不做「从 0 开始」——
 * 从 0 起增看不出期初那笔历史亏损，对不上总盈亏也就无从判断。期初 = itemName 含「期初结转」的
 * 流水合计；逐行给出累计，末行累计应与差额法总盈亏相等（reconciles 即这件事的判定）。
 * 手续费是现金调整的差额，属于盈亏明细的一行，照常计入累计。
 */
export function stockPnlLedger(data: AccountingData): StockPnlLedger {
  const recs = stockPnlRecords(data.records).slice().sort((a, b) => {
    const da = spendDayOf(a) ?? '';
    const db = spendDayOf(b) ?? '';
    if (da !== db) return da < db ? -1 : 1;
    return String(a.timestamp ?? '').localeCompare(String(b.timestamp ?? ''));
  });
  let opening = 0;
  let detailSum = 0;
  let running = 0;
  const rows: StockPnlLedgerRow[] = [];
  for (const rec of recs) {
    const amount = recordAmount(rec);
    const isOpening = (rec.itemName ?? '').includes('期初结转');
    if (isOpening) opening += amount;
    else detailSum += amount;
    running += amount;
    rows.push({ rec, amount, running, opening: isOpening });
  }
  const total = stockTotalPnl(data).pnl;
  return { opening, rows, detailSum, final: running, total, reconciles: Math.abs(running - total) < 0.01 };
}

export function stockPnlRecords(records: AccountingRecord[], year?: string, month?: string): AccountingRecord[] {
  return (records ?? [])
    .filter((r) => {
      if (!isCountable(r) || r.category !== '收入' || !isInvestmentRecord(r)) return false;
      if (r.place !== '股票' && r.paymentChannel !== '股票') return false;
      const day = spendDayOf(r);
      if (day === null) return false;
      if (year && !day.startsWith(year)) return false;
      if (month && day.slice(5, 7) !== month) return false;
      return true;
    })
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
}

/** 某期间某主分类下的流水明细（日期降序；点消费汇总的分类行展开用） */
export function spendCategoryRecords(
  records: AccountingRecord[],
  year: string,
  month: string | undefined,
  category: string
): AccountingRecord[] {
  return (records ?? [])
    .filter((r) => {
      if (!isCountable(r) || r.category !== '支出' || isInvestmentRecord(r)) return false;
      if (!inPeriod(spendDayOf(r), year, month)) return false;
      return mainCategoryOf(r) === category;
    })
    .sort((a, b) => ((spendDayOf(a) ?? '') < (spendDayOf(b) ?? '') ? 1 : -1));
}

/* ---------- 动作面（磁贴笔数 / 时间线 / 自动打卡） ---------- */

/** 某动作日的记账笔数（cancelled 不计） */
export function countActionDay(records: AccountingRecord[], day: string): number {
  let n = 0;
  for (const r of records ?? []) {
    if (isCountable(r) && actionDayOf(r) === day) n++;
  }
  return n;
}

/** 最近 n 笔（按动作时刻降序；cancelled 不计；无时刻的不进） */
export function recentRecords(records: AccountingRecord[], n: number): AccountingRecord[] {
  return (records ?? [])
    .filter((r) => isCountable(r) && actionTsOf(r) !== null)
    .sort((a, b) => actionTsOf(b)! - actionTsOf(a)!)
    .slice(0, Math.max(0, n));
}

export interface ActionDayAgg {
  ts: number;
  count: number;
  spend: number;
  income: number;
}

/** 按记账动作日聚合（时间线一天一条用）：
 *  天键 → { ts: 当天最后一笔时刻, count, spend, income }。
 *  时间线报的是「这天记了什么」（动作口径）——补记的历史消费归它发生那天的快照卡，两边不混。 */
export function aggregateByActionDay(records: AccountingRecord[]): Map<string, ActionDayAgg> {
  const perDay = new Map<string, ActionDayAgg>();
  for (const r of records ?? []) {
    if (!isCountable(r)) continue;
    const ts = actionTsOf(r);
    if (ts === null) continue;
    const day = localDayKey(ts);
    const cur = perDay.get(day);
    const amount = recordAmount(r);
    if (cur) {
      cur.count += 1;
      if (ts > cur.ts) cur.ts = ts;
      if (r.category === '支出') cur.spend += amount;
      else if (r.category === '收入') cur.income += amount;
    } else {
      perDay.set(day, {
        ts,
        count: 1,
        spend: r.category === '支出' ? amount : 0,
        income: r.category === '收入' ? amount : 0,
      });
    }
  }
  return perDay;
}

/** 今天有没有记账（日记自动打卡判据：动作日口径） */
export function hasActionOnDay(records: AccountingRecord[], day: string): boolean {
  return countActionDay(records, day) > 0;
}
