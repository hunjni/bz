// @vitest-environment node
/**
 * 人性收集三面归档（ADR-0303）：
 *  - 纯层：categoryHeadings（分类 → 标题组）、appendCollectUnder（落所选面段末 +
 *    标题缺失自愈补建）、initialFileContent 多标题初始内容、旧管线兼容冻结不回归；
 *  - 落盘链路守卫（源码文本，先例 category-menu.test.ts）：store 透传 heading +
 *    初始内容按分类取标题组、ui 三面必选校验 + uiChoice 胶囊、index 桶导出。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  COLLECT_HEADING, DEFAULT_COLLECT_CATEGORIES, HUMANITY_CATEGORY, HUMANITY_FACES,
  HUMANITY_FACE_HEADINGS, categoryHeadings, appendCollect, appendCollectUnder,
  initialFileContent, parseEntries,
} from '../../src/collect';

const repo = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

/** 固定时钟：2026-11-21 12:34:05 */
const NOW = new Date(2026, 10, 21, 12, 34, 5).getTime();
const STAMP = '26/11/21-12:34:05';

describe('内置清单与三面骨架（纯层）', () => {
  it('DEFAULT_COLLECT_CATEGORIES 含人性收集（第 17 个内置分类，尾插不扰动既有序）', () => {
    const names = DEFAULT_COLLECT_CATEGORIES.map((c) => c.name);
    expect(names).toHaveLength(17);
    expect(names[names.length - 1]).toBe(HUMANITY_CATEGORY);
    expect(DEFAULT_COLLECT_CATEGORIES[DEFAULT_COLLECT_CATEGORIES.length - 1].file).toBe('人性收集.md');
  });

  it('三面骨架：名与标题一一对应（## 前缀），固定不进设置', () => {
    expect(HUMANITY_FACES).toEqual(['阳光面', '中性面', '阴暗面']);
    expect(HUMANITY_FACE_HEADINGS).toEqual(['## 阳光面', '## 中性面', '## 阴暗面']);
  });

  it('categoryHeadings：人性收集 = 三面标题，其余分类 = 单一归属标题', () => {
    expect(categoryHeadings('人性收集')).toEqual(HUMANITY_FACE_HEADINGS);
    expect(categoryHeadings('日常感悟收集')).toEqual([COLLECT_HEADING]);
    expect(categoryHeadings('随便什么')).toEqual([COLLECT_HEADING]);
  });
});

describe('三面落盘（纯层 appendCollectUnder）', () => {
  const base = initialFileContent(NOW, HUMANITY_FACE_HEADINGS);

  it('条目落所选面标题段末（多行拆条共用同一时间戳）', () => {
    const out = appendCollectUnder(base, '同事顺手帮了别人\n另一行', '## 阳光面', NOW);
    const rows = out.split('\n');
    const sun = rows.indexOf('## 阳光面');
    const mid = rows.indexOf('## 中性面');
    const dark = rows.indexOf('## 阴暗面');
    expect(sun).toBeGreaterThanOrEqual(0);
    expect(rows.slice(sun + 1, mid)).toEqual([`- ${STAMP} 同事顺手帮了别人`, `- ${STAMP} 另一行`]);
    expect(rows.slice(mid + 1, dark)).toEqual([]);
    expect(rows.slice(dark + 1)).toEqual(['']); // 尾空行 = 文件末尾换行，条目贴住阴暗面标题
  });

  it('各面互不串档：落阴暗面不动阳光面既有条目', () => {
    const withSun = appendCollectUnder(base, '已有阳光一条', '## 阳光面', NOW);
    const out = appendCollectUnder(withSun, '记一条阴暗', '## 阴暗面', NOW);
    const rows = out.split('\n');
    const dark = rows.indexOf('## 阴暗面');
    expect(rows.slice(dark + 1)).toEqual([`- ${STAMP} 记一条阴暗`, '']); // 尾空行保留（文件仍以换行收尾）
    expect(rows).toContain(`- ${STAMP} 已有阳光一条`);
  });

  it('标题被删 → 自愈补建再落条，既有内容不丢', () => {
    const broken = '---\ncreated: 2026-01-01\n---\n## 阳光面\n- 26/01/01-00:00:00 旧的\n'; // 中性面被删
    const out = appendCollectUnder(broken, '补回中性面', '## 中性面', NOW);
    const rows = out.split('\n');
    expect(rows).toContain('## 中性面');
    expect(rows.indexOf('## 中性面')).toBeGreaterThan(rows.indexOf('- 26/01/01-00:00:00 旧的'));
    expect(rows[rows.indexOf('## 中性面') + 1]).toBe(`- ${STAMP} 补回中性面`);
    expect(rows).toContain('- 26/01/01-00:00:00 旧的');
  });

  it('空原文 + 自愈 → 补建标题直接落条', () => {
    expect(appendCollectUnder('', '一条', '## 阳光面', NOW)).toBe(`## 阳光面\n- ${STAMP} 一条\n`);
  });

  it('parseEntries 照常认三面下的条目行（行格式未变，home 快照卡计数不受影响）', () => {
    const out = appendCollectUnder(base, '能被解析', '## 中性面', NOW);
    const entries = parseEntries(out, '人性收集');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ category: '人性收集', stamp: STAMP, text: '能被解析' });
  });
});

describe('旧管线兼容冻结不回归（单标题语义原样）', () => {
  it('appendCollect：标题缺失仍不建标题、追加文件末尾（与 QuickAdd 共写口径）', () => {
    const out = appendCollect('随便一段文字', '新条目', NOW);
    expect(out).toBe(`随便一段文字\n- ${STAMP} 新条目`);
    expect(out).not.toContain(COLLECT_HEADING);
  });

  it('appendCollect：有标题时段末插入（贴住既有条目之后）', () => {
    const base = `---\ncreated: x\n---\n${COLLECT_HEADING}\n- 26/01/01-00:00:00 旧\n尾部注释行\n`;
    const out = appendCollect(base, '新条目', NOW);
    const rows = out.split('\n');
    expect(rows.indexOf(`- ${STAMP} 新条目`)).toBeGreaterThan(rows.indexOf('- 26/01/01-00:00:00 旧'));
  });

  it('initialFileContent 缺省仍是单标题（现有多分类建文件口径不变）', () => {
    const single = initialFileContent(NOW);
    expect(single).toContain(COLLECT_HEADING);
    expect(single).not.toContain('## 阳光面');
    expect(initialFileContent(NOW, HUMANITY_FACE_HEADINGS)).toBe(
      '---\naliases: ""\ntags: \ncreated: 2026-11-21\n---\n## 阳光面\n## 中性面\n## 阴暗面\n'
    );
  });
});

describe('落盘链路守卫（源码文本，ADR-0303）', () => {
  it('store：captureToCategory 透传 heading（自愈管线），初始内容按分类取标题组', () => {
    const store = repo('src/collect/store.ts');
    expect(store).toContain('appendCollectUnder(base, content, heading, now)');
    expect(store).toContain('initialFileContent(now, categoryHeadings(category.name))');
    expect(store).toContain("heading = ''"); // 缺省走域默认单标题
  });

  it('ui：三面必选校验（没选面不写盘）+ uiChoice 胶囊 + 面随分类显隐', () => {
    const ui = repo('src/collect/ui.ts');
    expect(ui).toContain('uiChoice<string>');
    expect(ui).toContain('HUMANITY_FACES.map((f) => ({ value: f, label: f }))');
    expect(ui).toContain("notice('先选一面：阳光面 / 中性面 / 阴暗面', 'warning')");
    expect(ui).toContain("captureToCategory(app, cat, text, Date.now(), face ? `## ${face}` : '')");
    expect(ui).toContain('current === HUMANITY_CATEGORY');
  });

  it('index 桶导出人性收集符号（测试与消费方入口）', () => {
    const idx = repo('src/collect/index.ts');
    for (const s of ['HUMANITY_CATEGORY', 'HUMANITY_FACES', 'HUMANITY_FACE_HEADINGS', 'categoryHeadings', 'appendCollectUnder']) {
      expect(idx).toContain(s);
    }
  });
});
