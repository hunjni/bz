// @vitest-environment node
/**
 * PlanFlow 每日笔记解析单点（core/plan-note，ADR-0296/0297/0298）：
 *  - parsePlanCheckins：打卡小节计数（home 计划卡口径，ADR-0132 原语义）；
 *  - parsePlanCheckinLines：结构化行（元数据剥离 / 家族标签 / 缩进层级）；
 *  - parsePlanGoalSpecs：年度计划 frontmatter 窄解析（真实缩进 + readerAnchors 噪音）；
 *  - buildPlanMirrorModel：三节模型（ADR-0301：跟踪=第一层计划行、代办=最末可勾叶）；
 *  - setPlanCheckState：定点回写（只翻勾选括号，其余字节不动，不增删行）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlanMirrorModel,
  isPoolRowVisible,
  isShelvedPoolRow,
  matchesModeLine,
  parsePlanCheckins,
  parsePlanCheckinLines,
  parsePlanGoalSpecs,
  parsePoolTasksAll,
  planAnnualNotePath,
  planDailyNotePath,
  planTaskPoolPath,
  setPlanCheckState,
  setPoolCheckState,
} from '../../src/core/plan-note';

describe('shelved 搁置标记（planflow goals[].shelved，2026-12-18）', () => {
  const annualMd = [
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
    '        shelved: false',
    '---',
    '正文',
  ].join('\n');

  it('parsePlanGoalSpecs：shelved: true 抽出；缺省/其他值 = 未搁置（不挂键）', () => {
    expect(parsePlanGoalSpecs(annualMd)).toEqual([
      { plan: '阅读', name: '通鉴纪事本末', floor: 0, unit: '节', mode: 'reading', shelved: true },
      { plan: '阅读', name: '华杉讲透资治通鉴', floor: 0, unit: '节', mode: '' },
    ]);
  });

  it('buildPlanMirrorModel：shelvedByPlan 按计划分桶；无搁置不挂键', () => {
    const daily = ['## ✅ 今日打卡', '- [ ] 阅读 #计划/阅读'].join('\n');
    expect(buildPlanMirrorModel(daily, annualMd).shelvedByPlan).toEqual(
      new Map([['阅读', new Set(['通鉴纪事本末'])]])
    );
    expect(buildPlanMirrorModel(daily, '').shelvedByPlan).toBeUndefined();
  });

  it('isShelvedPoolRow：目标名前缀命中；空集/未命中/缺省不命中', () => {
    const shelved = new Set(['通鉴纪事本末']);
    expect(isShelvedPoolRow('通鉴纪事本末（第 5 卷 三家分晋）', shelved)).toBe(true);
    expect(isShelvedPoolRow('通鉴纪事本末（序）', shelved)).toBe(true);
    expect(isShelvedPoolRow('华杉讲透资治通鉴（2.1 三个坏习惯）', shelved)).toBe(false);
    expect(isShelvedPoolRow('通鉴纪事本末（第 5 卷）', new Set())).toBe(false);
    expect(isShelvedPoolRow('通鉴纪事本末（第 5 卷）', undefined)).toBe(false);
  });
});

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
      { checked: true, text: '🗣️ 文献复习 5篇（实 7篇）', plan: '笔记复习', indent: 0 },
      { checked: false, text: '📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]', plan: '复盘', indent: 0 },
    ]);
  });

  it('正文里夹的日期链接不误伤（剥离只吃行尾）', () => {
    const md = '## ✅ 今日打卡\n- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 📅 2026-11-11';
    expect(parsePlanCheckinLines(md)[0].text).toBe('📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]');
  });

  it('无家族标签行 plan = null', () => {
    const rows = parsePlanCheckinLines('## ✅ 今日打卡\n- [x] 手写一行');
    expect(rows).toEqual([{ checked: true, text: '手写一行', plan: null, indent: 0 }]);
  });

  it('无小节 → 空数组', () => {
    expect(parsePlanCheckinLines('# 没有打卡')).toEqual([]);
    expect(parsePlanCheckinLines('')).toEqual([]);
  });
});

// 真实年度计划形态（缩进 2/4/6/8 空格；阅读带 readerAnchors 超长行当噪音）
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
      { plan: '阅读', name: '量价典型股票盘口分析', floor: 0, unit: '小节', mode: 'reading' },
      { plan: '笔记复习', name: '文献复习', floor: 5, unit: '篇', mode: 'review' },
      { plan: '日记', name: '日记', floor: 0, unit: '个', mode: 'diary' },
      { plan: '运动', name: '拉升', floor: 1, unit: '次', mode: 'exercise' },
      { plan: '运动', name: '八段锦', floor: 1, unit: '次', mode: 'exercise' },
      { plan: '运动', name: '平板撑', floor: 3, unit: '组', mode: 'exercise' },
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
      { plan: '写作', name: '日更', floor: 0, unit: '', mode: '' },
      { plan: '写作', name: '周更', floor: 0, unit: '', mode: '' },
      { plan: '写作', name: '自由写', floor: 0, unit: '', mode: '' },
    ]);
  });
});

describe('matchesModeLine（planflow ADR-0006 同款判定）', () => {
  const litFloor = { plan: '笔记复习', name: '文献复习', floor: 5, unit: '篇', mode: 'review' };
  it('floor>0：以目标名开头且含「配额+单位」才算子项（实读后缀不影响）', () => {
    expect(matchesModeLine('🗣️ 文献复习 5篇（实 7篇）', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习 5篇', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习（实 7篇）', litFloor)).toBe(false); // 缺 5篇 配额字样
    expect(matchesModeLine('笔记复习', litFloor)).toBe(false); // 大项不是子项
  });

  it('floor=0：去 emoji 后须与目标名全等（同名无 floor = 大项，不算子项）', () => {
    const g = { plan: '日记', name: '日记', floor: 0, unit: '个', mode: 'diary' };
    expect(matchesModeLine('📝 日记', g)).toBe(true);
    expect(matchesModeLine('日记（实 1个）', g)).toBe(false);
  });
});

// 真实每日笔记形态（2026-11-11 实测；父行在前、子行散在文件尾部——PlanFlow 惰性补写常态）
const DAILY_FIXTURE = [
  '# 日程规划',
  '',
  '## 代办事项',
  '- [x] 1. 记账移动端的边框有点超出了，需要调整-09:34',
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

describe('buildPlanMirrorModel（三节模型，ADR-0301）', () => {
  it('真实数据：跟踪=第一层计划行，代办=最末可勾叶；勾选原样（不合成「子全勾」）', () => {
    const r = buildPlanMirrorModel(DAILY_FIXTURE, ANNUAL_FIXTURE);
    expect(r.parents.map((p) => `${p.checked ? 'x' : ' '} ${p.text}`)).toEqual([
      '  📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
      'x 📖 阅读',
      '  🗣️ 笔记复习',
      'x 📝 日记',
      '  运动',
    ]);
    expect(r.leaves.map((c) => `${c.checked ? 'x' : ' '} ${c.text}`)).toEqual([
      'x 拉升 1次',
      '  八段锦 1次',
      '  平板撑 3组',
    ]);
    // 复习聚合行（文献复习 5篇）不是叶子：叶子由 plan-mirror 按当天已复习文档补行
    expect(r.leaves.some((c) => c.text.includes('文献复习'))).toBe(false);
    expect(r.reviewPlans).toEqual(['笔记复习']);
    // 「笔记复习」自己没勾，不因子项勾了而显示勾（严格 1:1）
    expect(r.parents.find((p) => p.text === '🗣️ 笔记复习')?.checked).toBe(false);
  });

  it('分次勾选：子项行有次行时，叶子取次行、不取聚合子项行', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [ ] 💪 拉伸 2次 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
      '\t- [x] 拉伸第1次 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
      '\t- [ ] 拉伸第2次 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
      '- [ ] 💪 八段锦 1次 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
      '- [ ] 💪 运动 #计划/运动 🛫 2026-11-12 📅 2026-11-12',
    ].join('\n');
    const r = buildPlanMirrorModel(md, ANNUAL_FIXTURE);
    expect(r.parents.map((p) => p.text)).toEqual(['💪 运动']);
    expect(r.leaves.map((l) => l.text)).toEqual(['拉伸第1次', '拉伸第2次', '💪 八段锦 1次']);
  });

  it('年度计划缺失 → 模式判定退化，父行按计划名行照常识别', () => {
    const r = buildPlanMirrorModel(DAILY_FIXTURE, '');
    expect(r.parents).toHaveLength(5);
    expect(r.leaves.map((l) => l.text)).toEqual([
      '🗣️ 文献复习 5篇（实 7篇）',
      '拉升 1次',
      '八段锦 1次',
      '平板撑 3组',
    ]);
  });

  it('目标名与计划名同字面且无 floor（日记）→ 父行不冤枉成叶子', () => {
    const md = '## ✅ 今日打卡\n- [x] 📝 日记 #计划/日记 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorModel(md, ANNUAL_FIXTURE);
    expect(r.parents).toHaveLength(1);
    expect(r.leaves).toHaveLength(0);
  });

  it('家族只有子项行（父行被删）→ 子项全进代办，跟踪不显示该家族', () => {
    const md = '## ✅ 今日打卡\n- [x] 拉升 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11';
    const annual = '---\nplans:\n  运动:\n    goals:\n      - name: 拉升\n        unit: 次\n        mode: exercise\n        floor: 1\n---';
    const r = buildPlanMirrorModel(md, annual);
    expect(r.parents).toHaveLength(0);
    expect(r.leaves.map((c) => c.text)).toEqual(['拉升 1次']);
  });

  it('无家族标签的临时任务不属于任何家族：两节都不进', () => {
    const md = '## ✅ 今日打卡\n- [ ] 临时插的手写项\n- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorModel(md, ANNUAL_FIXTURE);
    expect(r.parents.map((p) => p.text)).toEqual(['📖 阅读']);
    expect(r.leaves).toHaveLength(0);
  });
});

describe('setPlanCheckState（定点回写，ADR-0132 契约修订）', () => {
  const MD = [
    '# 日程规划',
    '',
    '## ✅ 今日打卡',
    '- [ ] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11',
    '- [x] 🗣️ 文献复习 5篇（实 7篇） #计划/笔记复习 🛫 2026-11-11 📅 2026-11-11',
    '',
    '## 📝 今日总结',
  ].join('\n');

  it('按展示文本命中并翻勾：只动勾选括号，emoji/正文/（实 N篇）/标签/日期一字不动', () => {
    const r = setPlanCheckState(MD, '📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]', true);
    expect(r.flipped).toBe(true);
    expect(r.content).toContain('- [x] 📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]] #计划/复盘 🛫 2026-11-11 📅 2026-11-11');
    expect(r.content).toContain('- [x] 🗣️ 文献复习 5篇（实 7篇）'); // 别的原样
  });

  it('已勾的再翻成勾 → flipped=false 原样返回（幂等）', () => {
    const r = setPlanCheckState(MD, '🗣️ 文献复习 5篇（实 7篇）', true);
    expect(r.flipped).toBe(false);
    expect(r.content).toBe(MD);
  });

  it('取消勾选：[x] → [ ]', () => {
    const r = setPlanCheckState(MD, '🗣️ 文献复习 5篇（实 7篇）', false);
    expect(r.flipped).toBe(true);
    expect(r.content).toContain('- [ ] 🗣️ 文献复习 5篇（实 7篇）');
  });

  it('文本匹配不上（计划里没有的行）→ 原样返回不翻不炸', () => {
    const r = setPlanCheckState(MD, '计划里没有的一行', true);
    expect(r.flipped).toBe(false);
    expect(r.content).toBe(MD);
  });

  it('打卡小节缺失 → 原样返回', () => {
    expect(setPlanCheckState('# 没有打卡', 'x', true).flipped).toBe(false);
  });

  it('CRLF 文件保持 CRLF（只换勾选括号，不重排行尾）', () => {
    const crlf = MD.replace(/\n/g, '\r\n');
    const r = setPlanCheckState(crlf, '📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]', true);
    expect(r.flipped).toBe(true);
    expect(r.content).toBe(crlf.replace('- [ ] 📈', '- [x] 📈'));
  });
});

// ===== 任务池（任务.md，ADR-0297 补记）=====

describe('任务池解析与定点回写（ADR-0297 补记）', () => {
  const POOL = [
    '- [x] 量价典型股票盘口分析（4.12 间断性的大抛单） #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
    '- [x] 量价典型股票盘口分析（4.13 上升节节放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
    '- [ ] 量价典型股票盘口分析（4.14 水平放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11',
    '- [x] 昨天的任务 #计划/阅读 🛫 2026-11-10 📅 2026-11-10',
    '- [ ] 明天的任务 #计划/阅读 🛫 2026-11-12 📅 2026-11-12',
  ].join('\n');

  it('parsePoolTasksAll：抽齐文本/勾选/计划/起止日期，元数据剥离（raw 保留行尾原文）', () => {
    expect(parsePoolTasksAll(POOL)).toEqual([
      { text: '量价典型股票盘口分析（4.12 间断性的大抛单）', raw: '量价典型股票盘口分析（4.12 间断性的大抛单） #计划/阅读 🛫 2026-11-11 📅 2026-11-11', checked: true, plan: '阅读', start: '2026-11-11', due: '2026-11-11', completedAt: null },
      { text: '量价典型股票盘口分析（4.13 上升节节放量）', raw: '量价典型股票盘口分析（4.13 上升节节放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11', checked: true, plan: '阅读', start: '2026-11-11', due: '2026-11-11', completedAt: null },
      { text: '量价典型股票盘口分析（4.14 水平放量）', raw: '量价典型股票盘口分析（4.14 水平放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11', checked: false, plan: '阅读', start: '2026-11-11', due: '2026-11-11', completedAt: null },
      { text: '昨天的任务', raw: '昨天的任务 #计划/阅读 🛫 2026-11-10 📅 2026-11-10', checked: true, plan: '阅读', start: '2026-11-10', due: '2026-11-10', completedAt: null },
      { text: '明天的任务', raw: '明天的任务 #计划/阅读 🛫 2026-11-12 📅 2026-11-12', checked: false, plan: '阅读', start: '2026-11-12', due: '2026-11-12', completedAt: null },
    ]);
  });

  it('isPoolRowVisible：今日到期全收（含已勾）；顺延未勾收；已勾旧任务与未来任务不收', () => {
    const rows = parsePoolTasksAll(POOL);
    expect(rows.filter((r) => isPoolRowVisible(r, '2026-11-11')).map((r) => r.text)).toEqual([
      '量价典型股票盘口分析（4.12 间断性的大抛单）',
      '量价典型股票盘口分析（4.13 上升节节放量）',
      '量价典型股票盘口分析（4.14 水平放量）',
    ]);
    // 明天的任务：今天（11-11）未开始 → 不在今天；到 11-12 到期 → 在；4.14 未勾顺延 → 也在
    expect(rows.filter((r) => isPoolRowVisible(r, '2026-11-12')).map((r) => r.text)).toEqual([
      '量价典型股票盘口分析（4.14 水平放量）',
      '明天的任务',
    ]);
  });

  it('isPoolRowVisible：逾期未勾 = 顺延到今天，照收', () => {
    const overdue = parsePoolTasksAll('- [ ] 昨天没做完 #计划/阅读 🛫 2026-11-10 📅 2026-11-10')[0];
    expect(isPoolRowVisible(overdue, '2026-11-11')).toBe(true);
  });

  it('isPoolRowVisible：当天勾掉的叶（⏰=当天）留痕照收；昨日勾掉的不收（ADR-0301 补记）', () => {
    const done = parsePoolTasksAll([
      '- [x] 今天勾的逾期叶 #计划/阅读 🛫 2026-11-20 📅 2026-11-20 ⏰ 2026-11-21 15:56',
      '- [x] 昨天勾的逾期叶 #计划/阅读 🛫 2026-11-19 📅 2026-11-19 ⏰ 2026-11-20 09:00',
      '- [x] 今天到期的叶 #计划/阅读 🛫 2026-11-21 📅 2026-11-21 ⏰ 2026-11-21 10:00',
    ].join('\n'));
    expect(done[0].completedAt).toBe('2026-11-21');
    // 展示文本剥干净（含 ⏰ 与时分）——定点回写按它匹配，残留一段就翻不动
    expect(done[0].text).toBe('今天勾的逾期叶');
    expect(done[0].raw).toBe('今天勾的逾期叶 #计划/阅读 🛫 2026-11-20 📅 2026-11-20 ⏰ 2026-11-21 15:56');
    expect(isPoolRowVisible(done[0], '2026-11-21')).toBe(true);
    expect(isPoolRowVisible(done[1], '2026-11-21')).toBe(false);
    expect(isPoolRowVisible(done[2], '2026-11-21')).toBe(true);
  });

  it('任务池缺失/空 → 空数组', () => {
    expect(parsePoolTasksAll('')).toEqual([]);
    expect(parsePoolTasksAll('# 没有任务')).toEqual([]);
  });

  it('setPoolCheckState：按展示文本翻今日任务勾，元数据原样', () => {
    const r = setPoolCheckState(POOL, '2026-11-11', '量价典型股票盘口分析（4.14 水平放量）', true);
    expect(r.flipped).toBe(true);
    expect(r.content).toContain('- [x] 量价典型股票盘口分析（4.14 水平放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11');
  });

  it('setPoolCheckState：逾期未勾的任务可翻（顺延口径）；已勾的旧任务不碰', () => {
    const overdue = '- [ ] 重读 #计划/阅读 🛫 2026-11-10 📅 2026-11-10';
    expect(setPoolCheckState(overdue, '2026-11-11', '重读', true).flipped).toBe(true);
    const doneOld = '- [x] 重读 #计划/阅读 🛫 2026-11-10 📅 2026-11-10';
    expect(setPoolCheckState(doneOld, '2026-11-11', '重读', false).flipped).toBe(false);
  });

  it('setPoolCheckState：当天勾掉的叶（⏰=当天、到期日不是今天）能取消勾选——可见性看完成时刻，回写也要看（ADR-0301 补记）', () => {
    const doneToday = '- [x] 提前做完的叶 #计划/阅读 🛫 2026-11-25 📅 2026-11-25 ⏰ 2026-11-21 09:30';
    // 今天 11-21：到期日在未来，只因今天勾掉才出现在今日叶子里——界面上看得见，就得能取消
    expect(isPoolRowVisible(parsePoolTasksAll(doneToday)[0], '2026-11-21')).toBe(true);
    const r = setPoolCheckState(doneToday, '2026-11-21', '提前做完的叶', false);
    expect(r.flipped).toBe(true);
    expect(r.content).toBe('- [ ] 提前做完的叶 #计划/阅读 🛫 2026-11-25 📅 2026-11-25 ⏰ 2026-11-21 09:30');
    // 昨天勾掉的不在今日叶子里，照旧不碰
    const doneYesterday = doneToday.replace('2026-11-21 09:30', '2026-11-20 09:30');
    expect(setPoolCheckState(doneYesterday, '2026-11-21', '提前做完的叶', false).flipped).toBe(false);
  });

  it('setPoolCheckState：文本不在今日任务里 → 原样', () => {
    expect(setPoolCheckState(POOL, '2026-11-11', '没有的行', true)).toEqual({ content: POOL, flipped: false });
  });

  it('planTaskPoolPath：按日期年份拼装', () => {
    expect(planTaskPoolPath('2026-11-11')).toBe('CONFIG/计划/计划2026/任务.md');
  });
});
