/**
 * 双向同步（ADR-0297）：跟踪节=大项、代办节=子项，与 PlanFlow 今日打卡互同步。
 * 本文件锁语义：
 *  - 正向（计划→日记）：两节整节重绘，文本跟计划走（实 7篇→实 8篇），计划外行不进来；
 *  - 反向（日记→计划）：勾选翻转定点回写计划（只翻括号），不增删行不改文本；
 *  - 回声抑制：自己写的 modify 到达时快照已刷新 → 零翻转；
 *  - 首见当天只建快照不动作（防启动误翻）；历史日期不回写；
 *  - 计划缺失/为空、日记缺失/无跟踪节 → 一个字节不动；
 *  - 备忘录投影（现在住日常行为记录）不进 diff、不被清。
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
} from '../../src/diary/plan-mirror';

const DATE = moment().format('YYYY-MM-DD'); // 反向同步只认今天
const PLAN_PATH = `CONFIG/计划/计划2026/每日/${DATE}.md`;
const ANNUAL_PATH = 'CONFIG/计划/计划2026/年度计划.md';
const DIARY_PATH = `我的/日记/${DATE}.md`;

const PLAN_MD = [
  '# 日程规划',
  '',
  '## ✅ 今日打卡',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 🗣️ 笔记复习 #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 📝 日记 #计划/日记 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 运动 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 🗣️ 文献复习 5篇（实 7篇） #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 拉升 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 八段锦 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 平板撑 3组 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '',
  '## 📝 今日总结',
].join('\n');

const ANNUAL_MD = [
  '---',
  'plans:',
  '  笔记复习:',
  '    goals:',
  '      - name: 文献复习',
  '        unit: 篇',
  '        floor: 5',
  '  运动:',
  '    goals:',
  '      - name: 拉升',
  '        unit: 次',
  '        floor: 1',
  '      - name: 八段锦',
  '        unit: 次',
  '        floor: 1',
  '      - name: 平板撑',
  '        unit: 组',
  '        floor: 3',
  '---',
].join('\n');

/** 手抄时代的漂移形态 + 备忘录投影混居（迁移前的代办事项） */
const DIARY_WITH_DRIFT = [
  '# 睡眠相关',
  '- 起床时间：7:00',
  '# 日常行为记录',
  '',
  '# 日程规划',
  '',
  '## 代办事项',
  '- [x] 1. 备忘录某条目-08:55',
  '- [ ] 2. 日记中的完成情况跟踪项需要跟今日计划保持一致-08:58',
  '',
  '## 完成情况跟踪',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
  '- [x] 📖 阅读',
  '- [ ] 运动 每天半小时',
  '- [ ] 🗣️ 文献复习 5篇',
  '',
  '- [ ] 🗣️ 文献复习 5篇（实 1篇）',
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

describe('syncPlanMirror（正向：计划→日记双节重绘）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('首次对账：跟踪=大项、代办=备忘录投影被清、计划子项进驻；节外一字不动', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);

    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');

    const next = readDiary(vault);
    // 跟踪节 = 大项（勾选原样，不合成）；日程三段里代办事项在前、跟踪在后
    const track = next.slice(next.indexOf('## 完成情况跟踪'), next.indexOf('## 备注'));
    expect(track).toContain('- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]');
    expect(track).toContain('- [x] 📖 阅读');
    expect(track).toContain('- [ ] 🗣️ 笔记复习');
    expect(track).toContain('- [ ] 运动');
    expect(track).not.toContain('文献复习'); // 子项不进跟踪
    expect(track).not.toContain('运动 每天半小时'); // 手抄漂移清掉
    // 代办节 = 子项（备忘录投影行被清出）
    const todo = next.slice(next.indexOf('## 代办事项'), next.indexOf('## 完成情况跟踪'));
    expect(todo).toContain('- [x] 🗣️ 文献复习 5篇（实 7篇）');
    expect(todo).toContain('- [ ] 八段锦 1次');
    expect(todo).toContain('- [ ] 平板撑 3组');
    expect(todo).not.toContain('备忘录某条目'); // 投影已搬走
    expect(todo).not.toContain('（实 1篇）'); // 手抄实例行清掉
    // 节外不越界
    expect(next).toContain('# 睡眠相关');
    expect(next).toContain('## 备注');
    expect(next).not.toContain('| 计划完成 | 实际完成 |');
  });

  it('文本跟计划走：计划里（实 7篇）改（实 8篇）→ 再对账同步改', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE);
    vault.files.set(PLAN_PATH, PLAN_MD.replace('（实 7篇）', '（实 8篇）'));
    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');
    expect(readDiary(vault)).toContain('（实 8篇）');
    // 镜像两节里不再有旧文案（活动节里被抢救的手抄行不算——那是用户数据，不删）
    const next = readDiary(vault);
    const mirrorPart = next.slice(next.indexOf('## 代办事项'), next.indexOf('## 备注'));
    expect(mirrorPart).not.toContain('（实 7篇）');
    expect(mirrorPart).toContain('（实 8篇）');
  });

  it('幂等：再对一次 unchanged，零写入', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE);
    const writes = vault.modifiedPaths.length;
    await expect(syncPlanMirror(DATE)).resolves.toBe('unchanged');
    expect(vault.modifiedPaths.length).toBe(writes);
  });

  it('计划笔记缺失 → missing-plan，日记字节不动', async () => {
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    const before = readDiary(vault);
    await expect(syncPlanMirror(DATE)).resolves.toBe('missing-plan');
    expect(readDiary(vault)).toBe(before);
    expect(vault.modifiedPaths).toHaveLength(0);
  });

  it('日记不存在 → no-diary；日记无跟踪节 → no-section，均不代建', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-diary');
    expect(vault.files.has(DIARY_PATH)).toBe(false);
    vault.files.set(DIARY_PATH, '# 随笔\n\n- 内容\n');
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-section');
    expect(readDiary(vault)).toBe('# 随笔\n\n- 内容\n');
  });
});

describe('applyMirrorSections（纯函数）', () => {
  it('跟踪节缺失 → missing（不代建）；代办节缺失且子项非空 → 文末建节', () => {
    const noTrack = '# 日程规划\n\n## 代办事项\n- [ ] 旧行\n';
    expect(applyMirrorSections(noTrack, [{ text: '运动', checked: false, plan: '运动' }], []).missing).toBe(true);

    const noTodo = '# 日程规划\n\n## 完成情况跟踪\n\n## 备注\n';
    const r = applyMirrorSections(
      noTodo,
      [{ text: '运动', checked: false, plan: '运动' }],
      [{ text: '拉升 1次', checked: false }]
    );
    expect(r.missing).toBe(false);
    expect(r.changed).toBe(true);
    // 引擎语义：无节时文末新建（触动点同款，节会排在备注之后——真实骨架恒有代办节，此为老文件兜底）
    expect(r.content).toContain('## 代办事项');
    expect(r.content).toContain('- [ ] 拉升 1次');
  });

  it('历史日记抢救：代办节里的备忘录投影不跟着重绘消失，搬去日常行为记录', () => {
    // 迁移只在今天跑；历史日记打开对账时代办节里住着旧投影——整节重绘前必须抢救出去
    const historical = [
      '# 日程规划',
      '',
      '## 代办事项',
      '- [x] 1. 历史备忘录条目-08:55',
      '- [ ] 手写的普通待办行',
      '',
      '## 完成情况跟踪',
      '- 旧内容',
      '',
      '## 备注',
    ].join('\n');
    const r = applyMirrorSections(
      historical,
      [{ text: '📖 阅读', checked: true, plan: '阅读' }],
      [{ text: '文献复习 5篇（实 9篇）', checked: true }]
    );
    expect(r.missing).toBe(false);
    expect(r.changed).toBe(true);
    // 投影行与手写行都活着，且都搬去了活动节（原勾选态不再保留——权威在 memo.json）
    expect(r.evicted).toContain('1. 历史备忘录条目-08:55');
    expect(r.evicted).toContain('手写的普通待办行');
    expect(r.content).toContain('# 日常行为记录');
    expect(r.content).toContain('- [ ] 1. 历史备忘录条目-08:55');
    expect(r.content).toContain('- [ ] 手写的普通待办行');
    // 代办节被镜像行接管
    const todoPart = r.content.slice(r.content.indexOf('## 代办事项'), r.content.indexOf('## 完成情况跟踪'));
    expect(todoPart).toContain('- [x] 文献复习 5篇（实 9篇）');
    expect(todoPart).not.toContain('历史备忘录条目');
  });

  it('今天形态：代办节只住镜像行 → 零抢救（evicted 空）', () => {
    const today = [
      '# 日程规划',
      '',
      '## 代办事项',
      '- [x] 文献复习 5篇（实 7篇）',
      '',
      '## 完成情况跟踪',
      '',
      '## 备注',
    ].join('\n');
    const r = applyMirrorSections(
      today,
      [{ text: '📖 阅读', checked: true, plan: '阅读' }],
      [{ text: '文献复习 5篇（实 7篇）', checked: true }]
    );
    expect(r.evicted).toEqual([]);
    expect(r.content).not.toContain('# 日常行为记录'); // 没有节被建出来
  });
});

describe('diffDiaryFlips / processDiaryModify（反向：日记→计划）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('快照 → 日记翻转 → diff 出翻转项（含节归属，不认新行）', () => {
    const snap = new Map<string, boolean>([
      [`track\x00📖 阅读`, false],
      [`todo\x00拉升 1次`, false],
    ]);
    const content = [
      '# 日程规划',
      '## 完成情况跟踪',
      '- [x] 📖 阅读',
      '## 代办事项',
      '- [x] 拉升 1次',
      '- [ ] 新增的手写行', // 快照里没有 → 不翻
    ].join('\n');
    const flips = diffDiaryFlips(content, snap);
    expect(flips).toEqual([
      { text: '📖 阅读', checked: true },
      { text: '拉升 1次', checked: true },
    ]);
  });

  it('日记勾「八段锦 1次」→ 计划笔记对应行翻勾（只动括号）', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE); // 建快照（同步成功才快照）
    // 用户在日记里把「八段锦 1次」勾上（计划侧没勾）
    vault.files.set(DIARY_PATH, readDiary(vault).replace('- [ ] 八段锦 1次', '- [x] 八段锦 1次'));
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toContain('- [x] 八段锦 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11');
    // 其余行不受影响
    expect(readPlan(vault)).toContain('- [ ] 平板撑 3组');
  });

  it('首见当天只建快照不动作：无快照时 processDiaryModify 不回写', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE); // 建快照
    // 模拟「快照被清（如插件重启）+ 日记已有翻转」：clearDiarySnap 不可直接调，用卸载函数
    const { unloadDiaryPlanMirror } = await import('../../src/diary/plan-mirror');
    unloadDiaryPlanMirror();
    const before = readPlan(vault);
    await processDiaryModify(DATE); // diarySnapDate !== today → 只重建快照，零动作
    expect(readPlan(vault)).toBe(before);
  });

  it('回声抑制：镜像重绘把「八段锦」写成勾后（快照随写刷新），processDiaryModify 不回翻计划', async () => {
    // 计划里八段锦是勾的 → 镜像写入日记也是勾 → 快照记勾 → 无 diff
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE);
    const before = readPlan(vault);
    await processDiaryModify(DATE);
    expect(readPlan(vault)).toBe(before); // 计划零写入
  });

  it('历史日期不回写（反向同步只认今天）', async () => {
    const old = '2026-11-01';
    vault.files.set(`CONFIG/计划/计划2026/每日/${old}.md`, PLAN_MD.replace(/2026-11-11/g, old));
    vault.files.set(`我的/日记/${old}.md`, DIARY_WITH_DRIFT);
    await syncPlanMirror(old); // 建快照（快照按 old 日期记）
    vault.files.set(
      `我的/日记/${old}.md`,
      readDiary(vault).replace('- [ ] 八段锦 1次', '- [x] 八段锦 1次')
    );
    const before = readPlan.call(null, vault).length ? readPlan(vault) : vault.files.get(`CONFIG/计划/计划2026/每日/${old}.md`)!;
    await processDiaryModify(old); // 非今天 → 直接返回
    expect(vault.files.get(`CONFIG/计划/计划2026/每日/${old}.md`)).toBe(before);
  });
});

// ===== ADR-0297 补记：任务池章节任务进代办事项 =====

const POOL_PATH = `CONFIG/计划/计划2026/任务.md`;
const POOL_MD = [
  `- [x] 量价典型股票盘口分析（4.13 上升节节放量） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
  `- [ ] 第一卷 综合型创世卷（开天辟地歌（壮族）） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`,
  '- [x] 昨天的章节 #计划/阅读 🛫 2026-11-10 📅 2026-11-10', // 非今日到期：不进
].join('\n');

describe('syncPlanMirror + 任务池（ADR-0297 补记）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('代办事项 = 打卡量化子项 + 任务池今日任务（章节进驻，非今日任务不进）', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');
    const todo = readDiary(vault).slice(
      readDiary(vault).indexOf('## 代办事项'),
      readDiary(vault).indexOf('## 完成情况跟踪')
    );
    expect(todo).toContain('- [x] 🗣️ 文献复习 5篇（实 7篇）'); // 打卡子项
    expect(todo).toContain('- [x] 拉升 1次');
    expect(todo).toContain('- [x] 量价典型股票盘口分析（4.13 上升节节放量）'); // 任务池今日
    expect(todo).toContain('- [ ] 第一卷 综合型创世卷（开天辟地歌（壮族））');
    expect(todo).not.toContain('昨天的章节'); // 非今日到期不进
  });

  it('行为记录清重：此前被误抢救的章节残留行删除，备忘录票据保留', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    // 模拟误抢救残留：行为记录里有章节行 + 备忘录票据行
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT + '\n\n- [x] 4. 量价典型股票盘口分析（4.13 上升节节放量）-08:30\n- [x] 5. 第一卷 综合型创世卷（开天辟地歌（壮族））-08:31\n');
    await syncPlanMirror(DATE);
    const next = readDiary(vault);
    const act = next.slice(next.indexOf('# 日常行为记录'), next.indexOf('# 日程规划'));
    expect(act).not.toContain('4.13 上升节节放量'); // 章节残留清掉（回代办事项）
    expect(act).not.toContain('开天辟地歌');
    expect(act).toContain('备忘录某条目'); // 票据保留（Q2 拍板：杂事住行为记录）
  });

  it('日记勾章节行 → 回写任务.md（只翻括号，元数据原样）', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE); // 建快照
    vault.files.set(DIARY_PATH, readDiary(vault).replace(
      '- [ ] 第一卷 综合型创世卷（开天辟地歌（壮族））',
      '- [x] 第一卷 综合型创世卷（开天辟地歌（壮族））'
    ));
    await processDiaryModify(DATE);
    const pool = vault.files.get(POOL_PATH) ?? '';
    expect(pool).toContain(`- [x] 第一卷 综合型创世卷（开天辟地歌（壮族）） #计划/阅读 🛫 ${DATE} 📅 ${DATE}`);
    expect(pool).toContain('- [x] 昨天的章节'); // 非今日行不受影响
  });
});

describe('行为记录清重：投影行包装形态（ADR-0297 补记修正）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('带序号前缀与时间后缀的章节残留行（PlanFlow 投影形态）剥包装后命中清掉', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    // 三行插进活动节内（清重只扫该节）；16 号票据不在镜像集，保留
    const wrapped = DIARY_WITH_DRIFT.replace(
      '# 日常行为记录\n',
      '# 日常行为记录\n' +
        '- [x] 9. 量价典型股票盘口分析（4.13 上升节节放量）-08:30\n' +
        '- [x] 10. 第一卷 综合型创世卷（开天辟地歌（壮族））-08:31\n' +
        '- [x] 16. 备忘录已完成没有滚动条-08:55\n'
    );
    vault.files.set(DIARY_PATH, wrapped);
    await syncPlanMirror(DATE);
    const act = readDiary(vault).slice(
      readDiary(vault).indexOf('# 日常行为记录'),
      readDiary(vault).indexOf('# 日程规划')
    );
    expect(act).not.toContain('4.13 上升节节放量'); // 章节（剥包装后命中）清掉
    expect(act).not.toContain('开天辟地歌');
    expect(act).toContain('备忘录已完成没有滚动条'); // 票据保留
  });

  it('正文里夹时间戳但行尾不是时间后缀的行不误伤', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT + '\n\n- [ ] 11-11 早上开了个会-备份\n');
    await syncPlanMirror(DATE);
    expect(readDiary(vault)).toContain('早上开了个会-备份'); // 不匹配镜像集 → 保留
  });
});

describe('行为记录清重：任务池全量认领（ADR-0297 补记修订 2）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('被 PlanFlow 顺延到别的日期的任务，历史日记的投影残留也清掉', async () => {
    // 女娲创世原是 11-11 的任务，已顺延到 11-12（📅 2026-11-12）——按「今日到期」筛不到
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(POOL_PATH, POOL_MD + '\n- [x] 第一卷 综合型创世卷（女娲创世（汉族）） #计划/阅读 🛫 2026-11-12 📅 2026-11-12\n');
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT.replace(
      '# 日常行为记录\n',
      '# 日常行为记录\n- [x] 7. 第一卷 综合型创世卷（女娲创世（汉族））-08:12\n'
    ));
    await syncPlanMirror(DATE);
    const act = readDiary(vault).slice(
      readDiary(vault).indexOf('# 日常行为记录'),
      readDiary(vault).indexOf('# 日程规划')
    );
    expect(act).not.toContain('女娲创世'); // 全量认领：顺延任务的历史残留清掉
    expect(act).toContain('备忘录某条目'); // 票据保留
  });
});
