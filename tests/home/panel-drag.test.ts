/**
 * 首页面板本体拖拽契约（ADR-0293，2026-11-08 用户拍板）：拖柄起拖、邻居让位、松手落盘
 * **跨端同步**、柄上点击不执行域命令、拖后补发 click 被吞、键盘 ↑/↓ 排序、行本体只认柄、
 * 柄上长按不弹抽屉（longPressFilter 让位）。
 *
 * 与 entry-drag.test.ts（设置编辑器）互为镜像：编辑器测「行本体起拖 + 长按仲裁」，
 * 这里测「柄即拖」——起拖点只在柄上，两端都不需要长按仲裁；行本体仍是点击执行面。
 * 这里只测「DOM 层是否按契约动手 + 落点写盘」——像素观感留给评审壳。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { openHome, unloadHome } from '../../src/home';
import { resetHomeState } from '../../src/home/state';
import { closeItemMenu } from '../../src/core/item-actions';
import { DOMAINS } from '../../src/home/domains';

// 长按抽屉路径只在移动端生效（core/item-actions），文件级开移动：不影响拖拽逻辑
// （panel-drag 不分支平台；容器挂载按面板宽度判，jsdom 宽 0 两端都挂，与 ui-river 同口径）
vi.mock('../../src/core/mobile', () => ({ isMobileEnv: () => true }));

function pe(type: string, y: number): PointerEvent {
  const e = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperty(e, 'clientY', { value: y });
  Object.defineProperty(e, 'clientX', { value: 10 });
  Object.defineProperty(e, 'button', { value: 0 });
  return e;
}

/** jsdom 没有布局：行高/步长全 0，故手工喂 offsetHeight/offsetTop 让 step 算得出来 */
function stubLayout(rows: HTMLElement[], rowH = 40): void {
  rows.forEach((el, i) => {
    Object.defineProperty(el, 'offsetHeight', { value: rowH, configurable: true });
    Object.defineProperty(el, 'offsetTop', { value: i * (rowH + 6), configurable: true });
  });
}

function recApp(vault: MockVault): any {
  const app = mockAppWithVault(vault) as any;
  app.__executed = [] as string[];
  app.commands = {
    listCommands: () => [],
    executeCommandById: (id: string) => {
      app.__executed.push(id);
    },
  };
  return app;
}

async function openAndWait(app: any): Promise<HTMLElement> {
  openHome(app);
  // 渲染完成判据 = 入口行全量就位（骨架秒开 → 数据异步回填；固定 sleep 在高负载并行下
  // 会读到半成品骨架，ui-river 同款 waitFor 口径）
  return vi.waitFor(() => {
    const el = document.querySelector('.bz-home-overlay') as HTMLElement;
    expect(el.querySelectorAll('.bz-home-erow').length).toBe(DOMAINS.length);
    return el;
  });
}

describe('首页本体拖拽排序（ADR-0293）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({ ...DEFAULT_SETTINGS, storagePath: 'CONFIG/STORAGE' }));
    resetHomeState();
  });

  afterEach(() => {
    unloadHome();
    document.body.innerHTML = '';
  });

  it('入口行/瓦片渲染拖柄：role=button + tabindex + data-home-grip（两容器都有）', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    expect(overlay.querySelectorAll('.bz-home-erow [data-home-grip]').length).toBe(DOMAINS.length);
    expect(overlay.querySelectorAll('.bz-home-m-tile [data-home-grip]').length).toBe(DOMAINS.length);
    const grip = overlay.querySelector('[data-home-grip]')!;
    expect(grip.getAttribute('role')).toBe('button');
    expect(grip.getAttribute('tabindex')).toBe('0');
    expect(grip.getAttribute('aria-label')).toContain('顺序');
  });

  it('桌面列拖第一行下移两格：邻居让位、落盘重排，desk 与 mob 同步写同一序列', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    const entries = overlay.querySelector('[data-home-entries]') as HTMLElement;
    const rows = Array.from(entries.querySelectorAll<HTMLElement>('.bz-home-erow'));
    stubLayout(rows);
    const step = rows[1].offsetTop - rows[0].offsetTop;
    const firstId = rows[0].dataset.homeGo!;

    rows[0].querySelector<HTMLElement>('[data-home-grip]')!.dispatchEvent(pe('pointerdown', 100));
    window.dispatchEvent(pe('pointermove', 100 + step * 2 + 4));
    expect(rows[0].classList.contains('bz-home-row-drag')).toBe(true);
    expect(rows[0].style.transform).toBe(`translateY(${step * 2}px)`);
    // 让位：被跨过的 1、2 行各上移一格；第 3 行及以后不动
    expect(rows[1].classList.contains('bz-home-row-shift')).toBe(true);
    expect(rows[1].style.transform).toBe(`translateY(${-step}px)`);
    expect(rows[2].classList.contains('bz-home-row-shift')).toBe(true);
    expect(rows[3].classList.contains('bz-home-row-shift')).toBe(false);
    expect(rows[3].style.transform).toBe('');

    window.dispatchEvent(pe('pointerup', 100 + step * 2 + 4));
    await new Promise((r) => setTimeout(r, 20));
    // 落盘后重排：原第 1 行成了第 1 个
    const after = Array.from(entries.querySelectorAll<HTMLElement>('.bz-home-erow'));
    expect(after[0].dataset.homeGo).toBe(rows[1].dataset.homeGo);
    expect(after.every((el) => el.style.transform === '')).toBe(true);
    // 跨端同步（ADR-0293 核心）：home.json 的 desk 与 mob 都写入同一完整序列
    const saved = JSON.parse(vault.files.get('CONFIG/STORAGE/home.json')!);
    expect(saved.desk[2]).toBe(firstId);
    expect(saved.mob).toEqual(saved.desk);
  });

  it('移动瓦片列拖拽：mob 为作用端，desk 同步成同一序列', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    const tiles = Array.from(overlay.querySelectorAll<HTMLElement>('[data-home-tiles] .bz-home-m-tile'));
    stubLayout(tiles);
    const step = tiles[1].offsetTop - tiles[0].offsetTop;
    const firstId = tiles[0].dataset.homeGo!;
    tiles[0].querySelector<HTMLElement>('[data-home-grip]')!.dispatchEvent(pe('pointerdown', 100));
    window.dispatchEvent(pe('pointermove', 100 + step + 4));
    window.dispatchEvent(pe('pointerup', 100 + step + 4));
    await new Promise((r) => setTimeout(r, 20));
    const saved = JSON.parse(vault.files.get('CONFIG/STORAGE/home.json')!);
    expect(saved.mob[1]).toBe(firstId);
    expect(saved.desk).toEqual(saved.mob);
  });

  it('行本体按住拖动不起拖（只认拖柄，行本体留给点击执行）', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    const rows = Array.from((overlay.querySelector('[data-home-entries]') as HTMLElement).querySelectorAll<HTMLElement>('.bz-home-erow'));
    stubLayout(rows);
    rows[0].dispatchEvent(pe('pointerdown', 100));
    window.dispatchEvent(pe('pointermove', 200));
    expect(rows[0].classList.contains('bz-home-row-drag')).toBe(false);
    expect(rows[1].classList.contains('bz-home-row-shift')).toBe(false);
    window.dispatchEvent(pe('pointerup', 200));
  });

  it('拖柄上的 click 不执行域命令；拖拽落点后的补发 click 被吞（不误开域面板）', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    const rows = Array.from((overlay.querySelector('[data-home-entries]') as HTMLElement).querySelectorAll<HTMLElement>('.bz-home-erow'));
    stubLayout(rows);
    const step = rows[1].offsetTop - rows[0].offsetTop;
    const firstId = rows[0].dataset.homeGo!;

    // 纯点击拖柄（无拖拽）：不执行命令
    rows[0].querySelector<HTMLElement>('[data-home-grip]')!.click();
    expect(app.__executed).toEqual([]);

    // 拖一格落点 → 落点那次补发 click（命中重建后的新行）被吞
    rows[0].querySelector<HTMLElement>('[data-home-grip]')!.dispatchEvent(pe('pointerdown', 100));
    window.dispatchEvent(pe('pointermove', 100 + step + 4));
    window.dispatchEvent(pe('pointerup', 100 + step + 4));
    await new Promise((r) => setTimeout(r, 20));
    const fresh = document.querySelector(`[data-home-go="${firstId}"]`) as HTMLElement;
    expect(fresh).toBeTruthy();
    fresh.click();
    expect(app.__executed).toEqual([]);
    // 一次性吞：紧随其后的真实点击正常直达
    fresh.click();
    expect(app.__executed).toEqual(['bz-diary-open']);
  });

  it('键盘排序：拖柄 ↑/↓ 挪一格落盘（两端同步）+ 焦点跟柄；端头不吞键', async () => {
    const app = recApp(vault);
    const overlay = await openAndWait(app);
    const entries = overlay.querySelector('[data-home-entries]') as HTMLElement;
    const rows = Array.from(entries.querySelectorAll<HTMLElement>('.bz-home-erow'));
    const firstId = rows[0].dataset.homeGo!;
    const grip = rows[0].querySelector<HTMLElement>('[data-home-grip]')!;
    grip.focus();
    grip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    // 落盘重排：原第 0 行挪到第 1 位，且 desk/mob 两端都写
    const after = Array.from(entries.querySelectorAll<HTMLElement>('.bz-home-erow'));
    expect(after[1].dataset.homeGo).toBe(firstId);
    const saved = JSON.parse(vault.files.get('CONFIG/STORAGE/home.json')!);
    expect(saved.desk[1]).toBe(firstId);
    expect(saved.mob[1]).toBe(firstId);
    // 焦点跟柄：重建后落回该柄的新元素，连续 ↑/↓ 不丢位
    const refocused = document.activeElement as HTMLElement;
    expect(refocused.closest('[data-home-grip]')?.getAttribute('data-home-grip')).toBe(firstId);
    // 端头不吞键：第一行 ArrowUp 不动也不落盘
    const before = vault.files.get('CONFIG/STORAGE/home.json')!;
    after[0].querySelector<HTMLElement>('[data-home-grip]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(vault.files.get('CONFIG/STORAGE/home.json')).toBe(before);
    expect(entries.querySelector<HTMLElement>('.bz-home-erow')!.dataset.homeGo).toBe(after[0].dataset.homeGo);
  });

  it('拖柄长按让位（ADR-0293）：按柄不弹抽屉，按行本体照常弹', async () => {
    const app = recApp(vault);
    await openAndWait(app);
    const row = document.querySelector('[data-home-go="diary"]') as HTMLElement; // diary 菜单非空 → 挂了 item-actions
    // 按行本体 ≥500ms → 抽屉出
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 550));
    expect(document.querySelector('.bz-item-sheet')).toBeTruthy();
    closeItemMenu();
    expect(document.querySelector('.bz-item-sheet')).toBeNull();
    // 按拖柄 ≥500ms → 不出抽屉（longPressFilter 让位，柄留给拖拽手势）
    row.querySelector<HTMLElement>('[data-home-grip]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 550));
    expect(document.querySelector('.bz-item-sheet')).toBeNull();
  });
});
