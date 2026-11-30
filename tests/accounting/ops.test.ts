// @vitest-environment node
/**
 * 记账资金动作（ADR-0305，语义对照宏）：即时支出验余额后扣款+写变动；延迟扣款进待扣不动余额；
 * 分期拆条；转账/调余额；扣款回填双方；删除回滚（即时/延迟已扣/股票买卖）。
 * mutateAccounting 走 jsonFileStore + MockVault（默认数据根 .obsidian/plugins/bz/storage）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { setApp } from '../../src/core/app';
import { MockVault } from '../mock-vault';
import { initAccountingStore, loadAccounting } from '../../src/accounting/data';
import {
  addRecord,
  transferFunds,
  adjustBalance,
  deductPendings,
  cancelPending,
  deleteRecord,
  updateRecordAmount,
  updateRecordCategory,
  restoreDeleteSnapshot,
  setStockHoldingValue,
  todayKey,
} from '../../src/accounting/ops';
import { emptyAccountingData } from '../../src/accounting/types';
import type { AccountingData } from '../../src/accounting/types';

const DATA_PATH = '.obsidian/plugins/bz/storage/accounting.json';

function seed(vault: MockVault, data: Partial<AccountingData>): void {
  vault.files.set(DATA_PATH, JSON.stringify({ ...emptyAccountingData(), ...data }));
}

async function makeApp(vault: MockVault) {
  const app = { vault } as never;
  setApp(app);
  initAccountingStore();
  return app;
}

describe('addRecord（录入与扣款联动）', () => {
  beforeEach(() => {
    initAccountingStore('.obsidian/plugins/bz/storage/accounting.json');
  });

  it('即时支出：先验余额再扣款 + 写 record 变动；余额不足抛错且零写入', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 10 } });
    await expect(addRecord({ date: todayKey(), category: '支出', itemName: '太贵', amount: 20, paymentChannel: '余额宝' }))
      .rejects.toThrow('余额不足');
    const afterFail = await loadAccounting();
    expect(afterFail.records.length).toBe(0);
    expect(afterFail.accounts['余额宝']).toBe(10);

    await addRecord({ date: todayKey(), category: '支出', itemName: '硅胶铲', amount: 7.57, paymentChannel: '余额宝', subCategory: '日常用品 - 厨房' });
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBeCloseTo(2.43);
    expect(d.transferRecords).toHaveLength(1);
    expect(d.transferRecords[0].type).toBe('record');
    expect(d.transferRecords[0].fromAccount).toBe('余额宝');
    // 智能默认按支出册记录
    expect(d.lastUsed?.expense?.paymentChannel).toBe('余额宝');
    expect(d.lastUsed?.expense?.subCategory).toBe('日常用品 - 厨房');
  });

  it('延迟扣款（花呗）：不扣余额，进待扣列表 status=pending', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 5 } });
    const rec = await addRecord({ date: todayKey(), category: '支出', itemName: '面粉', amount: 10.89, paymentMethod: '花呗', paymentChannel: '余额宝' });
    expect(rec.isDelayedPayment).toBe(true);
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBe(5); // 没动
    expect(d.transferRecords).toHaveLength(0);
    expect(d.pendingDeductions).toHaveLength(1);
    expect(d.pendingDeductions[0].status).toBe('pending');
    expect(d.pendingDeductions[0].paymentMethod).toBe('花呗');
  });

  it('免息分期：按期数拆成多条待扣款（第i期/共N期）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, {});
    await addRecord({ date: todayKey(), category: '支出', itemName: '物业费', amount: 1184, paymentMethod: '分期付款', installment: { period: 3, amountPerPeriod: 394.67 } });
    const d = await loadAccounting();
    expect(d.pendingDeductions).toHaveLength(3);
    expect(d.pendingDeductions[0].itemName).toContain('第1期/共3期');
    expect(d.pendingDeductions[1].installmentInfo?.current).toBe(2);
  });

  it('收入：入账账户加钱（place=渠道=账户，宏收入同形）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 建行活期存款: 100 } });
    await addRecord({ date: todayKey(), category: '收入', itemName: '工资', amount: 5000, place: '建行活期存款', paymentChannel: '建行活期存款', paymentMethod: '建行活期存款' });
    const d = await loadAccounting();
    expect(d.accounts['建行活期存款']).toBe(5100);
    expect(d.transferRecords[0].type).toBe('record');
    expect(d.transferRecords[0].toAccount).toBe('建行活期存款');
  });
});

describe('transferFunds / adjustBalance', () => {
  beforeEach(() => {
    initAccountingStore('.obsidian/plugins/bz/storage/accounting.json');
  });

  it('转账：验余额、双边挪、写 transfer 变动', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 200, 现金: 0 } });
    await transferFunds({ from: '余额宝', to: '现金', amount: 50 });
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBe(150);
    expect(d.accounts['现金']).toBe(50);
    expect(d.transferRecords[0].type).toBe('transfer');
    await expect(transferFunds({ from: '余额宝', to: '现金', amount: 9999 })).rejects.toThrow('余额不足');
  });

  it('调余额：写 quick_adjust 变动 + 对账记录条目（delta 可负）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 100 } });
    const { delta } = await adjustBalance({ account: '余额宝', newBalance: 146.27, notes: '对账' });
    expect(delta).toBeCloseTo(46.27);
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBeCloseTo(146.27);
    expect(d.transferRecords[0].type).toBe('quick_adjust');
    expect(d.records).toHaveLength(1);
    expect(d.records[0].category).toBe('收入');
  });
});

describe('deductPendings / cancelPending', () => {
  beforeEach(() => {
    initAccountingStore('.obsidian/plugins/bz/storage/accounting.json');
  });

  it('单笔扣款：扣余额 + 待扣与原流水回填 + delayed_deduction 变动 + 快照', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 50 } });
    const rec = await addRecord({ date: todayKey(), category: '支出', itemName: '面粉', amount: 10.89, paymentMethod: '花呗', paymentChannel: '余额宝' });
    const pid = (await loadAccounting()).pendingDeductions[0].id;
    const { done, total, snapshot } = await deductPendings([pid], '余额宝', '2026-11-20');
    expect(done).toBe(1);
    expect(total).toBeCloseTo(10.89);
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBeCloseTo(39.11);
    expect(d.pendingDeductions[0].status).toBe('deducted');
    expect(d.pendingDeductions[0].deductedAccount).toBe('余额宝');
    const origin = d.records.find((r) => r.id === rec.id)!;
    expect(origin.deducted).toBe(true);
    expect(d.transferRecords.some((t) => t.type === 'delayed_deduction')).toBe(true);
    // 撤销扣款：快照原样恢复
    await restoreDeleteSnapshot(snapshot);
    const undone = await loadAccounting();
    expect(undone.accounts['余额宝']).toBe(50);
    expect(undone.pendingDeductions[0].status).toBe('pending');
  });

  it('合并扣款（以月记总账）：余额只动一次、只写一条汇总变动，逐笔仍回填 deducted', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 100 } });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'a', amount: 10, paymentMethod: '花呗' });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'b', amount: 20.5, paymentMethod: '花呗' });
    const ids = (await loadAccounting()).pendingDeductions.map((p) => p.id);
    const { done, total, snapshot } = await deductPendings(ids, '余额宝', '2026-12-01', { merged: true });
    expect(done).toBe(2);
    expect(total).toBeCloseTo(30.5);
    const d = await loadAccounting();
    expect(d.accounts['余额宝']).toBeCloseTo(69.5); // 只动一次
    // 变动只有一条汇总（延迟扣款汇总），不是逐笔两条
    const merged = d.transferRecords.filter((tr) => tr.type === 'batch_delayed_deduction');
    expect(merged).toHaveLength(1);
    expect(merged[0].amount).toBeCloseTo(30.5);
    expect(merged[0].notes ?? '').toContain('花呗');
    expect(d.pendingDeductions.every((p) => p.status === 'deducted')).toBe(true);
    await restoreDeleteSnapshot(snapshot);
    const undone = await loadAccounting();
    expect(undone.accounts['余额宝']).toBe(100);
    expect(undone.pendingDeductions.every((p) => p.status === 'pending')).toBe(true);
    expect(undone.transferRecords.filter((tr) => tr.type === 'batch_delayed_deduction')).toHaveLength(0);
  });

  it('批量扣款余额不足整单拒绝；取消待扣不动余额', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 15 } });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'a', amount: 10, paymentMethod: '花呗' });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'b', amount: 10, paymentMethod: '花呗' });
    const ids = (await loadAccounting()).pendingDeductions.map((p) => p.id);
    await expect(deductPendings(ids, '余额宝')).rejects.toThrow('余额不足');
    expect((await loadAccounting()).accounts['余额宝']).toBe(15);
    expect(await cancelPending(ids[0], 'test')).toBe(true);
    const d = await loadAccounting();
    expect(d.pendingDeductions[0].status).toBe('cancelled');
    expect(d.accounts['余额宝']).toBe(15);
  });
});

describe('deleteRecord（删除回滚）', () => {
  beforeEach(() => {
    initAccountingStore('.obsidian/plugins/bz/storage/accounting.json');
  });

  it('即时支出删除：钱加回 + 流水消失', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 100 } });
    const rec = await addRecord({ date: todayKey(), category: '支出', itemName: '记错', amount: 30, paymentChannel: '余额宝' });
    const out = await deleteRecord(rec.id);
    expect(out).toBeTruthy();
    const d = await loadAccounting();
    expect(d.records.length).toBe(0);
    expect(d.accounts['余额宝']).toBe(100); // 70（扣后）+30（加回）
    // 撤销删除恢复原状
    await restoreDeleteSnapshot(out!.snapshot);
    const undone = await loadAccounting();
    expect(undone.records.length).toBe(1);
    expect(undone.accounts['余额宝']).toBe(70);
  });

  it('延迟已扣记录删除：关联待扣清掉 + 扣掉的钱加回', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 50 } });
    const rec = await addRecord({ date: todayKey(), category: '支出', itemName: '花呗账', amount: 10, paymentMethod: '花呗', paymentChannel: '余额宝' });
    const pid = (await loadAccounting()).pendingDeductions[0].id;
    await deductPendings([pid], '余额宝');
    expect((await loadAccounting()).accounts['余额宝']).toBe(40);
    await deleteRecord(rec.id);
    const d = await loadAccounting();
    expect(d.records.length).toBe(0);
    expect(d.pendingDeductions.length).toBe(0);
    expect(d.accounts['余额宝']).toBe(50);
    expect(d.transferRecords.some((t) => t.type === 'undo_deduction')).toBe(true);
  });

  it('改金额（部分退款）：待扣同步改；即时支出差额退回账户；股票拒改', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 50, 股票: 200 } });
    // 花呗待扣中：改小，待扣同步、不动余额
    await addRecord({ date: todayKey(), category: '支出', itemName: '外卖', amount: 50, paymentMethod: '花呗' });
    let rec = (await loadAccounting()).records[0];
    await updateRecordAmount(rec.id, 30);
    let d = await loadAccounting();
    expect(d.records[0].amount).toBe(30);
    expect(d.pendingDeductions[0].amount).toBe(30);
    expect(d.accounts['余额宝']).toBe(50);
    // 即时支出：改小 30→20，10 元退回账户 + 审计变动
    await addRecord({ date: todayKey(), category: '支出', itemName: '硅胶铲', amount: 30, paymentChannel: '余额宝' });
    rec = (await loadAccounting()).records.find((r) => r.itemName === '硅胶铲')!;
    await updateRecordAmount(rec.id, 20);
    d = await loadAccounting();
    const r2 = d.records.find((r) => r.itemName === '硅胶铲')!;
    expect(r2.amount).toBe(20);
    expect(d.accounts['余额宝']).toBeCloseTo(50 - 20); // 50 种子 −20 实付（退回 10）
    expect(d.transferRecords.some((tr) => (tr.notes ?? '').includes('金额修改'))).toBe(true);
    // 股票拒改
    await addRecord({ date: todayKey(), category: '支出', itemName: '买入X', amount: 100, paymentChannel: '股票', stockTransaction: { type: 'buy', stockCode: '1', stockName: 'X', quantity: 1, price: 100, totalAmount: 100 } });
    const stock = (await loadAccounting()).records.find((r) => r.itemName === '买入X')!;
    await expect(updateRecordAmount(stock.id, 50)).rejects.toThrow('不支持改金额');
  });

  it('改类别（批量）：subCategory 整串替换，不碰钱；撤销恢复', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 余额宝: 50 } });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'a', amount: 10, paymentChannel: '余额宝', subCategory: '其他支出 - AI' });
    await addRecord({ date: todayKey(), category: '支出', itemName: 'b', amount: 20, paymentChannel: '余额宝', subCategory: '其他支出 - TOKEN' });
    const ids = (await loadAccounting()).records.map((r) => r.id);
    const { count, snapshot } = await updateRecordCategory(ids, '学习 - 订阅');
    expect(count).toBe(2);
    const d = await loadAccounting();
    expect(d.records.every((r) => r.subCategory === '学习 - 订阅')).toBe(true);
    expect(d.accounts['余额宝']).toBe(20); // 不碰钱
    expect(d.transferRecords.every((tr) => tr.type === 'record')).toBe(true);
    await restoreDeleteSnapshot(snapshot);
    const undone = await loadAccounting();
    expect(undone.records.some((r) => r.subCategory === '其他支出 - AI')).toBe(true);
    expect(undone.records.some((r) => r.subCategory === '其他支出 - TOKEN')).toBe(true);
  });

  it('股票买入删除：现金加回股票账户、持仓减除（清仓删键）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, {
      accounts: { 股票: 5000 },
      stocks: { '601899-紫金矿业': { stockCode: '601899', stockName: '紫金矿业', totalQuantity: 100, totalCost: 3690, averageCost: 36.9 } },
    });
    const rec = await addRecord({
      date: todayKey(), category: '支出', itemName: '买入紫金矿业(601899)', amount: 3690,
      place: '股票市场', paymentChannel: '股票', paymentMethod: '股票', subCategory: '投资',
      stockTransaction: { type: 'buy', stockCode: '601899', stockName: '紫金矿业', quantity: 100, price: 36.9, totalAmount: 3690, buyMode: 'new' },
    });
    // 买入：现金侧扣「股票」账户（即时支出路径），持仓侧并仓（100+100，成本 3690+3690）
    let d = await loadAccounting();
    expect(d.accounts['股票']).toBe(5000 - 3690);
    expect(d.stocks['601899-紫金矿业'].totalQuantity).toBe(200);
    expect(d.stocks['601899-紫金矿业'].averageCost).toBeCloseTo(36.9);
    await deleteRecord(rec.id);
    const after = await loadAccounting();
    expect(after.accounts['股票']).toBe(5000); // 删除回滚现金
    expect(after.stocks['601899-紫金矿业'].totalQuantity).toBe(100);
    expect(after.stocks['601899-紫金矿业'].totalCost).toBeCloseTo(3690);
  });
});

/* 2026-11-30 用户要求：持仓调整直接输入「调整后的总金额」，差额与盈亏由程序算 */
describe('setStockHoldingValue（目标值口径）', () => {
  const MANUAL = { stockCode: 'MANUAL', stockName: '手工持仓', totalQuantity: 0, totalCost: 1000, averageCost: 0 };

  it('目标高于当前 → 手工持仓调到目标，写一条增值收入；现金不动', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 股票: 100 }, stocks: { 'MANUAL-手工持仓': MANUAL } });
    const out = await setStockHoldingValue(1500, '按券商市值');
    expect(out!.delta).toBe(500);
    const d = await loadAccounting();
    expect(d.stocks['MANUAL-手工持仓'].totalCost).toBe(1500);
    expect(d.accounts['股票']).toBe(100); // 现金不动
    expect(d.transferRecords).toHaveLength(0); // 不写转账
    expect(d.records).toHaveLength(1);
    expect(d.records[0].amount).toBe(500);
    expect(d.records[0].itemName).toBe('股票持仓增值');
  });

  it('目标低于当前 → 差额记减值支出（负数流水）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 股票: 100 }, stocks: { 'MANUAL-手工持仓': MANUAL } });
    const out = await setStockHoldingValue(800);
    expect(out!.delta).toBe(-200);
    const d = await loadAccounting();
    expect(d.stocks['MANUAL-手工持仓'].totalCost).toBe(800);
    expect(d.records[0].amount).toBe(-200);
    expect(d.records[0].itemName).toBe('股票持仓减值');
  });

  it('目标等于当前（差不足一分）→ 返回 null，零写入', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 股票: 100 }, stocks: { 'MANUAL-手工持仓': MANUAL } });
    expect(await setStockHoldingValue(1000.004)).toBeNull();
    const d = await loadAccounting();
    expect(d.records).toHaveLength(0);
    expect(d.stocks['MANUAL-手工持仓'].totalCost).toBe(1000);
  });

  it('目标为负 → 抛错且零写入', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, { accounts: { 股票: 100 }, stocks: { 'MANUAL-手工持仓': MANUAL } });
    await expect(setStockHoldingValue(-1)).rejects.toThrow('不能为负');
    const d = await loadAccounting();
    expect(d.records).toHaveLength(0);
    expect(d.stocks['MANUAL-手工持仓'].totalCost).toBe(1000);
  });

  it('目标低于非手工持仓成本 → 抛错（手工桶不能被减成负数）', async () => {
    const vault = new MockVault();
    await makeApp(vault);
    seed(vault, {
      accounts: { 股票: 0 },
      stocks: {
        '601899-紫金矿业': { stockCode: '601899', stockName: '紫金矿业', totalQuantity: 100, totalCost: 3690, averageCost: 36.9 },
        'MANUAL-手工持仓': { ...MANUAL, totalCost: 0 },
      },
    });
    await expect(setStockHoldingValue(100)).rejects.toThrow('不能低于 3690.00');
    const d = await loadAccounting();
    expect(d.records).toHaveLength(0);
    expect(d.stocks['MANUAL-手工持仓'].totalCost).toBe(0);
  });
});
