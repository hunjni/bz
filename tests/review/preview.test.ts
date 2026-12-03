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

// ================= 票 568：标记自动遮罩（打开即遮，点击揭开） =================

const MARKED_NOTE =
  '前文<span style="color:#2563eb">彩色标记一</span>中段<mark>高亮标记二</mark>后文无标记';

/** 让 mock 渲染器把 md 按 HTML 产出元素（真机 md→元素 转换归 Obsidian；单测只验遮罩后处理） */
function renderAsHtml(): void {
  vi.spyOn(mockMarkdownRenderer, 'render').mockImplementation(async (_app: any, md: string, el: HTMLElement) => {
    el.innerHTML = md;
  });
}

describe('showNotePreview 标记遮罩（票 568）', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });
  afterEach(() => {
    closeAllModals();
  });

  it('渲染后彩色 span 与 mark 自动挂模糊遮罩类；双链/正文不遮；工具行在位', async () => {
    renderAsHtml();
    const app = makeApp(makeVault(MARKED_NOTE));
    await showNotePreview(app as any, NOTE, '笔记');
    const masked = document.querySelectorAll('.bz-review-preview-md .bz-mark-masked');
    expect(masked.length).toBe(2);
    expect(masked[0].textContent).toBe('彩色标记一');
    expect(masked[1].textContent).toBe('高亮标记二');
    expect(masked[0].classList.contains('bz-mark-shown')).toBe(false); // 默认遮住态
    expect(document.querySelector('.bz-review-preview-md')!.textContent).toContain('后文无标记'); // 正文不遮
    const toggle = document.querySelector('.bz-mark-toggle')!;
    expect(toggle).not.toBeNull();
    expect(toggle.textContent).toBe('全部显现');
  });

  it('点单个遮罩 → 揭开；再点 → 遮回（toggle）', async () => {
    renderAsHtml();
    const app = makeApp(makeVault(MARKED_NOTE));
    await showNotePreview(app as any, NOTE, '笔记');
    const first = document.querySelector<HTMLElement>('.bz-review-preview-md .bz-mark-masked')!;
    first.click();
    expect(first.classList.contains('bz-mark-shown')).toBe(true);
    expect(document.querySelectorAll('.bz-mark-shown').length).toBe(1); // 只揭这一个
    first.click();
    expect(first.classList.contains('bz-mark-shown')).toBe(false);
  });

  it('「全部显现」一键全揭且钮文字翻转；再点全遮回去', async () => {
    renderAsHtml();
    const app = makeApp(makeVault(MARKED_NOTE));
    await showNotePreview(app as any, NOTE, '笔记');
    const toggle = document.querySelector<HTMLElement>('.bz-mark-toggle')!;
    toggle.click();
    expect(document.querySelectorAll('.bz-mark-masked.bz-mark-shown').length).toBe(2);
    expect(toggle.textContent).toBe('全部遮住');
    toggle.click();
    expect(document.querySelectorAll('.bz-mark-masked.bz-mark-shown').length).toBe(0);
    expect(toggle.textContent).toBe('全部显现');
  });

  it('无标记笔记：无遮罩元素也无工具行', async () => {
    renderAsHtml();
    const app = makeApp(makeVault('普通正文 [[某链接]] 无任何标记'));
    await showNotePreview(app as any, NOTE, '笔记');
    expect(document.querySelector('.bz-mark-masked')).toBeNull();
    expect(document.querySelector('.bz-mark-toggle')).toBeNull();
    expect(document.querySelector('.bz-review-preview-tools')).toBeNull();
  });

  it('纯文本兜底路径：无遮罩逻辑无工具行（不报错）', async () => {
    vi.spyOn(mockMarkdownRenderer, 'render').mockRejectedValueOnce(new Error('boom'));
    const app = makeApp(makeVault('<span style="color:#111">标记</span>'));
    await showNotePreview(app as any, NOTE, '笔记');
    expect(document.querySelector('.bz-review-preview-plain')).not.toBeNull();
    expect(document.querySelector('.bz-mark-toggle')).toBeNull();
    expect(document.querySelector('.bz-mark-masked')).toBeNull();
  });
});
