// @vitest-environment node
/**
 * PlanFlow 每日笔记解析单点（core/plan-note，ADR-0296）：
 *  - parsePlanCheckins：打卡小节计数（home 计划卡口径，自 tests/home/plan-checkins.test.ts 迁移）；
 *  - parsePlanCheckinLines：结构化行（元数据剥离 / 家族标签 / emoji 与「（实 N篇）」保留）；
 *  - parsePlanGoalSpecs：年度计划 frontmatter 窄解析（真实缩进 2/4/6/8 空格 + readerAnchors 噪音）；
 *  - buildPlanMirrorBlock：保真镜像块（父行顶格 + 子行缩进、父行勾选态合成、goals 缺失退化平铺）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlanMirrorBlock,
  matchesModeLine,
  parsePlanCheckins,
  parsePlanCheckinLines,
  parsePlanGoalSpecs,
  planAnnualNotePath,
  planDailyNotePath,
} from '../../src/core/plan-note';

describe('路径常量（单点：home 计划卡与 diary 镜像共用，别处不得再写字面量）', () => {
  it('每日笔记 / 年度计划路径按日期年份拼装', () => {
    expect(planDailyNotePath('2026-11-11')).toBe('CONFIG/计划/计划2026/每日/2026-11-11.md');
    expect(planAnnualNotePath('2026-11-11')).toBe('CONFIG/计划/计划2026/年度计划.md');
  });
});

describe('parsePlanCheckins（PlanFlow 每日笔记打卡解析，ADR-0132 原语义）', () => {
  it('标准小节：勾/未勾混合计数', () => {
    const md = [
      '# 日程规划',
      '',
      '## ✅ 今日打卡',
      '- [x] 早起',
      '- [ ] 跑步 5km',
      '- [x] 阅读 30 分钟',
      '',
      '## 备注',
      '1. 其他内容',
    ].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 2, total: 3 });
  });

  it('下一个标题截断：小节后的复选框不计入', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [x] A',
      '## 代办事项',
      '- [ ] 这是待办不是打卡',
    ].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 1 });
  });

  it('无打卡小节 → {0,0}', () => {
    expect(parsePlanCheckins('# 只有别的内容\n- [x] x')).toEqual({ done: 0, total: 0 });
    expect(parsePlanCheckins('')).toEqual({ done: 0, total: 0 });
  });

  it('层级宽容：### ✅ 今日打卡 同样命中；`*` 列表与全大写 X 同样计数', () => {
    const md = ['### ✅ 今日打卡', '* [X] 勾了', '* [ ] 没勾'].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 2 });
  });

  it('非复选框行跳过不计数', () => {
    const md = ['## ✅ 今日打卡', '普通文字行', '- 无框列表', '- [x] 真打卡'].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 1 });
  });
});

describe('parsePlanCheckinLines（结构化行）', () => {
  it('剥离行尾元数据（家族标签 + 🛫/📅 日期），emoji 与「（实 N篇）」正文保留', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [x] 🗣️ 文献复习 5篇（实 7篇） #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
      '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11',
    ].join('\n');
    expect(parsePlanCheckinLines(md)).toEqual([
      { checked: true, text: '🗣️ 文献复习 5篇（实 7篇）', plan: '笔记复习' },
      { checked: false, text: '📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]', plan: '复盘' },
    ]);
  });

  it('正文里夹的日期链接不误伤（剥离只吃行尾）', () => {
    const md = '## ✅ 今日打卡\n- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 📅 2026-11-11';
    expect(parsePlanCheckinLines(md)[0].text).toBe('📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]');
  });

  it('无家族标签行 plan = null', () => {
    const rows = parsePlanCheckinLines('## ✅ 今日打卡\n- [x] 手写一行');
    expect(rows).toEqual([{ checked: true, text: '手写一行', plan: null }]);
  });

  it('无小节 → 空数组', () => {
    expect(parsePlanCheckinLines('# 没有打卡')).toEqual([]);
    expect(parsePlanCheckinLines('')).toEqual([]);
  });
});

// 真实年度计划形态（缩进 2/4/6/8 空格；阅读带 readerAnchors 超长行与 structure 块当噪音）
const ANNUAL_FIXTURE = [
  '---',
  'type: yearly',
  'period: 2026',
  'start: 2026-01-01',
  'end: 2026-12-31',
  'plans:',
  '  复盘:',
  '    label: 📈',
  '    daily: true',
  '    target: 每日复盘',
  '  阅读:',
  '    label: 📖',
  '    daily: true',
  '    goals:',
  '      - name: 量价典型股票盘口分析',
  '        count: 158',
  '        unit: 小节',
  '        start: 2026-11-09',
  '        mode: reading',
  '        readerAnchors: [1|EPUB/Start_0.xhtml|0, "4|EPUB/111 三种趋势_3.xhtml#epubfix_toc_4|0"]',
  '        structure:',
  '          - unit: 章',
  '            counts: [9]',
  '            labels:',
  '              - Start',
  '  笔记复习:',
  '    label: 🗣️',
  '    daily: true',
  '    goals:',
  '      - name: 文献复习',
  '        count: 0',
  '        unit: 篇',
  '        start: 2026-11-09',
  '        mode: review',
  '        floor: 5',
  '  日记:',
  '    label: 📝',
  '    daily: true',
  '    goals:',
  '      - name: 日记',
  '        count: 0',
  '        unit: 个',
  '        start: 2026-11-09',
  '        mode: diary',
  '  运动:',
  '    action: 每天半小时',
  '    daily: true',
  '    goals:',
  '      - name: 拉升',
  '        count: 0',
  '        unit: 次',
  '        start: 2026-11-09',
  '        mode: exercise',
  '        floor: 1',
  '      - name: 八段锦',
  '        count: 0',
  '        unit: 次',
  '        mode: exercise',
  '        floor: 1',
  '      - name: 平板撑',
  '        count: 0',
  '        unit: 组',
  '        start: 2026-11-10',
  '        mode: exercise',
  '        floor: 3',
  '---',
  '# 2026 年度计划',
].join('\n');

describe('parsePlanGoalSpecs（年度计划窄解析）', () => {
  it('真实缩进形态：抽齐各计划的 name/floor/unit，附所属计划名', () => {
    expect(parsePlanGoalSpecs(ANNUAL_FIXTURE)).toEqual([
      { plan: '阅读', name: '量价典型股票盘口分析', floor: 0, unit: '小节' },
      { plan: '笔记复习', name: '文献复习', floor: 5, unit: '篇' },
      { plan: '日记', name: '日记', floor: 0, unit: '个' },
      { plan: '运动', name: '拉升', floor: 1, unit: '次' },
      { plan: '运动', name: '八段锦', floor: 1, unit: '次' },
      { plan: '运动', name: '平板撑', floor: 3, unit: '组' },
    ]);
  });

  it('无 frontmatter / 无 plans → 空数组（调用方退化平铺）', () => {
    expect(parsePlanGoalSpecs('# 纯正文\n没有 frontmatter')).toEqual([]);
    expect(parsePlanGoalSpecs('---\ntype: yearly\n---\n正文')).toEqual([]);
    expect(parsePlanGoalSpecs('')).toEqual([]);
  });

  it('floor 非法（0/负数/非数字）→ 按 0 记，不产生配额判定', () => {
    const md = [
      '---',
      'plans:',
      '  写作:',
      '    goals:',
      '      - name: 日更',
      '        floor: 0',
      '      - name: 周更',
      '        floor: -2',
      '      - name: 自由写',
      '        floor: abc',
      '---',
    ].join('\n');
    expect(parsePlanGoalSpecs(md)).toEqual([
      { plan: '写作', name: '日更', floor: 0, unit: '' },
      { plan: '写作', name: '周更', floor: 0, unit: '' },
      { plan: '写作', name: '自由写', floor: 0, unit: '' },
    ]);
  });
});

describe('matchesModeLine（planflow ADR-0006 同款判定）', () => {
  const litFloor = { plan: '笔记复习', name: '文献复习', floor: 5, unit: '篇' };
  it('floor>0：以目标名开头且含「配额+单位」才算模式行（实读后缀不影响）', () => {
    expect(matchesModeLine('🗣️ 文献复习 5篇（实 7篇）', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习 5篇', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习（实 7篇）', litFloor)).toBe(false); // 缺 5篇 配额字样
    expect(matchesModeLine('笔记复习', litFloor)).toBe(false); // 父行不是模式行
  });

  it('floor=0：去 emoji 后须与目标名全等', () => {
    const g = { plan: '日记', name: '日记', floor: 0, unit: '个' };
    expect(matchesModeLine('📝 日记', g)).toBe(true);
    expect(matchesModeLine('日记（实 1个）', g)).toBe(false);
  });
});

// 真实每日笔记形态（2026-11-11 实测数据；含大小项并存与实读后缀）
const DAILY_FIXTURE = [
  '# 日程规划',
  '',
  '## 代办事项',
  '- [x] 1. 记账移动端的边框有点超出了，需要调整-09:34',
  '',
  '## ✅ 今日打卡',
  '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 🗣️ 笔记复习 #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 📝 日记 #计划/日记 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 运动 每天半小时 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 🗣️ 文献复习 5篇（实 7篇） #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
  '- [x] 拉升 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 八段锦 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '- [ ] 平板撑 3组 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
  '',
  '## 📝 今日总结',
].join('\n');

describe('buildPlanMirrorBlock（保真镜像，ADR-0296 用户拍板 Q9-A）', () => {
  it('真实数据：父行顶格 + 量化子行缩进，计划外行不进来，计数含合成态', () => {
    const r = buildPlanMirrorBlock(DAILY_FIXTURE, ANNUAL_FIXTURE);
    expect(r.lines).toEqual([
      '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
      '- [x] 📖 阅读',
      '- [x] 🗣️ 笔记复习',
      '  - [x] 🗣️ 文献复习 5篇（实 7篇）',
      '- [x] 📝 日记',
      '- [ ] 运动 每天半小时',
      '  - [x] 拉升 1次',
      '  - [ ] 八段锦 1次',
      '  - [ ] 平板撑 3组',
    ]);
    expect(r.total).toBe(9);
    expect(r.done).toBe(5);
  });

  it('父行勾选态合成：子行全勾 → 父行算勾（PlanFlow 语义「父勾或子全勾」）', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [ ] 运动 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
      '- [x] 拉升 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
      '- [x] 八段锦 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
      '- [x] 平板撑 3组 #计划/运动 🛫 2026-11-11 📅 2026-11-11',
    ].join('\n');
    const annual = [
      '---',
      'plans:',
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
    const r = buildPlanMirrorBlock(md, annual);
    expect(r.lines).toEqual([
      '- [x] 运动',
      '  - [x] 拉升 1次',
      '  - [x] 八段锦 1次',
      '  - [x] 平板撑 3组',
    ]);
    expect(r.done).toBe(4);
  });

  it('action 清掉后父行变裸计划名，层级不变形', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [ ] 运动 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
      '- [ ] 拉升 1次 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
    ].join('\n');
    const annual = [
      '---',
      'plans:',
      '  运动:',
      '    daily: true',
      '    goals:',
      '      - name: 拉升',
      '        unit: 次',
      '        floor: 1',
      '---',
    ].join('\n');
    expect(buildPlanMirrorBlock(md, annual).lines).toEqual([
      '- [ ] 运动',
      '  - [ ] 拉升 1次',
    ]);
  });

  it('年度计划缺失 → 无模式行判定，全部顶格平铺（退化不炸）', () => {
    const r = buildPlanMirrorBlock(DAILY_FIXTURE, '');
    expect(r.lines.every((l) => !l.startsWith('  '))).toBe(true);
    expect(r.lines).toHaveLength(9);
    expect(r.done).toBe(5); // 无合成：按行原样勾选数（阅读/笔记复习/日记/文献复习/拉升）
  });

  it('目标名与计划名同字面（日记）且无父行 → 模式行保持顶层（planflow 同款）', () => {
    const md = '## ✅ 今日打卡\n- [x] 📝 日记 #计划/日记 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorBlock(md, ANNUAL_FIXTURE);
    expect(r.lines).toEqual(['- [x] 📝 日记']);
  });

  it('无家族标签行顶格保留（计划里手动加的行不丢）', () => {
    const md = '## ✅ 今日打卡\n- [ ] 临时插的手写项\n- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorBlock(md, ANNUAL_FIXTURE);
    expect(r.lines).toEqual(['- [ ] 临时插的手写项', '- [x] 📖 阅读']);
    expect(r.total).toBe(2);
  });
});
