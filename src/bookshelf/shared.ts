/**
 * 书架墙（bookshelf）渲染纯层（ADR-0104 markup 单源；迁法照 belongings 试点批）。
 *
 * 本文件是「原型 × 插件」markup 的唯一事实源：面板骨架/头行标签/排序 segmented/
 * 书脊墙装箱/空态/借书卡 HTML 与筛选排序管道全部出自这里——
 *   - 插件侧：ui.ts 直接 import（事件绑定/core 服务/数据读写留 ui.ts）；
 *   - （旧评审壳曾打成 prototype-render.js 消费同一份，已退役 ADR-0276。）
 * 纯层契约（纯度现为约定）：import 白名单仅 `../core/ui/str`
 * 与域内 constants/types（state 仅 type-only，编译期擦除）。
 * ADR-0105：本文件 = 跨布局共享层（口径计算/管道/借书卡）；布局差异层在 layouts/<布局>/。
 * 域入口仍是 render.ts（聚合共享层与各布局，对外 API 不变）。；禁 obsidian/moment/core 服务/
 * 组件库 barrel；禁模块级可变状态（条目与视图状态显式入参）；图标一律 `<i data-lucide>` 占位，
 * 由各端 mountIcons 物化。窗口缩放墙内标尺以 BsWallScale 显式传递（wallScale() 计算）。
 */
import { esc, iconSpan } from '../core/ui/str';
import { STATUS_COLORS, ICON } from './constants';
import type { BookshelfItem, SideId, SortKey } from './state';

// ---------- 小工具 ----------

/** 状态徽章色（token 引用；数据语义色） */
export function statusColor(status: string): string {
  return STATUS_COLORS[status] || 'var(--bz-text-3)';
}

/** 条目稳定 id（data-bs-* 回查用）；演示数据无 file/epubVaultPath，回退 id 字段 */
export function itemId(it: BookshelfItem): string {
  return it.file?.path ?? it.epubVaultPath ?? (it as BookshelfItem & { id?: string }).id ?? '';
}

// ---------- 筛选排序管道（ADR-0104 自旧 data.ts/ui.ts 收敛的纯管道单源；
//  显式入参、禁模块级可变状态——读 M 的状态包装在 ui.ts，data.ts 不再依赖本层） ----------

/** 条目主日期（排序）：读完日 > 开始日；无日期按文件创建时间（演示数据走 ctime 字段） */
export function primaryDate(it: BookshelfItem): number {
  const d = it.completionDate || it.readingDate;
  if (d) {
    const t = new Date(d).getTime();
    if (!isNaN(t)) return t;
  }
  if (it.file?.stat?.ctime) return it.file.stat.ctime;
  return (it as BookshelfItem & { ctime?: number }).ctime || 0;
}

/** 排序：'reading-first'=在读组置顶（ADR-0287）+其余主日期新者在前；
 *  'progress-first'=进度优先（ADR-0288：已读垫底，其余进度降序——未读 0% 自然沉底）；
 *  title localeCompare('zh')；time=时长最长（同值按主日期兜底）；其余键（含旧 date）=主日期新者在前 */
export function sortItems(list: BookshelfItem[], key: SortKey | string): BookshelfItem[] {
  const sorted = [...list];
  if (key === 'reading-first') {
    sorted.sort((a, b) => {
      const ar = a.status === '在读' ? 0 : 1;
      const br = b.status === '在读' ? 0 : 1;
      if (ar !== br) return ar - br; // 在读组永远置顶——读完自动沉入常规区（ADR-0287 核心语义）
      if (ar === 0) return readingRecency(b) - readingRecency(a); // 组内按最近阅读新→旧
      return (primaryDate(b) - primaryDate(a)) || (b.readingTimeMs - a.readingTimeMs);
    });
  } else if (key === 'progress-first') {
    sorted.sort((a, b) => {
      const ar = a.status === '已读' || a.status === '弃读' ? 1 : 0;
      const br = b.status === '已读' || b.status === '弃读' ? 1 : 0;
      if (ar !== br) return ar - br; // 已读/弃读永远垫底——进度恒定不再增长的书不进「快看完」队列（ADR-0288/0289）
      return (b.progress - a.progress) || (primaryDate(b) - primaryDate(a));
    });
  } else if (key === 'title') {
    sorted.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh'));
  } else if (key === 'time') {
    sorted.sort((a, b) => (b.readingTimeMs - a.readingTimeMs) || (primaryDate(b) - primaryDate(a)));
  } else {
    sorted.sort((a, b) => (primaryDate(b) - primaryDate(a)) || (b.readingTimeMs - a.readingTimeMs));
  }
  return sorted;
}

/** 在读组内近读键（ADR-0287）：EPUB 用精确时刻 readingAt（Weave lastReadTime），
 *  md 书只有起读日期 readingDate（frontmatter 无精确实刻） */
function readingRecency(it: BookshelfItem): number {
  const d = it.readingAt || it.readingDate;
  if (!d) return 0;
  const t = new Date(d).getTime();
  return isNaN(t) ? 0 : t;
}

/** 当前状态筛（全部 = 不过滤；'fav' = 好书珍藏标记筛（ADR-0287）；'abandoned' = 弃读状态筛（ADR-0289）） */
export function currentSideItems(items: BookshelfItem[], side: SideId | string): BookshelfItem[] {
  if (side === 'all') return items;
  if (side === 'fav') return items.filter((it) => it.favorite);
  const status = side === 'reading' ? '在读' : side === 'unread' ? '未读' : side === 'abandoned' ? '弃读' : '已读';
  return items.filter((it) => it.status === status);
}

/** 分类展示名（EPUB 无分类 null → 归「未分类」桶） */
export function categoryLabel(it: BookshelfItem): string {
  return it.category || '未分类';
}

/** 分类正交过滤（'all' = 不过滤；与状态筛独立叠加） */
export function catFilterItems(list: BookshelfItem[], cat: string): BookshelfItem[] {
  if (!cat || cat === 'all') return list;
  return list.filter((it) => categoryLabel(it) === cat);
}

/** 关键字过滤（书名/作者/分类） */
export function kwFilter(list: BookshelfItem[], kw: string): BookshelfItem[] {
  if (!kw) return list;
  const k = kw.trim().toLowerCase();
  return list.filter((it) => `${it.title} ${it.author || ''} ${it.category || ''}`.toLowerCase().includes(k));
}

/** 展示视图快照（状态/分类/关键字/排序显式入参——纯层禁模块级可变状态） */
export interface BsView {
  side: SideId;
  catFilter: string;
  q: string;
  sortMode: SortKey;
}

/** 当前展示列表（状态 + 分类 + 关键字 + 排序），渲染统一入口 */
export function getDisplayItems(items: BookshelfItem[], view: BsView): BookshelfItem[] {
  let list = currentSideItems(items, view.side);
  list = catFilterItems(list, view.catFilter);
  list = kwFilter(list, view.q);
  return sortItems(list, view.sortMode);
}

/** 我的评分展示（ADR-0315）：未打分「—」，打了「★ n / 10」——借书卡台账与打分后原位换字共用 */
export function myScoreText(score: number | null): string {
  return score ? `★ ${score} / 10` : '—';
}

/** 借书卡 body HTML（issue 223 只读；封面源由调用方给——插件 vault resource URL，壳分类色 SVG data URI） */
export function detailBodyHtml(it: BookshelfItem, coverSrc: string | null): string {
  const cover = coverSrc ? `<img src="${esc(coverSrc)}" alt="">` : `<div class="bz-bs-d-cover-ph">${iconSpan('library')}<span>无封面</span></div>`;
  const review = it.bookReview
    ? `<div class="bz-bs-d-quote">“${esc(it.bookReview)}”</div>`
    : '<div class="bz-bs-d-quote dim">——尚无书评——</div>';
  const dense = it.highlights + it.thinks;
  const seal = it.status === '已读' ? '讫' : it.status === '弃读' ? '弃' : it.status === '在读' ? '阅' : '藏';
  /* 「继续 / 开始阅读」：在读=回到原文、未读=开书起读（md 补写 readingDate，ADR-0290）；
     行为接线在 ui.ts openBookDetail（data-bs-d-continue → openOrStart） */
  const go = it.status === '在读'
    ? ` <button type="button" class="bz-bs-d-go" data-bs-d-continue title="继续阅读">继续</button>`
    : it.status === '未读'
      ? ` <button type="button" class="bz-bs-d-go" data-bs-d-continue title="开始阅读">开始阅读</button>`
      : '';
  const hoursText = it.readingTimeFormat || (it.readingTimeMs > 0 ? (it.readingTimeMs / 3600000).toFixed(1) + ' 小时' : '—');
  const prog = Math.round(it.progress);
  /* 借书卡操作行（ADR-0287/0291）：「珍藏」全程可点（data-bs-d-fav，标签随终态翻转）；
     「标记读完」只给在读 md 书（EPUB 读完由 Weave 报 completedTime，手标越契约）；
     「写书评」人人都有（2026-12-18 口径反转）：md 落书目 frontmatter bookReview（贴到
     藏书票）、EPUB 落 bookshelf.json 标记 BsMark.review；
     「打分」只给已读书（ADR-0315，data-bs-d-score，1~10 整数十星弹窗）；
     「豆瓣补全」全程可点（data-bs-d-douban，缺失才填可重复补）——issue 223「纯只读」
     拍板在此只开这些口写动作，编辑/删除仍然禁止；
     行为接线在 ui.ts openBookDetail（data-bs-d-fav / data-bs-d-review / data-bs-d-score / data-bs-d-done / data-bs-d-douban） */
  const favBtn = it.favorite
    ? `<button type="button" class="bz-bs-d-act on" data-bs-d-fav title="取消珍藏">${iconSpan(ICON.fav)}<span>已珍藏</span></button>`
    : `<button type="button" class="bz-bs-d-act" data-bs-d-fav title="收藏为好书">${iconSpan(ICON.fav)}<span>珍藏</span></button>`;
  const doneBtn = !it.isEpub && it.file && it.status === '在读'
    ? `<button type="button" class="bz-bs-d-act" data-bs-d-done title="标记读完">${iconSpan(ICON.done)}<span>标记读完</span></button>`
    : '';
  const reviewBtn = `<button type="button" class="bz-bs-d-act" data-bs-d-review title="${it.isEpub ? '写书评（记在书库标记里）' : '写书评（贴到藏书票上）'}">${iconSpan(ICON.review)}<span>写书评</span></button>`;
  const scoreBtn = it.status === '已读'
    ? `<button type="button" class="bz-bs-d-act" data-bs-d-score title="打分（1~10，读完的裁决）">${iconSpan(ICON.score)}<span>${it.myScore ? '改评分' : '打分'}</span></button>`
    : '';
  const doubanBtn = `<button type="button" class="bz-bs-d-act" data-bs-d-douban title="从豆瓣补全出版信息与评分">${iconSpan(ICON.douban)}<span>豆瓣补全</span></button>`;
  const doubanScore = it.doubanScore
    ? `<tr><td>豆瓣评分</td><td>${esc(it.doubanScore)}${it.doubanCount ? `（${esc(it.doubanCount)} 人）` : ''}</td></tr>`
    : '';
  /* 「× 关闭」（issue 223 拍板保留项，深审 ui F8 补齐）：移动端无 ESC、遮罩只剩窄边可点；
     行为接线在 ui.ts openBookDetail（data-bs-d-close → 关闭弹窗） */
  return `
    <button type="button" class="bz-icon-btn bz-bs-d-close" data-bs-d-close title="关闭" aria-label="关闭">${iconSpan(ICON.close)}</button>
    <div class="bz-bs-d-pull">已抽出这本书</div>
    <div class="bz-bs-d-card">
      <div class="bz-bs-d-cover">${cover}</div>
      <div class="bz-bs-d-info">
        <h2 class="bz-bs-d-title">${esc(it.title)}</h2>
        <div class="bz-bs-d-sub">${esc(it.author)} · ${esc(it.category || '未分类')}${it.isEpub ? ' · EPUB' : ''}</div>
        <div class="bz-bs-d-acts">${favBtn}${reviewBtn}${scoreBtn}${doneBtn}${doubanBtn}</div>
        <div class="bz-bs-d-body">
        ${review}
        <table class="bz-bs-d-ledger">
          <tr><td>状 态</td><td><span class="bz-bs-d-nowrap"><span class="bz-bs-d-stdot" style="background:${statusColor(it.status)}"></span>${esc(it.status)}${go}</span></td></tr>
          <tr><td>累计时长</td><td>${esc(hoursText)}</td></tr>
          <tr><td>起读 · 读完</td><td>${esc(it.readingDate || '—')} · ${esc(it.completionDate || '—')}</td></tr>
          ${it.status === '弃读' ? `<tr><td>弃读日</td><td>${esc(it.abandonedDate || '—')}</td></tr>` : ''}
          ${it.abandonedReason ? `<tr><td>弃读理由</td><td>${esc(it.abandonedReason)}</td></tr>` : ''}
          ${it.favorite && it.favReason ? `<tr><td>珍藏理由</td><td>${esc(it.favReason)}</td></tr>` : ''}
          ${it.publisher ? `<tr><td>出版社</td><td>${esc(it.publisher)}</td></tr>` : ''}
          ${it.pubDate ? `<tr><td>出版时间</td><td>${esc(it.pubDate)}</td></tr>` : ''}
          ${it.translator ? `<tr><td>译者</td><td>${esc(it.translator)}</td></tr>` : ''}
          ${it.isbn ? `<tr><td>ISBN</td><td>${esc(it.isbn)}</td></tr>` : ''}
          ${it.status === '已读' ? `<tr><td>我的评分</td><td><span class="bz-bs-d-myscore">${myScoreText(it.myScore)}</span></td></tr>` : ''}
          ${doubanScore}
          <tr><td>划线 / 想法</td><td>${it.highlights} 条 / ${it.thinks} 条</td></tr>
          ${it.pages ? `<tr><td>页 数</td><td>${it.pages} 页</td></tr>` : ''}
          ${it.wordCount ? `<tr><td>字 数</td><td>${it.wordCount.toLocaleString()} 字</td></tr>` : ''}
        </table>
        <div class="bz-bs-d-meter">
          <div class="cap"><span>阅读进度</span><b class="bz-bs-d-prognum">${prog}%</b></div>
          <div class="bar"><i style="width:${prog}%"></i></div>
        </div>
        <div class="bz-bs-d-meter">
          <div class="cap">批注密度（划线 + 想法 = ${dense}）</div>
          <div class="bar"><i style="width:${Math.min(100, (dense / Math.max(10, dense)) * 100)}%"></i></div>
        </div>
        <div class="bz-bs-d-seal">${seal}</div>
        </div>
      </div>
    </div>`;
}
export interface RenderHooks { mountIcons(root: HTMLElement): void }

/** 书脊右键/长按菜单 HTML（ADR-0288/0289；行为接线在 ui.ts openCtxMenu）。
 *  项按条目状态裁剪：「标记读完」只给在读 md 书（EPUB 读完由 Weave 报 completedTime，
 *  手标越契约——ADR-0287 决策 5 同口径）；「中途弃读」给在读书（md/EPUB 都可——弃读是
 *  bz 侧标记不越任何契约），弃读书变「改回在读」（撤销不弹理由）；珍藏钮文案随终态；
 *  「写书评/改书评」人人都有（2026-12-18 口径反转，ADR-0308 补记）：md 落 frontmatter
 *  （贴到藏书票）、EPUB 落 bookshelf.json 标记（issue 587 起上书页），文案随有无
 *  书评翻转；「打分/改评分」只给已读书（ADR-0315，1~10 十星弹窗）；「打开原书」恒有，
 *  未读书改名「开始阅读」（md 点下补写 readingDate，ADR-0290）。 */
export function ctxMenuHtml(it: BookshelfItem): string {
  const done = !it.isEpub && it.file && it.status === '在读'
    ? `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="done">${iconSpan(ICON.done)}<span>标记读完</span></button>`
    : '';
  const abandon = it.status === '在读'
    ? `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="abandon">${iconSpan(ICON.abandon)}<span>中途弃读</span></button>`
    : it.status === '弃读'
      ? `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="unabandon">${iconSpan(ICON.unabandon)}<span>改回在读</span></button>`
      : '';
  const fav = it.favorite
    ? `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="fav">${iconSpan(ICON.fav)}<span>取消珍藏</span></button>`
    : `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="fav">${iconSpan(ICON.fav)}<span>珍藏</span></button>`;
  const review = `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="review">${iconSpan(ICON.review)}<span>${it.bookReview ? '改书评' : '写书评'}</span></button>`;
  const score = it.status === '已读'
    ? `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="score">${iconSpan(ICON.score)}<span>${it.myScore ? '改评分' : '打分'}</span></button>`
    : '';
  const douban = `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="douban">${iconSpan(ICON.douban)}<span>豆瓣补全</span></button>`;
  const cat = `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="category">${iconSpan(ICON.category)}<span>调整分类</span></button>`;
  const open = `<button type="button" class="bz-bs-ctx-item" data-bs-ctx="open">${iconSpan(ICON.open)}<span>${it.status === '未读' ? '开始阅读' : '打开原书'}</span></button>`;
  return `<div class="bz-bs-ctx-menu">${done}${abandon}${fav}${review}${score}${douban}${cat}${open}</div>`;
}
