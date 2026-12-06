/**
 * 新闻记录（newslog 域）设置（ADR-0309 / issue 579）。
 *
 * 入口与日常收集同款：面板头行 ⚙ → 域内设置弹窗（不进设置面板导航）。
 * 三组：新闻源清单（自绘编辑器）/ 每类候选条数 / 启动补抓提示。
 */

import { openSettingsModal } from '../core/settings-modal';
import { saveSettings, tryGetSettings } from '../core/settings-provider';
import type { GroupDecl, SettingsSchema } from '../core/settings-schema';
import { notice } from '../core/notice';
import {
  DEFAULT_NEWS_SOURCES,
  NEWS_CATEGORIES,
  PER_CATEGORY_MAX,
  PER_CATEGORY_MIN,
  DEFAULT_PER_CATEGORY,
  clampPerCategory,
  isNewsCategory,
  normalizeSources,
  type NewsSource,
} from './data';

function currentSources(): NewsSource[] {
  return normalizeSources((tryGetSettings() as Record<string, unknown>).newslogSources);
}

async function persistSources(list: NewsSource[]): Promise<void> {
  const s = tryGetSettings() as Record<string, unknown>;
  s.newslogSources = list;
  await saveSettings();
}

/** 源清单编辑器（本地草稿 + 显式保存；留空/非法行由 normalizeSources 丢弃） */
function buildSourceEditor(body: HTMLElement): void {
  let draft: NewsSource[] = currentSources();
  const root = document.createElement('div');
  root.className = 'bz-newslog-src-editor';
  body.appendChild(root);

  const rowsBox = document.createElement('div');
  rowsBox.className = 'bz-newslog-src-rows';
  root.appendChild(rowsBox);

  const actions = document.createElement('div');
  actions.className = 'bz-newslog-src-actions';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'bz-newslog-src-add';
  addBtn.textContent = '添加新闻源';
  const restoreBtn = document.createElement('button');
  restoreBtn.type = 'button';
  restoreBtn.className = 'bz-newslog-src-restore';
  restoreBtn.textContent = '恢复内置源';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'button';
  saveBtn.className = 'bz-newslog-src-save';
  saveBtn.textContent = '保存源清单';
  actions.append(addBtn, restoreBtn, saveBtn);
  root.appendChild(actions);

  const hint = document.createElement('div');
  hint.className = 'bz-newslog-src-hint';
  hint.textContent = '改完点「保存源清单」生效；清空后回落内置源。';
  root.appendChild(hint);

  function renderRows(): void {
    rowsBox.replaceChildren();
    draft.forEach((src, i) => {
      const row = document.createElement('div');
      row.className = 'bz-newslog-src-row';

      const name = document.createElement('input');
      name.type = 'text';
      name.className = 'bz-newslog-src-name';
      name.placeholder = '源名';
      name.value = src.name;
      name.addEventListener('input', () => { draft[i].name = name.value; });

      const url = document.createElement('input');
      url.type = 'text';
      url.className = 'bz-newslog-src-url';
      url.placeholder = 'RSS / Atom 地址';
      url.value = src.url;
      url.addEventListener('input', () => { draft[i].url = url.value; });

      const cat = document.createElement('select');
      cat.className = 'bz-newslog-src-cat';
      for (const c of NEWS_CATEGORIES) {
        const opt = document.createElement('option');
        opt.value = c;
        opt.textContent = c;
        if (c === src.category) opt.selected = true;
        cat.appendChild(opt);
      }
      cat.addEventListener('change', () => {
        if (isNewsCategory(cat.value)) draft[i].category = cat.value;
      });

      const onLabel = document.createElement('label');
      onLabel.className = 'bz-newslog-src-on';
      const on = document.createElement('input');
      on.type = 'checkbox';
      on.checked = src.enabled !== false;
      on.addEventListener('change', () => { draft[i].enabled = on.checked; });
      onLabel.append(on, document.createTextNode('启用'));

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'bz-newslog-src-del';
      del.textContent = '×';
      del.setAttribute('aria-label', `删除源：${src.name}`);
      del.addEventListener('click', () => {
        draft.splice(i, 1);
        renderRows();
      });

      row.append(name, url, cat, onLabel, del);
      rowsBox.appendChild(row);
    });
  }

  addBtn.addEventListener('click', () => {
    draft.push({ name: '', url: '', category: '社会', enabled: true });
    renderRows();
    rowsBox.lastElementChild?.querySelector<HTMLInputElement>('.bz-newslog-src-name')?.focus();
  });
  restoreBtn.addEventListener('click', () => {
    draft = DEFAULT_NEWS_SOURCES.map((s) => ({ ...s }));
    renderRows();
  });
  saveBtn.addEventListener('click', async () => {
    const valid = draft.filter((s) => s.name.trim() && s.url.trim() && isNewsCategory(s.category));
    // 空清单 = 回落内置（normalizeSources 口径）；有效行原样保存
    await persistSources(valid.length ? valid : []);
    draft = currentSources();
    renderRows();
    notice(valid.length ? `新闻源已保存（${valid.length} 个）` : '已清空自定义源，回落内置源', 'success');
  });

  renderRows();
}

export function newslogSettingsSchema(): SettingsSchema {
  const groups: GroupDecl[] = [
    {
      icon: 'rss',
      name: '新闻源',
      rows: [
        {
          type: 'custom',
          name: '新闻源清单',
          desc: '按分类归属；综合源按主要倾向归一类。',
          render: (body) => buildSourceEditor(body),
        },
      ],
    },
    {
      icon: 'download',
      name: '抓取',
      rows: [
        {
          type: 'number',
          name: '每类候选条数',
          desc: `每个分类最多保留几条候选（${PER_CATEGORY_MIN}–${PER_CATEGORY_MAX}）`,
          binding: { key: 'newslogPerCategory' },
          min: PER_CATEGORY_MIN,
          max: PER_CATEGORY_MAX,
        },
        {
          type: 'toggle',
          name: '启动补抓提示',
          desc: '启动后发现今天还没记新闻时，静默抓一轮并提示「去勾选」',
          binding: { key: 'newslogAutoPrompt' },
        },
      ],
    },
  ];
  return { groups };
}

/** 打开新闻记录设置弹窗（面板 ⚙ 消费） */
export function openNewslogSettings(): void {
  openSettingsModal({
    title: '新闻记录设置',
    maxWidth: 640,
    schema: newslogSettingsSchema(),
  });
}

/** 当前设置值归一（测试与面板消费） */
export function newslogSettingsSnapshot(): { sources: NewsSource[]; perCategory: number; autoPrompt: boolean } {
  const s = tryGetSettings() as Record<string, unknown>;
  return {
    sources: normalizeSources(s.newslogSources),
    perCategory: clampPerCategory(s.newslogPerCategory ?? DEFAULT_PER_CATEGORY),
    autoPrompt: s.newslogAutoPrompt !== false,
  };
}
