// @vitest-environment node
/**
 * 日常收集主面板「查看文档」角标（2026-12-12 用户访谈拍板）：
 *  - 存储层：findCategoryDocument 按分类文件路径定位、只查不建（文件不存在返回 null）；
 *  - 注入链路守卫（源码文本，先例 category-menu.test.ts）：
 *    ui 网格项拆「主点击 + 右上角角标」（点卡仍是捕获）、原生 openLinkText 成功后再收面板、
 *    文档不存在只提示不建；styles 角标命中区与卡片右侧留位、不做滚动条薄化。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findCategoryDocument } from '../../src/collect';
import { setSettingsProvider } from '../../src/core/settings-provider';

const repo = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('findCategoryDocument（收集文档定位，只读不建）', () => {
  it('按分类文件路径定位：缺省挂收集目录，file 含「/」视为完整路径', () => {
    const files: Record<string, { path: string; extension: string }> = {
      '我的/日常收集/故事情节收集.md': { path: '我的/日常收集/故事情节收集.md', extension: 'md' },
      '别处/灵感.md': { path: '别处/灵感.md', extension: 'md' },
    };
    const app = {
      vault: {
        getAbstractFileByPath: (p: string) => files[p] ?? null,
        create: () => { throw new Error('查看不得建文件'); },
        createFolder: () => { throw new Error('查看不得建目录'); },
      },
    };
    setSettingsProvider(() => ({ collectFolderPath: '我的/日常收集' }) as any);
    try {
      expect(findCategoryDocument(app, { name: '故事情节收集', file: '故事情节收集.md' }))
        .toEqual({ path: '我的/日常收集/故事情节收集.md', file: files['我的/日常收集/故事情节收集.md'] });
      expect(findCategoryDocument(app, { name: '灵感', file: '别处/灵感.md' })?.path).toBe('别处/灵感.md');
    } finally {
      setSettingsProvider(null as any);
    }
  });

  it('文档不存在 → null，不建文件也不建目录', () => {
    let created = 0;
    const app = {
      vault: {
        getAbstractFileByPath: () => null,
        create: () => { created++; },
        createFolder: () => { created++; },
      },
    };
    setSettingsProvider(() => ({ collectFolderPath: '我的/日常收集' }) as any);
    try {
      expect(findCategoryDocument(app, { name: '日常吐槽收集', file: '日常吐槽收集.md' })).toBeNull();
      expect(created).toBe(0);
    } finally {
      setSettingsProvider(null as any);
    }
  });
});

describe('主面板查看文档链路（源码守卫）', () => {
  it('ui：网格项拆主点击 + 角标，点卡仍直达捕获、角标独立打开', () => {
    const ui = repo('src/collect/ui.ts');
    expect(ui).toContain("cell.className = 'bz-collect-cell'");
    expect(ui).toContain("card.className = 'bz-collect-card'");
    expect(ui).toContain("card.addEventListener('click', () => openCollectCapture(hostApp ?? undefined, c.name))");
    expect(ui).toContain("icon: 'file-text'");
    expect(ui).toContain("className: 'bz-collect-card-doc'");
    expect(ui).toContain('openCategoryDocument(c, hostApp ?? undefined)');
    expect(ui).toContain('cell.append(card, docBtn)'); // 角标是主按钮的兄弟节点（HTML 禁嵌套交互元素）
  });

  it('ui：文档不存在只提示不建；跳转成功后再收面板（影院 openNoteFile 同款口径）', () => {
    const ui = repo('src/collect/ui.ts');
    expect(ui).toContain('findCategoryDocument(ref, cat)');
    expect(ui).toContain("notice(`「${cat.name}」还没有收集文档`, 'warning')");
    expect(ui).toMatch(/openLinkText\(stripMdExt\(hit\.path\), '', false, \{ active: true \}\)[\s\S]{0,80}closeCollectPanel\(\)/);
  });

  it('store：findCategoryDocument 函数体只读不建（无 create/createFolder/ensureFolder/modify）', () => {
    const store = repo('src/collect/store.ts');
    const m = store.match(/export function findCategoryDocument[\s\S]*?\n\}/);
    expect(m, '缺 findCategoryDocument').not.toBeNull();
    expect(m![0]).toContain('fileAt(app, path)');
    expect(m![0]).not.toMatch(/create|createFolder|ensureFolder|modify/);
  });

  it('styles：角标绝对定位右上、命中区 ≥28px；卡片右侧留位；不做滚动条薄化', () => {
    const css = repo('src/collect/styles.css');
    expect(css).toMatch(/\.bz-collect-cell\s*\{[\s\S]*?position:\s*relative/);
    const doc = css.match(/button\.bz-collect-card-doc\s*\{[^}]*\}/);
    expect(doc, '缺角标规则').not.toBeNull();
    expect(doc![0]).toContain('position: absolute');
    expect(doc![0]).toMatch(/width:\s*28px/);
    expect(doc![0]).toMatch(/height:\s*28px/);
    const card = css.match(/\.bz-collect-card\s*\{[^}]*\}/);
    expect(card![0]).toContain('padding: 10px 34px 10px 12px');
    expect(css).not.toContain('scrollbar-width');
  });
});
