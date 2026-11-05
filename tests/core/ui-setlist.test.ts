// @vitest-environment jsdom
/**
 * 通用组件 uiSetlist（.bz-setlist）契约回归：
 * - 缺省 = chips 流式胶囊（2026-09-12 拍板）+ 四变体修饰类（rows/grid/chips/dense）；
 * - 条目结构：data-key / 头像可选 / 主副文案 / 移除钮（触控档）/ 副文案 title 悬停提示；
 * - 空态：emptyText 出 .bz-setlist-empty；无文案时空容器（:empty 不占位）；
 * - 移除回调收 key；
 * - **两渲染器同构锁**：同一 ListRow 经 core 设置渲染器与设置面板渲染器产出的
 *   .bz-setlist 结构必须逐字一致（此前两端各持一份实现，结构漂移即面板布局事故）。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetObsidianMocks } from '../mock-obsidian-entry';
import { setSettingsProvider, setSettingsSaver } from '../../src/core/settings-provider';
import { renderSettingsInto } from '../../src/core/settings-schema';
import { uiSetlist } from '../../src/core/ui';
import { renderPanelSchema } from '../../src/settings-panel/renderer';
import type { SettingsSchema } from '../../src/core/settings-schema';

describe('uiSetlist 组件契约', () => {
  beforeEach(() => {
    resetObsidianMocks();
    document.body.innerHTML = '';
  });

  const items = [
    { key: 'u1', label: 'UP 甲', sub: 'UID 1', imageUrl: 'a.png' },
    { key: 'u2', label: 'UP 乙' },
  ];

  it('缺省 chips 胶囊；rows/grid/dense 变体修饰类', () => {
    expect(uiSetlist({ items }).className).toBe('bz-setlist bz-setlist--chips');
    for (const v of ['rows', 'grid', 'chips', 'dense'] as const) {
      expect(uiSetlist({ items, variant: v }).classList.contains(`bz-setlist--${v}`)).toBe(true);
    }
    expect(uiSetlist({ items, className: 'x' }).classList.contains('x')).toBe(true);
  });

  it('条目结构：data-key/头像可选/主副文案/移除钮触控档/副文案 title 悬停', () => {
    const box = uiSetlist({ items, removeLabel: '删掉' });
    const els = [...box.querySelectorAll<HTMLElement>('.bz-setlist-item')];
    expect(els.map((e) => e.dataset.key)).toEqual(['u1', 'u2']);
    expect(els[0].querySelector('.bz-setlist-avatar')).toBeTruthy();
    expect(els[1].querySelector('.bz-setlist-avatar')).toBeNull(); // 无头像不占位
    // 防盗链锁：B 站图床头像带 Referer 一律 403（移动端 WebView origin = capacitor://localhost /
    // http://localhost），取图必须 no-referrer，否则头像 403 后被 onerror 移除、列表一片空白
    expect((els[0].querySelector('.bz-setlist-avatar') as HTMLImageElement).getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(els[0].querySelector('.bz-setlist-name')!.textContent).toBe('UP 甲');
    expect(els[0].querySelector('.bz-setlist-sub')!.textContent).toBe('UID 1');
    expect(els[0].title).toBe('UID 1'); // chips 不展示 sub → title 保信息可达
    expect(els[1].title).toBe('');
    const remove = els[0].querySelector('.bz-setlist-remove') as HTMLElement;
    expect(remove.textContent).toBe('删掉');
    expect(remove.classList.contains('bz-touch-target--xl')).toBe(true);
  });

  it('移除回调收 key；空态/空容器', () => {
    const hit: string[] = [];
    const box = uiSetlist({ items, onRemove: (k) => hit.push(k) });
    (box.querySelectorAll('.bz-setlist-remove')[1] as HTMLElement).click();
    expect(hit).toEqual(['u2']);
    expect(uiSetlist({ items: [], emptyText: '暂无名单' }).querySelector('.bz-setlist-empty')!.textContent).toBe('暂无名单');
    expect(uiSetlist({ items: [] }).childElementCount).toBe(0);
  });
});

describe('两渲染器同构锁（core / 面板同调 uiSetlist）', () => {
  const state: any = {};
  beforeEach(() => {
    resetObsidianMocks();
    document.body.innerHTML = '';
    state.notes = ['a.md', 'b.md'];
    setSettingsProvider(() => state);
    setSettingsSaver(async () => {});
  });

  it('同一 ListRow 的 .bz-setlist 结构逐字一致（含空态）', () => {
    const schema: SettingsSchema = {
      groups: [{
        name: '组', rows: [{
          type: 'list', name: '名单',
          items: () => state.notes.map((n: string) => ({ key: n, label: n, sub: 'sub', imageUrl: 'x.png' })),
          emptyText: '空名单',
          onChange: (keys) => { state.notes = keys; },
        }],
      }],
    };
    const coreEl = document.createElement('div');
    renderSettingsInto(coreEl, schema);
    const panelEl = document.createElement('div');
    renderPanelSchema(panelEl, schema);
    expect(coreEl.querySelector('.bz-setlist')!.outerHTML).toBe(panelEl.querySelector('.bz-setlist')!.outerHTML);

    state.notes = [];
    const coreEmpty = document.createElement('div');
    renderSettingsInto(coreEmpty, schema);
    const panelEmpty = document.createElement('div');
    renderPanelSchema(panelEmpty, schema);
    expect(coreEmpty.querySelector('.bz-setlist')!.outerHTML).toBe(panelEmpty.querySelector('.bz-setlist')!.outerHTML);
    expect(coreEmpty.querySelector('.bz-setlist-empty')!.textContent).toBe('空名单');
  });

  it('batch 行同构：两渲染器结构逐字一致；批量动作经 onChange 收剩余键集', async () => {
    const schema: SettingsSchema = {
      groups: [{
        name: '组', rows: [{
          type: 'list', name: '名单',
          items: () => state.notes.map((n: string) => ({ key: n, label: n })),
          batch: { selectAllLabel: '全选', actionLabel: (n: number) => `解除 ${n} 条`, actionTone: 'danger' },
          onChange: (keys) => { state.notes = keys; },
        }],
      }],
    };
    const coreEl = document.createElement('div');
    renderSettingsInto(coreEl, schema);
    const panelEl = document.createElement('div');
    renderPanelSchema(panelEl, schema);
    expect(coreEl.querySelector('.bz-setlist--batch')).toBeTruthy();
    expect(coreEl.querySelector('.bz-setlist')!.outerHTML).toBe(panelEl.querySelector('.bz-setlist')!.outerHTML);
    // 功能（面板侧）：勾首条 → 动作 → onChange 收到剩余键集
    const boxes = [...panelEl.querySelectorAll<HTMLInputElement>('.bz-setlist-batch-check')];
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new Event('change'));
    (panelEl.querySelector('.bz-setlist-batch-ok') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 0));
    expect(state.notes).toEqual(['b.md']);
  });
});

describe('列表行动态更新（增删后即时重建，无需重开弹窗）', () => {
  const state: any = {};
  beforeEach(() => {
    resetObsidianMocks();
    document.body.innerHTML = '';
    state.list = ['a'];
    setSettingsProvider(() => state);
    setSettingsSaver(async () => {});
  });

  const schema = (): SettingsSchema => ({
    groups: [{
      name: '组',
      rows: [
        {
          type: 'text', name: '添加行', binding: { get: () => '', set: () => {}, save: () => {} },
          actions: [{ text: '添加', onClick: (v) => { state.list = [...state.list, String(v)]; } }],
        },
        {
          type: 'list', name: '名单',
          items: () => state.list.map((k: string) => ({ key: k, label: k })),
          emptyText: '空名单',
          onChange: (keys) => { state.list = keys; },
        },
      ],
    }],
  });

  it('面板渲染器：点「添加」后新条目即时出现；点移除即时消失', async () => {
    const panelEl = document.createElement('div');
    renderPanelSchema(panelEl, schema());
    expect(panelEl.querySelectorAll('.bz-setlist-item')).toHaveLength(1);
    (panelEl.querySelector('input') as HTMLInputElement).value = 'b';
    (panelEl.querySelector('.bz-sp-btn') as HTMLElement).click();
    await vi.waitFor(() => expect(panelEl.querySelectorAll('.bz-setlist-item')).toHaveLength(2));
    (panelEl.querySelector('.bz-setlist-remove') as HTMLElement).click();
    await vi.waitFor(() => expect(panelEl.querySelectorAll('.bz-setlist-item')).toHaveLength(1));
  });

  it('core 渲染器：行内按钮添加后新条目即时出现', async () => {
    const coreEl = document.createElement('div');
    renderSettingsInto(coreEl, schema());
    expect(coreEl.querySelectorAll('.bz-setlist-item')).toHaveLength(1);
    const setting = ([...coreEl.querySelectorAll('.setting-item')] as any[])
      .find((s) => s.dataset.name === '添加行').__setting;
    setting.controls.find((c: any) => c.inputEl).trigger('c');
    setting.controls.find((c: any) => c.text === '添加').trigger();
    await vi.waitFor(() => expect(coreEl.querySelectorAll('.bz-setlist-item')).toHaveLength(2));
  });
});

describe('uiSetlist 批量模式（.bz-setlist--batch，2026-11-05）', () => {
  beforeEach(() => {
    resetObsidianMocks();
    document.body.innerHTML = '';
  });

  const items = [
    { key: 'p1', label: '卡片盒/a.md' },
    { key: 'p2', label: '卡片盒/b.md' },
    { key: 'p3', label: '卡片盒/c.md' },
  ];

  it('复选条目 + 全选半选 + 动作钮实时计数（0 禁用）；动作回调收选中键集', () => {
    const got: string[][] = [];
    const box = uiSetlist({
      items,
      batch: {
        selectAllLabel: '全选',
        actionLabel: (n) => `解除 ${n} 条`,
        actionTone: 'danger',
        onBatchRemove: (k) => got.push(k),
      },
    });
    expect(box.className).toContain('bz-setlist--batch');
    const boxes = [...box.querySelectorAll<HTMLInputElement>('.bz-setlist-batch-check')];
    const all = box.querySelector<HTMLInputElement>('.bz-setlist-batch-all')!;
    const btn = box.querySelector<HTMLButtonElement>('.bz-setlist-batch-ok')!;
    expect(boxes).toHaveLength(3);
    expect(box.querySelector('.bz-setlist-remove')).toBeNull(); // 批量态无逐条移除钮
    expect(btn.disabled).toBe(true);
    expect((btn.querySelector('span') || btn).textContent).toBe('解除 0 条');
    boxes[0].checked = true;
    boxes[0].dispatchEvent(new Event('change'));
    expect(btn.disabled).toBe(false);
    expect((btn.querySelector('span') || btn).textContent).toBe('解除 1 条');
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true);
    all.checked = true;
    all.dispatchEvent(new Event('change'));
    expect(boxes.every((b) => b.checked)).toBe(true);
    expect((btn.querySelector('span') || btn).textContent).toBe('解除 3 条');
    btn.click();
    expect(got).toEqual([['p1', 'p2', 'p3']]);
  });

  it('批量态空列表仍走 emptyText 空态', () => {
    const box = uiSetlist({ items: [], emptyText: '暂无排除笔记', batch: { onBatchRemove: () => {} } });
    expect(box.querySelector('.bz-setlist-empty')!.textContent).toBe('暂无排除笔记');
    expect(box.querySelector('.bz-setlist-batch-all')).toBeNull();
  });
});
