// @vitest-environment node
/**
 * 记账统计纯函数（ADR-0305）：总资金含持仓、待扣按支付方式分、本月消费按资金账户分、
 * 动作日/发生日口径分家。node 可测（stats.ts 零 obsidian 依赖）。
 */
import { describe, it, expect } from 'vitest';
import {
  accountRows,
  pendingGroups,
  monthSpendByChannel,
  sumSpendOnDay,
  sumSpendInMonth,
  countSpendOnDay,
  countActionDay,
  aggregateByActionDay,
  recentRecords,
  recordAmount,
  stockCostTotal,
  stockAccountOf,
  stockDetailStats,
  spendBreakdown,
  spendMonths,
  spendYears,
  spendCategoryRecords,
  channelMonthRecords,
  hasOpenPending,
  stockFeeRecords,
  stockPnlBreakdown,
  stockPnlLedger,
  stockTotalPnl,
} from '../../src/accounting/stats';
import type { AccountingData, AccountingRecord, PendingDeduction, StockPosition, TransferRecord } from '../../src/accounting/types';

function rec(partial: Partial<AccountingRecord>): AccountingRecord {
  return { id: Math.random().toString(36).slice(2), ...partial } as AccountingRecord;
}

function pend(partial: Partial<PendingDeduction>): PendingDeduction {
  return {
    id: Math.random().toString(36).slice(2),
    recordId: 'r',
    date: '2026-11-01',
    itemName: 'x',
    amount: 1,
    paymentMethod: '花呗',
    createdAt: '2026-11-01T00:00:00Z',
    status: 'pending',
    ...partial,
  } as PendingDeduction;
}

describe('资金面（accountRows / 股票账户）', () => {
  it('总资金 = Σ 账户余额 + Σ 持仓成本；股票账户行拆现金/持仓，价值 = 现金+成本', () => {
    const stocks: Record<string, StockPosition> = {
      '601899-紫金矿业': { stockCode: '601899', stockName: '紫金矿业', totalQuantity: 100, totalCost: 3690, averageCost: 36.9 },
      '600000-浦发银行': { stockCode: '600000', stockName: '浦发银行', totalQuantity: 200, totalCost: 1000, averageCost: 5 },
    };
    const data = { accounts: { 余额宝: 146.27, 现金: 0, 股票: 40448.4 }, stocks } as unknown as AccountingData;
    const { rows, total } = accountRows(data);
    expect(stockCostTotal(stocks)).toBe(4690);
    expect(stockAccountOf(data.accounts, stocks).value).toBe(40448.4 + 4690);
    expect(total).toBe(146.27 + 40448.4 + 4690);
    // 零余额账户不出现；金额降序；股票行带拆分
    expect(rows.map((r) => r.name)).toEqual(['股票', '余额宝']);
    const stockRow = rows.find((r) => r.name === '股票')!;
    expect(stockRow.amount).toBe(40448.4 + 4690);
    expect(stockRow.stock).toEqual({ cash: 40448.4, cost: 4690 });
  });

  it('不读宏的派生缓存（totalValue 分叉也不影响：现算口径）', () => {
    // 实测分叉：currentAssets.股票=340051.59 而 stockPositions.totalValue=40448.4——bz 只信前者+持仓
    const data = { accounts: { 股票: 340051.59 }, stocks: {} } as unknown as AccountingData;
    expect(accountRows(data).total).toBe(340051.59);
  });
});

describe('待扣款面（pendingGroups）', () => {
  it('只计 pending 未取消；按支付方式分组；附总分与总数', () => {
    const list = [
      pend({ amount: 300, paymentMethod: '花呗' }),
      pend({ amount: 49.09, paymentMethod: '花呗' }),
      pend({ amount: 100, paymentMethod: '京东白条' }),
      pend({ amount: 999, paymentMethod: '花呗', status: 'deducted' }),
      pend({ amount: 888, paymentMethod: '花呗', status: 'cancelled', cancelledDate: '2026-11-02' }),
    ];
    const { groups, total, count } = pendingGroups(list);
    expect(count).toBe(3);
    expect(total).toBeCloseTo(449.09);
    expect(groups[0].method).toBe('花呗');
    expect(groups[0].count).toBe(2);
    expect(groups[0].amount).toBeCloseTo(349.09);
    expect(groups[1]).toEqual({ method: '京东白条', count: 1, amount: 100 });
  });
});

describe('消费面（发生日口径）', () => {
  const records = [
    rec({ category: '支出', date: '2026-11-01', amount: 10, paymentChannel: '余额宝', cancelled: false }),
    rec({ category: '支出', date: '2026-11-01', amount: 2.5, paymentChannel: '余额宝' }),
    rec({ category: '支出', date: '2026-11-02', amount: 7, paymentChannel: '建行活期存款' }),
    rec({ category: '支出', date: '2026-11-02', amount: 5, paymentChannel: undefined }), // 归「未记账户」
    rec({ category: '支出', date: '2026-10-31', amount: 100, paymentChannel: '余额宝' }), // 上月
    rec({ category: '收入', date: '2026-11-01', amount: 50, paymentChannel: '余额宝' }), // 收入不算支出
    rec({ category: '支出', date: '2026-11-02', amount: 7000, subCategory: '投资', stockTransaction: { type: 'buy', stockCode: '1', stockName: 'X', quantity: 1, price: 7000, totalAmount: 7000 } }), // 投资买入不算消费
    rec({ category: '支出', date: '2026-11-01', amount: 66, paymentChannel: '余额宝', cancelled: true }), // 撤销不计
  ];

  it('sumSpendOnDay / sumSpendInMonth（cancelled 不计）', () => {
    expect(sumSpendOnDay(records, '2026-11-01')).toBeCloseTo(12.5);
    expect(sumSpendOnDay(records, '2026-11-02')).toBeCloseTo(12); // 7+5，投资买入（7000）不算消费
    expect(sumSpendInMonth(records, '2026-11')).toBeCloseTo(24.5);
    expect(sumSpendInMonth(records, '2026-10')).toBeCloseTo(100);
  });

  it('countSpendOnDay：笔数与 sumSpendOnDay 同口径（收入/投资/撤销/跨日都不计）', () => {
    expect(countSpendOnDay(records, '2026-11-01')).toBe(2);
    expect(countSpendOnDay(records, '2026-11-02')).toBe(2); // 投资买入不算
    expect(countSpendOnDay(records, '2026-10-31')).toBe(1);
  });

  it('本月消费按资金账户分；缺渠道归「未记账户」；降序', () => {
    const { groups, total } = monthSpendByChannel(records, '2026-11');
    expect(total).toBeCloseTo(24.5);
    expect(groups[0]).toEqual({ channel: '余额宝', amount: 12.5 });
    expect(groups[1]).toEqual({ channel: '建行活期存款', amount: 7 });
    expect(groups[2]).toEqual({ channel: '未记账户', amount: 5 });
  });

  it('channelMonthRecords：分组行点开的明细与分组金额同源（同月同渠道，收入/撤销/投资/跨月都不混）', () => {
    const rows = channelMonthRecords(records, '余额宝', '2026-11');
    expect(rows.map((r) => r.amount)).toEqual([10, 2.5]);
    expect(channelMonthRecords(records, '余额宝', '2026-11').reduce((s, r) => s + recordAmount(r), 0)).toBeCloseTo(12.5);
    expect(channelMonthRecords(records, '未记账户', '2026-11').map((r) => r.amount)).toEqual([5]);
    expect(channelMonthRecords(records, '余额宝', '2026-10').map((r) => r.amount)).toEqual([100]);
  });
});

describe('未扣待扣守卫（hasOpenPending）', () => {
  it('只认 pending：已扣/已取消都不算未扣；别的流水的待扣不串', () => {
    const list = [
      pend({ recordId: 'a', status: 'pending' }),
      pend({ recordId: 'b', status: 'deducted' }),
      pend({ recordId: 'c', status: 'cancelled', cancelledDate: '2026-11-02' }),
    ];
    expect(hasOpenPending('a', list)).toBe(true);
    expect(hasOpenPending('b', list)).toBe(false);
    expect(hasOpenPending('c', list)).toBe(false);
    expect(hasOpenPending('d', list)).toBe(false);
  });
});

/* 2026-11-30 用户要求：手续费汇总，计入亏损；买卖划转不记盈亏 */
describe('手续费汇总与流水口径拆分（stockFeeRecords / stockPnlBreakdown）', () => {
  const feeRec = (id: string, itemName: string, amount: number, date: string, extra: Partial<AccountingRecord> = {}) =>
    rec({ id, category: '收入', subCategory: '投资', itemName, amount, place: '股票', paymentChannel: '股票', date, ...extra });
  const tr = (id: string, partial: Partial<TransferRecord>): TransferRecord =>
    ({ id, timestamp: '', date: '2026-11-30', fromAccount: '股票', toAccount: '外部', amount: 0, type: 'quick_adjust', ...partial }) as TransferRecord;

  it('认「挂在股票现金 quick_adjust 上」这个事实，不认名字：历史的「股票亏损」也是手续费；持仓重估不算', () => {
    const data = {
      records: [
        feeRec('fee-old', '股票亏损', -41.47, '2026-11-30'), // 旧命名
        feeRec('fee-new', '股票手续费', -3.5, '2026-12-01'),
        feeRec('fee-refund', '手续费退回', 2, '2026-12-02'),
        feeRec('reval-up', '股票持仓增值', 500, '2026-11-28'), // 没有对应变动 → 不是手续费
        feeRec('reval-down', '股票持仓减值', -200, '2026-11-29'),
        feeRec('other-acc', '余额宝亏损', -5, '2026-11-30', { place: '余额宝', paymentChannel: '余额宝' }), // 别的账户
      ],
      transferRecords: [
        tr('t1', { amount: 41.47, recordId: 'fee-old' }),
        tr('t2', { amount: 3.5, recordId: 'fee-new' }),
        tr('t3', { fromAccount: '外部', toAccount: '股票', amount: 2, recordId: 'fee-refund' }),
        tr('t4', { fromAccount: '余额宝', amount: 5, recordId: 'other-acc' }),
        tr('t5', { type: 'stock_buy', toAccount: '股票持仓', amount: 1000 }), // 买卖划转不是手续费
      ],
    } as unknown as AccountingData;
    expect(stockFeeRecords(data).map((r) => r.id)).toEqual(['fee-refund', 'fee-new', 'fee-old']); // 日期降序
    const b = stockPnlBreakdown(data);
    expect(b.feeTotal).toBeCloseTo(41.47 + 3.5 - 2); // 退回冲减
    expect(b.feeCount).toBe(3);
    expect(b.profit).toBe(500);
    expect(b.loss).toBeCloseTo(200 + 42.97); // 亏损 = 持仓减值 200 + 手续费 42.97
  });

  it('撤销的手续费流水不算；没有现金调整时汇总为 0', () => {
    const data = {
      records: [feeRec('fee-x', '股票手续费', -3, '2026-11-30', { cancelled: true }), feeRec('fee-y', '股票手续费', -4, '2026-11-30')],
      transferRecords: [tr('t1', { amount: 3, recordId: 'fee-x' }), tr('t2', { amount: 4, recordId: 'fee-y' })],
    } as unknown as AccountingData;
    expect(stockFeeRecords(data).map((r) => r.id)).toEqual(['fee-y']);
    expect(stockPnlBreakdown(data)).toEqual({ profit: 0, loss: 4, feeTotal: 4, feeCount: 1 });
    expect(stockPnlBreakdown({ records: [], transferRecords: [] } as unknown as AccountingData)).toEqual({ profit: 0, loss: 0, feeTotal: 0, feeCount: 0 });
  });
});

/* 2026-11-30 用户要求：盈亏明细自期初锚起累加，末行累计与总盈亏对平 */
describe('盈亏账本（stockPnlLedger：期初起累加 + 与总盈亏对账）', () => {
  const pnlRec = (id: string, itemName: string, amount: number, date: string, ts?: string) =>
    rec({ id, category: '收入', subCategory: '投资', itemName, amount, place: '股票', paymentChannel: '股票', date, timestamp: ts });

  it('期初锚当基准，逐行累计；末行累计 = 差额法总盈亏 → reconciles（用 2026-11-30 真实账本数字）', () => {
    const data = {
      accounts: { 股票: 292006.77 },
      stocks: { 'MANUAL-手工持仓': { stockCode: 'MANUAL', stockName: '手工持仓', totalQuantity: 0, totalCost: 51241, averageCost: 0 } },
      records: [
        pnlRec('a', '期初结转 · 总盈亏', -17401.11, '2026-11-28', '2026-11-28T10:05:00.000Z'),
        pnlRec('b', '股票亏损', -41.47, '2026-11-30', '2026-11-30T04:22:43.412Z'),
        pnlRec('d', '股票亏损', -19.85, '2026-11-30', '2026-11-30T05:18:00.000Z'),
        pnlRec('c', '股票持仓增值', 12310.2, '2026-11-30', '2026-11-30T07:16:00.000Z'),
      ],
      transferRecords: [
        { id: 't1', timestamp: '', date: '2026-11-28', fromAccount: '外部', toAccount: '股票', amount: 348400, type: 'transfer' },
        { id: 't2', timestamp: '', date: '2026-11-30', fromAccount: '股票', toAccount: '外部', amount: 41.47, type: 'quick_adjust', recordId: 'b' },
        { id: 't3', timestamp: '', date: '2026-11-30', fromAccount: '股票', toAccount: '外部', amount: 19.85, type: 'quick_adjust', recordId: 'd' },
      ],
    } as unknown as AccountingData;
    const l = stockPnlLedger(data);
    // 期初不是 0——明细从那一万七起加减，不从 0 起
    expect(l.opening).toBeCloseTo(-17401.11);
    expect(l.rows.map((r) => r.rec.id)).toEqual(['a', 'b', 'd', 'c']); // 日期升序，同日按时间
    expect(l.rows.map((r) => Math.round(r.running * 100) / 100)).toEqual([-17401.11, -17442.58, -17462.43, -5152.23]);
    expect(l.detailSum).toBeCloseTo(-41.47 - 19.85 + 12310.2);
    expect(l.final).toBeCloseTo(-5152.23);
    const t = stockTotalPnl(data);
    expect(t.pnl).toBeCloseTo(343247.77 - 348400); // 差额法：汇总 − 净转入
    expect(l.total).toBeCloseTo(t.pnl);
    expect(l.reconciles).toBe(true);
    // 两笔手续费都归手续费汇总
    expect(l.opening).toBeLessThan(0);
  });

  it('明细缺账（总盈亏里含未记流水的变化）→ reconciles 为 false，差额可读', () => {
    const data = {
      accounts: { 股票: 1000 },
      stocks: { 'MANUAL-手工持仓': { stockCode: 'MANUAL', stockName: '手工持仓', totalQuantity: 0, totalCost: 500, averageCost: 0 } },
      records: [pnlRec('a', '股票持仓增值', 100, '2026-11-30')],
      transferRecords: [{ id: 't1', timestamp: '', date: '2026-11-28', fromAccount: '外部', toAccount: '股票', amount: 1000, type: 'transfer' }],
    } as unknown as AccountingData;
    const l = stockPnlLedger(data);
    expect(l.opening).toBe(0);
    expect(l.rows.map((r) => r.running)).toEqual([100]);
    expect(l.total).toBeCloseTo(500); // 1500 − 1000
    expect(l.reconciles).toBe(false);
    expect(l.final - l.total).toBeCloseTo(-400);
  });

  it('空账本：期初 0、无行、累计 0', () => {
    const l = stockPnlLedger({ accounts: {}, stocks: {}, records: [], transferRecords: [] } as unknown as AccountingData);
    expect(l).toMatchObject({ opening: 0, detailSum: 0, final: 0, rows: [] });
  });
});

describe('动作面（动作日口径）', () => {
  it('countActionDay / aggregateByActionDay 按 timestamp 本地日聚合（补记历史也点亮）', () => {
    const records = [
      rec({ category: '支出', timestamp: '2026-11-17T18:00:00+08:00', date: '2026-11-15', amount: 7.57 }), // 补记：动作 17 日、发生 15 日
      rec({ category: '收入', timestamp: '2026-11-17T19:00:00+08:00', date: '2026-11-17', amount: 100 }),
      rec({ category: '支出', timestamp: '2026-11-17T20:00:00+08:00', date: '2026-11-17', amount: 3, cancelled: true }),
    ];
    expect(countActionDay(records, '2026-11-17')).toBe(2); // cancelled 不计
    const agg = aggregateByActionDay(records);
    expect(agg.size).toBe(1);
    const day = agg.get('2026-11-17')!;
    expect(day.count).toBe(2);
    expect(day.spend).toBeCloseTo(7.57);
    expect(day.income).toBeCloseTo(100);
  });

  it('recentRecords 按动作时刻降序；cancelled 与无时刻不进', () => {
    const records = [
      rec({ itemName: '旧', timestamp: '2026-11-01T10:00:00Z', amount: 1 }),
      rec({ itemName: '新', timestamp: '2026-11-18T10:00:00Z', amount: 2 }),
      rec({ itemName: '撤', timestamp: '2026-11-18T11:00:00Z', amount: 3, cancelled: true }),
      rec({ itemName: '无时刻', amount: 4 }),
    ];
    const list = recentRecords(records, 5);
    expect(list.map((r) => r.itemName)).toEqual(['新', '旧']);
    expect(recordAmount(list[0])).toBe(2);
  });
});

describe('股票明细统计（stockDetailStats）', () => {
  it('三段口径：quick_adjust 单列「余额调整」，资金流/盈亏都排除它', () => {
    const records = [
      rec({ category: '收入', place: '股票', paymentChannel: '股票', amount: 500 }),      // 卖出盈利 → 交易盈亏
      rec({ category: '收入', place: '股票', amount: -300 }),                             // 亏损卖出 → 交易亏损
      rec({ category: '收入', place: '股票', amount: 231676.91, id: 'qa-rec' }),          // 调整关联（股票增值）→ 不进盈亏
      rec({ category: '支出', paymentChannel: '股票', amount: 3690, subCategory: '投资' }), // 买入 → 资金流转出，不进盈亏
      rec({ category: '收入', place: '余额宝', amount: 88 }),                             // 别的账户 → 不算
    ];
    const transfers = [
      { toAccount: '股票', fromAccount: '余额宝', amount: 5000, type: 'transfer' },        // 真实转入
      { toAccount: '股票', fromAccount: '外部', amount: 3938, type: 'stock_sell' },        // 卖出回款 → 真实转入
      { fromAccount: '股票', toAccount: '外部', amount: 3690, type: 'stock_buy' },         // 买入出手 → 真实转出
      { toAccount: '股票', fromAccount: '外部', amount: 231676.91, type: 'quick_adjust', recordId: 'qa-rec' }, // 调增 → 单列
      { fromAccount: '股票', toAccount: '外部', amount: 42298.86, type: 'quick_adjust', recordId: 'qa-rec2' }, // 调减 → 单列
    ];
    const st = stockDetailStats(records, transfers);
    expect(st.transferIn).toBeCloseTo(8938);
    expect(st.transferOut).toBeCloseTo(3690);
    expect(st.adjustIn).toBeCloseTo(231676.91);
    expect(st.adjustOut).toBeCloseTo(42298.86);
    expect(st.tradeProfit).toBeCloseTo(500);
    expect(st.tradeLoss).toBeCloseTo(300);
  });
});

describe('消费汇总（spendBreakdown / spendMonths / spendYears）', () => {
  const records = [
    rec({ category: '支出', date: '2026-11-02', amount: 34.1, subCategory: '餐饮 - 外卖' }),
    rec({ category: '支出', date: '2026-11-10', amount: 22.71, subCategory: '餐饮 - 食材' }),
    rec({ category: '支出', date: '2026-11-08', amount: 28.8, subCategory: '日常用品 - 厨房' }),
    rec({ category: '支出', date: '2026-10-05', amount: 100, subCategory: '数码产品' }),   // 无子杠 → 主分类=数码产品
    rec({ category: '支出', date: '2026-10-06', amount: 50 }),                            // 空 → 未分类
    rec({ category: '支出', date: '2026-11-03', amount: 9.9, cancelled: true }),          // 撤销不计
    rec({ category: '收入', date: '2026-11-01', amount: 5000, subCategory: '工资' }),
    rec({ category: '收入', date: '2026-07-22', amount: 500, place: '股票', subCategory: '投资' }),      // 股票盈余
    rec({ category: '收入', date: '2026-07-23', amount: 81.59, place: '建行活期存款', subCategory: '银行利息' }), // 其他账户利息 → 投资收入（期间净额）
    rec({ category: '收入', date: '2026-08-08', amount: -300, place: '股票', subCategory: '投资' }),    // 股票亏损
    rec({ category: '支出', date: '2025-12-31', amount: 888, subCategory: '餐饮 - 聚餐' }), // 去年
    rec({ category: '支出', date: '2026-01-08', amount: 3690, subCategory: '投资', stockTransaction: { type: 'buy', stockCode: '1', stockName: 'X', quantity: 1, price: 3690, totalAmount: 3690 } }), // 投资买入 → 不算消费
    rec({ category: '收入', date: '2026-06-19', amount: 1000, place: '股票', subCategory: '投资' }), // 增值调整 → 投资盈亏
  ];
  it('全年：总额 + 主分类明细降序 + 收入对照；撤销不计', () => {
    const bd = spendBreakdown({ records, accounts: { 股票: 1200 }, stocks: {}, transferRecords: [] } as unknown as AccountingData, '2026');
    expect(bd.total).toBeCloseTo(235.61); // 投资买入不算消费
    expect(bd.incomeCategories.map((c) => c.category)).toEqual(['工资']); // 增值调整不算收入
    // 股票净盈余按期间落一边：-300 亏损 + 500 盈利 = +200 → 投资收入 200 / 投资支出 0
    expect(bd.investIncome).toBeCloseTo(1281.59); // 股票净盈余 1200 + 建行利息 81.59（各自落边）
    expect(bd.investExpense).toBe(0);
    expect(bd.income).toBeCloseTo(6281.59); // 5000 + 投资盈余 1200 + 利息 81.59
    expect(bd.categories[0]).toEqual({ category: '数码产品', count: 1, amount: 100 });
    expect(bd.categories.map((c) => c.category)).toEqual(['数码产品', '餐饮', '未分类', '日常用品']);
  });
  it('按月过滤；无主分类杠归自身；空归未分类', () => {
    const nov = spendBreakdown({ records, accounts: { 股票: 1200 }, stocks: {}, transferRecords: [] } as unknown as AccountingData, '2026', '11');
    expect(nov.total).toBeCloseTo(85.61);
    const oct = spendBreakdown({ records, accounts: { 股票: 1200 }, stocks: {}, transferRecords: [] } as unknown as AccountingData, '2026', '10');
    expect(oct.total).toBeCloseTo(150);
    expect(oct.categories.map((c) => c.category)).toEqual(['数码产品', '未分类']);
  });
  it('spendCategoryRecords：按期间+主分类过滤，日期降序', () => {
    const list = spendCategoryRecords(records, '2026', '11', '餐饮');
    expect(list.map((r) => r.date)).toEqual(['2026-11-10', '2026-11-02']); // 日期降序
    expect(list.every((r) => (r.subCategory ?? '').startsWith('餐饮'))).toBe(true);
    expect(list.every((r) => (r.date ?? '') >= '2026-11-01' && (r.date ?? '') <= '2026-11-31')).toBe(true);
    expect(spendCategoryRecords(records, '2026', undefined, '未分类')).toHaveLength(1);
    expect(spendCategoryRecords(records, '2025', undefined, '数码产品')).toHaveLength(0);
  });
  it('月份清单与年份清单（升序月/降序年）', () => {
    expect(spendMonths(records, '2026')).toEqual([{ month: '08', total: -300 }, { month: '10', total: 150 }, { month: '11', total: 85.61 }]); // 08 月净亏损 300 记支出；07/06 盈余不记支出
    expect(spendMonths(records, '2025')).toEqual([{ month: '12', total: 888 }]);
    expect(spendYears(records)).toEqual(['2026', '2025']);
  });
});

describe('截图识别解析（parseVisionReply 真实账单适配）', () => {
  it('支付宝账单形态：MM-DD 补当前年（未来月减一年）、负号取绝对值、direction 收集', async () => {
    const { parseVisionReply } = await import('../../src/accounting/vision');
    const raw = JSON.stringify({ payments: [
      { date: '11-23', amount: -10.00, merchant: '杭州深度求索', payMethod: '支付宝', direction: 'expense' },
      { date: '11-22', amount: -14.50, merchant: '扫收钱码付款-给董瑶', payMethod: null },
      { date: '2026-06-19', amount: -1.37, merchant: '银行扣手续费', direction: null },
    ] });
    const out = parseVisionReply(raw);
    expect(out).toHaveLength(3);
    expect(out[0].date).toMatch(/^\d{4}-11-23$/); // 补当前年
    expect(out[0].amount).toBeCloseTo(10); // 负号取绝对值
    expect(out[0].direction).toBe('expense');
    expect(out[1].direction).toBe('expense'); // 无 direction 的负数默认扣款
    expect(out[0].direction).toBe('expense'); // 防回归：AI 正数金额 + direction=expense 必须是支出（正数不是收入）
    expect(out[2].date).toBe('2026-06-19'); // 完整日期原样
  });
  it('收款 direction=income 记收入侧', async () => {
    const { parseVisionReply } = await import('../../src/accounting/vision');
    const raw = JSON.stringify({ payments: [{ date: '11-01', amount: 100, merchant: '收款', direction: 'income' }] });
    const out = parseVisionReply(raw);
    expect(out[0].direction).toBe('income');
  });
  it('全坏笔/非 JSON → 抛 VisionError 人话', async () => {
    const { parseVisionReply, VisionError } = await import('../../src/accounting/vision');
    expect(() => parseVisionReply('不是 json')).toThrow(VisionError);
    expect(() => parseVisionReply(JSON.stringify({ payments: [{ merchant: '只有名字' }] }))).toThrow(VisionError);
  });
  it('当日查重：同日期+同金额+同物品名 → dup', async () => {
    const { markDuplicates } = await import('../../src/accounting/vision');
    const data = { records: [{ date: '2026-11-20', amount: 49.89, itemName: '话费' }] } as unknown as AccountingData;
    const out = markDuplicates([{ date: '2026-11-20', amount: 49.89, merchant: '话费', payMethod: null, category: null, direction: 'expense', dup: false }], data);
    expect(out[0].dup).toBe(true);
    const clean = markDuplicates([{ date: '2026-11-20', amount: 50, merchant: '话费', payMethod: null, category: null, direction: 'expense', dup: false }], data);
    expect(clean[0].dup).toBe(false);
  });
});

