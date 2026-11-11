/**
 * 完成情况跟踪镜像（ADR-0296）：日记该节 ≡ 同日期 PlanFlow 每日笔记打卡小节的保真投影。
 * 本文件锁写入语义：
 *  - 全量对账：手抄漂移（实例行/旧勾选态/计划外行/旧空表）整节统一，节外一字不动；
 *  - 幂等：再对一次零写入（unchanged）；
 *  - 计划缺失/打卡为空/日记缺失/日记无小节 → 一个字节不动；
 *  - 原节尾空行保留（替换后留一个空行再接后继标题）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { syncPlanMirror } from '../../src/diary/plan-mirror';

const DATE = '2026-11-11';
const PLAN_PATH = `CONFIG/计划/计划2026/每日/${DATE}.md`;
const ANNUAL_PATH = 'CONFIG/计划/计划2026/年度计划.md';
const DIARY_PATH = `我的/日记/${DATE}.md`;

const PLAN_MD = [
  '# 日程规划',
  '',
  '## ✅ 今日打卡',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 🗣️ 笔记复习 #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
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

/** 手抄时代的漂移形态：实例行、计划外行、旧空表（首次对账全部统一） */
const DIARY_WITH_DRIFT = [
  '# 睡眠相关',
  '- 起床时间：7:00',
  '# 日程规划',
  '',
  '## 代办事项',
  '- [x] 1. 备忘录某条目-08:55',
  '- [ ] 2. 日记中的完成情况跟踪项，需要跟今日计划保持一致-08:58',
  '',
  '## 完成情况跟踪',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
  '- [x] 📖 阅读',
  '- [ ] 运动 每天半小时',
  '- [ ] 🗣️ 文献复习 5篇',
  '',
  '- [ ] 🗣️ 文献复习 5篇（实 1篇）',
  '',
  '- [x] 🗣️ 文献复习 5篇（实 7篇）',
  '',
  '| 计划完成 | 实际完成 |',
  '| -------- | -------- |',
  '|  |  |',
  '',
  '## 备注',
  '1. ',
].join('\n');

const EXPECTED_SECTION = [
  '## 完成情况跟踪',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
  '- [x] 📖 阅读',
  '- [x] 🗣️ 笔记复习',
  '  - [x] 🗣️ 文献复习 5篇（实 7篇）',
  '- [x] 📝 日记',
  '- [ ] 运动',
  '  - [x] 拉升 1次',
  '  - [ ] 八段锦 1次',
  '  - [ ] 平板撑 3组',
];

const readDiary = (vault: MockVault): string => vault.files.get(DIARY_PATH) ?? '';

describe('syncPlanMirror（ADR-0296 只读投影）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
  });

  it('首次对账：漂移整节统一为镜像块，节外（代办事项/睡眠相关/备注）一字不动', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);

    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');

    const next = readDiary(vault);
    // 镜像块逐行就位（父行顶格、子行缩进、合成勾选态）
    for (const line of EXPECTED_SECTION) {
      expect(next).toContain(line + '\n');
    }
    // 手抄漂移清干净：实例行、计划外大项、旧空表
    expect(next).not.toContain('（实 1篇）\n');
    expect(next).not.toContain('运动 每天半小时');
    expect(next).not.toContain('拉伸 1次');
    expect(next).not.toContain('| 计划完成 | 实际完成 |');
    // 节外不越界
    expect(next).toContain('# 睡眠相关');
    expect(next).toContain('- [x] 1. 备忘录某条目-08:55');
    expect(next).toContain('## 备注');
    // 后继小节还在镜像块之后
    expect(next.indexOf('平板撑 3组')).toBeLessThan(next.indexOf('## 备注'));
  });

  it('原节尾空行保留：镜像块后留一个空行再接 ## 备注', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE);
    const next = readDiary(vault);
    expect(next).toContain('  - [ ] 平板撑 3组\n\n## 备注');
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

  it('计划打卡小节为空 → empty-plan，小节不动', async () => {
    vault.files.set(PLAN_PATH, '# 日程规划\n\n## 代办事项\n- [ ] x');
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    const before = readDiary(vault);
    await expect(syncPlanMirror(DATE)).resolves.toBe('empty-plan');
    expect(readDiary(vault)).toBe(before);
  });

  it('日记不存在 → no-diary，不代建文件', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-diary');
    expect(vault.files.has(DIARY_PATH)).toBe(false);
  });

  it('日记无完成情况跟踪小节 → no-section，不代建节', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, '# 随笔\n\n- 内容\n');
    await expect(syncPlanMirror(DATE)).resolves.toBe('no-section');
    expect(readDiary(vault)).toBe('# 随笔\n\n- 内容\n');
  });

  it('勾选权威在计划：日记里手改的勾下次对账被覆盖', async () => {
    vault.files.set(PLAN_PATH, PLAN_MD);
    vault.files.set(ANNUAL_PATH, ANNUAL_MD);
    vault.files.set(DIARY_PATH, DIARY_WITH_DRIFT);
    await syncPlanMirror(DATE);
    // 用户在日记里把「八段锦 1次」手勾了（PlanFlow 侧没勾）
    vault.files.set(
      DIARY_PATH,
      readDiary(vault).replace('- [ ] 八段锦 1次', '- [x] 八段锦 1次')
    );
    await expect(syncPlanMirror(DATE)).resolves.toBe('synced');
    expect(readDiary(vault)).toContain('  - [ ] 八段锦 1次');
  });
});
