/**
 * 笔记内嵌预览弹层（自 bz fork 移植 2026-11-05，按数量复习结果卡/汇总页的「查看原文档」用）：
 * 读原文 → MarkdownRenderer 渲染进 BZG uiModal 弹窗；渲染失败降级纯文本。
 * 只读不写盘，不推进复习流程。
 */
import { MarkdownRenderer, type App } from 'obsidian';
import { uiModal } from '../core/ui';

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
  rendered.className = 'bz-review-preview-md';
  body.appendChild(rendered);
  try {
    await MarkdownRenderer.render(app, raw, rendered, filePath, undefined as any);
  } catch {
    // 降级：纯文本照登（长文可滚，滚动条走 core 通杀）
    const pre = document.createElement('div');
    pre.className = 'bz-review-preview-plain';
    pre.textContent = raw;
    body.appendChild(pre);
  }
  uiModal({ content: body, maxWidth: 640, head: true, title: name, className: 'bz-review-preview-pop', onClose: opts?.onClose });
}
