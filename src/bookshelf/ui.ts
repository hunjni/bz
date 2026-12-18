/**
 * 书架墙（bookshelf）域 UI 行为层：书脊墙 1:1（issue 218 → 226 定稿；ADR-0104 后 markup 单源 render.ts）。
 *
 * markup/视图口径/装箱全部出自 ./render.ts（含面板骨架、头行标签、排序 segmented、
 * 书脊墙、空态、借书卡、筛选排序管道）；本文件只留：
 *   生命周期（overlay 创建/关闭/resize 防抖）、事件委托、core 服务接线
 *   （uiModal/escManager/notice/mobile/z-order）、皮肤类解析、报告视图内嵌、vault 封面。
 *
 * 布局与视觉基准见 render.ts 头注与 styles.css；窗口缩放防抖重装箱；
 * 移动端同构（窄墙自动多排），无独立移动布局。
 * 皮肤（issue 235 五肤×亮暗）：面板根挂 bz-bs-skin-{id} + bz-bs-mode-{light|dark}；
 * 点「书库」匾 = 移动端关闭出口。
 * 铁律 6：弹窗骨架走组件库 uiModal；墙体系为域独有视觉（styles.css .bz-bs-wall*）。
 */
import type { App } from 'obsidian';
import { TFile } from 'obsidian';
import { escManager, registerPanelEsc, unregisterPanelEsc } from '../core/esc-manager';
import { bindMaskDismiss } from '../core/mask-dismiss';
import { trapPanelFocus } from '../core/ui/focus-trap';
import { allocZ } from '../core/z-order';
import { isMobileEnv } from '../core/mobile';
import { tryGetSettings, panelSizePersist } from '../core/settings-provider';
import { isRemoteSkinReady } from '../core/skin-pack';
import { uiModal, mountIcons, uiResizable, bindFormSubmit, closeAllModals } from '../core/ui';
import { notice } from '../core/notice';
import { esc, iconSpan } from '../core/ui/str';
import { fillBookDouban, fillShelfDouban, bookDepsFromSettings, type DoubanBookCandidate, type DoubanBookInfo } from './douban-fetcher';
import { renderReadingReport, cancelReadingReport, handleReportInteraction, type ReportRenderOptions } from '../reading-report';
import { M, applyDefaultView, type BookshelfItem, type BookshelfView, type SideId, type SortKey } from './state';
import { rebuildItems, resolveFolderPath, resolveBookTag, bookKey, toggleBookFavorite, markBookDone, setBookAbandoned, startBookReading, setBookCategory } from './data'
import { saveBookReview, saveBookRating } from './data';
import { ICON } from './constants';
import { localDayKey } from '../core/utils';
import {
  detailBodyHtml, ctxMenuHtml, labelsHtml, panelHtml, renderWallInto, sortSegHtml, wallLoadingHTML,
  getDisplayItems as pipeDisplay, myScoreText,
} from './render';
import { closeBookNoteModals } from './notes-ui';
import { mountFolderGate } from '../core/folder-setup';
import {
  motionPanelIn, motionPanelOut, motionWallRendered, motionDetailOpen, motionReportEnter,
  motionReportWatch, motionReportStop, motionHeatmapNav, motionYearToggle, motionTeardown,
  motionBusy, type BsWallAction,
} from './motion';

/** 渲染钩子：render.ts 纯层产出的 `<i data-lucide>` 占位由 core setIcon 物化 */
const HOOKS = { mountIcons };

/** 最近一次墙渲染的原因（动效层分档消费；renderWall 读后复位 refresh=静默档）。
 *  各交互点置位：筛选/排序=filter、搜索/清词=search、报告返回=reshelf、缩放重排=layout；
 *  数据自动刷新与冷开默认走 refresh（静默）。首次渲染的 boot 由 motion 层 bootPending 覆盖。 */
let wallAction: BsWallAction = 'refresh';

// ---------- 封面（vault 资源；纯层不可入） ----------

/** 封面资源 URL（vault 路径 → resource URL）；无文件/非图返回 null（借书卡封面用） */
function coverUrl(it: BookshelfItem, app: App): string | null {
  if (!it.cover) return null;
  const f = app.vault.getAbstractFileByPath(it.cover);
  if (f && f instanceof TFile && /\.(png|jpe?g|gif|webp)$/i.test(f.name)) {
    return app.vault.getResourcePath(f);
  }
  return null;
}

/** 坏图回退占位（capture 阶段 error 不冒泡；container 级一次挂载） */
function bindCoverFallback(container: HTMLElement): void {
  if (container.dataset.bsCoverFallbackBound === '1') return;
  container.dataset.bsCoverFallbackBound = '1';
  container.addEventListener('error', (e) => {
    const img = e.target as HTMLElement;
    if (!img || img.tagName !== 'IMG') return;
    const ph = document.createElement('div');
    ph.className = 'bz-bs-d-cover-ph';
    ph.innerHTML = `<i data-lucide="library" class="bz-ic"></i><span>无封面</span>`;
    mountIcons(ph);
    img.replaceWith(ph);
  }, true);
}

// ---------- 渲染（render.ts 胶水：标签/排序/整墙各回各的挂点） ----------

/** 当前展示列表（状态+分类+关键字+排序；读 M）。
 *  深审 arch A1：自 data.ts 迁入——数据层是八处跨域消费的对外 API 面，不该源级
 *  依赖渲染纯层（store→ui 逆向边）；显式入参的纯管道在 shared.ts，读 M 的状态
 *  包装归 ui 层（本域唯一消费方）。 */
function getDisplayItems(): BookshelfItem[] {
  return pipeDisplay(M.items, { side: M.side, catFilter: M.catFilter, q: M.searchKeyword, sortMode: M.sortMode });
}

/** 展示列表签名（滚位保持判定用）：条目 id 序列 + 状态（影响分区归属）。
 *  刻意不含 progress 等数字——读书中后台落盘只动进度/划线数，墙的形状没变，
 *  滚位应保持（深审 eff E4 主症状）；筛选/排序/增删才会变签名。 */
function displaySignature(): string {
  return getDisplayItems().map((it) => `${it.file?.path ?? it.epubVaultPath}:${it.status}`).join('|');
}

/** 上次整墙渲染的展示签名（滚位保持判定；深审 eff E4：自动刷新/重装箱不再把
 *  用户滚到一半的墙打回顶——同签名渲染前记实时滚位、渲染后写回） */
let lastWallSig = '';

function renderWall(): void {
  const overlay = M.currentOverlay;
  if (!overlay) return;
  const shelf = overlay.querySelector('#bz-bs-shelf') as HTMLElement | null;
  if (!shelf) return;
  // 书库目录没配 → 墙区给引导态（空墙不等于"一本都没收"）
  if (mountFolderGate(shelf, 'bookshelf', closeOverlay)) return;
  const sig = displaySignature();
  const room = shelf.closest('.bz-bs-room') as HTMLElement | null;
  const hint = overlay.querySelector('#bz-bs-hint') as HTMLElement | null;
  // 渲染前取用户实时滚位（innerHTML 重建会瞬时塌陷内容高度，浏览器把 scrollTop clamp 回 0）
  const prevScroll = room ? room.scrollTop : 0;
  const keepScroll = sig === lastWallSig;
  // 动效层：墙编排进行中且展示签名未变（他侧 iframe 重灌种子/落盘触发的自动刷新）→
  // 跳过本次换血，别把正在演的码墙打断；数据真变（签名变）照常渲染
  if (keepScroll && motionBusy()) return;
  renderWallInto(shelf, {
    hint,
    all: M.items,
    list: getDisplayItems(),
    q: M.searchKeyword,
    emptyFolder: resolveFolderPath(),
    emptyTag: resolveBookTag(),
    view: { side: M.side, catFilter: M.catFilter },
    hooks: HOOKS,
  });
  lastWallSig = sig;
  if (room && keepScroll) room.scrollTop = prevScroll;
  // 动效层：按渲染原因分档编排（boot 消费 / 各档快排 / 静默 diff），读完即复位
  motionWallRendered(overlay, shelf, hint, wallAction);
  wallAction = 'refresh';
}

/** 头行标签 + 排序 seg（labels 只依赖 items/side/catFilter、seg 只依赖 sortMode——
 *  搜索键入只刷墙不重刷这两块，深审 eff E4 重刷收口） */
function renderChrome(): void {
  const overlay = M.currentOverlay;
  if (!overlay) return;
  const labels = overlay.querySelector('#bz-bs-labels') as HTMLElement | null;
  if (labels) labels.innerHTML = labelsHtml(M.items, M.side, M.catFilter);
  const seg = overlay.querySelector('#bz-bs-sortseg') as HTMLElement | null;
  if (seg) seg.innerHTML = sortSegHtml(M.sortMode);
}

function renderAll(_app?: unknown): void {
  renderChrome();
  renderWall();
}
export { renderAll };

// ---------- 搜索关键字回写（报告筛选回墙预填口径不变） ----------

function syncSearchInputs(): void {
  const input = M.currentOverlay?.querySelector('#bz-bs-dsearch') as HTMLInputElement | null;
  if (!input) return;
  input.value = M.searchKeyword;
  // 尾 ✕ 显隐随词同步（报告筛选回墙预填路径）
  const clearBtn = M.currentOverlay?.querySelector('[data-bs-search-clear]') as HTMLElement | null;
  if (clearBtn) clearBtn.hidden = !input.value.trim();
}

// ---------- 面板内视图（报告内嵌化：命令 bz-reading-report-open 专用，墙面无入口） ----------

/** 渲染报告视图内容区（挂载点 .bz-rr-content；extraOpts 供自动刷新路径降档） */
function startReportRender(app: App, extraOpts: ReportRenderOptions = {}): void {
  const container = M.currentOverlay?.querySelector('.bz-rr-content') as HTMLElement | null;
  if (!container) return;
  // 动效层：分片渲染观察（silent 自动刷新档静默换血不播）；在途旧演出一并撤
  motionReportStop();
  motionReportWatch(container, extraOpts.silent);
  renderReadingReport(container, app, {
    onFilter: (kind, value) => applyReportFilter(app, kind, value),
    onBack: () => showView(app, 'shelf'),
    ...extraOpts,
  });
}

/** 报告点作者/分类行 → 切回书脊墙并预填筛选（renderAll 由 showView shelf 分支统一兜底） */
function applyReportFilter(app: App, kind: 'author' | 'category', value: string): void {
  if (!value) return;
  if (kind === 'author') {
    M.searchKeyword = value;
    M.catFilter = 'all';
  } else {
    M.catFilter = value;
    M.searchKeyword = '';
  }
  syncSearchInputs();
  showView(app, 'shelf');
}

/**
 * 面板内切换视图（报告视图启动分片渲染；离开视图作废在途渲染）。
 * 深审 func F1/ui F1+F2：shelf 分支统一 renderAll 兜底——冷开报告后「返回书库」
 * 墙位永挂加载占位、报告存续期间数据变化回墙显旧墙，都是「showView 只切容器
 * 不重画墙」的同根缺陷；视图切换收口到本函数单口后，goto-shelf/报告筛选回墙/
 * continueReading 热切三路一并覆盖（changed 时 cancelReadingReport 语义不变）。
 */
function showView(app: App, view: BookshelfView): void {
  const changed = M.view !== view;
  M.view = view;
  paintViewContainers();
  if (view === 'report') {
    // 动效层：报告视图翻出一页（冷开报告在此消费 boot，回墙走快档不重播首屏）
    motionReportEnter(M.currentOverlay?.querySelector('.bz-bs-view-report') as HTMLElement | null);
    startReportRender(app);
  } else {
    if (changed) {
      cancelReadingReport();
      motionReportStop();
      wallAction = 'reshelf'; // 动效层：报告返回书库 → 墙快速码回
    }
    renderAll();
  }
}
export { showView };

/** 打开报告视图（命令 bz-reading-report-open；面板未开先开面板） */
export function openReportView(app: App): void {
  if (!M.currentOverlay) {
    M.view = 'report';
    applyDefaultView();
    createOverlay(app);
  } else {
    showView(app, 'report');
  }
}

/**
 * 报告视图存续期间书库数据变化 → 自动重算只更新报告内容区。
 * 深审 RR-A2/RR-F2：自动刷新走 silent 档——不弹 progress/success toast、保留翻月游标/
 * 年卡展开/滚位（手动入口 showView('report') 保持满配重渲语义）。
 */
export function refreshReportView(app: App): void {
  if (M.view === 'report' && M.currentOverlay) startReportRender(app, { silent: true });
}

/** 视图容器显隐（书脊墙 / 报告内容区互斥） */
function paintViewContainers(): void {
  const overlay = M.currentOverlay;
  if (!overlay) return;
  overlay.querySelector('.bz-bs-view-shelf')?.classList.toggle('active', M.view === 'shelf');
  overlay.querySelector('.bz-bs-view-report')?.classList.toggle('active', M.view === 'report');
}

// ---------- 借书卡详情（issue 223：纯展示只读——不允许编辑/删除） ----------

let detailModalClose: (() => void) | null = null;

/** 关闭本域浮层弹窗（详情 + 读书笔记；closeOverlay 调用） */
function closeDomainModals(): void {
  closeBookNoteModals();
  if (detailModalClose) { detailModalClose(); detailModalClose = null; }
}

/** 跳回原文继续读：md 书 / EPUB 都走 openLinkText（Weave 注册了 epub 处理器，落回上次阅读位置）；
 *  原型壳的 workspace.openLinkText 是 no-op 桩，两侧同语义 */
function continueBook(app: App, it: BookshelfItem): void {
  const target = it.isEpub ? it.epubVaultPath : it.file?.path;
  if (!target) { notice('找不到这本书的文件', 'warning'); return; }
  closeDomainModals();
  closeOverlay();
  void app.workspace.openLinkText(target, '', true);
}

/** 开始阅读（ADR-0290）：未读书先记起读（md 补写 readingDate=今天并翻在读；EPUB 无需写，
 *  Weave 报进度自动派生），随后跳回原文——借书卡「开始阅读」钮与书脊菜单「开始阅读」项同走此口 */
function openOrStart(app: App, it: BookshelfItem): void {
  void Promise.resolve(startBookReading(app, it))
    .catch(() => notice('起读日期没写成，书目笔记可能被占用了', 'warning'))
    .then(() => continueBook(app, it));
}

/** 借书卡（issue 223 只读版：pull-note + 纸卡双栏 + 台账 + 静态进度条 + 批注密度条 + 印章；
 *  markup 走 render.ts detailBodyHtml，本层只负责封面资源与 uiModal 壳）。
 *  深审 ui F8（issue 223 拍板保留项补齐）：补「× 关闭」钮——移动端无 ESC、遮罩只剩
 *  16px 精确命中；同批传 title 给 uiModal，dialog 有可读名（aria-label 随 head 透出）。
 *  ADR-0287 在「纯只读」上开两口：珍藏钮（原位翻转标签 + 墙重挂星标）、标记读完
 *  （只给在读 md 书；关卡 + 墙重排——书从在读组沉入已读区，弹窗台账就地作废）。
 *  动效层：spine = 被点的书脊（抽书演出用；非点击路径传 null 只演摊卡）。 */
function openBookDetail(it: BookshelfItem, app: App, spine?: HTMLElement | null): void {
  const body = document.createElement('div');
  body.className = 'bz-bs-detail';
  body.innerHTML = detailBodyHtml(it, coverUrl(it, app));
  const { popup, close } = uiModal({
    content: body,
    maxWidth: 640,
    head: false,
    title: `书籍详情：${it.title}`,
    className: `bz-bs-d-popup ${bsSkinClass()}`,
    onClose: () => { detailModalClose = null; },
  });
  detailModalClose = close;
  popup.querySelector('[data-bs-d-close]')?.addEventListener('click', () => {
    if (detailModalClose === close) detailModalClose = null;
    close();
  });
  popup.querySelector('[data-bs-d-continue]')?.addEventListener('click', () => openOrStart(app, it));
  // 珍藏（ADR-0289）：设为珍藏先弹必填理由框（预填旧理由）；取消珍藏直执行不弹框。
  // 落盘（bookshelf.json 串行队列）→ 内存翻转 → 按钮原位换标签 + 墙静默重挂星标
  const favBtn = popup.querySelector('[data-bs-d-fav]');
  const favFlush = (next: { favorite: boolean; favReason: string | null }) => {
    it.favorite = next.favorite;
    it.favReason = next.favReason;
    favBtn?.classList.toggle('on', next.favorite);
    const label = favBtn?.querySelector('span');
    if (label) label.textContent = next.favorite ? '已珍藏' : '珍藏';
    favBtn?.setAttribute('title', next.favorite ? '取消珍藏' : '收藏为好书');
    renderAll();
  };
  favBtn?.addEventListener('click', () => {
    if (it.favorite) {
      void toggleBookFavorite(app, bookKey(it))
        .then(favFlush)
        .catch(() => notice('珍藏标记没写成，再点一次试试', 'warning'));
      return;
    }
    openReasonDialog('珍藏理由', it.favReason || '', (reason) => {
      void toggleBookFavorite(app, bookKey(it), reason)
        .then(favFlush)
        .catch(() => notice('珍藏标记没写成，再点一次试试', 'warning'));
    });
  });
  /* 写书评（2026-12-06 用户拍板；2026-12-18 起书脊菜单共用同一编辑器）：textarea 弹窗
     （预填已有书评；已读书带顺手打分星行）→ 存 bookReview（+选了星时同步评分）→ 借书卡
     引文/评分行原位换字。镜像已改「只填空」不会顶掉这里写的内容。 */
  popup.querySelector('[data-bs-d-review]')?.addEventListener('click', () => {
    openReviewDialog(app, it, (review) => {
      const qEl = popup.querySelector('.bz-bs-d-quote');
      if (qEl) {
        qEl.classList.toggle('dim', !review);
        qEl.textContent = review ? `“${review}”` : '——尚无书评——';
      }
      const cell = popup.querySelector('.bz-bs-d-myscore');
      if (cell) cell.textContent = myScoreText(it.myScore);
      const scoreLabel = popup.querySelector('[data-bs-d-score] span');
      if (scoreLabel) scoreLabel.textContent = it.myScore ? '改评分' : '打分';
    });
  });
  // 打分（ADR-0315）：仅已读出钮（shared.ts 裁剪）；十星弹窗存完台账行/按钮原位换字
  popup.querySelector('[data-bs-d-score]')?.addEventListener('click', () => {
    openScoreDialog(app, it, () => {
      const cell = popup.querySelector('.bz-bs-d-myscore');
      if (cell) cell.textContent = myScoreText(it.myScore);
      const label = popup.querySelector('[data-bs-d-score] span');
      if (label) label.textContent = it.myScore ? '改评分' : '打分';
    });
  });
  // 标记读完：写 frontmatter（completionDate + progress=100，内存先行同步改）→ 关卡 + 墙重排
  popup.querySelector('[data-bs-d-done]')?.addEventListener('click', () => {
    void markBookDone(app, it)
      .then((ok) => {
        if (!ok) { notice('只有书库里的在读 md 书能这样标读完', 'warning'); return; }
        notice('已标读完，归入「已读」');
        if (detailModalClose === close) detailModalClose = null;
        close();
        renderAll();
      })
      .catch(() => notice('读完标记没写成，书目笔记可能被占用了', 'warning'));
  });
  // 豆瓣补全（ADR-0291）：缺失才填可重复补；成功后关卡（静态台账就地作废）+ 墙刷新
  popup.querySelector('[data-bs-d-douban]')?.addEventListener('click', () => {
    if (detailModalClose === close) detailModalClose = null;
    close();
    fillOne(app, it);
  });
  bindCoverFallback(popup);
  motionDetailOpen(popup, spine && spine.isConnected ? spine : null);
}

// ---------- 书脊右键/长按菜单（ADR-0288；diary 便签菜单同款范式） ----------
// 桌面 contextmenu + 触屏 500ms 长按。菜单是挂面板 overlay 的小浮层（非铺满层，遮罩命中
// 判据不受扰）；关闭走 document pointerdown 捕获（diary 同款）——pointerdown 在长按前已发，
// 菜单不会被同一手势的收尾事件秒关。三项动作全部复用既有写链路（珍藏/标记读完/continueBook），
// 不新增落盘逻辑。

let ctxMenuEl: HTMLElement | null = null;
let ctxLongPressTimer: ReturnType<typeof setTimeout> | null = null;
let ctxLongPressPos: { x: number; y: number } | null = null;
/** 长按成立后吞掉下一记书脊 click（防抬手合成点击又开出借书卡） */
let ctxSuppressNextSpineClick = false;

function closeCtxMenu(): void {
  if (ctxMenuEl) {
    ctxMenuEl.remove();
    ctxMenuEl = null;
  }
}

/** 找菜单所属条目（书脊 data-bs-id 回查，与借书卡同一判定） */
function findItemById(id: string, epub: boolean): BookshelfItem | null {
  return M.items.find((x) => (epub ? x.epubVaultPath === id : x.file?.path === id)) || null;
}

function openCtxMenu(app: App, it: BookshelfItem, x: number, y: number): void {
  const overlay = M.currentOverlay;
  if (!overlay) return;
  closeCtxMenu();
  const menu = document.createElement('div');
  menu.className = 'bz-bs-ctx';
  menu.innerHTML = ctxMenuHtml(it);
  overlay.appendChild(menu);
  ctxMenuEl = menu;
  // 夹在窗口内（diary 同款双边界钳）
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  menu.style.left = `${Math.max(10, Math.min(x, window.innerWidth - mw - 10))}px`;
  menu.style.top = `${Math.max(10, Math.min(y, window.innerHeight - mh - 10))}px`;
  mountIcons(menu);
  menu.querySelector('[data-bs-ctx="done"]')?.addEventListener('click', () => {
    closeCtxMenu();
    void markBookDone(app, it)
      .then((ok) => {
        if (!ok) { notice('只有书库里的在读 md 书能这样标读完', 'warning'); return; }
        notice('已标读完，归入「已读」');
        renderAll();
      })
      .catch(() => notice('读完标记没写成，书目笔记可能被占用了', 'warning'));
  });
  menu.querySelector('[data-bs-ctx="fav"]')?.addEventListener('click', () => {
    closeCtxMenu();
    if (it.favorite) {
      // 撤销动作不弹理由框（ADR-0289 口径对称：正面动作收理由、撤销直执行）
      void toggleBookFavorite(app, bookKey(it))
        .then((next) => {
          it.favorite = next.favorite;
          it.favReason = next.favReason;
          notice('已取消珍藏');
          renderAll();
        })
        .catch(() => notice('珍藏标记没写成，再点一次试试', 'warning'));
      return;
    }
    openReasonDialog('珍藏理由', it.favReason || '', (reason) => {
      void toggleBookFavorite(app, bookKey(it), reason)
        .then((next) => {
          it.favorite = next.favorite;
          it.favReason = next.favReason;
          notice('已珍藏');
          renderAll();
        })
        .catch(() => notice('珍藏标记没写成，再点一次试试', 'warning'));
    });
  });
  // 写书评（2026-12-18 菜单入口）：与借书卡同一编辑器；EPUB 无此项（ctxMenuHtml 已裁剪）。
  // 菜单侧存完不重渲——墙面不展示书评，无显示面可刷
  menu.querySelector('[data-bs-ctx="review"]')?.addEventListener('click', () => {
    closeCtxMenu();
    openReviewDialog(app, it);
  });
  // 打分（ADR-0315 菜单入口）：与借书卡同一弹窗；仅已读出项（ctxMenuHtml 已裁剪）。
  // 菜单侧存完不重渲——墙面不展示评分
  menu.querySelector('[data-bs-ctx="score"]')?.addEventListener('click', () => {
    closeCtxMenu();
    openScoreDialog(app, it);
  });
  // 中途弃读（在读 → 弃读）：必填理由弹窗；弃读书菜单是「改回在读」撤销，不弹框
  menu.querySelector('[data-bs-ctx="abandon"]')?.addEventListener('click', () => {
    closeCtxMenu();
    openReasonDialog('弃读理由', it.abandonedReason || '', (reason) => {
      void setBookAbandoned(app, bookKey(it), true, reason)
        .then(() => {
          it.status = '弃读';
          it.abandonedDate = localDayKey(Date.now());
          it.abandonedReason = reason;
          notice('已记中途弃读');
          renderAll();
        })
        .catch(() => notice('弃读标记没写成，再点一次试试', 'warning'));
    });
  });
  menu.querySelector('[data-bs-ctx="unabandon"]')?.addEventListener('click', () => {
    closeCtxMenu();
    void setBookAbandoned(app, bookKey(it), false)
      .then(() => {
        it.abandonedDate = null;
        it.abandonedReason = null;
        it.status = rederiveStatus(it);
        notice('已改回在读');
        renderAll();
      })
      .catch(() => notice('改回在读没写成，再点一次试试', 'warning'));
  });
  menu.querySelector('[data-bs-ctx="douban"]')?.addEventListener('click', () => {
    closeCtxMenu();
    fillOne(app, it);
  });
  menu.querySelector('[data-bs-ctx="category"]')?.addEventListener('click', () => {
    closeCtxMenu();
    openCategoryDialog(app, it);
  });
  menu.querySelector('[data-bs-ctx="open"]')?.addEventListener('click', () => {
    closeCtxMenu();
    openOrStart(app, it);
  });
}

/** 弃读撤销后的状态重derive（标记只在内存里动过，盘上派生基据未变——按原口径还原） */
function rederiveStatus(it: BookshelfItem): string {
  if (it.completionDate) return '已读';
  if (it.isEpub) return it.progress > 0 ? '在读' : '未读';
  return it.readingDate ? '在读' : '未读';
}

// ---------- 理由弹窗（ADR-0289：珍藏/弃读的必填理由收口；collect 域 textarea 弹窗同款范式） ----------

/** 理由输入框（珍藏/弃读必填；书评走 required=false 选填）：穿本域皮（bz-bs-reason-popup
 *  + 书架墙肤类），必填时空值确认钮置灰、选填时空值照常落笔（撤评通道）；预填旧理由
 *  便于修改；Ctrl/⌘+Enter 提交（textarea 单行回车换行不拦，core bindFormSubmit）。
 *  「取消珍藏」「改回在读」这类撤销动作不走本框——正面动作收理由、撤销直执行。 */
function openReasonDialog(title: string, initial: string, onConfirm: (reason: string) => void, placeholder = '写一句理由（必填）——为什么珍藏 / 为什么读不下去', required = true): void {
  const body = document.createElement('div');
  body.className = 'bz-bs-reason';
  const label = document.createElement('div');
  label.className = 'bz-bs-reason-label';
  label.textContent = title;
  const area = document.createElement('textarea');
  area.className = 'bz-bs-reason-area';
  area.rows = 4;
  area.placeholder = placeholder;
  area.value = initial;
  body.appendChild(label);
  body.appendChild(area);
  const foot = document.createElement('div');
  foot.className = 'bz-bs-reason-foot';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'bz-bs-reason-btn';
  cancel.textContent = '取消';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'bz-bs-reason-btn primary';
  ok.textContent = '落笔';
  foot.appendChild(cancel);
  foot.appendChild(ok);
  body.appendChild(foot);

  const { popup, close } = uiModal({
    content: body,
    maxWidth: 480,
    head: true,
    title,
    className: `bz-bs-reason-popup ${bsSkinClass()}`,
  });
  const sync = () => { ok.disabled = required && !area.value.trim(); };
  area.addEventListener('input', sync);
  sync();
  const submit = () => {
    const reason = area.value.trim();
    if (required && !reason) return;
    close();
    onConfirm(reason);
  };
  ok.addEventListener('click', submit);
  cancel.addEventListener('click', () => close());
  bindFormSubmit(popup, submit);
  area.focus();
}

/** 书评编辑弹窗（借书卡 + 书脊菜单共用，2026-12-18 抽口）：textarea + 可选十星行——
 *  星行**只给已读书**显示（ADR-0315 打分资格口径不变），落笔时书评与评分一起存；
 *  不选星/再点同星取消 = 只存书评不动已有评分（撤分走打分弹窗）。预填旧评；空值落笔 =
 *  撤评（兑现 placeholder 文案承诺）。落盘 saveBookReview（md→frontmatter、EPUB→标记表）
 *  + 选了星时同步 saveBookRating；成功后 notice + onSaved（借书卡原位换引文/评分行，
 *  菜单侧不传——墙面不展示书评/评分）。 */
function openReviewDialog(app: App, it: BookshelfItem, onSaved?: (review: string) => void): void {
  let selected = it.myScore ?? 0;
  const canScore = it.status === '已读';
  const body = document.createElement('div');
  body.className = 'bz-bs-reason';
  const label = document.createElement('div');
  label.className = 'bz-bs-reason-label';
  label.textContent = '书评';
  const area = document.createElement('textarea');
  area.className = 'bz-bs-reason-area';
  area.rows = 4;
  area.placeholder = '写书评（贴到藏书票上；清空并保存 = 撤下书评）';
  area.value = it.bookReview || '';
  body.appendChild(label);
  body.appendChild(area);
  const stars: HTMLElement[] = [];
  let num: HTMLElement | null = null;
  if (canScore) {
    const scoreBlock = document.createElement('div');
    scoreBlock.className = 'bz-bs-score';
    const row = document.createElement('div');
    row.className = 'bz-bs-score-row';
    num = document.createElement('div');
    num.className = 'bz-bs-score-num';
    const paint = () => {
      stars.forEach((b, i) => b.classList.toggle('on', i < selected));
      if (num) num.textContent = selected ? `顺手打分：${selected} / 10` : '顺手打分：不打';
    };
    for (let k = 1; k <= 10; k++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'bz-bs-score-star';
      b.title = `${k} 分`;
      b.innerHTML = iconSpan(ICON.fav);
      b.addEventListener('click', () => {
        selected = selected === k ? 0 : k; // 再点同星取消——这次落笔不动评分
        paint();
      });
      stars.push(b);
      row.appendChild(b);
    }
    paint();
    scoreBlock.appendChild(row);
    scoreBlock.appendChild(num);
    body.appendChild(scoreBlock);
  }
  const foot = document.createElement('div');
  foot.className = 'bz-bs-reason-foot';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'bz-bs-reason-btn';
  cancel.textContent = '取消';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'bz-bs-reason-btn primary';
  ok.textContent = '落笔';
  foot.appendChild(cancel);
  foot.appendChild(ok);
  body.appendChild(foot);

  const { popup, close } = uiModal({
    content: body,
    maxWidth: 480,
    head: true,
    title: '书评',
    className: `bz-bs-reason-popup ${bsSkinClass()}`,
  });
  mountIcons(popup);
  const submit = () => {
    const review = area.value.trim();
    void (async () => {
      const okReview = await saveBookReview(app, it, review);
      if (!okReview) { notice('这本书没有能落书评的地方', 'warning'); return; }
      if (canScore && selected > 0 && selected !== it.myScore) {
        const okScore = await saveBookRating(app, it, selected);
        if (!okScore) notice('评分没写成——只有读完的书能打分', 'warning');
      }
      notice(review ? '书评已贴到藏书票上' : '书评已清空', 'success');
      close();
      onSaved?.(review);
    })().catch(() => notice('书评没写成，再试一次', 'warning'));
  };
  ok.addEventListener('click', submit);
  cancel.addEventListener('click', () => close());
  bindFormSubmit(popup, submit);
  area.focus();
}

/** 打分弹窗（ADR-0315）：十星点选（穿本域皮 bz-bs-reason-popup + 书架墙肤类）——点星高亮
 *  预览、「落笔」存 1~10、「撤分」清空回未打分。十星本体用 lucide star（ICON.score 的
 *  star-half 只给入口钮，与珍藏 star 区分语义）。仅已读入口（借书卡/菜单两侧已裁剪，
 *  saveBookRating 数据面再兜底）；存完借书卡原位换字由 onSaved 负责。 */
function openScoreDialog(app: App, it: BookshelfItem, onSaved?: () => void): void {
  let selected = it.myScore ?? 0;
  const body = document.createElement('div');
  body.className = 'bz-bs-score';
  const label = document.createElement('div');
  label.className = 'bz-bs-score-title';
  label.textContent = `《${it.title}》`;
  const row = document.createElement('div');
  row.className = 'bz-bs-score-row';
  const num = document.createElement('div');
  num.className = 'bz-bs-score-num';
  const stars: HTMLElement[] = [];
  const paint = () => {
    stars.forEach((b, i) => b.classList.toggle('on', i < selected));
    num.textContent = selected ? `${selected} / 10` : '未打分';
  };
  for (let k = 1; k <= 10; k++) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'bz-bs-score-star';
    b.title = `${k} 分`;
    b.innerHTML = iconSpan(ICON.fav); // 十星本体就是 star 形（填充态靠 .on 着色）
    b.addEventListener('click', () => {
      selected = k;
      paint();
      syncFoot();
    });
    stars.push(b);
    row.appendChild(b);
  }
  paint();
  body.appendChild(label);
  body.appendChild(row);
  body.appendChild(num);
  const foot = document.createElement('div');
  foot.className = 'bz-bs-reason-foot';
  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'bz-bs-reason-btn';
  clearBtn.textContent = '撤分';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'bz-bs-reason-btn primary';
  ok.textContent = '落笔';
  const syncFoot = () => {
    ok.disabled = !selected;
    clearBtn.disabled = !it.myScore && !selected;
  };
  syncFoot();
  foot.appendChild(clearBtn);
  foot.appendChild(ok);
  body.appendChild(foot);

  const { popup, close } = uiModal({
    content: body,
    maxWidth: 420,
    head: true,
    title: it.myScore ? '改评分' : '打分',
    className: `bz-bs-reason-popup ${bsSkinClass()}`,
  });
  mountIcons(popup);
  const fail = () => notice('只有读完的书能打分', 'warning');
  ok.addEventListener('click', () => {
    if (!selected) return;
    void saveBookRating(app, it, selected)
      .then((done) => {
        if (!done) { fail(); return; }
        notice(`已记 ${selected} 分`);
        close();
        onSaved?.();
      })
      .catch(() => notice('评分没写成，再试一次', 'warning'));
  });
  clearBtn.addEventListener('click', () => {
    void saveBookRating(app, it, null)
      .then((done) => {
        if (!done) { fail(); return; }
        notice('评分已撤');
        close();
        onSaved?.();
      })
      .catch(() => notice('评分没写成，再试一次', 'warning'));
  });
}

// ---------- 分类调整对话框（ADR-0292） ----------

/** 分类调整：已有分类作点选块（按册数降序，排除「未分类」——那是无分类的展示态不是分类），
 *  自定义输入优先（输入非空时忽略块选）；保存走 setBookCategory（md frontmatter /
 *  EPUB BsMark.userCategory，用户手选覆盖一切派生），内存同步 + 墙重排（书挪分区）。 */
function openCategoryDialog(app: App, it: BookshelfItem): void {
  const counts = new Map<string, number>();
  for (const x of M.items) {
    const c = x.category || '未分类';
    if (c === '未分类') continue;
    counts.set(c, (counts.get(c) || 0) + 1);
  }
  const existing = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));

  const body = document.createElement('div');
  body.className = 'bz-bs-cat';
  const tip = document.createElement('div');
  tip.className = 'bz-bs-reason-label';
  tip.textContent = '已有分类（点选）';
  body.appendChild(tip);
  const chips = document.createElement('div');
  chips.className = 'bz-bs-cat-chips';
  body.appendChild(chips);
  const inputTip = document.createElement('div');
  inputTip.className = 'bz-bs-reason-label';
  inputTip.textContent = '自定义分类（输入则优先）';
  body.appendChild(inputTip);
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'bz-bs-cat-input';
  input.placeholder = '输入新分类名';
  body.appendChild(input);
  const foot = document.createElement('div');
  foot.className = 'bz-bs-reason-foot';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'bz-bs-reason-btn';
  cancel.textContent = '取消';
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'bz-bs-reason-btn primary';
  ok.textContent = '保存';
  foot.appendChild(cancel);
  foot.appendChild(ok);
  body.appendChild(foot);

  let picked = '';
  const renderChips = () => {
    chips.innerHTML = existing
      .map(([c, n]) => `<button type="button" class="bz-bs-cat-chip${picked === c ? ' on' : ''}" data-cat="${esc(c)}">${esc(c)}<span class="n">${n}</span></button>`)
      .join('');
  };
  renderChips();
  chips.addEventListener('click', (e) => {
    const chip = (e.target as HTMLElement).closest('[data-cat]') as HTMLElement | null;
    if (!chip) return;
    picked = chip.dataset.cat || '';
    input.value = '';
    sync();
    renderChips();
  });
  input.addEventListener('input', () => {
    if (input.value.trim()) picked = '';
    sync();
    renderChips();
  });
  const sync = () => {
    const custom = input.value.trim();
    ok.disabled = !custom && !picked;
    ok.textContent = custom ? `保存为「${custom}」` : picked ? `归入「${picked}」` : '保存';
  };
  sync();

  const { popup, close } = uiModal({
    content: body,
    maxWidth: 480,
    head: true,
    title: `调整分类：${it.title}`,
    className: `bz-bs-cat-popup ${bsSkinClass()}`,
  });
  const submit = () => {
    const value = input.value.trim() || picked;
    if (!value) return;
    close();
    void setBookCategory(app, it, value)
      .then((okDone) => {
        if (!okDone) { notice('分类没写成，再试一次', 'warning'); return; }
        notice(`分类已调整：「${value}」——${it.title}`);
        renderAll(); // 墙按分类分区重排 + 标签行册数刷新
      })
      .catch(() => notice('分类没写成，书目笔记可能被占用了', 'warning'));
  };
  ok.addEventListener('click', submit);
  cancel.addEventListener('click', () => close());
  input.focus();
}

// ---------- 豆瓣补全（ADR-0291） ----------

/** 补全成功 → 内存条目同步（镜像磁盘「缺失才填」：空位才填、豆瓣链接恒写、分类缺失才回填）。
 *  磁盘落的是豆瓣侧的值，内存条目不同步的话墙与借书卡要等下一次 rebuild 才见新数据。 */
function syncDoubanToItem(it: BookshelfItem, info: DoubanBookInfo): void {
  if (!it.publisher && info.press) it.publisher = info.press;
  if (!it.pubDate && info.pubDate) it.pubDate = info.pubDate;
  if (!it.translator && info.translator) it.translator = info.translator;
  if (!it.isbn && info.isbn) it.isbn = info.isbn;
  if (!it.doubanScore && info.score) it.doubanScore = info.score;
  if (!it.doubanCount && info.scoreCount) it.doubanCount = info.scoreCount;
  it.doubanUrl = info.url; // 恒写
  if ((!it.category || it.category === '未分类') && info.category) it.category = info.category;
  // 页数（number 字段）：md 书 frontmatter 页数缺失才写，内存同步同口径
  if (!it.pages && info.pages) it.pages = parseInt(info.pages, 10) || 0;
}

/** 补全成功 → 自动重开借书卡：新台账当场可见（出版社/评分/分类落了哪些一目了然），
 *  不让用户「显示成功但不知道写了啥」。spine 传 null——renderAll 后旧书脊节点已换血。 */
function showFilledDetail(app: App, it: BookshelfItem): void {
  if (!M.currentOverlay) return;
  openBookDetail(it, app, null);
}

/** 豆瓣补全单本流程：检索 → 唯一命中直抓 / 多候选弹确认 → 详情 → 写回 → 内存同步 +
 *  重开借书卡展示新台账。借书卡钮与书脊菜单项同走此口。 */
function fillOne(app: App, it: BookshelfItem, sid?: string): void {
  const deps = bookDepsFromSettings(app);
  notice(it.doubanUrl ? '正在重新补全（缺失才填，手工值不动）…' : '正在从豆瓣检索…');
  void fillBookDouban(app, it, deps, sid)
    .then((r) => {
      if (r.ok) {
        syncDoubanToItem(it, r.info);
        const landed: string[] = [];
        if (r.info.score) landed.push(`评分 ${r.info.score}`);
        if (r.info.press) landed.push(r.info.press);
        if (r.info.pubDate) landed.push(r.info.pubDate);
        if (r.info.category) landed.push(`分类「${r.info.category}」`);
        notice(`豆瓣信息已写入：${it.title}${landed.length ? '（' + landed.join(' · ') + '）' : ''}`);
        renderAll(); // 墙刷新（分类分区/统计标签行同步）
        showFilledDetail(app, it); // 重开借书卡——新台账当场可查
        return;
      }
      if (r.reason === 'ambiguous') {
        openDoubanCandidateDialog(app, it, r.candidates);
        return;
      }
      const msg = r.reason === 'blocked'
        ? '豆瓣风控拦截，等一两分钟再试；设置 → AI → 数据源凭据里配「豆瓣 Cookie」能显著提高成功率（书库与影院共用）'
        : r.reason === 'notfound'
          ? '豆瓣没检索到这本书（换个书名或核对书名再试）'
          : '网络不通：检查网络连接后重试';
      notice(msg, 'warning');
    })
    .catch(() => notice('豆瓣补全没写成，再试一次', 'warning'));
}

/** 多候选确认弹窗（同名书多版本：列书名/作者/年份/封面缩略，点选即抓） */
function openDoubanCandidateDialog(app: App, it: BookshelfItem, candidates: DoubanBookCandidate[]): void {
  const body = document.createElement('div');
  body.className = 'bz-bs-cand';
  const tip = document.createElement('div');
  tip.className = 'bz-bs-reason-label';
  tip.textContent = '豆瓣命中多个版本，选一本：';
  body.appendChild(tip);
  for (const c of candidates) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'bz-bs-cand-item';
    const pic = document.createElement('img');
    pic.className = 'bz-bs-cand-pic';
    if (c.pic) pic.src = c.pic;
    pic.alt = '';
    const meta = document.createElement('div');
    meta.className = 'bz-bs-cand-meta';
    meta.innerHTML = `<div class="bz-bs-cand-title">${esc(c.title)}</div><div class="bz-bs-cand-sub">${esc(c.author || '佚名')}${c.year ? ' · ' + esc(c.year) : ''}</div>`;
    row.appendChild(pic);
    row.appendChild(meta);
    row.addEventListener('click', () => {
      closeAllModals();
      fillOne(app, it, c.sid);
    });
    body.appendChild(row);
  }
  uiModal({
    content: body,
    maxWidth: 420,
    head: true,
    title: `豆瓣检索：${it.title}`,
    className: `bz-bs-cand-popup ${bsSkinClass()}`,
  });
}

/** 批量补全命令（bz-bookshelf-douban-fill）：全库扫缺豆瓣链接的书，串行 4s 间隔防风控。
 *  同名书多版本的不弹窗（计 skipped 交单本手动）；完成/风控均人话通知。 */
export async function fillShelfDoubanBatch(app: App): Promise<void> {
  if (M.currentOverlay) {
    notice('书库面板开着，先关掉再批量补全', 'warning');
    return;
  }
  await rebuildItems(app);
  const targets = M.items.filter((it) => !it.doubanUrl);
  if (targets.length === 0) {
    notice('全馆的书都有豆瓣信息了，无需补全');
    return;
  }
  notice(`开始批量补全豆瓣信息（${targets.length} 本，串行防风控，可继续用 Obsidian 干别的）`);
  let lastNotice = 0;
  const deps = bookDepsFromSettings(app);
  const r = await fillShelfDouban(app, targets, deps, (done, total, title) => {
    if (title && done > 0 && done % 5 === 0 && Date.now() - lastNotice > 20000) {
      lastNotice = Date.now();
      notice(`豆瓣补全进度：${done}/${total}`);
    }
  });
  const parts = [`写入 ${r.filled}`];
  if (r.ambiguous) parts.push(`同名多版本 ${r.ambiguous}（单本手动补）`);
  if (r.notfound) parts.push(`没找到 ${r.notfound}`);
  if (r.blocked) parts.push(`被风控 ${r.blocked}`);
  // 收尾重建：批量写的 frontmatter/mark 落进 M.items，下次开面板即见新数据
  await rebuildItems(app);
  notice(`豆瓣批量补全完成：${parts.join('，')}`);
}

/** 面板内书脊菜单事件（contextmenu + 长按计时），随 createOverlay 挂、closeOverlay 摘 */
function bindSpineCtxMenu(overlay: HTMLElement, app: App): void {
  // 桌面右键
  overlay.addEventListener('contextmenu', (e) => {
    const spine = (e.target as HTMLElement).closest('[data-bs-id]') as HTMLElement | null;
    if (!spine || M.view !== 'shelf') return;
    e.preventDefault();
    const it = findItemById(spine.dataset.bsId || '', spine.dataset.bsEpub === '1');
    if (!it) return;
    openCtxMenu(app, it, e.clientX, e.clientY);
  });
  // 触屏长按 500ms（diary 同款：touchmove 超 12px 视为滚动取消；end/cancel 清计时）
  overlay.addEventListener(
    'touchstart',
    (ev: TouchEvent) => {
      if (M.view !== 'shelf') return;
      const spine = (ev.target as HTMLElement).closest('[data-bs-id]') as HTMLElement | null;
      const f = ev.touches[0];
      if (!spine || !f) return;
      ctxLongPressPos = { x: f.clientX, y: f.clientY };
      const id = spine.dataset.bsId || '';
      const epub = spine.dataset.bsEpub === '1';
      ctxLongPressTimer = setTimeout(() => {
        ctxLongPressTimer = null;
        ctxSuppressNextSpineClick = true;
        const it = findItemById(id, epub);
        if (it && ctxLongPressPos) openCtxMenu(app, it, ctxLongPressPos.x, ctxLongPressPos.y);
      }, 500);
    },
    { passive: true }
  );
  overlay.addEventListener(
    'touchmove',
    (ev: TouchEvent) => {
      if (!ctxLongPressTimer || !ctxLongPressPos) return;
      const f = ev.touches[0];
      if (f && (Math.abs(f.clientX - ctxLongPressPos.x) > 12 || Math.abs(f.clientY - ctxLongPressPos.y) > 12)) {
        clearTimeout(ctxLongPressTimer);
        ctxLongPressTimer = null;
      }
    },
    { passive: true }
  );
  const cancelLp = () => {
    if (ctxLongPressTimer) clearTimeout(ctxLongPressTimer);
    ctxLongPressTimer = null;
  };
  overlay.addEventListener('touchend', cancelLp, { passive: true });
  overlay.addEventListener('touchcancel', cancelLp, { passive: true });
}

/** 菜单开着时点外面即收（document pointerdown 捕获，diary 同款；面板关闭随 closeOverlay 摘） */
function onDocPointerDownCloseCtx(ev: PointerEvent): void {
  if (ctxMenuEl && !(ev.target as HTMLElement).closest?.('.bz-bs-ctx')) closeCtxMenu();
}

// ---------- 面板皮肤（首套内置 + 四套远端；ADR-0199） ----------

/** 皮肤**已知**取值全集（含远端四套）：只用于取值校验与清单/原型，
 *  **不代表可用**——能不能挂类看 core/skin-pack 的就绪表（本地有文件 + sha256 + 版本区间）。 */
export const KNOWN_SKIN_IDS = ['nordic', 'noir', 'kraft', 'velvet', 'mono'] as const;
type SkinId = (typeof KNOWN_SKIN_IDS)[number];

/** 内置首套（离线兜底：断网/首装/远端未同步时面板落在这里） */
export const BUILTIN_SKIN: SkinId = 'nordic';

/**
 * 取值 → 实际挂的皮肤：**内置首套 ∪ 已就绪的远端皮肤**，其余一律回落首套。
 * 读时回落而不改写设置值（用户的选择留在盘上，远端同步到位后自动恢复）。
 * 不生效的东西不挂类——这是 ADR-0199 决策 6 的核心口径（静默失效比不生效更坏）。
 */
function normalizeSkin(v: unknown): SkinId | string {
  const s = String(v ?? '');
  if (s === BUILTIN_SKIN) return s;
  return isRemoteSkinReady('bookshelf', s) ? s : BUILTIN_SKIN;
}

/** 亮暗模式类（随 Obsidian 主题体；每肤两套变体见 styles.css「亮暗模式变体」节） */
function bsModeClass(): string {
  return document.body.classList.contains('theme-dark') ? 'bz-bs-mode-dark' : 'bz-bs-mode-light';
}

/** 当前皮肤+亮暗模式类（弹窗与面板共用；退役肤/非法值/远端未就绪 读取回落雪松白） */
export function bsSkinClass(): string {
  return `bz-bs-skin-${normalizeSkin((tryGetSettings() as Record<string, unknown>).bookshelfSkin)} ${bsModeClass()}`;
}

/** 皮肤应用：面板根换挂皮肤+模式类（设置行 onChange 热切换；未开面板仅落盘） */
export function applyBookshelfSkin(skin: unknown): void {
  if (!M.currentOverlay) return;
  const panel = M.currentOverlay.querySelector('.bz-bs-panel') as HTMLElement | null;
  if (!panel) return;
  // 按**实际挂上的类**摘（前缀扫描）：远端皮肤数量动态，静态数组列举已不成立（ADR-0199 后果节）
  for (const cls of Array.from(panel.classList)) {
    if (cls.startsWith('bz-bs-skin-') || cls === 'bz-bs-mode-light' || cls === 'bz-bs-mode-dark') {
      panel.classList.remove(cls);
    }
  }
  panel.classList.add(`bz-bs-skin-${normalizeSkin(skin)}`, bsModeClass());
}

// ---------- 主面板创建（书脊墙 1:1 骨架） ----------

/** 窗口缩放防抖重装箱（createOverlay 挂载 / closeOverlay 摘除） */
let wallResizeHandler: (() => void) | null = null;
let wallResizeTimer: ReturnType<typeof setTimeout> | null = null;

/** 主面板桌面缩放边界（ADR-0084）：拖拽下限 / 硬上限，视口 92% 由 uiResizable 逐帧钳 */
const PANEL = { MIN_W: 820, MIN_H: 540, MAX_W: 1440, MAX_H: 960 };
/** 桌面拖动缩放句柄（ADR-0084/0094）：createOverlay 挂 / closeOverlay 摘（面板开关重建型） */
let panelResizeDetach: { flush: () => void; detach: () => void } | null = null;

export function createOverlay(app: App): void {
  const overlay = document.createElement('div');
  overlay.className = 'bz-panel-overlay';
  overlay.style.zIndex = String(allocZ());
  overlay.innerHTML = panelHtml(bsSkinClass());

  document.body.appendChild(overlay);
  M.currentOverlay = overlay;
  // 打开即入焦 + Tab 圈闭（呈报#13 F3+H3 全域范式，core trapPanelFocus 单源；纯接线一行）
  trapPanelFocus(overlay.querySelector<HTMLElement>('.bz-bs-panel') ?? overlay);

  // 单一委托：匾额关闭（移动端）/ 标签筛选 / 排序 / 报告视图交互 / 书脊详情
  // 点遮罩关闭：手势配对判据（core/mask-dismiss）——跨元素松手（弹窗内选字划出）不算点击
  bindMaskDismiss(overlay, closeOverlay);
  overlay.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    // 右上角素圆点关闭钮（issue 582）：≤768px 满屏面板的可见出口（桌面 CSS 藏钮命中不到，命中即收）
    if (t.closest('[data-bs-close]')) {
      closeOverlay();
      return;
    }
    // 移动端关闭出口 = 点「书库」匾收面板（桌面不响应，点面板外/Esc 关）
    if (t.closest('[data-bs-plaque]')) {
      if (isMobileEnv()) closeOverlay();
      return;
    }
    // 空态复位钮（ADR-0293 空态点名批）：一键清状态+分类两组筛选，回到全馆
    if (t.closest('[data-bs-reset-filter]')) {
      M.side = 'all';
      M.catFilter = 'all';
      wallAction = 'filter';
      renderAll();
      return;
    }
    // 状态标签（再点已选 = 回全馆；「全馆」清状态+分类全部筛选——issue 226 修「点了没反应」）
    const side = t.closest('[data-bs-side]') as HTMLElement | null;
    if (side) {
      const id = (side.dataset.bsSide || 'all') as SideId;
      if (id === 'all') {
        M.side = 'all';
        M.catFilter = 'all';
      } else {
        M.side = M.side === id ? 'all' : id;
      }
      wallAction = 'filter';
      renderAll();
      return;
    }
    // 分类标签（与状态正交；再点已选 = 回全馆）
    const cat = t.closest('[data-bs-cat]') as HTMLElement | null;
    if (cat) {
      const name = cat.dataset.bsCat || 'all';
      M.catFilter = name !== 'all' && M.catFilter === name ? 'all' : name;
      wallAction = 'filter';
      renderAll();
      return;
    }
    // 排序三档
    const sortBtn = t.closest('[data-bs-sort]') as HTMLElement | null;
    if (sortBtn) {
      M.sortMode = (sortBtn.dataset.bsSort || 'recent') as SortKey;
      wallAction = 'filter';
      renderAll();
      return;
    }
    // 报告视图内交互（reading-report 域）与返回/预填
    if (M.view === 'report') {
      const rrContent = overlay.querySelector('.bz-rr-content') as HTMLElement | null;
      if (rrContent && handleReportInteraction(rrContent, t)) {
        // 动效层：翻月 = 新月格子波浪点亮；年卡展开 = 12 月柱次第长出（收起不演）
        if (t.closest('[data-rr-hm-prev]') || t.closest('[data-rr-hm-next]')) {
          motionHeatmapNav(rrContent.querySelector('[data-rr-hm-body]'));
        } else {
          const yc = t.closest('[data-rr-year]') as HTMLElement | null;
          if (yc) motionYearToggle(rrContent.querySelector(`[data-rr-year-body="${yc.getAttribute('data-rr-year') || ''}"]`));
        }
        return;
      }
      if (t.closest('[data-rr-goto-shelf]')) { showView(app, 'shelf'); return; }
      const rrAuthor = t.closest('[data-rr-author]') as HTMLElement | null;
      if (rrAuthor) { applyReportFilter(app, 'author', rrAuthor.getAttribute('data-rr-author') || ''); return; }
      const rrCat = t.closest('[data-rr-cat]') as HTMLElement | null;
      if (rrCat) { applyReportFilter(app, 'category', rrCat.getAttribute('data-rr-cat') || ''); return; }
    }
    // 书脊 → 借书卡（长按菜单刚开过则吞掉这一记合成点击，ADR-0288）
    const spine = t.closest('[data-bs-id]') as HTMLElement | null;
    if (spine && M.view === 'shelf') {
      if (ctxSuppressNextSpineClick) { ctxSuppressNextSpineClick = false; return; }
      const epub = spine.dataset.bsEpub === '1';
      const it = M.items.find((x) => epub ? x.epubVaultPath === spine.dataset.bsId : x.file?.path === spine.dataset.bsId);
      if (it) openBookDetail(it, app, spine);
      return;
    }
  });

  // 书脊右键/长按菜单（ADR-0288；随面板开关挂摘，closeOverlay 摘 document 监听）
  bindSpineCtxMenu(overlay, app);
  document.addEventListener('pointerdown', onDocPointerDownCloseCtx, true);

  // 检索（200ms 防抖）：只刷墙不重刷标签/排序（深审 eff E4 重刷收口——labels/seg 不依赖关键字）
  const searchInput = overlay.querySelector('#bz-bs-dsearch') as HTMLInputElement;
  const clearBtn = overlay.querySelector('[data-bs-search-clear]') as HTMLElement | null;
  const syncSearchClear = () => {
    if (clearBtn) clearBtn.hidden = !searchInput.value.trim();
  };
  const clearSearch = () => {
    // RR-U13（残款移交）：报告视图下宿主搜索收窄——隐藏墙不该被无声刷新。
    // EFF-5 已拍板报告态隐藏宿主 chrome（:has() 收起），本守卫是行为层对齐：
    // 消灭「CSS 失配/焦点残留时输入有动静但界面没变化」的假动作
    if (M.view !== 'shelf') return;
    // 清词三件套：取消防抖尾触（防关键词「复活」）+ 清输入与状态 + 只重画墙
    if (M.searchDebounceTimer) clearTimeout(M.searchDebounceTimer);
    M.searchDebounceTimer = null;
    searchInput.value = '';
    M.searchKeyword = '';
    syncSearchClear();
    wallAction = 'filter'; // 动效层：清词回全墙 = 筛选复位快档
    renderWall();
  };
  searchInput.addEventListener('input', () => {
    if (M.view !== 'shelf') return; // RR-U13：报告态零动作（同 clearSearch 守卫口径）
    syncSearchClear();
    if (M.searchDebounceTimer) clearTimeout(M.searchDebounceTimer);
    M.searchDebounceTimer = setTimeout(() => {
      M.searchKeyword = searchInput.value.trim();
      wallAction = 'search'; // 动效层：搜索 = 翻找一拍 + 命中极速码墙
      renderWall();
    }, 200);
  });
  // 深审 eff E2（clipbook 效率#11/#12 定稿范式）：搜索框内 ESC 清词——有词 = 只清词不冒泡
  // （escManager 的 document 层收不到，防「清词变成关整个面板」）；无词放行（关面板语义不变）。
  // RR-U13：报告态放行给 escManager 层序（清词无意义——词是回墙预填态，隐藏框收不到焦点，
  // 此守卫仅纵深）
  searchInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !searchInput.value.trim()) return;
    if (M.view !== 'shelf') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    clearSearch();
  });
  // 效率#12：尾部 ✕ 一键清除（有词才显示）——点 = 清词 + 刷新，焦点留在框内
  clearBtn?.addEventListener('click', () => {
    clearSearch();
    searchInput.focus();
  });
  // 重开残留回写：防「墙被不可见关键字过滤但输入框为空」的排查黑洞
  if (M.searchKeyword) searchInput.value = M.searchKeyword;
  syncSearchClear();

  // 窗口缩放 → 防抖重装箱（墙宽变化）
  wallResizeHandler = () => {
    if (wallResizeTimer) clearTimeout(wallResizeTimer);
    wallResizeTimer = setTimeout(() => {
      wallResizeTimer = null;
      if (M.currentOverlay && M.view === 'shelf') {
        wallAction = 'layout'; // 动效层：几何重排完全静默，不把缩放当筛选播
        renderAll();
      }
    }, 150);
  };
  window.addEventListener('resize', wallResizeHandler);

  // 桌面拖动缩放（ADR-0084）：面板开关重建型，随 createOverlay 挂、closeOverlay 摘；
  // persist 记忆键 bookshelfPanelWidth/Height（ADR-0094，core 工厂读写）
  const bsPanel = overlay.querySelector<HTMLElement>('.bz-bs-panel');
  if (!isMobileEnv() && !panelResizeDetach && bsPanel) {
    panelResizeDetach = uiResizable(bsPanel, {
      minW: PANEL.MIN_W, minH: PANEL.MIN_H,
      maxW: PANEL.MAX_W, maxH: PANEL.MAX_H,
      persist: panelSizePersist('bookshelfPanelWidth', 'bookshelfPanelHeight', PANEL.MIN_W, PANEL.MIN_H),
    });
  }

  mountIcons(overlay);
  paintViewContainers();
  motionPanelIn(overlay); // 动效层：书房灯亮（置位 boot；首屏编排由 rebuild 后的 renderWall 消费）
  // B8：首扫加载态——rebuild 完成前墙位显示占位，防异步读 weave-data 空白闪烁
  const shelf0 = overlay.querySelector('#bz-bs-shelf') as HTMLElement | null;
  if (shelf0) shelf0.innerHTML = wallLoadingHTML();
  // 冷开报告并行先行（深审 RR-F6 + eff 补证）：报告管线自扫全库、不消费 rebuild 产物——
  // 门控对象错位（报告在等一份自己不会用的数据）使冷开报告串行承担两段扫描，rebuild
  // 期间报告区白屏「像没点」；改为报告视图先行渲染（骨架即时出现），rebuild 只供墙数据
  if (M.view === 'report') showView(app, 'report');
  void rebuildItems(app).then(() => {
    if (M.view !== 'report') renderAll();
  });
}

export function closeOverlay(): void {
  const ov = M.currentOverlay;
  if (M.searchDebounceTimer) clearTimeout(M.searchDebounceTimer);
  if (wallResizeTimer) { clearTimeout(wallResizeTimer); wallResizeTimer = null; }
  if (wallResizeHandler) {
    window.removeEventListener('resize', wallResizeHandler);
    wallResizeHandler = null;
  }
  // 书脊菜单（ADR-0288）：document 监听摘除 + 浮层收掉 + 长按计时清零
  document.removeEventListener('pointerdown', onDocPointerDownCloseCtx, true);
  closeCtxMenu();
  if (ctxLongPressTimer) { clearTimeout(ctxLongPressTimer); ctxLongPressTimer = null; }
  ctxSuppressNextSpineClick = false;
  // 桌面缩放随面板销毁摘除（与 createOverlay 成对；detach 内含 flush，防抖尾值不丢）
  panelResizeDetach?.detach();
  panelResizeDetach = null;
  closeDomainModals();
  cancelReadingReport();
  motionTeardown(); // 动效层：动画/循环/观察器/调度一把收（面板销毁前不留永动孤儿）
  if (ov) {
    M.currentOverlay = null;
    // 退场中挡掉指针（防灯灭动画期间再点出孤儿弹窗）；240ms 后由 done 销毁节点
    ov.style.pointerEvents = 'none';
    motionPanelOut(ov, () => ov.remove());
  }
  lastWallSig = '';
}

// ---------- ESC（主面板） ----------

export function registerEscapeHandler(): void {
  registerPanelEsc('bz-bookshelf', () => !!M.currentOverlay, () => closeOverlay());
}

/** 注销 ESC 层（卸载时调用；escManager 层不随插件卸载自动清理） */
export function unregisterEscapeHandler(): void {
  unregisterPanelEsc('bz-bookshelf');
}
