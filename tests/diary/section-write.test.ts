// @vitest-environment node
/**
 * 日记「按小节落盘」引擎测试（自 bz fork v2.0.0 移植，2026-11-04）：
 * 覆盖 section-write 纯函数（单行/多行插入的精确落点、缺失行为、块格式）、daily 模板链
 * （建档规整 / 规划判重与补写 / 任务筛选）与 recap 的日文件块替换。
 */
import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_HEADING,
  buildActivityLine,
  buildEntryBlock,
  buildEntryTitle,
  editSectionLines,
  insertBlockIntoSection,
  insertIntoSection,
  insertActivityIntoSection,
  sanitizeCaptureText,
  sectionCreatesIfMissing,
  sectionTitle,
  writeDiaryEntry,
  writeNoticeText,
  writeBlockToDiarySection,
  ESSAY_HEADING,
  REVIEW_HEADING,
} from '../../src/diary/section-write';
import { MockVault } from '../mock-vault';
import {
  appendPlanToDiary,
  buildDiaryFileContent,
  buildPlanContent,
  extractPlanBlock,
  FALLBACK_DIARY_TEMPLATE,
  hasPlan,
  selectDueTasks,
  DAILY_TASKS,
} from '../../src/diary/daily';
import { getSortedTagsForAddDialog, getTagEmoji, isTagOwnedSection, sectionForTags } from '../../src/diary/config';
import { replaceRecapBlock, RECAP_MARKER } from '../../src/recap/summarize';

describe('insertIntoSection（单行捕获）', () => {
  it('命中 → 插到节内最后一个非空行之后，尾部空行与后继小节不动', () => {
    const src = ['---', '---', '', '# 日常行为记录', '- 09:00-晨跑', '', '# 随笔', ''].join('\n');
    const { content, placed } = insertIntoSection(src, ACTIVITY_HEADING, '- 10:30-看书');
    expect(placed).toBe('section');
    const lines = content.split('\n');
    expect(lines[4]).toBe('- 09:00-晨跑');
    expect(lines[5]).toBe('- 10:30-看书');
    expect(lines[6]).toBe('');
    expect(lines[7]).toBe('# 随笔');
  });

  it('旧层级（## 日常行为记录）同样命中', () => {
    const src = ['## 日常行为记录', '- 08:00-起床'].join('\n');
    const { placed } = insertIntoSection(src, ACTIVITY_HEADING, '- 09:00-早饭');
    expect(placed).toBe('section');
  });

  it('未命中 → 追加文末不建节', () => {
    const src = '# 别的小节\n\n内容';
    const { content, placed } = insertIntoSection(src, ACTIVITY_HEADING, '- 09:00-x');
    expect(placed).toBe('append-end');
    expect(content).toBe('# 别的小节\n\n内容\n- 09:00-x\n');
  });

  it('空文件 → 「标记 + 行」起头', () => {
    const { content, placed } = insertIntoSection('', ACTIVITY_HEADING, '- 09:00-x');
    expect(placed).toBe('section');
    expect(content).toBe('# 日常行为记录\n- 09:00-x\n');
  });
});

describe('insertBlockIntoSection（多行块）', () => {
  const block = '**✍️ 20:30**\n\n今天写了点东西';

  it('命中 → 块前补空行，插到节内最后非空行后', () => {
    const src = '# 随笔\n旧的一行';
    const { content, placed } = insertBlockIntoSection(src, ESSAY_HEADING, block);
    expect(placed).toBe('section');
    expect(content).toBe('# 随笔\n旧的一行\n\n**✍️ 20:30**\n\n今天写了点东西');
  });

  it('未命中且不许建节 → 整块追加文末', () => {
    const src = '# 日程规划\n\n## 代办事项';
    const { placed, content } = insertBlockIntoSection(src, ESSAY_HEADING, block);
    expect(placed).toBe('append-end');
    expect(content.endsWith('今天写了点东西\n')).toBe(true);
  });

  it('未命中但许建节 → 文末新建小节（触动点路径）', () => {
    const src = '# 随笔\n\n旧文';
    const { content, placed } = insertBlockIntoSection(src, REVIEW_HEADING, '## 🪞 21:40\n\n### 触动点', {
      createIfNotFound: true,
    });
    expect(placed).toBe('created');
    expect(content).toContain('\n\n# 当日触动点\n\n## 🪞 21:40');
  });

  it('空文件 → 「小节标题 + 空行 + 块」起头，不铺骨架', () => {
    const { content, placed } = insertBlockIntoSection('', ESSAY_HEADING, block);
    expect(placed).toBe('section');
    expect(content).toBe('# 随笔\n\n**✍️ 20:30**\n\n今天写了点东西\n');
  });

  it('节尾紧贴后继标题时块后补一个空行，不叠双空行', () => {
    const src = '# 随笔\n旧文\n# 日常行为记录';
    const { content } = insertBlockIntoSection(src, ESSAY_HEADING, block);
    expect(content).toBe('# 随笔\n旧文\n\n**✍️ 20:30**\n\n今天写了点东西\n\n# 日常行为记录');
  });
});

describe('editSectionLines（小节行变换）', () => {
  it('只变换节内行，节外与标记行原样保留；小节缺失原样返回', () => {
    const src = '# 随笔\n第一行\n第二行\n# 其他\n别的';
    const { content, changed } = editSectionLines(src, ESSAY_HEADING, (ls) => ls.map((l) => l + '!'));
    expect(changed).toBe(true);
    expect(content).toBe('# 随笔\n第一行!\n第二行!\n# 其他\n别的');
    const miss = editSectionLines(src, '# 不存在', () => ['x']);
    expect(miss.changed).toBe(false);
    expect(miss.content).toBe(src);
  });
});

describe('块构建（bz 冻结格式）', () => {
  it('随笔 = 加粗行（多类型 emoji 连写）；触动点 = h2 时间分隔标题', () => {
    expect(buildEntryTitle(ESSAY_HEADING, ['随笔', '梦'], '20:30')).toBe('**✍️🌙 20:30**');
    expect(buildEntryTitle(REVIEW_HEADING, ['触动点'], '21:40')).toBe('## 🪞 21:40');
  });

  it('正文为空 → 只留标题行（bz 语义：正文可留空）', () => {
    expect(buildEntryBlock(ESSAY_HEADING, ['日记'], '09:00', '')).toBe('**📖 09:00**');
    expect(buildEntryBlock(ESSAY_HEADING, ['日记'], '09:00', '   ')).toBe('**📖 09:00**');
  });

  it('只有触动点小节允许现场建节', () => {
    expect(sectionCreatesIfMissing(REVIEW_HEADING)).toBe(true);
    expect(sectionCreatesIfMissing(ESSAY_HEADING)).toBe(false);
  });

  it('行为记录行 = `- N. 活动-HH:mm`（ADR-0301 与备忘录共用序号）；换行折叠为空格', () => {
    expect(buildActivityLine(3, '看书 30 分钟', '10:30')).toBe('- 3. 看书 30 分钟-10:30');
    expect(sanitizeCaptureText('a\n  b')).toBe('a b');
  });

  it('行为记录插行：序号接小节最大号（备忘录行也算），插在最后一条非空行后', () => {
    const src = [
      '# 日常行为记录',
      '- [ ] 1. 备忘录一-08:00',
      '- [x] 2. 备忘录二-09:00',
      '- 2. 旧活动行-09:30',
      '',
      '# 日程规划',
    ].join('\n');
    const r = insertActivityIntoSection(src, ACTIVITY_HEADING, '散步', '10:30');
    expect(r.placed).toBe('section');
    expect(r.content).toBe(
      [
        '# 日常行为记录',
        '- [ ] 1. 备忘录一-08:00',
        '- [x] 2. 备忘录二-09:00',
        '- 2. 旧活动行-09:30',
        '- 3. 散步-10:30',
        '',
        '# 日程规划',
      ].join('\n')
    );
  });

  it('通知文案三分支', () => {
    expect(writeNoticeText({ path: 'p', created: false, placed: 'section' }, '2026-11-04', ESSAY_HEADING)).toBe('已保存日记');
    expect(writeNoticeText({ path: 'p', created: true, placed: 'section' }, '2026-11-04', ESSAY_HEADING)).toContain('日记不存在，已新建');
    expect(writeNoticeText({ path: 'p', created: false, placed: 'append-end' }, '2026-11-04', ESSAY_HEADING)).toContain('已追加到文末');
    expect(writeNoticeText({ path: 'p', created: false, placed: 'created' }, '2026-11-04', REVIEW_HEADING)).toContain('新建「当日触动点」小节');
    expect(sectionTitle(REVIEW_HEADING)).toBe('当日触动点');
  });
});

describe('标签表（触动点贴纸已补）', () => {
  it('触动点 🪞 在表内且进写弹窗清单', () => {
    expect(getTagEmoji('触动点')).toBe('🪞');
    expect(getSortedTagsForAddDialog()).toContain('触动点');
  });
});

describe('标签自带小节（ADR-0302：股票 📈 自带 # 股票，插在 # 随笔 上面）', () => {
  const block = '**📈 20:30**\n\n尾盘加了一笔';

  it('股票 📈 在表内；sectionForTags 取第一个自带小节的标签；isTagOwnedSection 认 # 股票', () => {
    expect(getTagEmoji('股票')).toBe('📈');
    expect(getSortedTagsForAddDialog()).toContain('股票');
    expect(sectionForTags(['股票'])).toBe('# 股票');
    expect(sectionForTags(['随笔', '股票'])).toBe('# 股票');
    expect(sectionForTags(['日记', '随笔'])).toBeNull();
    expect(sectionForTags([])).toBeNull();
    expect(isTagOwnedSection('# 股票')).toBe(true);
    expect(isTagOwnedSection('# 随笔')).toBe(false);
    expect(isTagOwnedSection(REVIEW_HEADING)).toBe(false);
  });

  it('createAboveEssay：锚 # 随笔 上面建节，接缝各留恰一空行', () => {
    const src = '# 睡眠相关\n- 起床时间：\n\n# 随笔\n\n旧文\n\n# 日程规划';
    const { content, placed } = insertBlockIntoSection(src, '# 股票', block, {
      createIfNotFound: true,
      createAboveEssay: true,
    });
    expect(placed).toBe('created-above-essay');
    expect(content).toBe(
      '# 睡眠相关\n- 起床时间：\n\n# 股票\n\n**📈 20:30**\n\n尾盘加了一笔\n\n# 随笔\n\n旧文\n\n# 日程规划\n'
    );
  });

  it('上一行非空先补空行；旧层级 ## 随笔 同样命中', () => {
    const src = '# 睡眠相关\n- 起床时间：\n## 随笔';
    const { content, placed } = insertBlockIntoSection(src, '# 股票', block, {
      createIfNotFound: true,
      createAboveEssay: true,
    });
    expect(placed).toBe('created-above-essay');
    expect(content).toBe('# 睡眠相关\n- 起床时间：\n\n# 股票\n\n**📈 20:30**\n\n尾盘加了一笔\n\n## 随笔\n');
  });

  it('找不到 # 随笔 → 退文末建节（placed=created）', () => {
    const src = '# 日程规划\n\n## 代办事项';
    const { content, placed } = insertBlockIntoSection(src, '# 股票', block, {
      createIfNotFound: true,
      createAboveEssay: true,
    });
    expect(placed).toBe('created');
    expect(content).toContain('\n\n# 股票\n\n**📈 20:30**');
  });

  it('小节已存在 → 只往里追加，不重复建节不挪位置', () => {
    const src = '# 股票\n\n**📈 09:00**\n\n早盘\n\n# 随笔';
    const { content, placed } = insertBlockIntoSection(src, '# 股票', '**📈 20:30**\n\n尾盘', {
      createIfNotFound: true,
      createAboveEssay: true,
    });
    expect(placed).toBe('section');
    expect((content.match(/# 股票/g) || []).length).toBe(1);
    expect(content).toBe('# 股票\n\n**📈 09:00**\n\n早盘\n\n**📈 20:30**\n\n尾盘\n\n# 随笔');
  });

  it('sectionCreatesIfMissing：标签自带小节允许现场建节', () => {
    expect(sectionCreatesIfMissing('# 股票')).toBe(true);
    expect(sectionCreatesIfMissing(ESSAY_HEADING)).toBe(false);
  });

  it('通知文案：上方建节分支', () => {
    expect(
      writeNoticeText({ path: 'p', created: false, placed: 'created-above-essay' }, '2026-11-17', '# 股票')
    ).toContain('「随笔」上方新建「股票」小节');
  });

  it('writeDiaryEntry 全链路：选股票贴纸 → 缺日文件按种子铺骨架，# 股票 插在 # 随笔 上面', async () => {
    const vault = new MockVault();
    const res = await writeDiaryEntry({ vault } as never, '2026-11-17', '# 股票', ['股票'], '20:30', '尾盘加仓', {
      seedWhenMissing: '# 随笔\n',
    });
    expect(res.placed).toBe('created-above-essay');
    expect(res.section).toBe('# 股票');
    expect(vault.files.get('我的/日记/2026-11-17.md')).toBe('# 股票\n\n**📈 20:30**\n\n尾盘加仓\n\n# 随笔\n');
  });
});

describe('daily 模板链（日程规划 / 打开今日）', () => {
  const TEMPLATE = [
    '---',
    'card_type: 日记',
    'title: 模板占位',
    'date_creation: 2000-01-01 00:00:00',
    '---',
    '',
    '# 睡眠相关',
    '- 起床时间：',
    '# 随笔',
    '',
    '# 日程规划',
    '',
    '## 代办事项',
    '',
    '## 完成情况跟踪',
    '| 计划完成 | 实际完成 |',
    '| -------- | -------- |',
    '',
    '## 备注',
    '1. ',
  ].join('\n');

  it('buildDiaryFileContent：删 title 残留、date_creation 改写目标日期、接缝恰一空行', () => {
    const out = buildDiaryFileContent(TEMPLATE, '2026-11-05');
    expect(out).not.toContain('title:');
    expect(out).toContain('date_creation: 2026-11-05 00:00:00');
    expect(out).toContain('# 随笔');
    expect(out).toContain('## 代办事项');
  });

  it('模板缺 # 日程规划 → 兜底补一段（不阻断建档）', () => {
    const noPlan = TEMPLATE.replace('# 日程规划', '# 其他');
    const out = buildDiaryFileContent(noPlan, '2026-11-05');
    expect(out).toContain('# 日程规划');
    expect(out).toContain('## 完成情况跟踪');
  });

  it('date_creation 缺失 → 补一行', () => {
    const noDate = TEMPLATE.replace('date_creation: 2000-01-01 00:00:00\n', '');
    expect(buildDiaryFileContent(noDate, '2026-11-05')).toContain('date_creation: 2026-11-05 00:00:00');
  });

  it('extractPlanBlock：三段取自模板标题之后（模板为唯一真源）；模板缺标题退内置兜底', () => {
    const blk = extractPlanBlock(TEMPLATE);
    expect(blk.startsWith('## 代办事项')).toBe(true);
    expect(blk).toContain('## 备注');
    expect(extractPlanBlock('# 什么都没有')).toBe(buildPlanContent());
  });

  it('hasPlan：双标记同现才算（任意层级）；单标记不算', () => {
    expect(hasPlan(TEMPLATE)).toBe(true);
    expect(hasPlan(TEMPLATE.replace('## 完成情况跟踪', '## 跟踪'))).toBe(false);
    expect(hasPlan('### 代办事项\nx\n### 完成情况跟踪\ny')).toBe(true); // 旧层级同样命中
  });

  it('appendPlanToDiary：无标题先补标题再补三段；有标题只补三段；其余一字不动', () => {
    const withPlan = appendPlanToDiary('# 随笔\n\n旧文', TEMPLATE);
    expect(withPlan.startsWith('# 随笔\n\n旧文\n\n# 日程规划\n\n## 代办事项')).toBe(true);
    const already = appendPlanToDiary('# 日程规划\n\n已有', TEMPLATE);
    expect((already.match(/# 日程规划/g) || []).length).toBe(1);
  });

  it('内置兜底骨架含五小节 + 三段', () => {
    for (const h of ['# 睡眠相关', '# 随笔', '# 新闻联播内容记录', '# 日常行为记录', '# 日程规划']) {
      expect(FALLBACK_DIARY_TEMPLATE).toContain(h);
    }
  });

  it('selectDueTasks：今天已问过的跳过；未到时间限制的跳过', () => {
    const status = { '2026-11-04': { diary: true } };
    const due10 = selectDueTasks(status, '2026-11-04', 10); // 10 点：accounting(12)/diary(16)… 都被限制
    expect(due10.map((t) => t.id)).not.toContain('accounting');
    expect(due10.map((t) => t.id)).not.toContain('diary');
    const due20 = selectDueTasks(status, '2026-11-04', 20);
    const ids = due20.map((t) => t.id);
    expect(ids).not.toContain('diary'); // 已问过（true/false 均算）
    expect(ids).toContain('review'); // 无时间限制，全天可问
    expect(DAILY_TASKS).toHaveLength(7);
  });
});

describe('recap 日文件块替换（今日回顾落当天日记文件）', () => {
  const recapBlock = (time: string, body: string): string => `# 📖 ${time}\n\n${RECAP_MARKER}\n${body}`;

  it('无旧块 → 文末追加；旧普通条目不动', () => {
    const src = '# 随笔\n\n**✍️ 09:00**\n\n早上的记录';
    const { content } = replaceRecapBlock(src, recapBlock('22:30', '今天不错'));
    expect(content.startsWith('# 随笔\n\n**✍️ 09:00**\n\n早上的记录\n\n# 📖 22:30')).toBe(true);
    expect(content).toContain('【今日回顾】\n今天不错\n');
  });

  it('已有今日回顾块 → 整块删除后追加新块（替换不叠块）', () => {
    const src = `# 随笔\n\n旧文\n\n${recapBlock('20:00', '旧总结')}\n`;
    const { content } = replaceRecapBlock(src, recapBlock('22:30', '新总结'));
    expect(content).not.toContain('旧总结');
    expect(content).not.toContain('20:00');
    expect((content.match(/# 📖 /g) || []).length).toBe(1);
    expect(content).toContain('新总结');
  });

  it('空文件 → 直接以新块起头', () => {
    const { content } = replaceRecapBlock('', recapBlock('22:30', 'x'));
    expect(content).toBe(`# 📖 22:30\n\n${RECAP_MARKER}\nx\n`);
  });
});

describe('writeDiarySection 建档种子（缺日文件按模板铺骨架再插块，2026-11-05 修订）', () => {
  it('文件缺失 → seed 骨架落盘，块插进骨架自带的 # 随笔 小节内', async () => {
    const vault = new MockVault();
    const seed = [
      '---',
      'card_type: 日记',
      '---',
      '',
      '# 睡眠相关',
      '- 起床时间：',
      '# 随笔',
      '',
      '# 日程规划',
      '',
      '## 代办事项',
    ].join('\n');
    const res = await writeBlockToDiarySection(
      { vault } as never,
      '2026-11-05',
      ESSAY_HEADING,
      '**📖 09:34**\n\n测试',
      { seedWhenMissing: seed }
    );
    expect(res.created).toBe(true);
    expect(res.placed).toBe('section');
    const out = vault.files.get('我的/日记/2026-11-05.md')!;
    expect(out).toContain('# 睡眠相关'); // 模板骨架在
    expect(out).toContain('# 日程规划'); // 模板骨架在
    // 块落在 # 随笔 小节内、# 日程规划 之前
    const atBlock = out.indexOf('**📖 09:34**');
    expect(atBlock).toBeGreaterThan(out.indexOf('# 随笔'));
    expect(atBlock).toBeLessThan(out.indexOf('# 日程规划'));
  });

  it('种子供给器只在缺文件时求值（已有文件不触发）', async () => {
    const vault = new MockVault();
    vault.files.set('我的/日记/2026-11-05.md', '# 随笔\n已有内容');
    let seeded = 0;
    const res = await writeBlockToDiarySection(
      { vault } as never,
      '2026-11-05',
      ESSAY_HEADING,
      '**📖 10:00**\n\n第二条',
      {
        seedWhenMissing: () => {
          seeded++;
          return Promise.resolve('# 随笔\n');
        },
      }
    );
    expect(seeded).toBe(0);
    expect(res.created).toBe(false);
    expect(vault.files.get('我的/日记/2026-11-05.md')).toContain('已有内容');
  });
});
