// @vitest-environment node
/**
 * 今日概览统计读侧（ADR-0307 · issue 570）：
 * - scanDayFile 按节扫块与口径铁律（镜像勾选不算、recap 块不算、空骨架不算写过）；
 * - computePaceRows 节奏三行（`写过/总-应到`，周界周一始、闰年 366）；
 * - collectWrittenDates 落库：日文件读内容判真、条目文件名直取、年份窗外不收。
 */
import { describe, expect, it } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import {
  CHECKIN_OTHER,
  collectWrittenDates,
  combineTodayDetail,
  computePaceRows,
  dayWrittenFromScan,
  groupCheckinRows,
  readDayScan,
  scanDayFile,
  type CheckinAttribution,
} from '../../src/diary/overview-stats';
import { overviewCheckinHTML, overviewDetailHTML } from '../../src/diary/render';

const RICH_DAY = [
  '---',
  'date: 2026-12-06',
  '---',
  '',
  '# 睡眠相关',
  '',
  '# 随笔',
  '',
  '**✍️ 09:30**',
  '今天想通了一件事',
  '',
  '**🌙 23:10**',
  '梦到考试',
  '',
  '# 股票',
  '',
  '**📈 10:00**',
  '轻仓试探',
  '',
  '# 当日触动点',
  '',
  '## 🪞 12:20',
  '楼下桂花开了',
  '',
  '# 日常行为记录',
  '',
  '- 1. 跑步-07:30',
  '- [x] 2. 记账-09:00',
  '- [ ] 3. 交报告-17:00',
  '',
  '# 日程规划',
  '',
  '## 完成情况跟踪',
  '',
  '- [x] 复盘',
  '',
  '## 代办事项',
  '',
  '- [x] 八段锦 1次',
  '- [ ] 做卫生',
  '- [x] 拉伸第1次',
  '',
  '## 备注',
  '',
  '参考 [[2606131223|旧日记]] 与 [[好或坏的东载]]',
  '',
  '# 新闻联播内容记录',
  '',
  '## 财经',
  '',
  '- [“后量子加密”紧迫度急升](https://wallstreetcn.com/articles/3787450) —— AI 拉高 PQC 优先级',
  '',
].join('\n');

/** 空骨架：打开就自动建档的那种（fallback 模板的节标题骨架） */
const SKELETON_DAY = [
  '---',
  'date: 2026-12-05',
  '---',
  '',
  '# 睡眠相关',
  '',
  '# 随笔',
  '',
  '# 新闻联播内容记录',
  '',
  '# 日常行为记录',
  '',
  '# 日程规划',
  '',
  '## 完成情况跟踪',
  '',
  '## 代办事项',
  '',
  '## 备注',
  '',
].join('\n');

/** 只有镜像勾选的日文件：计划同步刷进来的一层（ADR-0301） */
const MIRROR_ONLY_DAY = [
  '---',
  'date: 2026-12-04',
  '---',
  '',
  '# 日程规划',
  '',
  '## 完成情况跟踪',
  '',
  '- [x] 复盘',
  '- [ ] 阅读',
  '',
  '## 代办事项',
  '',
  '- [x] 八段锦 1次',
  '- [ ] 做卫生',
  '',
].join('\n');

describe('scanDayFile：按主贴纸类型归组', () => {
  it('块计数与类型归属：节自有标签优先（股票/触动点节）、emoji 认主贴纸、行为行含投影、双链剥别名去重、代办勾选 2/3', () => {
    const s = scanDayFile(RICH_DAY);
    expect(s.blocks).toBe(4); // 随笔 1 + 梦 1 + 股票 1 + 触动点 1（行为行不是块）
    expect(s.typeCounts).toEqual({ 随笔: 1, 梦: 1, 股票: 1, 触动点: 1 }); // 🌙 块落随笔节但主类型是梦
    expect(s.activityRows).toBe(3); // `- 1.` 快录 + `- [x] 2.` / `- [ ] 3.` 投影
    expect(s.activityDone).toBe(2); // 快录天然算完成 + 已勾投影；未勾 `[ ]` 不算
    expect(s.newsItems).toBe(1); // 新闻联播单行条目
    expect(s.links).toEqual(['2606131223', '好或坏的东载']);
    expect(s.checkDone).toBe(2);
    expect(s.checkTotal).toBe(3);
    // 代办复选框行原序带勾选态（打卡细项归属的日记侧输入，ADR-0314）
    expect(s.checkRows).toEqual([
      { text: '八段锦 1次', checked: true },
      { text: '做卫生', checked: false },
      { text: '拉伸第1次', checked: true },
    ]);
  });

  it('emoji 主类型：多贴纸连写取清单序首个、ZWJ 长序列不咬短序列、认不出退随笔', () => {
    const s = scanDayFile(
      ['# 随笔', '', '**✍️🌙 20:30**', '又写随笔记了梦', '', '**🧑‍🎨 21:00**', '画展', '', '**❓ 08:00**', '手打标签', ''].join('\n')
    );
    expect(s.typeCounts).toEqual({ 随笔: 2, 艺术: 1 }); // ✍️🌙 → 随笔（清单序首个）；🧑‍🎨 → 艺术（不咬 🎨）；❓ → 缺省随笔
  });

  it('口径铁律：镜像勾选不算落笔、recap 单井号块不算、骨架块为零', () => {
    const mirror = scanDayFile(MIRROR_ONLY_DAY);
    expect(mirror.blocks).toBe(0);
    expect(mirror.activityRows).toBe(0);
    expect(mirror.checkDone).toBe(1);
    expect(mirror.checkTotal).toBe(2);
    expect(dayWrittenFromScan(mirror)).toBe(false); // 纯镜像 = 没写过

    const recap = scanDayFile(['# 📖 21:00', '今天共写三笔，状态不错。', ''].join('\n'));
    expect(recap.blocks).toBe(0); // 单井号是生成的总结，不是落笔

    expect(scanDayFile(SKELETON_DAY).blocks).toBe(0);
    expect(dayWrittenFromScan(scanDayFile(SKELETON_DAY))).toBe(false); // 空骨架 = 没写过
  });

  it('行为行只在「日常行为记录」节里数；别节的 `- 1.` 不串', () => {
    const s = scanDayFile(['# 日程规划', '', '- 1. 这不是行为行', '', '# 日常行为记录', '', '- 2. 这才是', ''].join('\n'));
    expect(s.activityRows).toBe(1);
    expect(s.activityDone).toBe(1); // 快录行天然算完成
  });

  it('行为勾/总口径（用户拍板 2026-12-09）：快录天然算完成、投影看勾选态（大小写都认、[ ] 不算）', () => {
    const s = scanDayFile(
      ['# 日常行为记录', '', '- 1. 跑步-07:30', '- [ ] 2. 交报告-09:00', '- [x] 3. 记账-09:30', '- [X] 4. 复盘-10:00', ''].join('\n')
    );
    expect(s.activityRows).toBe(4);
    expect(s.activityDone).toBe(3); // 快录 + [x] + [X]；[ ] 不算
  });

  it('新闻联播单行也算「写过」（新闻记录工作流的落笔，ADR-0307 决策 4 补记）', () => {
    const s = scanDayFile(['# 新闻联播内容记录', '', '## 财经', '', '- [某新闻](https://a.example/x) —— 摘要', ''].join('\n'));
    expect(s.newsItems).toBe(1);
    expect(dayWrittenFromScan(s)).toBe(true);
    expect(s.blocks).toBe(0); // 不冒充贴纸块
  });
});

describe('computePaceRows：节奏三行', () => {
  it('年/月/周同构（2026-12-06 周日：年内第 340 天、周一开始本周第 7 天）', () => {
    const rows = computePaceRows(
      ['2026-07-19', '2026-11-30', '2026-12-01', '2026-12-05', '2026-12-06', '2025-12-31'],
      new Date(2026, 11, 6)
    );
    expect(rows.year).toEqual({ written: 5, total: 365, due: 340 }); // 2025 那天不进今年
    expect(rows.month).toEqual({ written: 3, total: 31, due: 6 });
    expect(rows.week).toEqual({ written: 4, total: 7, due: 7 }); // 周一 11-30 起：11-30 / 12-01 / 12-05 / 12-06
  });

  it('欠账与满账：账清时 written = due', () => {
    const rows = computePaceRows(['2026-12-06'], new Date(2026, 11, 6));
    expect(rows.week.written).toBe(1);
    expect(rows.week.due).toBe(7); // 欠 6 天
    const rows2 = computePaceRows(['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'], new Date(2026, 11, 6));
    expect(rows2.week).toEqual({ written: 7, total: 7, due: 7 }); // 一天不落，账清
  });

  it('跨年那一周：元旦落在周中，上年 12 月的日子也进本周账（规格轴审查补）', () => {
    // 2027-01-01 是周五：本周一 = 2026-12-28，周五 = 本周第 5 天
    const rows = computePaceRows(['2026-12-28', '2026-12-30', '2027-01-01'], new Date(2027, 0, 1));
    expect(rows.week).toEqual({ written: 3, total: 7, due: 5 });
    expect(rows.year).toEqual({ written: 1, total: 365, due: 1 }); // 年行只认今年
  });

  it('闰年 366、二月 29 天', () => {
    const rows = computePaceRows(['2028-02-28'], new Date(2028, 1, 28));
    expect(rows.year).toEqual({ written: 1, total: 366, due: 31 + 28 });
    expect(rows.month).toEqual({ written: 1, total: 29, due: 28 });
  });
});

describe('collectWrittenDates：落库', () => {
  it('日文件读内容判真、条目文件名直取、窗口外与嵌套目录不收', async () => {
    const vault = new MockVault();
    vault.files.set('我的/日记/2026-12-06.md', RICH_DAY);
    vault.files.set('我的/日记/2026-12-05.md', SKELETON_DAY);
    vault.files.set('我的/日记/2026-12-04.md', MIRROR_ONLY_DAY);
    vault.files.set('我的/日记/2025-12-06.md', RICH_DAY); // 窗口前：不收
    vault.files.set('我的/日记/2606131223.md', '---\ndate: 2026-06-13 12:23\ntype: 日记\n---\n旧条目');
    vault.files.set('我的/日记/子/2026-12-06.md', RICH_DAY); // 嵌套：不归日记目录根管
    const dates = await collectWrittenDates(mockAppWithVault(vault) as never, {
      diaryDir: '我的/日记',
      since: '2026-01-01',
      until: '2026-12-31',
    });
    expect([...dates].sort()).toEqual(['2026-06-13', '2026-12-06']);
  });

  it('跨年窗口：since 早于元旦时，上年末的日子照收（周行不漏，规格轴审查补）', async () => {
    const vault = new MockVault();
    vault.files.set('我的/日记/2026-12-29.md', RICH_DAY.replace(/2026-12-06/g, '2026-12-29'));
    vault.files.set('我的/日记/2027-01-01.md', SKELETON_DAY.replace(/2026-12-05/g, '2027-01-01'));
    vault.files.set('我的/日记/2612310900.md', '---\ndate: 2026-12-31 09:00\ntype: 日记\n---\n跨年条目');
    const dates = await collectWrittenDates(mockAppWithVault(vault) as never, {
      diaryDir: '我的/日记',
      since: '2026-12-28', // 2027-01-01（周五）的本周一
      until: '2027-01-01',
    });
    expect([...dates].sort()).toEqual(['2026-12-29', '2026-12-31']); // 骨架日文件不算
  });

  it('readDayScan：当日没建档 → null；有档 → 扫描结果', async () => {
    const vault = new MockVault();
    vault.files.set('我的/日记/2026-12-06.md', RICH_DAY);
    const app = mockAppWithVault(vault) as never;
    expect(await readDayScan(app, { diaryDir: '我的/日记', date: '2026-12-06' })).toMatchObject({
      blocks: 4,
      checkTotal: 3,
    });
    expect(await readDayScan(app, { diaryDir: '我的/日记', date: '2026-12-01' })).toBeNull();
  });
});

describe('combineTodayDetail：今日明细动态清单（有的才上纸）', () => {
  it('块 + 条目两形态合并、按写日记贴纸清单序出 >0 的类型；没建档全空', () => {
    const d = combineTodayDetail(scanDayFile(RICH_DAY), [
      { tags: ['随笔'] },
      { tags: ['日记'] },
      { tags: ['随笔', '股票'] }, // 主类型取首值
    ]);
    expect(d.checkDone).toBe(2);
    expect(d.checkTotal).toBe(3);
    expect(d.types).toEqual([
      ['日记', 1], // 贴纸清单序：日记最先
      ['触动点', 1],
      ['随笔', 3], // 块 1 + 条目 2（两形态合并同口径）
      ['梦', 1],
      ['股票', 1],
    ]);
    expect(d.activity).toBe(3);
    expect(d.activityDone).toBe(2); // 快录天然算完成 + 已勾投影
    expect(d.news).toBe(1); // 新闻联播单行条目（RICH_DAY 里 1 条）
    expect(d.links).toBe(2);
    expect(combineTodayDetail(null, [])).toEqual({
      checkDone: 0,
      checkTotal: 0,
      checkGroups: [],
      types: [],
      activity: 0,
      activityDone: 0,
      news: 0,
      links: 0,
    });
  });
});

describe('groupCheckinRows：打卡细项归组（ADR-0314，日记计数 + 模型归属）', () => {
  const ATTR: CheckinAttribution = {
    planOrder: ['习惯养成', '日常学习', '阅读计划'],
    displayNames: { 习惯养成: '🧘 习惯养成', 日常学习: '🧠 日常学习', 阅读计划: '📖 阅读计划' },
    pairs: [
      { text: '用眼卫生→番茄钟', plan: '习惯养成' },
      { text: '早起：5:00-6:30', plan: '习惯养成' },
      { text: '文献复习·某篇', plan: '日常学习' },
      { text: '看书30页 #计划/阅读计划 🛫 2026-12-12 📅 2026-12-12', plan: '阅读计划' },
    ],
  };

  it('按家族顺序出组、勾/总只数日记、空家族不上纸', () => {
    const rows = [
      { text: '早起：5:00-6:30', checked: true },
      { text: '看书30页 #计划/阅读计划 🛫 2026-12-12 📅 2026-12-12', checked: false },
      { text: '用眼卫生→番茄钟', checked: false },
      { text: '文献复习·某篇', checked: true },
    ];
    const groups = groupCheckinRows(rows, ATTR);
    expect(groups).toEqual([
      { name: '🧘 习惯养成', done: 1, total: 2 },
      { name: '🧠 日常学习', done: 1, total: 1 }, // 阅读计划在中间但 0 行 → 隐藏
      { name: '📖 阅读计划', done: 0, total: 1 },
    ]);
  });

  it('认不出的行归「其他」殿后；归属原料缺位（attr=null）全部落「其他」', () => {
    const rows = [
      { text: '早起：5:00-6:30', checked: true },
      { text: '手动加的任务', checked: false },
    ];
    expect(groupCheckinRows(rows, ATTR)).toEqual([
      { name: '🧘 习惯养成', done: 1, total: 1 },
      { name: CHECKIN_OTHER, done: 0, total: 1 },
    ]);
    const all = [
      { text: '早起：5:00-6:30', checked: false },
      { text: '手动加的任务', checked: true },
    ];
    expect(groupCheckinRows(all, null)).toEqual([{ name: CHECKIN_OTHER, done: 1, total: 2 }]);
  });

  it('同文本首见优先；零行不出组', () => {
    const attr: CheckinAttribution = {
      planOrder: ['甲', '乙'],
      displayNames: { 甲: '甲', 乙: '乙' },
      pairs: [
        { text: '同名行', plan: '甲' },
        { text: '同名行', plan: '乙' },
      ],
    };
    expect(groupCheckinRows([{ text: '同名行', checked: true }], attr)).toEqual([
      { name: '甲', done: 1, total: 1 },
    ]);
    expect(groupCheckinRows([], ATTR)).toEqual([]);
  });

  it('渲染：家族行左名右勾/总、全勾 ✓+变淡、空数组不上纸；总签退役不再出「打卡」', () => {
    const html = overviewCheckinHTML([
      { name: '🧘 习惯养成', done: 0, total: 9 },
      { name: '📖 阅读计划', done: 22, total: 22 },
    ]);
    expect(html).toContain('bz-diary-ov-ck-row');
    expect(html).toContain('🧘 习惯养成');
    expect(html).toContain('>0/9<');
    expect(html).toContain('is-done'); // 全勾家族
    expect(html).toContain('bz-diary-ov-ck-ok'); // ✓
    expect(html).toContain('>22/22<');
    expect(overviewCheckinHTML([])).toBe('');

    const detail = overviewDetailHTML(combineTodayDetail(scanDayFile(RICH_DAY), []));
    expect(detail).not.toContain('>打卡<'); // 总签退役（ADR-0314）
    expect(detail).toContain('>行为<'); // 其余明细 chip 照旧
  });
});
