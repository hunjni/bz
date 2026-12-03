/**
 * 笔记内嵌预览弹层（preview.ts）票 567 回归：
 * 阅读视图标准类 / frontmatter cssclasses 透传（笔记自带遮罩如 mt-mask 在弹窗生效）/
 * 渲染拒绝 → 纯文本兜底（无半渲染残骸）/ 文件缺失静默。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MockVault } from '../mock-vault';
import { makeApp } from '../helpers/app';
import { mockMarkdownRenderer } from '../mock-obsidian-entry';
import { closeAllModals } from '../../src/core/ui/modal';
import { showNotePreview } from '../../src/review/preview';

const NOTE = '笔记.md';

function makeVault(content: string): MockVault {
  const vault = new MockVault();
  vault.files.set(NOTE, content);
  return vault;
}

describe('showNotePreview 预览容器（票 567）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  afterEach(() => {
    closeAllModals();
  });

  it('容器挂阅读视图标准类（markdown-preview-view markdown-rendered），正文照常渲染', async () => {
    const app = makeApp(makeVault('# 标题\n正文'));
    await showNotePreview(app as any, NOTE, '笔记');
    const el = document.querySelector('.bz-review-preview-md')!;
    expect(el.classList.contains('markdown-preview-view')).toBe(true);
    expect(el.classList.contains('markdown-rendered')).toBe(true);
    expect(el.textContent).toContain('正文');
  });

  it('cssclasses 透传：frontmatter 字符串形态 → 容器带同名类（mt-mask 遮罩在弹窗生效的前提）', async () => {
    const app = makeApp(makeVault('---\ncssclasses: mt-mask demo\n---\n正文'));
    await showNotePreview(app as any, NOTE, '笔记');
    const el = document.querySelector('.bz-review-preview-md')!;
    expect(el.classList.contains('mt-mask')).toBe(true);
    expect(el.classList.contains('demo')).toBe(true);
  });

  it('cssclass（旧名单数）同样透传；无 frontmatter 不挂多余类', async () => {
    const app = makeApp(makeVault('---\ncssclass: legacy\n---\n正文'));
    await showNotePreview(app as any, NOTE, '笔记');
    expect(document.querySelector('.bz-review-preview-md')!.classList.contains('legacy')).toBe(true);
    closeAllModals(); // 段间清理：防 querySelector 拿到上一段弹窗容器

    const app2 = makeApp(makeVault('无 frontmatter 正文'));
    await showNotePreview(app2 as any, NOTE, '笔记');
    const el2 = document.querySelector('.bz-review-preview-md')!;
    expect(el2.classList.length).toBe(3); // bz-review-preview-md + 两个标准类，别无其他
  });

  it('渲染拒绝 → 整容器换纯文本兜底（md 容器移除，无半渲染残骸）', async () => {
    const spy = vi.spyOn(mockMarkdownRenderer, 'render').mockRejectedValueOnce(new Error('boom'));
    const app = makeApp(makeVault('正文'));
    await showNotePreview(app as any, NOTE, '笔记');
    expect(spy).toHaveBeenCalled();
    expect(document.querySelector('.bz-review-preview-plain')).not.toBeNull();
    expect(document.querySelector('.bz-review-preview-md')).toBeNull();
  });

  it('文件缺失：静默不弹窗（既有口径不回归）', async () => {
    const app = makeApp(makeVault('正文'));
    await showNotePreview(app as any, 'gone.md', '笔记');
    expect(document.querySelector('.bz-review-preview-pop')).toBeNull();
  });
});
