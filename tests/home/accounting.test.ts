// @vitest-environment node
/**
 * 记账首页接入（ADR-0292）：
 *  - 总账只读纯函数：两个时间口径分家（动作日 timestamp / 消费日 date）、cancelled 排除、
 *    按动作日聚合（时间线一天一条）、金额打码；
 *  - collectRiver 集成（MockVault）：磁贴计数与快照卡数据、缺失/坏数据容错、只读不建文件；
 *  - collectTimelineEvents 集成：一天一条聚合、窗口过滤（补记的历史消费不进时间线）；
 *  - 快照卡渲染：打码/揭示两态、总账没接过整卡不出、预告栏拼位；
 *  - 时间线渲染打码：FlowOpts.maskAccounting 只改 accounting 域文案；
 *  - 命令转发解析：quickadd:choice:* 按名认领（uuid 机器本地，不能写死）。
 * （自动打卡的写入语义在 tests/diary/daily-auto-check.test.ts。）
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { DEFAULT_SETTINGS } from '../../src/settings';
import {
  collectRiver, EMPTY_COUNTS, dateStrOf,
} from '../../src/home/river';
import { collectTimelineEvents } from '../../src/home/timeline-collect';
import {
  isCountable, recordAmount, actionDayOf, spendDayOf,
  countActionDay, sumSpendOnDay, sumSpendInMonth, recentRecords,
  aggregateByActionDay, resolveAccountingCommand,
  LEDGER_PATH,
} from '../../src/home/accounting';
import {
  accountingHtml, nextHtml, flowHtml, maskAmounts,
  EMPTY_COUNTS as SHARED_EMPTY_COUNTS,
} from '../../src/home/render';
import type { RiverData } from '../../src/home/render';

const NOW = new Date(2026, 8, 7, 21, 36).getTime(); // 2026-09-07 周一晚（与 river.test 同基准）
const DAY = 86400000;
const TODAY = dateStrOf(NOW);

/** 总账记录夹具：ts(h,m) = 2026-09-07 当天 ISO 时刻 */
const iso = (h: number, m: number): string => new Date(2026, 8, 7, h, m).toISOString();

/** 五笔夹具：今天动作记了 4 笔（1 笔已撤销），其中面粉是补记 09-05 的消费；另有 8 月一笔 */
const RECORDS = [
  { timestamp: iso(10, 0), date: '2026-09-07', category: '支出', itemName: '黄油', amount: 12.5 },
  { timestamp: iso(11, 0), date: '2026-09-05', category: '支出', itemName: '面粉', amount: 30 },
  { timestamp: iso(12, 0), date: '2026-09-06', category: '收入', itemName: '工资', amount: 100 },
  { timestamp: iso(13, 0), date: '2026-09-07', category: '支出', itemName: '已撤销那笔', amount: 999, cancelled: true },
  { timestamp: '2026-08-30T09:00:00.000Z', date: '2026-08-30', category: '支出', itemName: '八月账', amount: 55.5 },
];

/* ---------- 纯函数：口径分家 ---------- */

describe('记账纯函数（ADR-0292 口径分家）', () => {
  it('动作日 vs 消费日：今天记了 3 笔（cancelled 不计），今天「花的钱」只有黄油那笔', () => {
    expect(countActionDay(RECORDS, TODAY)).toBe(3); // 黄油/面粉/工资；已撤销那笔不计
    // 面粉动作在今天、消费发生在 09-05（补记）——钱按发生日记
    expect(sumSpendOnDay(RECORDS, TODAY)).toBe(12.5);
    expect(sumSpendOnDay(RECORDS, '2026-09-05')).toBe(30);
    expect(sumSpendInMonth(RECORDS, '2026-09')).toBe(42.5);
    expect(sumSpendInMonth(RECORDS, '2026-08')).toBe(55.5);
  });

  it('口径分家：动作日取 timestamp、消费日取 date，字段缺失各自回落 null', () => {
    const r = { timestamp: iso(9, 30), date: '2026-09-01' };
    expect(actionDayOf(r)).toBe(TODAY);
    expect(spendDayOf(r)).toBe('2026-09-01');
    expect(actionDayOf({ date: '2026-09-01' })).toBeNull();
    expect(spendDayOf({ timestamp: iso(9, 30) })).toBeNull();
    expect(spendDayOf({ date: '不是日期' })).toBeNull();
  });

  it('cancelled 不计任何口径；无时刻的记录不进最近几笔', () => {
    expect(isCountable({ cancelled: true })).toBe(false);
    expect(recentRecords(RECORDS, 3).map((r) => r.itemName)).toEqual(['工资', '面粉', '黄油']);
    expect(recentRecords([{ itemName: '无时刻', date: TODAY }], 3)).toEqual([]);
  });

  it('按动作日聚合：一天一条，ts = 当天最后一笔，支出/收入分开合计（cancelled 不计）', () => {
    const agg = aggregateByActionDay(RECORDS);
    expect(agg.get(TODAY)).toEqual({ ts: new Date(2026, 8, 7, 12, 0).getTime(), count: 3, spend: 42.5, income: 100 });
    expect(agg.get('2026-08-30')).toEqual({ ts: Date.parse('2026-08-30T09:00:00.000Z'), count: 1, spend: 55.5, income: 0 });
  });

  it('实付金额：amount 优先、退 totalPrice；非有限数 → 0', () => {
    expect(recordAmount({ amount: 12.5 })).toBe(12.5);
    expect(recordAmount({ totalPrice: 9.9 })).toBe(9.9);
    expect(recordAmount({ amount: 'x' })).toBe(0);
  });

  it('maskAmounts：¥ 金额一律换 ¥**（整数/小数都吃，笔数数字不动）', () => {
    expect(maskAmounts('记了 3 笔账，支出 ¥42.50，收入 ¥100')).toBe('记了 3 笔账，支出 ¥**，收入 ¥**');
    expect(maskAmounts('黄油 ¥25.81')).toBe('黄油 ¥**');
    expect(maskAmounts('记了 12 笔账')).toBe('记了 12 笔账'); // 不带 ¥ 的数字不碰
  });
});

/* ---------- collectRiver / collectTimelineEvents 集成（MockVault，只读契约） ---------- */

describe('记账采集（只读集成）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({ ...DEFAULT_SETTINGS, storagePath: 'CONFIG/STORAGE' }));
  });

  it('计数 + 快照卡数据：磁贴按动作日、金额按消费日；最近几笔排除已撤销', async () => {
    vault.files.set(LEDGER_PATH, JSON.stringify({ records: RECORDS }));
    const data = await collectRiver(mockAppWithVault(vault) as any, NOW);
    expect(data.counts.accountingSeen).toBe(true);
    expect(data.counts.accountingToday).toBe(3);
    expect(data.accounting?.todaySpend).toBe(12.5);
    expect(data.accounting?.monthSpend).toBe(42.5);
    expect(data.accounting?.recent.map((r) => r.name)).toEqual(['工资', '面粉', '黄油']);
  });

  it('总账缺失 / records 不是数组 / 坏 JSON：seen=false 回落，不建文件不拖垮面板', async () => {
    // 缺失：counts 与 EMPTY_COUNTS 全等（磁贴回落副题、卡片整卡不出），且没把总账建出来
    const data = await collectRiver(mockAppWithVault(vault) as any, NOW);
    expect(data.counts).toEqual({ ...EMPTY_COUNTS });
    expect(data.accounting).toBeUndefined();
    expect(vault.files.has(LEDGER_PATH)).toBe(false);
    // 形态不认识与坏数据同口径
    vault.files.set(LEDGER_PATH, JSON.stringify({ noRecordsKey: true }));
    const data2 = await collectRiver(mockAppWithVault(vault) as any, NOW);
    expect(data2.counts.accountingSeen).toBe(false);
    vault.files.set(LEDGER_PATH, '{{{bad json');
    const filesBeforeLast = new Set(vault.files.keys());
    const data3 = await collectRiver(mockAppWithVault(vault) as any, NOW);
    expect(data3.counts.accountingSeen).toBe(false);
    expect(data3.accounting).toBeUndefined();
    // 只读契约：采集全程不建任何文件
    expect([...vault.files.keys()].filter((p) => !filesBeforeLast.has(p))).toEqual([]);
  });

  it('时间线一天一条聚合：落在当天最后一笔时刻，窗口外的月份不进；cancelled 不计', async () => {
    vault.files.set(LEDGER_PATH, JSON.stringify({ records: RECORDS }));
    const events = await collectTimelineEvents(mockAppWithVault(vault) as any, { now: NOW, days: 7 });
    const acc = events.filter((e) => e.domain === 'accounting');
    expect(acc).toHaveLength(1); // 08-30 在窗口外
    expect(acc[0].ts).toBe(new Date(2026, 8, 7, 12, 0).getTime());
    expect(acc[0].text).toBe('记了 3 笔账，支出 ¥42.50，收入 ¥100');
    expect(acc[0].kind).toBe('produce');
  });
});

/* ---------- 渲染：快照卡打码/揭示 + 时间线打码 ---------- */

function riverData(overrides?: { accountingSeen?: boolean; accounting?: RiverData['accounting']; events?: RiverData['today']['events'] }): RiverData {
  const emptyDay = (ds: string) => ({ dateStr: ds, events: [] as RiverData['today']['events'], summary: { diary: 0, movies: 0, books: 0, memoDone: 0, memoCreated: 0, pomodoros: 0, pomodoroMinutes: 0 }, firstTs: null });
  const emptyWeek = (ds: string) => ({ dateStr: ds, label: ds.slice(5), dayOfMonth: Number(ds.slice(8)), weekday: '', hit: false });
  const today = emptyDay(TODAY);
  if (overrides?.events) today.events = overrides.events;
  const days = Array.from({ length: 7 }, (_, i) => emptyDay(dateStrOf(NOW - i * DAY)));
  if (overrides?.events) days[0].events = overrides.events; // flowHtml 按 view 从 days 取当天
  return {
    today,
    yesterday: emptyDay(dateStrOf(NOW - DAY)),
    days,
    week: Array.from({ length: 7 }, (_, i) => emptyWeek(dateStrOf(NOW - i * DAY))),
    streak: { diaryStreak: 0, diaryWrittenToday: false },
    counts: { ...SHARED_EMPTY_COUNTS, accountingSeen: overrides?.accountingSeen ?? false },
    pomodoroFocusing: false,
    accounting: overrides?.accounting,
  };
}

describe('记账快照卡渲染（ADR-0292）', () => {
  const acc = { todaySpend: 12.5, monthSpend: 42.5, recent: [{ name: '黄油', amount: 12.5 }] };

  it('默认打码：金额全是 ¥**，看不到真实数字；点卡揭示后出真金额', () => {
    const data = riverData({ accountingSeen: true, accounting: acc });
    const masked = accountingHtml(data, false);
    expect(masked).toContain('data-home-acc');
    expect(masked).toContain('¥**');
    expect(masked).toContain('本月支出');
    expect(masked).toContain('点卡显示金额');
    expect(masked).not.toContain('12.5');
    const revealed = accountingHtml(data, true);
    expect(revealed).toContain('¥12.50');
    expect(revealed).toContain('¥42.50');
    expect(revealed).toContain('点卡收起金额');
    expect(revealed).not.toContain('¥**');
  });

  it('总账没接过（seen=false）→ 整卡不出；拼位在 nextHtml 预告栏尾部', () => {
    expect(accountingHtml(riverData(), false)).toBe('');
    expect(accountingHtml(riverData({ accountingSeen: true }), false)).toBe(''); // 有 seen 无数据同样不出
    const data = riverData({ accountingSeen: true, accounting: acc });
    expect(nextHtml(data, true, false)).toContain('bz-home-acc');
    expect(nextHtml(data, false, false)).toBe(''); // homeNextCards 关 → 整栏消隐
  });

  it('时间线打码：FlowOpts.maskAccounting 只改 accounting 域文案，其他域不动', () => {
    const text = '记了 3 笔账，支出 ¥42.50，收入 ¥100';
    const mkEvents = (domain: string): RiverData['today']['events'] => [
      { domain, ts: NOW, timeLabel: '12:00', text, kind: 'produce' },
    ];
    const masked = flowHtml(riverData({ events: mkEvents('accounting') }), TODAY, { maskAccounting: true });
    expect(masked).toContain('¥**');
    expect(masked).not.toContain('¥42.50');
    const shown = flowHtml(riverData({ events: mkEvents('accounting') }), TODAY, { maskAccounting: false });
    expect(shown).toContain('¥42.50');
    // 其他域金额（如归物本登记价）不在打码约束内
    const other = flowHtml(riverData({ events: mkEvents('belongings') }), TODAY, { maskAccounting: true });
    expect(other).toContain('¥42.50');
  });
});

/* ---------- 命令转发解析（quickadd:choice:* 按名认领） ---------- */

describe('resolveAccountingCommand（ADR-0292：uuid 机器本地，按名解析）', () => {
  it('精确名「QuickAdd: 消费记录」优先；退而求其次认以选择器名收尾的那条', () => {
    const exact = {
      commands: { commands: {
        'quickadd:choice:aaa': { name: 'QuickAdd: 消费记录' },
        'quickadd:choice:bbb': { name: 'QuickAdd: 别的宏' },
        'editor:save': { name: '保存' },
      } },
    };
    expect(resolveAccountingCommand(exact as any)).toBe('quickadd:choice:aaa');
    const loose = { commands: { commands: { 'quickadd:choice:ccc': { name: '消费记录' } } } };
    expect(resolveAccountingCommand(loose as any)).toBe('quickadd:choice:ccc');
  });

  it('QuickAdd 未启用 / 宏不在 / 无 commands 环境 → null（转发器出通知，不崩）', () => {
    expect(resolveAccountingCommand({ commands: { commands: {} } } as any)).toBeNull();
    expect(resolveAccountingCommand({ commands: { commands: { 'quickadd:choice:ddd': { name: 'QuickAdd: 写作设置' } } } } as any)).toBeNull();
    expect(resolveAccountingCommand(undefined as any)).toBeNull();
  });
});
