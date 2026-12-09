/**
 * 标签管理弹窗（2026-12-09，票③）：写作内页贴纸区「管理标签」入口打开。
 * 穿写链路弹窗同一张纸的皮（bz-diary-add-popup，与写日记弹窗同皮），行布局样式在
 * src/diary/styles.css 的 bz-diary-tags-manage 段。
 * 数据流照 collect 分类编辑器先例：读 getTagsConfig()（深拷贝，不含加密）→ 纯函数改 →
 * commitTagsConfig 落盘 + 同步重载运行时（PRIMARY_TAGS_CONFIG / emoji 映射）→ 重渲染本弹窗
 * + 回调 onChanged（宿主刷新写作内页贴纸）。删除静默允许（旧条目照显示，emoji 兜底 📖）。
 * 依赖单向：本模块只依赖 config / core，不反向依赖 ui.ts 的 DiaryAppController。
 */
import { uiModal } from '../../core/ui/modal';
import { uiBtn } from '../../core/ui/button';
import type { TagConfig } from '../types';
import { getTagsConfig, commitTagsConfig } from '../config';

/** 管理弹窗当前壳（uiModal 产物）；重复打开先收旧壳 */
let managerUi: { close: () => void } | null = null;

/** 打开标签管理弹窗。opts.onChanged：每次落盘后回调（宿主刷新标签选取处渲染）。 */
export function openTagManager(opts: { onChanged?: () => void } = {}): void {
  if (managerUi) managerUi.close(); // 重开先收旧壳（uiModal 开即建关即拆）
  const content = document.createElement('div');
  content.className = 'bz-diary-tags-manage';

  const list = document.createElement('div');
  list.className = 'bz-diary-tags-manage-list';
  content.appendChild(list);

  const addRow = document.createElement('div');
  addRow.className = 'bz-diary-tags-manage-add';
  content.appendChild(addRow);

  /** 整弹窗重渲染（行布局由当前配置表驱动） */
  const render = (): void => {
    list.innerHTML = '';
    const cfg = getTagsConfig();
    for (const [name, tagCfg] of Object.entries(cfg)) {
      list.appendChild(buildRow(name, tagCfg, render, opts.onChanged));
    }
  };

  // 添加行：名称 + emoji + 小节（可选），回车/按钮落盘
  const nameIn = document.createElement('input');
  nameIn.className = 'bz-input bz-diary-tags-manage-add-name';
  nameIn.type = 'text';
  nameIn.placeholder = '标签名';
  const emojiIn = document.createElement('input');
  emojiIn.className = 'bz-input bz-diary-tags-manage-add-emoji';
  emojiIn.type = 'text';
  emojiIn.placeholder = 'emoji';
  emojiIn.maxLength = 8;
  const sectionIn = document.createElement('input');
  sectionIn.className = 'bz-input bz-diary-tags-manage-add-section';
  sectionIn.type = 'text';
  sectionIn.placeholder = '小节（可空）';
  const addBtn = uiBtn({
    label: '添加标签',
    icon: 'plus',
    onClick: () => {
      const name = nameIn.value.trim();
      if (!name) return;
      const next = getTagsConfig();
      if (next[name]) return; // 重名不覆盖（名称即键）
      next[name] = {
        emoji: emojiIn.value.trim() || '🏷️',
        ...(sectionIn.value.trim() ? { section: sectionIn.value.trim() } : {}),
      };
      void commitTagsConfig(next).then(() => {
        nameIn.value = '';
        emojiIn.value = '';
        sectionIn.value = '';
        render();
        opts.onChanged?.();
      });
    },
  });
  addRow.append(nameIn, emojiIn, sectionIn, addBtn);

  const { close } = uiModal({
    content,
    maxWidth: 460,
    head: true,
    title: '管理标签',
    className: 'bz-diary-add-popup', // 同一张纸的皮（写链路弹窗）
  });
  managerUi = { close };
  render();
}

/** 单行：emoji（可改）+ 名称（键，只读）+ 小节（可改/可清空）+ 置顶勾选 + 删除。
 *  变更统一走 apply（取表 → 改 → commitTagsConfig 落盘重载运行时 → 重渲染 + onChanged）。 */
function buildRow(
  name: string,
  cfg: TagConfig,
  render: () => void,
  onChanged?: () => void
): HTMLElement {
  const row = document.createElement('div');
  row.className = 'bz-diary-tags-manage-row';
  row.dataset.tag = name;

  /** 取当前表 → mutate 改 → 落盘 → 重渲染 + 回调宿主（四个变更 handler 共用） */
  const apply = (mutate: (next: Record<string, TagConfig>) => void): void => {
    const next = getTagsConfig();
    mutate(next);
    void commitTagsConfig(next).then(() => {
      render();
      onChanged?.();
    });
  };

  const emojiIn = document.createElement('input');
  emojiIn.className = 'bz-input bz-diary-tags-manage-emoji';
  emojiIn.type = 'text';
  emojiIn.value = cfg.emoji;
  emojiIn.maxLength = 8;
  emojiIn.title = '修改 emoji';
  emojiIn.addEventListener('change', () => {
    const v = emojiIn.value.trim();
    if (!v) return; // 空值不落盘：标签不可无 emoji（规范化也会剔除）
    apply((next) => {
      const cur = next[name];
      if (cur) next[name] = { ...cur, emoji: v };
    });
  });

  const nameSpan = document.createElement('span');
  nameSpan.className = 'bz-diary-tags-manage-name';
  nameSpan.textContent = name;

  const sectionIn = document.createElement('input');
  sectionIn.className = 'bz-input bz-diary-tags-manage-section';
  sectionIn.type = 'text';
  sectionIn.value = cfg.section ?? '';
  sectionIn.placeholder = '小节（可空）';
  sectionIn.addEventListener('change', () => {
    const v = sectionIn.value.trim();
    apply((next) => {
      const cur = next[name];
      if (!cur) return;
      const { section: _drop, ...rest } = cur; // 清空 = 摘掉小节（落笔回缺省随笔）
      next[name] = v ? { ...rest, section: v } : rest;
    });
  });

  const pinLbl = document.createElement('label');
  pinLbl.className = 'bz-diary-tags-manage-pin';
  const pinIn = document.createElement('input');
  pinIn.type = 'checkbox';
  pinIn.checked = cfg.pinned === true;
  pinLbl.append(pinIn, document.createTextNode('置顶'));
  pinIn.addEventListener('change', () => {
    apply((next) => {
      const cur = next[name];
      if (!cur) return;
      const { pinned: _drop, ...rest } = cur; // 取消置顶须显式摘掉旧标记（{...cur} 会带回来）
      next[name] = pinIn.checked ? { ...rest, pinned: true } : rest;
    });
  });

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'bz-diary-tags-manage-del';
  del.title = '删除标签（旧日记照常显示）';
  del.textContent = '✕';
  del.addEventListener('click', () => {
    apply((next) => {
      delete next[name];
    });
  });

  row.append(emojiIn, nameSpan, sectionIn, pinLbl, del);
  return row;
}
