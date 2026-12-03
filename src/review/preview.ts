/**
 * 笔记内嵌预览弹层（自 bz fork 移植 2026-11-05，按数量复习结果卡/汇总页的「查看原文档」用）：
 * 读原文 → MarkdownRenderer 渲染进 BZG uiModal 弹窗；渲染失败降级纯文本。
 * 只读不写盘，不推进复习流程。
 *
 * 票 567（用户实测反馈修）：容器挂 Obsidian 阅读视图标准类 + frontmatter cssclasses 透传
 * （笔记自带的遮罩类如 mt-mask 在弹窗里生效）+ 先挂载后渲染 + 真实 Component + 超时防挂起。
 * 票 568（用户拍板批）：标记自动遮罩——内联彩色 span + ==高亮== 渲染后自动模糊遮住，
 * 点击单个揭开/遮回，弹窗顶部「全部显现/全部遮住」一键切换。
 */
import { Component, MarkdownRenderer, type App, type TFile } from 'obsidian';
import { uiModal } from '../core/ui';

/** 渲染超时兜底（encrypt 预览同款：真机 MarkdownRenderer 偶发不返回，超时降级纯文本） */
const RENDER_TIMEOUT_MS = 4000;

export async function showNotePreview(
  app: App,
  filePath: string,
  name: string,
  /** 票 566：关闭回调透传（冲刺会话用它复位挂起的键盘路由；遮罩/ESC/代码关都覆盖） */
  opts?: { onClose?: () => void }
): Promise<void> {
  const file = app.vault.getAbstractFileByPath(filePath);
  if (!file) {
    return;
  }
  let raw = '';
  try {
    raw = await app.vault.read(file as any);
  } catch {
    return;
  }
  const body = document.createElement('div');
  body.className = 'bz-review-preview';
  const rendered = document.createElement('div');
  // 票 567：挂 Obsidian 阅读视图标准类——主题/片段（Minimal 等）对 img、frontmatter 隐藏、
  // 遮罩等的规则多以 .markdown-preview-view 为作用域，缺类则图片尺寸与笔记自带遮罩全不命中
  rendered.className = 'bz-review-preview-md markdown-preview-view markdown-rendered';
  applyCssClasses(app, file as TFile, rendered);
  body.appendChild(rendered);
  // 票 567：先开弹窗（rendered 随之入 DOM 挂载态）再渲染——媒体嵌入兑现需要挂载；
  // 真实 Component 供渲染生命周期用；超时/异常 → 整容器换纯文本兜底（防半渲染残骸，
  // 挂起的 render 事后写进的是已脱挂的旧容器，不会污染兜底）
  uiModal({ content: body, maxWidth: 640, head: true, title: name, className: 'bz-review-preview-pop', onClose: opts?.onClose });
  const comp = new Component(); // 生命周期由 MarkdownRenderer 内部托管（encrypt 预览同款）
  let finished = false;
  let failed = false;
  const render = MarkdownRenderer.render(app, raw, rendered, filePath, comp).then(
    () => {
      finished = true;
    },
    () => {
      finished = true;
      failed = true;
    }
  );
  await Promise.race([render, new Promise((r) => setTimeout(r, RENDER_TIMEOUT_MS))]);
  if (!finished || failed) {
    comp.unload();
    rendered.replaceWith(plainFallback(raw));
    return;
  }
  mountMarkMask(body, rendered);
}

// ================= 票 568：标记自动遮罩（打开即遮，点击揭开） =================

/** 遮罩态/揭开态类名与标记选择器（域皮 styles.css 同名约定） */
const MARK_MASKED_CLS = 'bz-mark-masked';
const MARK_SHOWN_CLS = 'bz-mark-shown';
/** 「被标记的位置」口径（用户拍板）：内联彩色 span（epub 导出标记，卡片盒 248 篇的形态）
 *  + ==高亮==(mark)。双链与普通文字不遮——链接留作导航。 */
const MARK_SELECTOR = 'span[style*="color"], mark';

/** 渲染成功后扫描标记并遮住；有标记时在弹窗顶部挂「全部显现/全部遮住」工具行。
 *  单个遮罩元素点击 toggle；工具钮一键全显/全遮。无标记不挂工具行。 */
function mountMarkMask(body: HTMLElement, rendered: HTMLElement): void {
  const marks = rendered.querySelectorAll<HTMLElement>(MARK_SELECTOR);
  if (!marks.length) return;
  const shownCls = MARK_SHOWN_CLS;
  let allShown = false;
  for (const el of Array.from(marks)) {
    el.classList.add(MARK_MASKED_CLS);
    el.addEventListener('click', () => {
      el.classList.toggle(shownCls);
    });
  }
  const tools = document.createElement('div');
  tools.className = 'bz-review-preview-tools';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'bz-mark-toggle';
  toggle.textContent = '全部显现';
  toggle.addEventListener('click', () => {
    allShown = !allShown;
    for (const el of Array.from(marks)) el.classList.toggle(shownCls, allShown);
    toggle.textContent = allShown ? '全部遮住' : '全部显现';
  });
  tools.appendChild(toggle);
  body.prepend(tools);
}

/** 纯文本兜底（长文可滚，滚动条走 core 通杀） */
function plainFallback(raw: string): HTMLElement {
  const pre = document.createElement('div');
  pre.className = 'bz-review-preview-plain';
  pre.textContent = raw;
  return pre;
}

/** 票 567：frontmatter cssclasses（旧名 cssclass；字符串或数组）透传到渲染容器。
 *  cssclasses 是 Obsidian 视图层职责，MarkdownRenderer 不处理——笔记自带的遮罩类
 *  （如 mt-mask，QuickAdd 模板写入）在弹窗里要生效须手动搬。缓存缺失静默跳过。 */
function applyCssClasses(app: App, file: TFile, el: HTMLElement): void {
  try {
    const fm = (app as any).metadataCache?.getFileCache?.(file)?.frontmatter;
    if (!fm) return;
    const v = fm.cssclasses ?? fm.cssclass;
    const list = typeof v === 'string' ? v.split(/\s+/) : Array.isArray(v) ? v.map(String) : [];
    for (const c of list) {
      if (c) el.classList.add(c);
    }
  } catch {
    /* 缓存缺失静默 */
  }
}
