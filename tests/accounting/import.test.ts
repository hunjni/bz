// @vitest-environment node
/**
 * 旧总账导入（ADR-0305 决策 2）：幂等并集合并——按 id 去重补缺可重跑；
 * 余额与持仓只在首次导入搬（重跑不盖 bz 侧新事实）；'undefined'/'null' 字符串消毒；
 * legacyHasNewer（重跑时旧账有新流水）判定。mergeLegacy 纯函数，node 可测。
 */
import { describe, it, expect } from 'vitest';
import { mergeLegacy, cleanStr, cleanNum } from '../../src/accounting/import';
import type { LegacyLedger } from '../../src/accounting/import';
import { emptyAccountingData } from '../../src/accounting/types';
import type { AccountingData } from '../../src/accounting/types';

const LEGACY: LegacyLedger = {
  records: [
    { id: 'r1', timestamp: '2026-11-18T02:21:09.581Z', date: '2026-11-18', category: '支出', itemName: '硅胶铲', amount: 7.57, paymentPlatform: 'undefined', spendingType: 'null', paymentChannel: '余额宝', isDelayedPayment: true },
    { id: 'r2', timestamp: '2026-11-17T10:00:00Z', date: '2026-11-17', category: '收入', itemName: '工资', amount: 5000, paymentChannel: '建行活期存款' },
  ],
  transferRecords: [
    { id: 't1', timestamp: '2026-11-18T02:21:09Z', date: '2026-11-18', fromAccount: '余额宝', toAccount: '外部', amount: 7.57, type: 'record', recordId: 'r1' },
  ],
  pendingDeductions: [
    { id: 'p1', recordId: 'r1', date: '2026-11-18', itemName: '硅胶铲', amount: 7.57, paymentMethod: '花呗', createdAt: '2026-11-18T02:21:09Z', status: 'pending' },
  ],
  currentAssets: { 余额宝: 146.27, 现金: 0, 股票: 340051.59 },
  stockPositions: { stocks: { '601899-紫金矿业': { stockCode: '601899', stockName: '紫金矿业', totalQuantity: 100, totalCost: 3690, averageCost: 36.9 } } },
  categories: { 收入: ['工资'], 支出: ['餐饮'] },
  shoppingSubcategories: { 餐饮: ['外卖'] },
  spendingTypes: ['生活支出', '工作支出', '关系支出'],
};

describe('首次导入', () => {
  it('全量搬：流水/变动/待扣 + 余额 + 持仓 + 分类；派生缓存不进 bz', () => {
    const res = mergeLegacy(emptyAccountingData(), LEGACY);
    expect(res.firstImport).toBe(true);
    expect(res.addedRecords).toBe(2);
    expect(res.addedTransfers).toBe(1);
    expect(res.addedPendings).toBe(1);
    expect(res.data.accounts).toEqual({ 余额宝: 146.27, 现金: 0, 股票: 340051.59 });
    expect(Object.keys(res.data.stocks)).toEqual(['601899-紫金矿业']);
    expect(res.data.subcategories).toEqual({ 餐饮: ['外卖'] });
    // 消毒：'undefined'/'null' 字符串剥成缺失
    const r1 = res.data.records.find((r) => r.id === 'r1')!;
    expect(r1.paymentPlatform).toBeUndefined();
    expect(r1.spendingType).toBeUndefined();
    expect(r1.isDelayedPayment).toBe(true);
  });
});

describe('重跑（幂等）', () => {
  it('重复导入不重复；bz 侧已有数据原样保留', () => {
    const first = mergeLegacy(emptyAccountingData(), LEGACY);
    const res = mergeLegacy(first.data, LEGACY);
    expect(res.addedRecords).toBe(0);
    expect(res.addedTransfers).toBe(0);
    expect(res.addedPendings).toBe(0);
    expect(res.data.records.length).toBe(2);
  });

  it('重跑不动余额（bz 侧切换后的新事实不被旧账盖掉）', () => {
    const first = mergeLegacy(emptyAccountingData(), LEGACY);
    const mine: AccountingData = { ...first.data, accounts: { ...first.data.accounts, 余额宝: 999 } };
    const res = mergeLegacy(mine, LEGACY);
    expect(res.data.accounts['余额宝']).toBe(999);
    expect(res.firstImport).toBe(false);
  });

  it('重跑补缺新流水：新 id 并入、旧 id 不动', () => {
    const first = mergeLegacy(emptyAccountingData(), LEGACY);
    first.data.importedAt = '2026-11-20T00:00:00Z'; // 拨到早于 r3 的动作时刻（importedAt 默认=当下，fixture 的相对性才成立）
    const newer: LegacyLedger = {
      ...LEGACY,
      records: [
        ...LEGACY.records!,
        { id: 'r3', timestamp: '2026-11-25T10:00:00Z', date: '2026-11-25', category: '支出', itemName: '后续几笔', amount: 9.9 },
      ],
    };
    const res = mergeLegacy(first.data, newer);
    expect(res.addedRecords).toBe(1);
    expect(res.data.records.map((r) => r.id).sort()).toEqual(['r1', 'r2', 'r3']);
    // 旧账里新增的流水晚于 importedAt → 提示缺口
    expect(res.legacyHasNewer).toBe(true);
  });

  it('重跑无新流水不提示', () => {
    const first = mergeLegacy(emptyAccountingData(), LEGACY);
    const res = mergeLegacy(first.data, LEGACY);
    expect(res.legacyHasNewer).toBe(false);
  });
});

describe('消毒（cleanStr / cleanNum）', () => {
  it("字符串脏值 'undefined'/'null'/空串 → undefined；数字脏值 NaN → undefined", () => {
    expect(cleanStr('undefined')).toBeUndefined();
    expect(cleanStr('null')).toBeUndefined();
    expect(cleanStr('  ')).toBeUndefined();
    expect(cleanStr('余额宝')).toBe('余额宝');
    expect(cleanNum('12.5')).toBe(12.5);
    expect(cleanNum('abc')).toBeUndefined();
    expect(cleanNum(null)).toBeUndefined();
  });
});
