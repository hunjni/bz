// @vitest-environment node
/**
 * PlanFlow 每日笔记解析单点（core/plan-note，ADR-0296/0297）：
 *  - parsePlanCheckins：打卡小节计数（home 计划卡口径，ADR-0132 原语义）；
 *  - parsePlanCheckinLines：结构化行（元数据剥离 / 家族标签）；
 *  - parsePlanGoalSpecs：年度计划 frontmatter 窄解析（真实缩进 + readerAnchors 噪音）；
 *  - buildPlanMirrorSplit：大项/子项拆分（ADR-0297：跟踪=大项、代办=子项，勾选原样不合成）；
 *  - setPlanCheckState：定点回写（只翻勾选括号，其余字节不动，不增删行）。
 */
import { describe, expect, it } from 'vitest';
import {
  buildPlanMirrorSplit,
  matchesModeLine,
  parsePlanCheckins,
  parsePlanCheckinLines,
  parsePlanGoalSpecs,
  parsePoolTasks,
  planAnnualNotePath,
  planDailyNotePath,
  planTaskPoolPath,
  setPlanCheckState,
  setPoolCheckState,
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
  it('floor>0：以目标名开头且含「配额+单位」才算子项（实读后缀不影响）', () => {
    expect(matchesModeLine('🗣️ 文献复习 5篇（实 7篇）', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习 5篇', litFloor)).toBe(true);
    expect(matchesModeLine('文献复习（实 7篇）', litFloor)).toBe(false); // 缺 5篇 配额字样
    expect(matchesModeLine('笔记复习', litFloor)).toBe(false); // 大项不是子项
  });

  it('floor=0：去 emoji 后须与目标名全等（同名无 floor = 大项，不算子项）', () => {
    const g = { plan: '日记', name: '日记', floor: 0, unit: '个' };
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

describe('buildPlanMirrorSplit（大项/子项拆分，ADR-0297）', () => {
  it('真实数据：大项进跟踪、子项进代办，勾选原样（不合成「子全勾」）', () => {
    const r = buildPlanMirrorSplit(DAILY_FIXTURE, ANNUAL_FIXTURE);
    expect(r.parents.map((p) => `${p.checked ? 'x' : ' '} ${p.text}`)).toEqual([
      '  📈 复盘 复盘+次日计划 → [[2026-11-11 复盘]]',
      'x 📖 阅读',
      '  🗣️ 笔记复习',
      'x 📝 日记',
      '  运动',
    ]);
    expect(r.children.map((c) => `${c.checked ? 'x' : ' '} ${c.text}`)).toEqual([
      'x 🗣️ 文献复习 5篇（实 7篇）',
      'x 拉升 1次',
      '  八段锦 1次',
      '  平板撑 3组',
    ]);
    // 「笔记复习」自己没勾，不因子项勾了而显示勾（严格 1:1）
    expect(r.parents.find((p) => p.text === '🗣️ 笔记复习')?.checked).toBe(false);
  });

  it('年度计划缺失 → 无子项判定，全部算大项（退化不炸）', () => {
    const r = buildPlanMirrorSplit(DAILY_FIXTURE, '');
    expect(r.children).toHaveLength(0);
    expect(r.parents).toHaveLength(9);
  });

  it('目标名与计划名同字面且无 floor（日记）→ 大项不冤枉成子项', () => {
    const md = '## ✅ 今日打卡\n- [x] 📝 日记 #计划/日记 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorSplit(md, ANNUAL_FIXTURE);
    expect(r.parents).toHaveLength(1);
    expect(r.children).toHaveLength(0);
  });

  it('家族只有子项行（大项被删）→ 只进代办，跟踪不显示该家族', () => {
    const md = '## ✅ 今日打卡\n- [x] 拉升 1次 #计划/运动 🛫 2026-11-11 📅 2026-11-11';
    const annual = '---\nplans:\n  运动:\n    goals:\n      - name: 拉升\n        unit: 次\n        floor: 1\n---';
    const r = buildPlanMirrorSplit(md, annual);
    expect(r.parents).toHaveLength(0);
    expect(r.children.map((c) => c.text)).toEqual(['拉升 1次']);
  });

  it('无家族标签行算大项（顶格保留）', () => {
    const md = '## ✅ 今日打卡\n- [ ] 临时插的手写项\n- [x] 📖 阅读 #计划/阅读 🛫 2026-11-11 📅 2026-11-11';
    const r = buildPlanMirrorSplit(md, ANNUAL_FIXTURE);
    expect(r.parents.map((p) => p.text)).toEqual(['临时插的手写项', '📖 阅读']);
    expect(r.children).toHaveLength(0);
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

  it('parsePoolTasks：只收到期日=指定日期的任务，元数据剥离', () => {
    expect(parsePoolTasks(POOL, '2026-11-11')).toEqual([
      { text: '量价典型股票盘口分析（4.12 间断性的大抛单）', checked: true },
      { text: '量价典型股票盘口分析（4.13 上升节节放量）', checked: true },
      { text: '量价典型股票盘口分析（4.14 水平放量）', checked: false },
    ]);
    expect(parsePoolTasks(POOL, '2026-11-12')).toEqual([
      { text: '明天的任务', checked: false },
    ]);
  });

  it('任务池缺失/空 → 空数组', () => {
    expect(parsePoolTasks('', '2026-11-11')).toEqual([]);
    expect(parsePoolTasks('# 没有任务', '2026-11-11')).toEqual([]);
  });

  it('setPoolCheckState：按展示文本翻今日任务勾，元数据原样', () => {
    const r = setPoolCheckState(POOL, '2026-11-11', '量价典型股票盘口分析（4.14 水平放量）', true);
    expect(r.flipped).toBe(true);
    expect(r.content).toContain('- [x] 量价典型股票盘口分析（4.14 水平放量） #计划/阅读 🛫 2026-11-11 📅 2026-11-11');
  });

  it('setPoolCheckState：只碰今日到期任务——同文本但到期日不同的行不动', () => {
    const md = '- [ ] 重读 #计划/阅读 🛫 2026-11-10 📅 2026-11-10';
    const r = setPoolCheckState(md, '2026-11-11', '重读', true);
    expect(r.flipped).toBe(false);
    expect(r.content).toBe(md);
  });

  it('setPoolCheckState：文本不在今日任务里 → 原样', () => {
    expect(setPoolCheckState(POOL, '2026-11-11', '没有的行', true)).toEqual({ content: POOL, flipped: false });
  });

  it('planTaskPoolPath：按日期年份拼装', () => {
    expect(planTaskPoolPath('2026-11-11')).toBe('CONFIG/计划/计划2026/任务.md');
  });
});
