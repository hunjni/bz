import { makeApp } from '../helpers/app';
/**
 * 书库（bookshelf）UI 层测试：书脊墙渲染（issue 218 1:1 复刻）——
 * 行内标题/统计标签筛选/分类分区/倒叠区/搜索/排序三档/借书卡（改状态进度日期书评/删除/EPUB 只读/直达）
 * 读书报告内嵌化：命令路径进报告视图（墙面无入口）/返回/同面板筛选/自动刷新/渲染中止
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { MockVault, mockAppWithVault, parseFrontmatter } from '../mock-vault';
import { resetObsidianMocks, getNoticeMessages, clearNotices, Platform } from '../mock-obsidian-entry';
import { M, resetBookshelfState } from '../../src/bookshelf/state';
import { ensureBookshelf, unloadBookshelf, openBookshelf, openBookshelfReport } from '../../src/bookshelf';
import { createOverlay, closeOverlay, applyBookshelfSkin, bsSkinClass } from '../../src/bookshelf/ui';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { resetSkinPackState } from '../../src/core/skin-pack';
import { seedRemoteSkins } from '../skin-pack-helpers';


/** 轮询等待报告分片渲染完成（EFF-7 后小库静默：以内容区段数 ≥9 为完成标记，与 toast 档位解耦） */
async function waitReport(content: HTMLElement, timeout = 6000): Promise<void> {
  const start = Date.now();
  while (content.querySelectorAll('.bz-rr-card').length < 9) {
    if (Date.now() - start > timeout) throw new Error('waitReport: 报告渲染超时');
    await new Promise((r) => setTimeout(r, 15));
  }
}

/** 轮询等待断言（TG4：裸 sleep 对并行负载敏感；spines 数量稳定即过） */
async function waitFor(fn: () => boolean, timeout = 3000): Promise<void> {
  await vi.waitFor(() => expect(fn()).toBe(true), { timeout });
}

/** 本地时区日期串（YYYY-MM-DD） */
function dateStr(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 皮肤 CSS 单源读取：内置首套（雪松白）在域样式，四套远端皮肤在 src/bookshelf/skins/<id>.css（ADR-0199） */
const BS_BUILTIN_SKIN = 'nordic';
const BS_REMOTE_SKINS = ['noir', 'kraft', 'velvet', 'mono'];
function skinCss(id: string): string {
  const rel = id === BS_BUILTIN_SKIN ? 'src/bookshelf/styles.css' : `src/bookshelf/skins/${id}.css`;
  return readFileSync(resolve(process.cwd(), rel), 'utf8');
}

function seedVault(): { vault: MockVault; app: ReturnType<typeof mockAppWithVault> } {
  const vault = new MockVault();
  vault.files.set('书库/认知觉醒.md', `---
tags: [book]
author: 周岭
category: 成长
readingDate: 2026-08-01
readingProgress: 60
highlights: 12
thinks: 3
bookReview: 值得反复读
wordCount: 180000
pages: 288
---`);
  vault.files.set('书库/围城.md', `---
tags: [book]
author: 钱钟书
readingDate: 2026-07-01
completionDate: 2026-08-15
readingProgress: 100
wordCount: 130000
---`);
  vault.files.set('书库/银河英雄传说VOL.1：黎明篇.md', '---\ntags: [book]\nauthor: 田中芳树\ncategory: 科幻\n---');
  const app = makeApp(vault);
  ensureBookshelf(app);
  return { vault, app };
}

/** 打开主面板并等待首次异步重建完成 */
async function openPanel(vault: MockVault, app: ReturnType<typeof mockAppWithVault>) {
  createOverlay(app);
  await new Promise((r) => setTimeout(r, 20)); // rebuildItems 微任务
}

/** 面板遮罩根（深审接缝用例取 .bz-rr-content 用） */
function overlayEl(): HTMLElement {
  return document.querySelector('.bz-panel-overlay') as HTMLElement;
}

/** 墙上书脊（借书卡详情/计数断言统一入口） */
function spines(overlay: HTMLElement): HTMLElement[] {
  return Array.from(overlay.querySelectorAll('.bz-bs-spine'));
}

describe('bookshelf 书脊墙（issue 218）', () => {
  beforeEach(() => {
    resetObsidianMocks();
    resetBookshelfState();
    // 未配置目录时走引导卡（ADR-0274）；本文件验的是「已配好书库」的墙体行为
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' }) as never);
    clearNotices();
    document.body.innerHTML = '';
  });
  afterEach(() => {
    unloadBookshelf();
    document.body.innerHTML = '';
  });

  it('打开主面板：小号木匾「书库 · LIBRARY」居左与标签同行（issue 226 匾额复位）+ 标签行 + 工具行 + 墙体书脊', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    // 头行：匾额（标题+小字）+ 标签行同容器
    const header = overlay.querySelector('.bz-bs-header') as HTMLElement;
    expect(header).toBeTruthy();
    expect(header.querySelector('.bz-bs-plaque h1')?.textContent).toBe('书库');
    expect(header.querySelector('.bz-bs-plaque p')?.textContent).toBe('LIBRARY');
    expect(header.querySelector('#bz-bs-labels')).toBeTruthy();
    // 无筛选时无弱化（原型 .off 口径）
    expect(overlay.querySelectorAll('.bz-bs-taglabel.off').length).toBe(0);
    // 标签行：全馆 3 / 已读 1 / 在读 1 / 未读 1 / 弃读 0（ADR-0289 第 6 张）/ 好书珍藏 0 + 分类（成长/科幻）
    const labels = Array.from(overlay.querySelectorAll('.bz-bs-taglabel'));
    // 分类标签计数与筛选同口径（深审 func F6 翻转：旧板排除未读致「3 册」点开 5 本——
    // catFilter 过滤含未读，标签册数一并计入；科幻是未读书专属分类 → 出「1 册」标签）
    expect(labels.length).toBe(9);
    expect(labels[0].textContent).toContain('全馆藏书');
    expect(labels[0].textContent).toContain('3');
    expect(labels[1].textContent).toContain('已读 · 讫');
    expect(labels[2].textContent).toContain('在读 · 抽出');
    expect(labels[3].textContent).toContain('未读 · 倒叠');
    expect(labels[4].textContent).toContain('弃读 · 折角');
    expect(labels[4].textContent).toContain('0');
    expect(labels[5].textContent).toContain('好书 · 珍藏');
    expect(labels[5].textContent).toContain('0');
    expect(labels.some((l) => l.textContent?.includes('成长'))).toBe(true);
    expect(labels.some((l) => l.textContent?.includes('未分类'))).toBe(true);
    expect(labels.some((l) => l.textContent?.includes('科幻'))).toBe(true);
    const scifi = labels.find((l) => l.textContent?.includes('科幻')) as HTMLElement;
    expect(scifi.textContent).toContain('1 册');
    // 分类标签独立子容器（桌面 display:contents 隐身；移动端并入头行一行横滑；与原型 renderLabels 同构契约）
    const catsBox = header.querySelector('.bz-bs-cats');
    expect(catsBox?.querySelectorAll('[data-bs-cat]').length).toBe(3); // 成长/未分类/科幻（含未读口径）
    expect(catsBox?.querySelectorAll('[data-bs-side]').length).toBe(0);
    expect(header.querySelectorAll('#bz-bs-labels > .bz-bs-taglabel[data-bs-side]').length).toBe(6); // 全馆/已读/在读/未读/弃读/好书珍藏（ADR-0289 第 6 张）
    // 工具行：检索 + 四档排序 + 在墙计数
    expect(overlay.querySelector('#bz-bs-dsearch')).toBeTruthy();
    const segBtns = Array.from(overlay.querySelectorAll('#bz-bs-sortseg button')).map((b) => b.textContent);
    expect(segBtns).toEqual(['在读优先', '进度优先', '最近读完', '时长最长', '书名']);
    expect(overlay.querySelector('#bz-bs-hint')?.textContent).toContain('3 册在墙');
    // 墙体：3 条书脊；已读盖「讫」印、在读垂书签带；旧网格/统计/左栏不存在
    expect(spines(overlay).length).toBe(3);
    expect(overlay.querySelector('.bz-bs-spine.read .stamp')).toBeTruthy();
    expect(overlay.querySelector('.bz-bs-spine.reading .ribbon')).toBeTruthy();
    expect(overlay.querySelector('.bz-bs-grid')).toBeFalsy();
    expect(overlay.querySelector('.bz-bs-dash')).toBeFalsy();
    expect(overlay.querySelector('.bz-rail')).toBeFalsy();
    closeOverlay();
  });

  it('书脊语义：高度/厚度内联变量 + 长书名主/副双列拆分（按「：」）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    // 认知觉醒：有字数有批注 → 内联 height/width/--c1
    const spine = spines(overlay).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    expect(spine.style.height).toMatch(/px$/);
    expect(spine.style.width).toMatch(/px$/);
    expect(spine.style.getPropertyValue('--c1')).toBeTruthy();
    // 「银河英雄传说VOL.1：黎明篇」→ 主/副双列
    const long = spines(overlay).find((s) => s.title?.includes('银河英雄传说')) as HTMLElement;
    expect(long).toBeTruthy();
    expect(long.querySelector('.bz-bs-spine-title .t-main')?.textContent).toContain('银河英雄传说');
    expect(long.querySelector('.bz-bs-spine-title .t-sub')?.textContent).toBe('黎明篇');
    closeOverlay();
  });

  it('筛选：点已读标签 → 只剩围城；再点已读回全馆（issue 208）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const doneLabel = () => Array.from(overlay.querySelectorAll<HTMLElement>('[data-bs-side]')).find((b) => b.dataset.bsSide === 'done') as HTMLElement;
    doneLabel().click();
    expect(spines(overlay).length).toBe(1);
    expect((spines(overlay)[0] as HTMLElement).title).toContain('围城');
    doneLabel().click();
    expect(spines(overlay).length).toBe(3);
    closeOverlay();
  });

  it('分类标签：正交过滤；再点同类回全馆', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const catLabel = () => Array.from(overlay.querySelectorAll<HTMLElement>('[data-bs-cat]')).find((b) => b.dataset.bsCat === '成长') as HTMLElement;
    expect(catLabel()).toBeTruthy();
    catLabel().click();
    expect(spines(overlay).length).toBe(1);
    expect((spines(overlay)[0] as HTMLElement).title).toContain('认知觉醒');
    catLabel().click();
    expect(spines(overlay).length).toBe(3);
    closeOverlay();
  });

  it('倒叠区：未读书收墙尾「倒 叠 区」分区（不在分类分区）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const zones = Array.from(overlay.querySelectorAll('.bz-bs-zone'));
    expect(zones.length).toBeGreaterThanOrEqual(2); // 分类分区 + 倒叠区
    const last = zones[zones.length - 1] as HTMLElement;
    expect(last.querySelector('.bz-bs-divider')?.textContent).toContain('倒');
    const unreadSpines = Array.from(last.querySelectorAll('.bz-bs-spine.unread'));
    expect(unreadSpines.length).toBe(1);
    expect((unreadSpines[0] as HTMLElement).title).toContain('银河英雄传说');
    closeOverlay();
  });

  it('搜索：输入过滤（书名/作者）；清空恢复；在墙计数联动', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const input = document.querySelector('#bz-bs-dsearch') as HTMLInputElement;
    input.value = '钱钟书';
    input.dispatchEvent(new Event('input'));
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    await waitFor(() => spines(overlay).length === 1); // 防抖 200ms 后重画
    expect((spines(overlay)[0] as HTMLElement).title).toContain('围城');
    expect(overlay.querySelector('#bz-bs-hint')?.textContent).toContain('1 册在墙');
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await waitFor(() => spines(overlay).length === 3);
    closeOverlay();
  });

  it('面板重开：搜索关键字回写输入框（过滤状态可见）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const input = document.querySelector('#bz-bs-dsearch') as HTMLInputElement;
    input.value = '钱钟书';
    input.dispatchEvent(new Event('input'));
    await waitFor(() => M.searchKeyword === '钱钟书');
    closeOverlay();
    createOverlay(app);
    await new Promise((r) => setTimeout(r, 20));
    const overlay2 = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect((overlay2.querySelector('#bz-bs-dsearch') as HTMLInputElement).value).toBe('钱钟书');
    expect(spines(overlay2).length).toBe(1);
    closeOverlay();
  });

  it('排序四档：默认在读优先（ADR-0287）；点「书名」即时重排（zh 序）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect(M.sortMode).toBe('reading-first');
    expect(overlay.querySelector('#bz-bs-sortseg .on')?.textContent).toBe('在读优先');
    const titleBtn = overlay.querySelector('#bz-bs-sortseg [data-bs-sort="title"]') as HTMLElement;
    titleBtn.click();
    expect(M.sortMode).toBe('title');
    expect(overlay.querySelector('#bz-bs-sortseg .on')?.textContent).toBe('书名');
    closeOverlay();
  });

  it('开始阅读（ADR-0290）：未读书借书卡「开始阅读」→ md 补写 readingDate + 翻在读 + 关卡跳书', async () => {
    const vault = new MockVault();
    vault.files.set('书库/新书.md', '---\ntags: [book]\nauthor: 新人\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const spine = spines(overlay).find((s) => s.title?.includes('新书')) as HTMLElement;
    spine.click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    expect(popup.querySelector('.bz-bs-d-seal')?.textContent).toBe('藏'); // 未读印
    const go = popup.querySelector('[data-bs-d-continue]') as HTMLElement;
    expect(go?.textContent).toContain('开始阅读');
    go.click();
    await waitFor(() => M.items.find((i) => i.title === '新书')!.status === '在读');
    expect(M.items.find((i) => i.title === '新书')!.readingDate).toBeTruthy();
    const fm = parseFrontmatter(vault.files.get('书库/新书.md')!)!;
    expect(fm.readingDate).toBeTruthy();
    // 关卡收卡（continueBook 收弹窗与面板）
    await waitFor(() => !document.querySelector('.bz-bs-d-popup'));
    closeOverlay();
  });

  it('借书卡只读化（issue 223）：点书脊弹出纯展示卡——台账/进度条/印章齐备，无任何编辑控件', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const spine = spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spine.click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    expect(popup).toBeTruthy();
    expect(popup.textContent).toContain('已抽出这本书');
    expect(popup.textContent).toContain('认知觉醒');
    expect(popup.textContent).toContain('周岭');
    expect(popup.textContent).toContain('值得反复读');
    expect(popup.querySelector('.bz-bs-d-seal')?.textContent).toBe('阅');
    expect(popup.querySelector('.bz-choice-btn')).toBeFalsy();
    expect(popup.querySelector('.bz-range')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-review')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-cdate')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-danger')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-save')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-actions')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-meter .bar i')).toBeTruthy();
    expect(popup.querySelector('.bz-bs-d-stdot')).toBeTruthy();
    expect(popup.textContent).toContain('阅读进度');
    closeOverlay();
  });

  it('借书卡操作行（ADR-0287）：珍藏原位翻标签 + 书脊挂星标 + 落盘；标记读完写 frontmatter、关卡、书沉入已读', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const spine = spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spine.click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    // 在读 md 书：珍藏 + 标记读完两钮都在
    const favBtn = popup.querySelector('[data-bs-d-fav]') as HTMLElement;
    expect(favBtn).toBeTruthy();
    expect(favBtn.textContent).toContain('珍藏');
    expect(popup.querySelector('[data-bs-d-done]')).toBeTruthy();
    // 珍藏：必填理由弹窗（ADR-0289）→ 落盘 + 内存翻转 + 按钮原位换标签
    favBtn.click();
    const reasonDlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect(reasonDlg).toBeTruthy();
    const rArea = reasonDlg.querySelector('textarea') as HTMLTextAreaElement;
    rArea.value = '值得反复读';
    rArea.dispatchEvent(new Event('input', { bubbles: true }));
    (reasonDlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => favBtn.classList.contains('on'));
    expect(favBtn.textContent).toContain('已珍藏');
    expect(M.items.find((i) => i.title === '认知觉醒')!.favorite).toBe(true);
    expect(M.items.find((i) => i.title === '认知觉醒')!.favReason).toBe('值得反复读');
    // 墙静默重渲 → 书脊挂星标
    await waitFor(() => !!document.querySelector('.bz-panel-overlay .bz-bs-spine-fav'));
    // 收卡重开：星标书脊依旧在
    (popup.querySelector('[data-bs-d-close]') as HTMLElement).click();
    // 标记读完：写 frontmatter + 内存翻已读 + 弹窗就地收起
    const spine2 = spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spine2.click();
    const popup2 = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    (popup2.querySelector('[data-bs-d-done]') as HTMLElement).click();
    await waitFor(() => !document.querySelector('.bz-bs-d-popup'));
    const item = M.items.find((i) => i.title === '认知觉醒')!;
    expect(item.status).toBe('已读');
    expect(item.progress).toBe(100);
    const fm = parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!;
    expect(fm.completionDate).toBeTruthy();
    expect(fm.readingProgress).toBe(100);
    closeOverlay();
  });

  it('书脊右键菜单（ADR-0288/0289）：项按状态裁剪、动作走既有写链路；点外面即收', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nauthor: 周岭\nreadingDate: 2026-08-01\nreadingProgress: 60\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { a: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const ctx = () => overlay.querySelector('.bz-bs-ctx') as HTMLElement | null;
    const openMenuAt = (title: string) => {
      const sp = spines(overlay).find((s) => s.title?.includes(title)) as HTMLElement;
      sp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    };
    // 在读 md 书：标记读完 + 中途弃读 + 珍藏 + 打开原书
    openMenuAt('认知觉醒');
    let menu = ctx();
    expect(menu).toBeTruthy();
    expect(menu!.querySelector('[data-bs-ctx="done"]')).toBeTruthy();
    expect(menu!.querySelector('[data-bs-ctx="abandon"]')).toBeTruthy();
    expect(menu!.querySelector('[data-bs-ctx="fav"]')?.textContent).toContain('珍藏');
    expect(menu!.querySelector('[data-bs-ctx="open"]')).toBeTruthy();
    // 点外面（document pointerdown 捕获，diary 同款）即收
    document.dispatchEvent(new Event('pointerdown'));
    expect(ctx()).toBeFalsy();
    // EPUB（在读）：不给「标记读完」（读完由 Weave 报），给「中途弃读」（bz 侧标记不越契约）
    openMenuAt('百年孤独');
    menu = ctx();
    expect(menu).toBeTruthy();
    expect(menu!.querySelector('[data-bs-ctx="done"]')).toBeFalsy();
    expect(menu!.querySelector('[data-bs-ctx="abandon"]')).toBeTruthy();
    document.dispatchEvent(new Event('pointerdown'));
    expect(ctx()).toBeFalsy();
    // 「珍藏」→ 必填理由弹窗 → 落盘 + 内存翻转；再开菜单文案翻「取消珍藏」
    openMenuAt('认知觉醒');
    menu = ctx();
    (menu!.querySelector('[data-bs-ctx="fav"]') as HTMLElement).click();
    const dlg1 = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect(dlg1).toBeTruthy();
    const area1 = dlg1.querySelector('textarea') as HTMLTextAreaElement;
    expect((dlg1.querySelector('.bz-bs-reason-btn.primary') as HTMLButtonElement).disabled).toBe(true); // 空值置灰
    area1.value = '值得反复读';
    area1.dispatchEvent(new Event('input', { bubbles: true }));
    (dlg1.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.favorite === true);
    expect(M.items.find((i) => i.title === '认知觉醒')!.favReason).toBe('值得反复读');
    openMenuAt('认知觉醒');
    menu = ctx();
    expect(menu!.querySelector('[data-bs-ctx="fav"]')?.textContent).toContain('取消珍藏');
    document.dispatchEvent(new Event('pointerdown'));
    closeOverlay();
  });

  it('书脊菜单写书评（2026-12-18 菜单入口）：md/EPUB 都有（EPUB 落 bookshelf.json 标记）、有评翻「改书评」；弹窗预填旧评，空值落笔=撤评整段删键', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nauthor: 周岭\nreadingDate: 2026-08-01\nbookReview: 旧评\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { a: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const ctx = () => overlay.querySelector('.bz-bs-ctx') as HTMLElement | null;
    const openMenuAt = (title: string) => {
      const sp = spines(overlay).find((s) => s.title?.includes(title)) as HTMLElement;
      sp.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    };
    // EPUB（2026-12-18 起书评落标记表）：同样有书评项，写完落 bookshelf.json + 内存同步
    openMenuAt('百年孤独');
    const epubItem = ctx()!.querySelector('[data-bs-ctx="review"]') as HTMLElement;
    expect(epubItem).toBeTruthy();
    expect(epubItem.textContent).toContain('写书评');
    epubItem.click();
    const dlgE = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const areaE = dlgE.querySelector('textarea') as HTMLTextAreaElement;
    areaE.value = 'EPUB 也能记';
    areaE.dispatchEvent(new Event('input', { bubbles: true }));
    (dlgE.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.isEpub)!.bookReview === 'EPUB 也能记');
    expect(JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!)['books/x.epub'].review).toBe('EPUB 也能记');
    document.dispatchEvent(new Event('pointerdown'));
    // md 有旧评：文案「改书评」，弹窗预填；空值落笔不置灰（required=false，兑现清空文案）
    openMenuAt('认知觉醒');
    const item = ctx()!.querySelector('[data-bs-ctx="review"]') as HTMLElement;
    expect(item.textContent).toContain('改书评');
    item.click();
    const dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const area = dlg.querySelector('textarea') as HTMLTextAreaElement;
    expect(area.value).toBe('旧评');
    const okBtn = dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLButtonElement;
    area.value = '';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    expect(okBtn.disabled).toBe(false);
    okBtn.click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.bookReview === null);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!.bookReview).toBeUndefined();
    // 菜单文案翻回「写书评」；再写一评照常落盘
    openMenuAt('认知觉醒');
    const item2 = ctx()!.querySelector('[data-bs-ctx="review"]') as HTMLElement;
    expect(item2.textContent).toContain('写书评');
    item2.click();
    const dlg2 = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const area2 = dlg2.querySelector('textarea') as HTMLTextAreaElement;
    area2.value = '值得反复读';
    area2.dispatchEvent(new Event('input', { bubbles: true }));
    (dlg2.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.bookReview === '值得反复读');
    document.dispatchEvent(new Event('pointerdown'));
    closeOverlay();
  });

  it('借书卡写书评：落笔原位换引文；清空落笔换回占位（撤评通道 2026-12-18 放行空值）', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nauthor: 周岭\nreadingDate: 2026-08-01\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const spineOf = () => spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spineOf().click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    (popup.querySelector('[data-bs-d-review]') as HTMLElement).click();
    const dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const area = dlg.querySelector('textarea') as HTMLTextAreaElement;
    area.value = '值得反复读';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    (dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => popup.querySelector('.bz-bs-d-quote')?.textContent === '“值得反复读”');
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!.bookReview).toBe('值得反复读');
    // 清空落笔 = 撤评：引文原位换回占位
    (popup.querySelector('[data-bs-d-review]') as HTMLElement).click();
    const dlg2 = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const area2 = dlg2.querySelector('textarea') as HTMLTextAreaElement;
    expect(area2.value).toBe('值得反复读'); // 预填旧评
    area2.value = '';
    area2.dispatchEvent(new Event('input', { bubbles: true }));
    (dlg2.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => popup.querySelector('.bz-bs-d-quote')?.classList.contains('dim') === true);
    expect(popup.querySelector('.bz-bs-d-quote')?.textContent).toContain('尚无书评');
    (popup.querySelector('[data-bs-d-close]') as HTMLElement).click();
    closeOverlay();
  });

  it('打分弹窗（ADR-0315）：已读 md 出「打分」钮 → 十星选 8 落笔（frontmatter「评分」+ 台账/按钮原位换字）→ 撤分回空态', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-11-01\ncompletionDate: 2026-12-01\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const spineOf = () => spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spineOf().click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    const scoreBtn = popup.querySelector('[data-bs-d-score]') as HTMLElement;
    expect(scoreBtn.textContent).toContain('打分');
    scoreBtn.click();
    let dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect(dlg.querySelector('.bz-bs-score')).toBeTruthy();
    const stars = Array.from(dlg.querySelectorAll('.bz-bs-score-star')) as HTMLElement[];
    expect(stars).toHaveLength(10);
    stars[7].click();
    (dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.myScore === 8);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!['评分']).toBe(8);
    expect(popup.querySelector('.bz-bs-d-myscore')?.textContent).toContain('★ 8 / 10');
    expect((popup.querySelector('[data-bs-d-score] span') as HTMLElement).textContent).toContain('改评分');
    // 撤分：重开弹窗（预选旧分、落笔可用）→ 撤分 → 台账回「—」+ 按钮翻回「打分」
    (popup.querySelector('[data-bs-d-score]') as HTMLElement).click();
    dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect((dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLButtonElement).disabled).toBe(false);
    (dlg.querySelector('.bz-bs-reason-btn:not(.primary)') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.myScore === null);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!['评分']).toBeUndefined();
    expect(popup.querySelector('.bz-bs-d-myscore')?.textContent).toContain('—');
    expect((popup.querySelector('[data-bs-d-score] span') as HTMLElement).textContent).toContain('打分');
    (popup.querySelector('[data-bs-d-close]') as HTMLElement).click();
    closeOverlay();
  });

  it('书评弹窗顺手打分（ADR-0315）：已读书弹窗带十星行（预填旧分），落笔书评+评分一起落；非已读无星行', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-11-01\ncompletionDate: 2026-12-01\nbookReview: 旧评\n评分: 6\n---');
    vault.files.set('书库/在读书.md', '---\ntags: [book]\nreadingDate: 2026-12-01\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const spineOf = (t: string) => spines(overlay).find((s) => s.title?.includes(t)) as HTMLElement;
    // 已读书：星行显示并预填旧分 6
    spineOf('认知觉醒').click();
    let popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    (popup.querySelector('[data-bs-d-review]') as HTMLElement).click();
    let dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    const stars = Array.from(dlg.querySelectorAll('.bz-bs-score-star')) as HTMLElement[];
    expect(stars).toHaveLength(10);
    expect(stars.slice(0, 6).every((b) => b.classList.contains('on'))).toBe(true);
    expect(stars.slice(6).every((b) => !b.classList.contains('on'))).toBe(true);
    // 选 9 + 改书评 → 落笔一起落（frontmatter「评分」+ bookReview 双写）
    stars[8].click();
    const area = dlg.querySelector('textarea') as HTMLTextAreaElement;
    area.value = '值得反复读';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    (dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.myScore === 9 && M.items.find((i) => i.title === '认知觉醒')!.bookReview === '值得反复读');
    const fm = parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!;
    expect(fm['评分']).toBe(9);
    expect(fm.bookReview).toBe('值得反复读');
    expect(popup.querySelector('.bz-bs-d-myscore')?.textContent).toContain('★ 9 / 10');
    (popup.querySelector('[data-bs-d-close]') as HTMLElement).click();
    // 非已读：书评弹窗无星行（打分资格口径不放宽）
    spineOf('在读书').click();
    popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    (popup.querySelector('[data-bs-d-review]') as HTMLElement).click();
    dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect(dlg.querySelector('.bz-bs-score')).toBeFalsy();
    document.dispatchEvent(new Event('pointerdown'));
    closeOverlay();
  });

  it('调整分类（ADR-0292）：菜单 → 已有分类块点选 + 自定义输入 → md 写 frontmatter + 内存同步 + 墙重排', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\ncategory: 历史\n---');
    vault.files.set('书库/B.md', '---\ntags: [book]\ncategory: 历史\n---');
    vault.files.set('书库/C.md', '---\ntags: [book]\ncategory: 心理学\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const ctx = () => overlay.querySelector('.bz-bs-ctx') as HTMLElement | null;
    const spineA = spines(overlay).find((s) => s.title?.includes('A')) as HTMLElement;
    spineA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    const menu = ctx()!;
    expect(menu.querySelector('[data-bs-ctx="category"]')).toBeTruthy();
    (menu.querySelector('[data-bs-ctx="category"]') as HTMLElement).click();
    const dlg = document.querySelector('.bz-bs-cat-popup') as HTMLElement;
    expect(dlg).toBeTruthy();
    // 候选块 = 全馆已有分类（册数降序：历史 2 → 心理学 1），排除「未分类」
    const chips = Array.from(dlg.querySelectorAll('.bz-bs-cat-chip')).map((c) => c.textContent);
    expect(chips[0]).toContain('历史');
    expect(chips.some((c) => c?.includes('心理学'))).toBe(true);
    // 点选已有分类块 → 保存
    const histChip = dlg.querySelector('[data-cat="历史"]') as HTMLElement;
    histChip.click();
    expect((dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).textContent).toContain('归入「历史」');
    (dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === 'A')!.category === '历史');
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(fm.category).toBe('历史');
    closeOverlay();
  });

  it('调整分类（ADR-0292）：自定义输入优先于块选，保存后墙分区重排', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\ncategory: 历史\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const spine = spines(overlay).find((s) => s.title?.includes('A')) as HTMLElement;
    spine.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    const menu = overlay.querySelector('.bz-bs-ctx') as HTMLElement;
    (menu.querySelector('[data-bs-ctx="category"]') as HTMLElement).click();
    const dlg = document.querySelector('.bz-bs-cat-popup') as HTMLElement;
    // 自定义输入（输入非空时忽略块选）
    const input = dlg.querySelector('.bz-bs-cat-input') as HTMLInputElement;
    const histChip = dlg.querySelector('[data-cat="历史"]') as HTMLElement;
    histChip.click();
    input.value = '我的自创类';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect((dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).textContent).toContain('我的自创类');
    (dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === 'A')!.category === '我的自创类');
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(fm.category).toBe('我的自创类');
    // 墙分区重排：新分类分区出现
    expect(overlay.querySelector('.bz-bs-zone')).toBeTruthy();
    closeOverlay();
  });

  it('空态点名筛选 + 一键复位（ADR-0293 空态批）：双筛交集为空时空态点名单，复位回全馆', async () => {
    const { vault, app } = seedVault(); // 3 本，无珍藏——点「好书 · 珍藏」必空
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    (overlay.querySelector('[data-bs-side="fav"]') as HTMLElement).click();
    await waitFor(() => !!overlay.querySelector('[data-bs-reset-filter]'));
    expect(overlay.querySelector('.bz-bs-wall-empty')?.textContent).toContain('交集为空');
    // 复位 → 状态与分类双清，全馆 3 册回墙
    (overlay.querySelector('[data-bs-reset-filter]') as HTMLElement).click();
    await waitFor(() => overlay.querySelectorAll('[data-bs-id]').length === 3);
    expect(M.side).toBe('all');
    expect(M.catFilter).toBe('all');
    closeOverlay();
  });

  it('中途弃读（ADR-0289）：菜单 → 必填理由弹窗 → 状态覆盖弃读 + 书脊盖「弃」印 + 借书卡台账显弃读行；「改回在读」直执行还原', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nauthor: 周岭\nreadingDate: 2026-08-01\nreadingProgress: 60\n---');
    const app = makeApp(vault);
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const ctx = () => overlay.querySelector('.bz-bs-ctx') as HTMLElement | null;
    const spineOf = () => spines(overlay).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    // 弃读：菜单 → 弹窗空值置灰 → 填理由 → 落笔
    spineOf().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    (ctx()!.querySelector('[data-bs-ctx="abandon"]') as HTMLElement).click();
    const dlg = document.querySelector('.bz-bs-reason-popup') as HTMLElement;
    expect(dlg.querySelector('.bz-dialog-title')?.textContent).toContain('弃读理由');
    const area = dlg.querySelector('textarea') as HTMLTextAreaElement;
    const okBtn = dlg.querySelector('.bz-bs-reason-btn.primary') as HTMLButtonElement;
    expect(okBtn.disabled).toBe(true);
    area.value = '案例太水读不下去';
    area.dispatchEvent(new Event('input', { bubbles: true }));
    okBtn.click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.status === '弃读');
    // 墙重渲：书脊盖「弃」印
    expect(overlay.querySelector('.bz-bs-spine.abandoned .stamp')?.textContent).toBe('弃');
    // 落盘确认（bookshelf.json 对象形态）
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['书库/认知觉醒.md']).toMatchObject({ abandoned: true, abandonedReason: '案例太水读不下去' });
    // 弃读书借书卡：印章「弃」+ 台账弃读行 + 理由行
    spineOf().click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    expect(popup.querySelector('.bz-bs-d-seal')?.textContent).toBe('弃');
    expect(popup.textContent).toContain('弃读日');
    expect(popup.textContent).toContain('案例太水读不下去');
    (popup.querySelector('[data-bs-d-close]') as HTMLElement).click();
    // 菜单变「改回在读」：直执行（无弹窗）→ 状态还原在读 + 盘上整段撤掉
    spineOf().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
    const menu = ctx()!;
    expect(menu.querySelector('[data-bs-ctx="unabandon"]')).toBeTruthy();
    expect(menu.querySelector('[data-bs-ctx="abandon"]')).toBeFalsy();
    (menu.querySelector('[data-bs-ctx="unabandon"]') as HTMLElement).click();
    await waitFor(() => M.items.find((i) => i.title === '认知觉醒')!.status === '在读');
    const raw2 = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw2['书库/认知觉醒.md']).toBeUndefined();
    closeOverlay();
  });

  it('借书卡：EPUB 与 md 同一只读形态（无编辑控件；展示 Weave 数据）', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        a: {
          meta: { title: '百年孤独', author: '马尔克斯' },
          file: { vaultPath: 'books/x.epub' },
          reading: { position: { percent: 0.5 }, stats: { totalReadTime: 3600000 } },
        },
      },
    }));
    const app = makeApp(vault);
    await openPanel(vault, app);
    const spine = spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('百年孤独')) as HTMLElement;
    expect(spine).toBeTruthy();
    spine.click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    expect(popup.textContent).toContain('百年孤独');
    expect(popup.textContent).toContain('EPUB');
    expect(popup.querySelector('.bz-choice-btn')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-danger')).toBeFalsy();
    expect(popup.querySelector('.bz-bs-d-save')).toBeFalsy();
    closeOverlay();
  });

  it('B8：首开加载态（rebuild 完成前「正在整理书架…」占位）', async () => {
    const { vault, app } = seedVault();
    createOverlay(app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect(overlay.querySelector('#bz-bs-shelf')?.textContent).toContain('正在整理书架');
    await new Promise((r) => setTimeout(r, 20));
    expect(overlay.querySelector('#bz-bs-shelf')?.textContent).not.toContain('正在整理书架');
    expect(spines(overlay).length).toBe(3);
    closeOverlay();
  });

  it('B9：空态三态——搜索无命中 search-x、状态筛空 funnel', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const input = document.querySelector('#bz-bs-dsearch') as HTMLInputElement;
    input.value = '不存在的书名';
    input.dispatchEvent(new Event('input'));
    await waitFor(() => !!overlay.querySelector('#bz-bs-shelf [data-icon="search-x"]'));
    input.value = '';
    input.dispatchEvent(new Event('input'));
    await waitFor(() => !overlay.querySelector('#bz-bs-shelf [data-icon="search-x"]'));
    M.items = M.items.filter((x) => x.title === '围城');
    M.side = 'reading';
    const { renderAll } = await import('../../src/bookshelf/ui');
    renderAll(app);
    expect(overlay.querySelector('#bz-bs-shelf')?.textContent).toContain('这个筛选下还没有书');
    expect(overlay.querySelector('#bz-bs-shelf [data-icon="funnel"]')).toBeTruthy();
    closeOverlay();
  });

  it('B4：weave-data.json vault modify → 防抖后自动刷新（EPUB 上墙）', async () => {
    const { vault, app } = seedVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { a: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.9 } } } },
    }));
    await openPanel(vault, app);
    let overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect(spines(overlay).some((s) => s.title?.includes('百年孤独'))).toBe(true);
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        a: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.9 } } },
        b: { meta: { title: '新加的书' }, file: { vaultPath: 'books/y.epub' } },
      },
    }));
    vault.emit('modify', vault.file('CONFIG/STORAGE/weave-data.json'));
    await waitFor(() => spines(document.querySelector('.bz-panel-overlay') as HTMLElement).length === 5, 5000); // 300ms 防抖 + rebuild
    overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect(spines(overlay).length).toBe(5); // 3 md + 2 epub
    closeOverlay();
  });

  it('B1/B5：unloadBookshelf 注销 ESC 层 + 退订事件（重开后 ESC 不误关、modify 不再刷新）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    closeOverlay();
    unloadBookshelf();
    createOverlay(app);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.querySelector('.bz-panel-overlay')).toBeTruthy();
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    vault.files.set('书库/新书.md', '---\ntags: [book]\n---');
    vault.emit('modify', vault.file('书库/新书.md'));
    await new Promise((r) => setTimeout(r, 80)); // 越过未注销时期的防抖触发点（如误订阅早该刷新）
    expect(spines(overlay).length).toBe(3); // 未刷新
    closeOverlay();
  });

  it('audit H：toggle 关面板顺带关闭借书卡弹窗（不留孤儿浮层）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const spine = spines(document.querySelector('.bz-panel-overlay') as HTMLElement)[0];
    spine.click();
    expect(document.querySelector('.bz-bs-d-popup')).toBeTruthy();
    openBookshelf(app);
    expect(document.querySelector('.bz-panel-overlay')).toBeFalsy();
    expect(document.querySelector('.bz-bs-d-popup')).toBeFalsy();
  });

  it('读书报告：命令冷开面板直落报告视图；返回书库', async () => {
    const { vault, app } = seedVault();
    openBookshelfReport(app);
    await new Promise((r) => setTimeout(r, 40));
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    expect(M.view).toBe('report');
    expect(overlay.querySelector('.bz-bs-view-report')?.classList.contains('active')).toBe(true);
    expect(overlay.querySelector('.bz-bs-view-shelf')?.classList.contains('active')).toBe(false);
    const content = overlay.querySelector('.bz-rr-content') as HTMLElement;
    await waitReport(content);
    expect(content.textContent).toContain('已读');
    // 返回书库
    (overlay.querySelector('[data-rr-goto-shelf]') as HTMLElement).click();
    expect(M.view).toBe('shelf');
    expect(overlay.querySelector('.bz-bs-view-shelf')?.classList.contains('active')).toBe(true);
    closeOverlay();
  });

  it('深审接缝三角：报告分类行点击 → catFilter 预填 → 视图回墙精确筛中（RR-F3 多类口径单源）', async () => {
    const { vault, app } = seedVault();
    // 多类书：frontmatter category 为拼接串「小说,文学」（宿主 parseBookFile 单值口径）
    vault.files.set('书库/多类书.md', `---
tags: [book]
author: 双栖作者
category: 小说,文学
readingDate: 2026-08-01
---`);
    await openPanel(vault, app);
    openBookshelfReport(app);
    const overlay = overlayEl();
    const content = overlay.querySelector('.bz-rr-content') as HTMLElement;
    const start = Date.now();
    while (!(content.querySelector('[data-rr-cat="小说,文学"]') as HTMLElement | null) && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 30));
    }
    // 点分类行（多类拼接串）→ 回墙 + 预填 → 墙精确等值筛中该书（旧拆分口径下点「小说」筛不中）
    (content.querySelector('[data-rr-cat="小说,文学"]') as HTMLElement).click();
    expect(M.view).toBe('shelf');
    expect(M.catFilter).toBe('小说,文学');
    await waitFor(() => spines(overlay).length === 1);
    expect(spines(overlay)[0].title).toContain('多类书');
    // 同步回写检索无关（分类走 catFilter 通道）
    expect(M.searchKeyword).toBe('');
    closeOverlay();
  });

  it('深审 EFF-2：报告内作者卡键盘 Enter → 合成 click 走宿主委托预填（键盘可达动线）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    openBookshelfReport(app);
    const overlay = overlayEl();
    const content = overlay.querySelector('.bz-rr-content') as HTMLElement;
    const start = Date.now();
    while (!(content.querySelector('[data-rr-author="周岭"]') as HTMLElement | null) && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const authorCard = content.querySelector('[data-rr-author="周岭"]') as HTMLElement;
    expect(authorCard.getAttribute('tabindex')).toBe('0');
    authorCard.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(M.view).toBe('shelf');
    expect(M.searchKeyword).toBe('周岭');
    closeOverlay();
  });

  it('读书报告：已开面板热切报告视图；作者行回墙预填搜索（同面板筛选）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    openBookshelfReport(app);
    expect(M.view).toBe('report');
    const content = overlay.querySelector('.bz-rr-content') as HTMLElement;
    // 直接轮询内容区出现作者卡（toast 口径会被前后台渲染时序骗过）
    const start = Date.now();
    while (!content.querySelector('[data-rr-author="周岭"]') && Date.now() - start < 8000) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const authorCard = content.querySelector('[data-rr-author="周岭"]') as HTMLElement;
    expect(authorCard).toBeTruthy();
    authorCard.click();
    expect(M.view).toBe('shelf');
    expect(M.searchKeyword).toBe('周岭');
    expect((overlay.querySelector('#bz-bs-dsearch') as HTMLInputElement).value).toBe('周岭');
    expect(spines(overlay).length).toBe(1);
    expect(spines(overlay)[0].title).toContain('认知觉醒');
    closeOverlay();
  });

  it('报告渲染中止：报告视图中关面板 → 在途渲染作废不报错、toast 收起', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    openBookshelfReport(app);
    closeOverlay();
    await new Promise((r) => setTimeout(r, 450));
    expect(document.querySelector('.bz-panel-overlay')).toBeNull();
    expect(document.querySelectorAll('#bz-notice-container .bz-notice').length).toBe(0);
  });

  it('audit H：借书卡封面坏图回退占位（bindCoverFallback 容器级一次挂载）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const spine = spines(document.querySelector('.bz-panel-overlay') as HTMLElement).find((s) => s.title?.includes('认知觉醒')) as HTMLElement;
    spine.click();
    const popup = document.querySelector('.bz-bs-d-popup') as HTMLElement;
    const spy = vi.spyOn(popup, 'addEventListener');
    // 重复渲染路径不重挂（借书卡无重渲；直接断言委托已绑：手工坏图回退）
    const wrap = document.createElement('div');
    wrap.className = 'bz-bs-d-cover';
    wrap.innerHTML = '<img src="x.png" alt="">';
    popup.querySelector('.bz-bs-d-card')!.appendChild(wrap);
    (wrap.querySelector('img') as HTMLElement).dispatchEvent(new Event('error'));
    expect(wrap.querySelector('.bz-bs-d-cover-ph')).toBeTruthy();
    expect(spy.mock.calls.filter(([type]) => type === 'error').length).toBe(0);
    spy.mockRestore();
    closeOverlay();
  });
});

describe('bookshelf 面板皮肤（issue 216）', () => {
  beforeEach(() => {
    resetObsidianMocks();
    resetBookshelfState();
    // 未配置目录时走引导卡（ADR-0274）；本文件验的是「已配好书库」的墙体行为
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' }) as never);
    clearNotices();
    document.body.innerHTML = '';
    resetSkinPackState();
  });
  afterEach(() => {
    unloadBookshelf();
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' } as never));
    document.body.innerHTML = '';
  });

  it('未配置 → 默认雪松白+亮模式；配置值 → 面板根挂对应皮肤+模式类', async () => {
    seedRemoteSkins('bookshelf', ['noir']);
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const panel = document.querySelector('.bz-bs-panel') as HTMLElement;
    expect(panel.classList.contains('bz-bs-skin-nordic')).toBe(true);
    expect(panel.classList.contains('bz-bs-mode-light')).toBe(true);
    closeOverlay();

    setSettingsProvider(() => ({ bookshelfSkin: 'noir' }) as never);
    await openPanel(vault, app);
    const panel2 = document.querySelector('.bz-bs-panel') as HTMLElement;
    expect(panel2.classList.contains('bz-bs-skin-noir')).toBe(true);
    expect(panel2.classList.contains('bz-bs-mode-light')).toBe(true);
    expect(panel2.classList.contains('bz-bs-skin-nordic')).toBe(false);
  });

  it('applyBookshelfSkin 热切换已开面板（模式类保留）；非法值回落雪松白', async () => {
    seedRemoteSkins('bookshelf', ['mono', 'velvet']);
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const panel = document.querySelector('.bz-bs-panel') as HTMLElement;
    applyBookshelfSkin('mono');
    expect(panel.classList.contains('bz-bs-skin-mono')).toBe(true);
    expect(panel.classList.contains('bz-bs-mode-light')).toBe(true);
    applyBookshelfSkin('bogus');
    expect(panel.classList.contains('bz-bs-skin-nordic')).toBe(true);
    expect(panel.className).not.toContain('bz-bs-skin-bogus');
    applyBookshelfSkin('velvet');
    expect(['nordic', 'noir', 'kraft', 'velvet', 'mono'].every((id) => id === 'velvet' || !panel.classList.contains(`bz-bs-skin-${id}`))).toBe(true);
  });

  it('bsSkinClass：弹窗与面板同套皮肤+亮暗模式；退役肤/非法值回落 nordic', () => {
    seedRemoteSkins('bookshelf', ['noir']);
    setSettingsProvider(() => ({ bookshelfSkin: 'noir' }) as never);
    expect(bsSkinClass()).toBe('bz-bs-skin-noir bz-bs-mode-light');
    document.body.classList.add('theme-dark');
    expect(bsSkinClass()).toBe('bz-bs-skin-noir bz-bs-mode-dark');
    document.body.classList.remove('theme-dark');
    setSettingsProvider(() => ({ bookshelfSkin: 'wabi' }) as never); // 退役肤读取回落雪松白
    expect(bsSkinClass()).toBe('bz-bs-skin-nordic bz-bs-mode-light');
    setSettingsProvider(() => ({ bookshelfSkin: 'whatever' }) as never);
    expect(bsSkinClass()).toBe('bz-bs-skin-nordic bz-bs-mode-light');
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' } as never));
    expect(bsSkinClass()).toBe('bz-bs-skin-nordic bz-bs-mode-light');
  });

  it('移动端点「书库」匾关闭面板；桌面不响应', async () => {
    const { vault, app } = seedVault();
    Platform.isMobile = true;
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    (overlay.querySelector('[data-bs-plaque]') as HTMLElement).click();
    expect(document.querySelector('.bz-panel-overlay')).toBeNull();
    Platform.isMobile = false;
    await openPanel(vault, app);
    const overlay2 = document.querySelector('.bz-panel-overlay') as HTMLElement;
    (overlay2.querySelector('[data-bs-plaque]') as HTMLElement).click();
    expect(document.querySelector('.bz-panel-overlay')).not.toBeNull();
    closeOverlay();
  });

  it('issue 582 右上角关闭钮：骨架常挂、点钮收面板、样式守卫（默认藏/768 露/safe-area 距顶）', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    const closeBtn = overlay.querySelector('[data-bs-close]') as HTMLElement;
    expect(closeBtn, '面板骨架常挂关闭钮').not.toBeNull();
    expect(closeBtn.getAttribute('aria-label')).toBe('关闭书库');
    closeBtn.click();
    expect(document.querySelector('.bz-panel-overlay')).toBeNull();
    // 样式守卫（源码文本断言——媒体查询行为 jsdom 断不了）：默认藏、≤768px 块内露出、距顶接 safe-area
    const css = readFileSync(resolve(process.cwd(), 'src/bookshelf/styles.css'), 'utf8');
    expect(css, '桌面默认藏').toMatch(/\.bz-bs-close\s*\{[^}]*display:\s*none/);
    // 块内匹配：先截出 768 块（惰性到首个行首 `}`），规则挪出块必须红——防跨全文件贪婪的假绿
    const narrow = css.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(narrow, '≤768px 块内露出').toMatch(/\.bz-bs-close\s*\{[^}]*display:\s*flex/);
    expect(narrow, '距顶接 safe-area（diary 同款 44px 档）').toMatch(/\.bz-bs-close\s*\{[^}]*max\(44px, env\(safe-area-inset-top, 0px\)\)/);
    expect(narrow, '头行右留白 48px：统计签横滑带在钮左侧收边，永不过钮底（票面注意项）').toMatch(/\.bz-bs-header\s*\{[^}]*margin-right:\s*48px/);
  });

  it('issue 235 五肤×亮暗：五肤预览/结构层在位；mode 变体补对侧 token；退役五肤样式清零', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/bookshelf/styles.css'), 'utf8');
    const ids = ['nordic', 'noir', 'kraft', 'velvet', 'mono'];
    for (const id of ids) {
      const css = skinCss(id); // 首套留源，四套远端在各自的 skins/<id>.css
      expect(css, `${id} 预览底`).toMatch(new RegExp(`\\.bz-skinprev-bs-${id}\\s*\\{`));
      expect(css, `${id} 预览书脊壳`).toMatch(new RegExp(`\\.bz-skinprev-bs-${id}::before`));
      expect(css, `${id} 书脊结构`).toMatch(new RegExp(`\\.bz-bs-skin-${id} \\.bz-bs-spine\\s*\\{`));
      expect(css, `${id} 排序选中态`).toMatch(new RegExp(`\\.bz-bs-skin-${id} \\.bz-bs-seg button\\.on`));
    }
    // mode 变体：每肤另一侧 = 整组 token 映射（含 --bsw-wall）
    const modes: Record<string, 'light' | 'dark'> = { nordic: 'dark', noir: 'light', kraft: 'dark', velvet: 'light', mono: 'dark' };
    for (const [id, mode] of Object.entries(modes)) {
      expect(skinCss(id), `${id} ${mode} 变体`).toMatch(new RegExp(`\\.bz-bs-skin-${id}\\.bz-bs-mode-${mode}\\s*\\{[^}]*--bsw-wall:`));
    }
    // 退役五肤样式清零（dark/wabi/bauhaus/blueprint/neon）——全域（含切出的皮肤文件）不得残留
    const allCss = [src, ...BS_REMOTE_SKINS.map((id) => skinCss(id))].join('\n');
    for (const id of ['dark', 'wabi', 'bauhaus', 'blueprint', 'neon']) {
      expect(allCss, `${id} 皮肤已退役`).not.toMatch(new RegExp(`\\.bz-bs-skin-${id}[\\s{,.]`));
      expect(allCss, `${id} 预览已退役`).not.toMatch(new RegExp(`\\.bz-skinprev-bs-${id}`));
    }
  });

  it('issue 226：木匾复位（基础铜双线 + 九肤逐肤换脸）；检索/排序逐行对齐原型基值；弱化 .off', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/bookshelf/styles.css'), 'utf8');
    // 基础匾额（dark=原版）：铜双线边 + 大写小字
    const plaque = css.match(/\.bz-bs-plaque\s*\{([^}]*)\}/);
    expect(plaque, '缺基础匾额规则').not.toBeNull();
    expect(plaque![1]).toMatch(/3px double var\(--bsw-brass\)/);
    expect(css).toMatch(/\.bz-bs-plaque h1\s*\{[^}]*color: var\(--bsw-brass\)/);
    // 在架五肤逐肤匾额底色（dark 已退役；首套留源，四套远端在各自皮肤文件）
    for (const id of ['nordic', 'noir', 'kraft', 'velvet', 'mono']) {
      expect(skinCss(id), `${id} 匾额`).toMatch(new RegExp(`\\.bz-bs-skin-${id} \\.bz-bs-plaque\\s*\\{`));
    }
    // 检索/排序原型基值：宽 280、阴影 .5、seg 文字 #b8a488、分隔半透明铜、on 字 #2b2018、placeholder #a08e6e
    const search = css.match(/\.bz-bs-search\s*\{([^}]*)\}/)!;
    expect(search[1]).toMatch(/width: 280px/);
    expect(search[1]).toMatch(/rgba\(0, 0, 0, 0\.5\)/);
    expect(search[1]).not.toMatch(/border-radius/);
    expect(css).toMatch(/\.bz-bs-search::placeholder\s*\{\s*color: #a08e6e/);
    expect(css).toMatch(/\.bz-bs-seg button\s*\{[^}]*color: #b8a488/);
    expect(css).toMatch(/border-left: 1px solid rgba\(201, 168, 106, 0\.4\)/);
    expect(css).toMatch(/\.bz-bs-seg button\.on\s*\{[^}]*color: #2b2018/);
    // 弱化 .off（原型口径），旧恒半透明规则已退役
    expect(css).toMatch(/\.bz-bs-taglabel\.off\s*\{[^}]*opacity: 0\.35/);
    expect(css).toMatch(/\.bz-bs-taglabel\.off\s*\{[^}]*grayscale\(1\)/);
    expect(css).not.toMatch(/\.bz-bs-taglabel:not\(\.on\):not\(\.dim-cat\)/);
    // 报告/书架视图互斥显示（issue 226 修报告残留墙底）
    expect(css).toMatch(/\.bz-bs-view\s*\{\s*display: none/);
    expect(css).toMatch(/\.bz-bs-view\.active\s*\{[^}]*display: flex/);
  });

  it('issue 226：筛选激活后未选中标签挂 .off（全馆恒亮）；点全馆清状态+分类筛选', async () => {
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const overlay = document.querySelector('.bz-panel-overlay') as HTMLElement;
    // 点分类「成长」：全馆恒亮、成长选中，其余（状态+分类）全部弱化
    (overlay.querySelector('[data-bs-cat="成长"]') as HTMLElement).click();
    const allTag = overlay.querySelector('[data-bs-side="all"]') as HTMLElement;
    const growTag = overlay.querySelector('[data-bs-cat="成长"]') as HTMLElement;
    expect(growTag.classList.contains('on')).toBe(true);
    expect(allTag.classList.contains('off')).toBe(false);
    const others = Array.from(overlay.querySelectorAll('.bz-bs-taglabel')).filter((l) => l !== allTag && l !== growTag);
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((l) => l.classList.contains('off'))).toBe(true);
    // 点全馆 → 状态+分类全清、弱化全撤（修「点了没反应」）；renderLabels 重建 DOM，需重新查询
    allTag.click();
    expect(M.side).toBe('all');
    expect(M.catFilter).toBe('all');
    expect(overlay.querySelectorAll('.bz-bs-taglabel.off').length).toBe(0);
    const allTag2 = overlay.querySelector('[data-bs-side="all"]') as HTMLElement;
    expect(allTag2.classList.contains('on')).toBe(true);
    closeOverlay();
  });
});

describe('面板拖拽缩放 + 尺寸记忆（ADR-0084/0094）', () => {
  beforeEach(() => {
    resetObsidianMocks();
    resetBookshelfState();
    // 未配置目录时走引导卡（ADR-0274）；本文件验的是「已配好书库」的墙体行为
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' }) as never);
    clearNotices();
    document.body.innerHTML = '';
  });
  afterEach(() => {
    unloadBookshelf(); // 卸载走 closeOverlay 单口：缩放句柄随面板销毁摘除
    document.body.innerHTML = '';
  });

  it('有记忆值时打开即套用内联宽高（挂载 load 恢复口径，同 clipbook）', async () => {
    setSettingsProvider(() => ({ bookshelfPanelWidth: 900, bookshelfPanelHeight: 640 }) as never);
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const panel = document.querySelector('.bz-bs-panel') as HTMLElement;
    expect(panel.style.width).toBe('900px');
    expect(panel.style.height).toBe('640px');
  });

  it('0 = 未拖过 → 不写内联尺寸（走 CSS 默认，persist 语义）', async () => {
    setSettingsProvider(() => ({}) as never);
    const { vault, app } = seedVault();
    await openPanel(vault, app);
    const panel = document.querySelector('.bz-bs-panel') as HTMLElement;
    expect(panel.style.width).toBe('');
    expect(panel.style.height).toBe('');
  });
});
