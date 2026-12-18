/**
 * 日记三节 ↔ PlanFlow（ADR-0301）：
 *  - 跟踪节 = 第一层计划行（1:1 勾选），表格原样保留；
 *  - 代办节 = 最末可勾叶（次行 / 子项行 / 生活事项 / 任务池叶 / 复习文档行）；
 *  - 日常行为记录 = 备忘录投影 + 活动行统一编号；计划行不进该节（旧残留删、旧备忘录投影迁回）；
 *  - 反向：日记勾选定点回写计划笔记 / 任务池；复习文档行只读；大项不级联。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { moment } from 'obsidian';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import {
  syncPlanMirror,
  applyMirrorSections,
  diffDiaryFlips,
  processDiaryModify,
  readCheckinAttribution,
  reconcileMemoChecks,
  reviewDocRowsForDate,
} from '../../src/diary/plan-mirror';

const DATE = moment().format('YYYY-MM-DD');
const YESTERDAY = moment().subtract(1, 'day').format('YYYY-MM-DD');
const TWO_DAYS_AGO = moment().subtract(2, 'day').format('YYYY-MM-DD');
const PLAN_PATH = `CONFIG/计划/计划2026/每日/${DATE}.md`;
const ANNUAL_PATH = 'CONFIG/计划/计划2026/年度计划.md';
const POOL_PATH = 'CONFIG/计划/计划2026/任务.md';
const DIARY_PATH = `我的/日记/${DATE}.md`;
const REVIEW_PATH = 'CONFIG/STORAGE/review.json';

const PLAN_MD = [
  '# 📅 今日',
  '',
  '## ✅ 今日打卡',
  `- [ ] 📈 复盘 #计划/复盘 🛫 ${DATE} 📅 ${DATE}`,
  `- [x] 📖 阅读 #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
  `- [x] 🗣️ 笔记复习 #计划/笔记复习 🛫 ${DATE} 📅 ${DATE}`,
  `- [x] 📝 日记 #计划/日记 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 💪 运动 #计划/运动 🛫 ${DATE} 📅 ${DATE}`,
  `- [x] 🗣️ 文献复习 5篇（实 7篇） #计划/笔记复习 🛫 ${DATE} 📅 ${DATE}`,
  `- [x] 💪 拉伸 2次 #计划/运动 🛫 ${DATE} 📅 ${DATE}`,
  `\t- [x] 拉伸第1次 #计划/运动 🛫 ${DATE} 📅 ${DATE}`,
  `\t- [ ] 拉伸第2次 #计划/运动 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 💪 八段锦 1次 #计划/运动 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 🏠 日常生活 #计划/日常生活 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 做卫生 #计划/日常生活 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 睡前清理厨房 #计划/日常生活 🛫 ${DATE} 📅 ${DATE}`,
  '',
  '## 📝 今日总结',
].join('\n');

const ANNUAL_MD = [
  '---',
  'plans:',
  '  复盘:',
  '    label: 📈',
  '    daily: true',
  '  阅读:',
  '    label: 📖',
  '    daily: true',
  '    goals:',
  '      - name: 量价典型股票盘口分析',
  '        count: 158',
  '        unit: 小节',
  '        mode: reading',
  '  笔记复习:',
  '    label: 🗣️',
  '    goals:',
  '      - name: 文献复习',
  '        unit: 篇',
  '        mode: review',
  '        floor: 5',
  '  日记:',
  '    label: 📝',
  '    goals:',
  '      - name: 日记',
  '        unit: 个',
  '        mode: diary',
  '  运动:',
  '    goals:',
  '      - name: 拉伸',
  '        unit: 次',
  '        mode: exercise',
  '        floor: 2',
  '      - name: 八段锦',
  '        unit: 次',
  '        mode: exercise',
  '        floor: 1',
  '  日常生活:',
  '    goals:',
  '      - name: 做卫生',
  '        mode: chore',
  '      - name: 睡前清理厨房',
  '        mode: chore',
  '---',
].join('\n');

const POOL_MD = [
  `- [x] 量价典型股票盘口分析（4.12 间断性的大抛单） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 量价典型股票盘口分析（4.13 上升节节放量） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 昨天没做完的章节 #计划/阅读 🛫 ${YESTERDAY} 📅 ${YESTERDAY}`,
  `- [x] 更早做完的章节 #计划/阅读 🛫 ${TWO_DAYS_AGO} 📅 ${TWO_DAYS_AGO}`,
].join('\n');

/** 用户手搓的脏形态：行为记录混入计划行、代办混入备忘录投影、跟踪混入手抄漂移 + 表格 */
const DIARY_DIRTY = [
  '# 睡眠相关',
  '- 起床时间：7:00',
  '',
  '# 日常行为记录',
  '- [ ] 1. 备忘录某条目-08:55',
  '- 16:29-手动添加了几个新文档的复习。',
  '- [ ] 🗣️ 文献复习 5篇',
  '- [ ] 💪 拉伸 2次',
  '',
  '# 日程规划',
  '',
  '## 代办事项',
  '- [x] 1. 历史备忘录条目-08:55',
  '- [x] 🗣️ 文献复习 5篇（实 1篇）',
  '',
  '## 完成情况跟踪',
  '- [ ] 手抄漂移行',
  '',
  '| 计划完成 | 实际完成 |',
  '| -------- | -------- |',
  '|  |  |',
  '',
  '## 备注',
  '1. ',
].join('\n');

const readDiary = (vault: MockVault): string => vault.files.get(DIARY_PATH) ?? '';
const readPlan = (vault: MockVault): string => vault.files.get(PLAN_PATH) ?? '';
const readPool = (vault: MockVault): string => vault.files.get(POOL_PATH) ?? '';
const sectionOf = (md: string, start: string, end: string): string =>
  md.slice(md.indexOf(start), end ? md.indexOf(end) : undefined);

describe('reconcileMemoChecks（备忘录勾选态回填，纯函数）', () => {
  it('按 标题-时间 命中：完成→勾、未完成→退勾；不在表里的行不动', () => {
    const states = new Map<string, boolean>([
      ['今天完成的-09:00', true],
      ['没完成的-08:00', false],
    ]);
    const r = reconcileMemoChecks(
      [
        '- [ ] 1. 今天完成的-09:00',
        '- [x] 2. 没完成的-08:00',
        '- [x] 3. 不在表里的-07:00',
        '- 不是投影行',
      ],
      states
    );
    expect(r.changed).toBe(true);
    expect(r.lines).toEqual([
      '- [x] 1. 今天完成的-09:00',
      '- [ ] 2. 没完成的-08:00',
      '- [x] 3. 不在表里的-07:00',
      '- 不是投影行',
    ]);
  });
});

describe('syncPlanMirror（正向：计划 → 日记三节）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('跟踪=大项、代办=最末可勾叶、行为记录清残留并统一编号', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_DIRTY);

    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');
    const next = readDiary(vault);

    const track = sectionOf(next, '## 完成情况跟踪', '## 备注');
    expect(track).toContain('- [ ] 📈 复盘');
    expect(track).toContain('- [x] 📖 阅读');
    expect(track).toContain('- [x] 🗣️ 笔记复习');
    expect(track).toContain('- [x] 📝 日记');
    expect(track).toContain('- [ ] 💪 运动');
    expect(track).toContain('- [ ] 🏠 日常生活');
    expect(track).not.toContain('拉伸'); // 次行/子项不进跟踪
    expect(track).not.toContain('做卫生'); // 生活事项不进跟踪
    expect(track).not.toContain('手抄漂移行'); // 计划外行清掉
    expect(track).toContain('| 计划完成 | 实际完成 |'); // 模板表格原样保留

    const todo = sectionOf(next, '## 代办事项', '## 完成情况跟踪');
    // 任务池：今天到期（含已勾）都算；逾期未勾顺延算；更早已勾不算——整行镜像（含计划标签/日期）
    expect(todo).toContain('- [x] 量价典型股票盘口分析（4.12 间断性的大抛单） #计划/阅读 🛫 ${DATE} 📅 ${DATE}'.replace(/\$\{DATE\}/g, DATE));
    expect(todo).toContain('- [ ] 量价典型股票盘口分析（4.13 上升节节放量） #计划/阅读 🛫 ${DATE} 📅 ${DATE}'.replace(/\$\{DATE\}/g, DATE));
    expect(todo).toContain('- [ ] 昨天没做完的章节');
    expect(todo).not.toContain('更早做完的章节');
    // 叶子：有次行取次行（不取「拉伸 2次」聚合行）；无次行取子项行；生活事项取事项行
    expect(todo).toContain('- [x] 拉伸第1次');
    expect(todo).toContain('- [ ] 拉伸第2次');
    expect(todo).not.toContain('拉伸 2次');
    expect(todo).toContain('- [ ] 💪 八段锦 1次');
    expect(todo).toContain('- [ ] 做卫生');
    expect(todo).toContain('- [ ] 睡前清理厨房');
    // 复习聚合行不进代办
    expect(todo).not.toContain('文献复习 5篇（实 7篇）');
    // 旧备忘录投影迁走（不在代办节）
    expect(todo).not.toContain('历史备忘录条目');

    const activity = sectionOf(next, '# 日常行为记录', '# 日程规划');
    expect(activity).toContain('- [ ] 1. 备忘录某条目-08:55');
    expect(activity).toContain('- 2. 手动添加了几个新文档的复习。-16:29'); // 无号活动行补号
    expect(activity).toContain('- [x] 3. 历史备忘录条目-08:55'); // 旧投影迁回并续号
    expect(activity).not.toContain('文献复习'); // 计划残留删
    expect(activity).not.toContain('拉伸 2次'); // 计划聚合残留删
  });

  it('搁置书（planflow goals[].shelved）未勾叶整本退出代办事项；当天已勾叶留痕', async () => {
    vault.files.set(PLAN_PATH, [
      '# 📅 今日',
      '',
      '## ✅ 今日打卡',
      `- [ ] 📖 阅读计划 #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
      '',
      '## 备注',
      '1. ',
    ].join('\n'));
    vault.files.set(ANNUAL_PATH, [
      '---',
      'plans:',
      '  阅读:',
      '    label: 📖',
      '    daily: false',
      '    goals:',
      '      - name: 通鉴纪事本末',
      '        count: 95',
      '        unit: 节',
      '        mode: reading',
      '        shelved: true',
      '      - name: 华杉讲透资治通鉴',
      '        count: 183',
      '        unit: 节',
      '        mode: reading',
      '---',
    ].join('\n'));
    vault.files.set(POOL_PATH, [
      `- [ ] 通鉴纪事本末（第 5 卷 三家分晋） #计划/阅读 🛫 ${YESTERDAY} 📅 ${YESTERDAY}`,
      `- [ ] 通鉴纪事本末（第 6 卷） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
      `- [x] 通鉴纪事本末（第 4 卷） #计划/阅读 🛫 ${DATE} 📅 ${DATE} ⏰ ${DATE} 12:00`,
      `- [ ] 华杉讲透资治通鉴（2.1 三个坏习惯） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
    ].join('\n'));
    vault.files.set(DIARY_PATH, [
      '# 日程规划',
      '',
      '## 代办事项',
      `- [x] 通鉴纪事本末（第 4 卷） #计划/阅读 🛫 ${DATE} 📅 ${DATE} ⏰ ${DATE} 12:00`,
      '',
      '## 完成情况跟踪',
      '',
      '## 备注',
      '1. ',
    ].join('\n'));

    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');
    const todo = sectionOf(readDiary(vault), '## 代办事项', '## 完成情况跟踪');
    // 未勾搁置叶（今日到期/逾期顺延）整行退出；其他书照常进
    expect(todo).not.toContain('第 5 卷');
    expect(todo).not.toContain('第 6 卷');
    expect(todo).toContain('华杉讲透资治通鉴（2.1 三个坏习惯）');
    // 搁置当天已勾叶：完成留痕不因搁置消失（⏰ = 当天的可见性规则不受搁置影响）
    expect(todo).toContain('- [x] 通鉴纪事本末（第 4 卷）');
  });

  it('备忘录勾选态跟 memo.json：当天完成的行回填为勾', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_DIRTY);
    vault.files.set(
      'CONFIG/STORAGE/memo.json',
      JSON.stringify({
        items: [
          { title: '备忘录某条目', created: '2026-11-01 08:55:00', completed: `${DATE} 09:00:00` },
          { title: '还没做的条目', created: '2026-11-02 08:56:00', completed: null },
        ],
      })
    );
    await syncPlanMirror(DATE);
    const activity = sectionOf(readDiary(vault), '# 日常行为记录', '# 日程规划');
    expect(activity).toContain('- [x] 1. 备忘录某条目-08:55');
    expect(activity).not.toContain('还没做的条目'); // 未投影的行不会被凭空加进来
  });

  it('幂等：再对一次 unchanged，零写入', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_DIRTY);
    await syncPlanMirror(DATE);
    const writes = vault.modifiedPaths.length;
    await expect(syncPlanMirror(DATE)).resolves.toBe('unchanged');
    expect(vault.modifiedPaths.length).toBe(writes);
  });

  it('计划缺失 → missing-plan，日记字节不动', async () => {
    vault.files.set(DIARY_PATH, DIARY_DIRTY);
    const before = readDiary(vault);
    await expect(syncPlanMirror(DATE)).resolves.toBe('missing-plan');
    expect(readDiary(vault)).toBe(before);
  });

  it('日记不存在 → no-diary；无跟踪节 → no-section，均不代建', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-diary');
    expect(vault.files.has(DIARY_PATH)).toBe(false);

    vault.files.set(DIARY_PATH, '# 随笔\n\n- 内容\n');
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-section');
    expect(readDiary(vault)).toBe('# 随笔\n\n- 内容\n');
  });

  it('复习文档行：按当天首次复习时间升序、同篇合并、勾=已复习、只读', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_DIRTY);
    const at = (h: number): string => `${DATE}T${String(h).padStart(2, '0')}:00:00`;
    vault.files.set(
      REVIEW_PATH,
      JSON.stringify([
        { filePath: '学习/量价/盘口.md', reviewHistory: [{ timestamp: at(9) }, { timestamp: at(15) }] },
        { filePath: '学习/趋势.md', reviewHistory: [{ timestamp: at(8) }] },
        { filePath: '学习/未复习.md', reviewHistory: [{ timestamp: `${YESTERDAY}T10:00:00` }] },
      ])
    );
    await syncPlanMirror(DATE);
    const todo = sectionOf(readDiary(vault), '## 代办事项', '## 完成情况跟踪');
    expect(todo).toContain('- [x] 趋势');
    expect(todo).toContain('- [x] 盘口');
    expect(todo).not.toContain('未复习');
    // 顺序：趋势（08:00）在盘口（09:00）之前
    expect(todo.indexOf('趋势')).toBeLessThan(todo.indexOf('盘口'));
  });
});

describe('readCheckinAttribution（打卡细项归属读侧，ADR-0314，只读不写）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('家族顺序/显示名取父行原名、归属对含叶子 + 全量任务池行（carry 行也在）+ 复习文档行', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    const at = (h: number): string => `${DATE}T${String(h).padStart(2, '0')}:00:00`;
    vault.files.set(
      REVIEW_PATH,
      JSON.stringify([{ filePath: '学习/趋势.md', reviewHistory: [{ timestamp: at(8) }] }])
    );

    const attr = await readCheckinAttribution(DATE);
    expect(attr).not.toBeNull();
    // 家族顺序 = 计划笔记出现序
    expect(attr!.planOrder).toEqual(['复盘', '阅读', '笔记复习', '日记', '运动', '日常生活']);
    // 显示名 = 父行文本原名（带 emoji），与「完成情况跟踪」行一字不差
    expect(attr!.displayNames['复盘']).toBe('📈 复盘');
    expect(attr!.displayNames['运动']).toBe('💪 运动');
    // 归属对：叶子（拉伸第1次 → 运动）+ 全量任务池行（含更早已勾的 carry 行 → 阅读）+ 复习文档（→ 笔记复习）
    const planOf = (t: string): string | undefined => attr!.pairs.find((p) => p.text === t)?.plan;
    expect(planOf('拉伸第1次')).toBe('运动');
    expect(planOf(`更早做完的章节 #计划/阅读 🛫 ${TWO_DAYS_AGO} 📅 ${TWO_DAYS_AGO}`)).toBe('阅读');
    expect(planOf('趋势')).toBe('笔记复习');
    // 只读：不写任何文件
    expect(vault.files.has(DIARY_PATH)).toBe(false);
  });

  it('计划笔记缺失 → null（调用方全部细项落「其他」）', async () => {
    expect(await readCheckinAttribution(DATE)).toBeNull();
  });
});

describe('reviewDocRowsForDate（复习文档行，纯函数）', () => {
  const D = '2026-11-12';
  it('同篇多次合并、只认当天、按首次时间排序；重名补最短路径', () => {
    const rows = reviewDocRowsForDate(
      [
        { filePath: 'A/同名.md', reviewHistory: [{ timestamp: `${D}T09:00:00` }] },
        { filePath: 'B/同名.md', reviewHistory: [{ timestamp: `${D}T08:00:00` }] },
        { filePath: 'A/独有.md', reviewHistory: [{ timestamp: `${D}T10:00:00` }, { timestamp: `${D}T11:00:00` }] },
        { filePath: 'A/别的日子.md', reviewHistory: [{ timestamp: '2026-11-11T10:00:00' }] },
      ],
      D
    );
    expect(rows.map((r) => r.text)).toEqual(['B/同名', 'A/同名', '独有']);
  });

  it('坏数据/空数组 → 空', () => {
    expect(reviewDocRowsForDate([], D)).toEqual([]);
    expect(reviewDocRowsForDate([{} as any], D)).toEqual([]);
    expect(reviewDocRowsForDate([{ filePath: 'X.md', reviewHistory: [{ timestamp: 'bad' }] }], D)).toEqual([]);
  });
});

describe('applyMirrorSections（纯函数）', () => {
  it('跟踪节缺失 → missing（不代建）', () => {
    const noTrack = '# 日程规划\n\n## 代办事项\n- [ ] 旧行\n';
    expect(applyMirrorSections(noTrack, { parents: [], leaves: [] }).missing).toBe(true);
  });

  it('代办节缺失且叶子非空 → 文末建节', () => {
    const noTodo = '# 日程规划\n\n## 完成情况跟踪\n\n## 备注\n';
    const r = applyMirrorSections(noTodo, {
      parents: [{ text: '运动', checked: false, plan: '运动' }],
      leaves: [{ text: '拉伸第1次', checked: false, plan: '运动' }],
    });
    expect(r.missing).toBe(false);
    expect(r.changed).toBe(true);
    expect(r.content).toContain('## 代办事项');
    expect(r.content).toContain('- [ ] 拉伸第1次');
  });
});

describe('diffDiaryFlips / processDiaryModify（反向：日记 → 计划）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  const seed = async (): Promise<void> => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_DIRTY);
    await syncPlanMirror(DATE);
  };

  it('快照 → 日记翻转 → diff 出翻转项（复习文档行只读跳过）', () => {
    const snap = new Map<string, boolean>([
      ['track\x00📖 阅读', false],
      ['todo\x00拉伸第2次', false],
      ['todo\x00某复习文档', true],
    ]);
    const content = [
      '# 日程规划',
      '## 代办事项',
      '- [x] 拉伸第2次',
      '- [x] 某复习文档',
      '- [ ] 新增的手写行',
      '## 完成情况跟踪',
      '- [x] 📖 阅读',
    ].join('\n');
    const flips = diffDiaryFlips(content, snap, new Set(['某复习文档']));
    expect(flips).toEqual([
      { text: '📖 阅读', checked: true },
      { text: '拉伸第2次', checked: true },
    ]);
  });

  it('日记勾次行 → 计划笔记对应次行翻勾', async () => {
    await seed();
    vault.files.set(DIARY_PATH, readDiary(vault).replace('- [ ] 拉伸第2次', '- [x] 拉伸第2次'));
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toContain(`\t- [x] 拉伸第2次 #计划/运动 🛫 ${DATE} 📅 ${DATE}`);
    expect(readPlan(vault)).toContain('- [ ] 💪 八段锦 1次'); // 别的行不动
  });

  it('日记勾叶子 → 计划翻勾；勾大项不连带子项（无级联）', async () => {
    await seed();
    vault.files.set(DIARY_PATH, readDiary(vault).replace('- [ ] 💪 八段锦 1次', '- [x] 💪 八段锦 1次'));
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toContain('- [x] 💪 八段锦 1次');

    vault.files.set(DIARY_PATH, readDiary(vault).replace('- [ ] 💪 运动', '- [x] 💪 运动'));
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toContain('- [x] 💪 运动');
    expect(readPlan(vault)).toContain('- [ ] 拉伸第2次');
    expect(readPlan(vault)).toContain('- [ ] 做卫生');
  });

  it('日记勾任务池叶 → 任务池翻勾（逾期未勾也可翻）', async () => {
    await seed();
    vault.files.set(
      DIARY_PATH,
      readDiary(vault).replace('- [ ] 昨天没做完的章节', '- [x] 昨天没做完的章节')
    );
    await processDiaryModify(DATE);
    expect(readPool(vault)).toContain(`- [x] 昨天没做完的章节 #计划/阅读 🛫 ${YESTERDAY} 📅 ${YESTERDAY}`);
  });

  it('复习文档行只读：取消勾选不回写、下一次对账复原为勾', async () => {
    vault.files.set(
      REVIEW_PATH,
      JSON.stringify([{ filePath: '学习/趋势.md', reviewHistory: [{ timestamp: `${DATE}T08:00:00` }] }])
    );
    await seed();
    expect(readDiary(vault)).toContain('- [x] 趋势');
    vault.files.set(DIARY_PATH, readDiary(vault).replace('- [x] 趋势', '- [ ] 趋势'));
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toBe(PLAN_MD); // 不回写计划
    await syncPlanMirror(DATE);
    expect(readDiary(vault)).toContain('- [x] 趋势'); // 事实镜像复原
  });

  it('首见当天只建快照不动作', async () => {
    await seed();
    const { unloadDiaryPlanMirror } = await import('../../src/diary/plan-mirror');
    unloadDiaryPlanMirror();
    const before = readPlan(vault);
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toBe(before);
  });

  it('历史日期不回写', async () => {
    await seed();
    const old = '2026-11-01';
    vault.files.set(`我的/日记/${old}.md`, readDiary(vault).replace(DATE, old));
    const before = readPlan(vault);
    await processDiaryModify(old);
    expect(readPlan(vault)).toBe(before);
  });
});
