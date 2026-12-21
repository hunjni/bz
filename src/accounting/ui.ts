/**
 * 记账域 UI（ADR-0305）：总览面板（门面）+ 录入弹窗 + 转账/调余额/待扣款/账户明细弹窗。
 *
 * 形态与 memo 同范式：桌面遮罩面板（.bz-panel-overlay + .bz-panel-frame，bindMaskDismiss
 * 点遮罩关）+ 移动 ≤768px 全屏（CSS 撑满 + --bz-vvh 软键盘适配）；子弹窗一律 uiModal 穿域皮
 * （className `bz-acc-*`，确认框 openFlowDialog 传 `bz-acc-flow-dialog`——AGENTS 硬约束）。
 * 单文件收纳全部弹窗，避免 ui↔entry 循环依赖（memo 同款做法）。
 */
import type { App } from 'obsidian';
import { notice, notifyUndo } from '../core/notice';
import { escapeHtml } from '../core/utils';
import { topifyZ } from '../core/z-order';
import { bindMaskDismiss } from '../core/mask-dismiss';
import { trapPanelFocus } from '../core/ui/focus-trap';
import { mountIcons } from '../core/ui/icons';
import { uiModal, bindFormSubmit } from '../core/ui/modal';
import { openFlowDialog } from '../core/flow-dialog';
import { uiInput, uiField } from '../core/ui/field';
import { uiSelect } from '../core/ui/select';
import { uiChoice } from '../core/ui/choice';
import { uiSuggest } from '../core/ui/suggest';
import { uiEmpty } from '../core/ui/empty';
import { attachItemActions, openItemSheet } from '../core/item-actions';
import type { ItemAction } from '../core/item-actions';
import { isMobileEnv } from '../core/mobile';
import { fileIfExists } from '../recap/aggregate';
import { accountingFilePath, initAccountingStore, loadAccounting } from './data';
import { runLegacyImport, LEGACY_LEDGER_PATH } from './import';
import {
  addRecord,
  adjustBalance,
  transferFunds,
  deductPendings,
  cancelPending,
  deleteRecord,
  updateRecordAmount,
  updateRecordCategory,
  updateRecordPayment,
  setStockHoldingValue,
  sellStockHolding,
  buyStockHolding,
  reverseStockFlow,
  isStockHoldingRevalue,
  updateTransferAmount,
  deleteRecordDetailOnly,
  deleteTransferRecord,
  addManualTransfer,
  consolidateStockHistory,
  consolidateIncomeHistory,
  restoreDeleteSnapshot,
  isDelayedMethod,
  todayKey,
  addCustomCategory,
  addCustomMethod,
  addCustomAccount,
  ensureSubcategory,
} from './ops';
import type { NewRecordInput } from './ops';
import {
  accountRows,
  pendingGroups,
  monthSpendByChannel,
  recentRecords,
  recordAmount,
  sumSpendOnDay,
  countSpendOnDay,
  stockAccountOf,
  stockDetailStats,
  spendBreakdown,
  spendMonths,
  spendYears,
  spendCategoryRecords,
  spendIncomeCategoryRecords,
  channelMonthRecords,
  hasOpenPending,
  stockTotalPnl,
  stockFeeRecords,
  stockPnlBreakdown,
  stockPnlLedger,
  investPnlStats,
  investPnlRecordsOf,
  investPnlAccountOf,
  stockPnlRecords,
  type SpendBreakdown,
} from './stats';
import { extractPaymentsFromImage, markDuplicates, mapPayMethod } from './vision';
import type { ParsedPayment } from './vision';
import { DELAYED_PAYMENT_METHODS } from './types';
import type { AccountingData, AccountingRecord, LastUsedDefaults, PendingDeduction, TransferRecord } from './types';

/* ---------- 小工具 ---------- */

function fmtMoney(n: number): string {
  const v = Number(n) || 0;
  return `¥${v.toFixed(2).replace(/\.?0+$/, (m) => (m.includes('.') ? '' : m))}`;
}

function money(n: number): string {
  return `¥${(Number(n) || 0).toFixed(2)}`;
}

/** 桌面自动聚焦输入框，移动端不聚（2026-12-21 用户报障「点输入框没光标、不弹键盘」）：
 *  rAF 聚焦不在触摸手势上下文里（中间隔着抽屉关闭、异步读账本），Android IME 时灵时不灵——
 *  灵了正常；不灵时 DOM 焦点已在输入框上而 IME 会话没挂上（键盘不弹、光标不画），且后续
 *  点击「已持焦输入框」不再触发 focus 事件，IME 永远挂不上——整个输入框就死了。
 *  手机端首点输入框 = 新手势，IME 必挂；桌面无软键盘竞态，保留自动聚焦。
 *  与 core focus-trap「移动端跳过 input 聚焦防软键盘」、cinema 弹窗同口径。 */
function autofocusDesktopOnly(inp: HTMLElement): void {
  if (isMobileEnv()) return;
  requestAnimationFrame(() => inp.focus());
}

/* ---------- 录入下拉的「＋ 自定义…」（永久保留，2026-11-28 用户要求） ---------- */

/** uiSelect 的哨兵值：选中 = 弹自定义命名框 */
const OPT_CUSTOM = '__custom__';
const OPT_CUSTOM_ITEM = { value: OPT_CUSTOM, label: '＋ 自定义…' };

/** 单行命名弹窗（自定义分类/支付方式/账户共用）；取消/关遮罩 = null */
function promptTextModal(opts: { title: string; desc?: string; placeholder?: string }): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: string | null): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const box = document.createElement('div');
    box.className = 'bz-acc-form';
    if (opts.desc) {
      const d = document.createElement('div');
      d.className = 'bz-acc-pending-meta';
      d.textContent = opts.desc;
      box.appendChild(d);
    }
    const inp = uiInput({ placeholder: opts.placeholder });
    box.appendChild(uiField({ label: '名称', control: inp }));
    const errLine = document.createElement('div');
    errLine.className = 'bz-acc-form-err';
    box.appendChild(errLine);
    const foot = document.createElement('div');
    foot.className = 'bz-acc-form-foot';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'bz-btn';
    cancelBtn.textContent = '取消';
    const okBtn = document.createElement('button');
    okBtn.className = 'bz-btn bz-btn--primary';
    okBtn.textContent = '保存';
    foot.append(cancelBtn, okBtn);
    box.appendChild(foot);
    const { close, popup } = uiModal({ content: box, maxWidth: 320, className: 'bz-acc-adjust-popup', title: opts.title, onClose: () => done(null) });
    bindFormSubmit(popup, () => okBtn.click());
    cancelBtn.addEventListener('click', () => close());
    okBtn.addEventListener('click', () => {
      const v = inp.value.trim();
      if (!v) { errLine.textContent = '名字不能为空'; return; }
      done(v);
      close();
    });
    autofocusDesktopOnly(inp);
  });
}

const TYPE_LABEL: Record<string, string> = {
  record: '记账',
  transfer: '转账',
  quick_adjust: '余额调整',
  delayed_deduction: '延迟扣款',
  batch_delayed_deduction: '批量扣款',
  undo_deduction: '扣款回滚',
  stock_buy: '股票买入',
  stock_sell: '股票卖出',
};

/* ---------- 面板状态 ---------- */

let overlay: HTMLElement | null = null;
let appRef: App | null = null;
let focusRelease: (() => void) | null = null;
/** 数据文件监听（真·实时：accounting.json 一变总览自动重渲染，含同步/其他端写回） */
let modifyRef: import('obsidian').EventRef | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

/** 面板开着吗（index 的命令 toggle 语义用） */
export function isAccountingOpen(): boolean {
  return !!overlay;
}

/** 关闭面板（unload 收口也可无条件调用） */
export function closeAccountingPanel(): void {
  if (!overlay) return;
  focusRelease?.();
  focusRelease = null;
  if (modifyRef && appRef) {
    try { appRef.vault.offref(modifyRef); } catch { /* 已卸载 */ }
    modifyRef = null;
  }
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  overlay.remove();
  overlay = null;
}

/** 打开总览面板（命令 bz-accounting-open；toggle：开着再调 = 关闭） */
export function openAccountingPanel(app: App): void {
  if (overlay) {
    closeAccountingPanel();
    return;
  }
  appRef = app;
  initAccountingStore();

  const ov = document.createElement('div');
  ov.className = 'bz-panel-overlay bz-acc-ovpre bz-acc-ovanim';
  ov.innerHTML = panelHtml();
  document.body.appendChild(ov);
  topifyZ(ov);
  overlay = ov;

  bindMaskDismiss(ov, () => closeAccountingPanel());
  const panel = ov.querySelector<HTMLElement>('.bz-acc-panel');
  if (panel) {
    panel.classList.add('bz-acc-anim', 'bz-acc-pre');
    requestAnimationFrame(() => panel.classList.remove('bz-acc-pre'));
    focusRelease = trapPanelFocus(panel);
  }
  ov.querySelector('[data-acc-close]')?.addEventListener('click', () => closeAccountingPanel());
  ov.querySelector('[data-acc-refresh]')?.addEventListener('click', () => void refreshPanel());
  ov.querySelector('[data-acc-record]')?.addEventListener('click', () => openRecordModal(app, { panel: true }));
  ov.querySelector('[data-acc-transfer]')?.addEventListener('click', () => void openTransferDialog(app));
  ov.querySelector('[data-acc-adjust]')?.addEventListener('click', () => void openAdjustDialog(app));
  ov.querySelector('[data-acc-pending]')?.addEventListener('click', () => void openPendingManager(app));
  ov.querySelector('[data-acc-report]')?.addEventListener('click', () => void openSpendReport(app));
  ov.querySelector('[data-acc-import]')?.addEventListener('click', () => void doImport(app));

  mountIcons(ov);
  // 真·实时：accounting.json 一变（含同步/其他端写回）总览自动重渲染（300ms 防抖）
  modifyRef = app.vault.on('modify', (file) => {
    if (!overlay) return;
    if ((file as { path?: string }).path !== accountingFilePath()) return;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { refreshTimer = null; void refreshPanel(); }, 300);
  });
  void refreshPanel();
}

/** 就地重渲染内容区（动作后刷新）；面板没开就 nothing */
export async function refreshPanel(): Promise<void> {
  if (!overlay || !appRef) return;
  const app = appRef;
  const host = overlay.querySelector('[data-acc-content]') as HTMLElement | null;
  if (!host) return;
  const data = await loadAccounting();
  const legacyExists = !!(await fileIfExists(app, LEGACY_LEDGER_PATH));
  host.innerHTML = contentHtml(data, legacyExists);
  mountIcons(host);
  wireContent(app, data);
}

function panelHtml(): string {
  return `
  <div class="bz-panel-frame bz-acc-panel bz-panel-mtop">
    <div class="bz-panel-head">
      <div class="bz-panel-brand"><i data-lucide="wallet" class="bz-ic bz-ic--sm"></i></div>
      <div class="bz-panel-title">记账</div>
      <div class="bz-panel-head-sp"></div>
      <div class="bz-panel-head-btns">
        <button class="bz-icon-btn bz-touch-target bz-touch-target--lg" data-acc-refresh title="刷新"><i data-lucide="rotate-cw" class="bz-ic"></i></button>
        <button class="bz-icon-btn bz-touch-target bz-touch-target--lg" data-acc-close title="关闭"><i data-lucide="x" class="bz-ic"></i></button>
      </div>
    </div>
    <div class="bz-acc-body">
      <div class="bz-acc-actions">
        <button class="bz-btn bz-btn--primary bz-btn--md bz-acc-record-btn" data-acc-record><i data-lucide="pencil-line" class="bz-ic bz-ic--sm"></i> 记一笔</button>
        <button class="bz-btn bz-btn--md" data-acc-transfer><i data-lucide="arrow-left-right" class="bz-ic bz-ic--sm"></i> 转账</button>
        <button class="bz-btn bz-btn--md" data-acc-adjust><i data-lucide="scale" class="bz-ic bz-ic--sm"></i> 调余额</button>
        <button class="bz-btn bz-btn--md" data-acc-pending><i data-lucide="credit-card" class="bz-ic bz-ic--sm"></i> 待扣款</button>
        <button class="bz-btn bz-btn--md" data-acc-report><i data-lucide="pie-chart" class="bz-ic bz-ic--sm"></i> 消费汇总</button>
      </div>
      <div class="bz-acc-content" data-acc-content></div>
    </div>
  </div>`;
}

function contentHtml(data: AccountingData, legacyExists: boolean): string {
  const { rows, total } = accountRows(data);
  const pending = pendingGroups(data.pendingDeductions);
  const today = todayKey();
  const ym = today.slice(0, 7);
  const month = monthSpendByChannel(data.records, ym);
  // 今日支出（2026-12-09 用户要求）：hero 与快照卡「今日消费」同口径（消费发生日、剔投资、cancelled 不计）
  const todaySpend = sumSpendOnDay(data.records, today);
  // 年度汇总（2026-11-28 用户要求）：今年支出 / 今年结余（差额法投资口径与汇总页一致）
  const year = spendBreakdown(data, today.slice(0, 4));
  const yearBalance = year.income - year.total;
  // 流水卡：全部非撤销流水按月分组、卡内滚动（2026-11-28 用户要求，不再截 8 条）
  const recent = recentRecords(data.records, 10000);
  const empty = data.records.length === 0 && Object.keys(data.accounts).length === 0;

  if (empty) return ''; // 空态走 DOM 分支（wireContent 里挂 uiEmpty），这里返回占位

  const esc = escapeHtml;
  const rowsHtml = rows
    .map((r) => {
      const sub = r.stock
        ? `<div class="bz-acc-accsub">${esc('现金')} ${esc(money(r.stock.cash))} · ${esc('持仓成本')} ${esc(money(r.stock.cost))}</div>`
        : '';
      return `<button class="bz-acc-accrow" data-acc-account="${esc(r.name)}">
        <span class="bz-acc-accname">${esc(r.name)}</span>
        <span class="bz-acc-accamt">${esc(money(r.amount))}</span>
        ${sub}
      </button>`;
    })
    .join('');

  const pendingHtml = pending.groups.length
    ? pending.groups
        .map(
          (g) => `<div class="bz-acc-prow" data-acc-pmethod="${esc(g.method)}" role="button" title="查看这些待扣款">
            <span class="bz-acc-pmethod">${esc(g.method)}</span>
            <span class="bz-acc-pcount">${g.count} 笔</span>
            <span class="bz-acc-pamt">${esc(money(g.amount))}</span>
          </div>`
        )
        .join('') +
      `<button class="bz-acc-manage" data-acc-pending-open>管理待扣款</button>`
    : `<div class="bz-acc-none">没有待扣的账</div>`;

  const monthHtml = month.groups.length
    ? month.groups
        .slice(0, 6)
        .map(
          (g) => `<button class="bz-acc-mrow" data-acc-mrow="${esc(g.channel)}" title="查看明细">
            <span class="bz-acc-mname">${esc(g.channel)}</span>
            <span class="bz-acc-mamt">${esc(money(g.amount))}</span>
          </button>`
        )
        .join('') + (month.groups.length > 6 ? `<div class="bz-acc-more">其余 ${month.groups.length - 6} 个账户 ${esc(money(month.groups.slice(6).reduce((s, g) => s + g.amount, 0)))}</div>` : '')
    : `<div class="bz-acc-none">本月还没有支出</div>`;

  // 流水按月分组（发生日降序 → 月段头 + 段内行；卡内滚动）
  const byMonthList = new Map<string, AccountingRecord[]>();
  for (const r of recent) {
    const m = (r.date ?? '').slice(0, 7) || '未知月份';
    const list = byMonthList.get(m);
    if (list) list.push(r);
    else byMonthList.set(m, [r]);
  }
  const recentHtml = recent.length
    ? [...byMonthList.entries()]
        .map(([m, list]) => {
          const head = `<div class="bz-acc-grouph">${esc(m)} · ${list.length} 笔</div>`;
          const rows = list
            .map((r) => {
              const amt = recordAmount(r);
              const sign = r.category === '收入' ? '+' : '−';
              return `<button class="bz-acc-rrow${r.category === '收入' ? ' is-income' : ''}" data-acc-record-id="${esc(r.id)}">
            <span class="bz-acc-rdate">${esc((r.date ?? '').slice(5))}</span>
            <span class="bz-acc-rname">${esc(r.itemName ?? '')}</span>
            <span class="bz-acc-rcat">${esc(r.subCategory ?? r.category ?? '')}</span>
            <span class="bz-acc-ramt">${esc(sign + money(amt))}</span>
          </button>`;
            })
            .join('');
          return head + rows;
        })
        .join('')
    : `<div class="bz-acc-none">还没有流水</div>`;

  return `
  <div class="bz-acc-hero">
    <div class="bz-acc-hero-main"><span class="bz-acc-hero-label">总资金</span><span class="bz-acc-hero-num">${esc(money(total))}</span></div>
    <div class="bz-acc-hero-side">
      <div class="bz-acc-hero-item"><span class="bz-acc-hero-label">今年支出</span><span class="bz-acc-hero-num">${esc(money(year.total))}</span></div>
      <div class="bz-acc-hero-item"><span class="bz-acc-hero-label">今年结余（收入−支出）</span><span class="bz-acc-hero-num" style="color: var(--bz-${yearBalance >= 0 ? 'success' : 'error'}, ${yearBalance >= 0 ? '#3aa657' : '#d05a5a'})">${esc(`${yearBalance >= 0 ? '+' : '−'}${money(Math.abs(yearBalance))}`)}</span></div>
      <div class="bz-acc-hero-item"><span class="bz-acc-hero-label">今日支出</span><span class="bz-acc-hero-num">${esc(money(todaySpend))}</span></div>
      <div class="bz-acc-hero-item"><span class="bz-acc-hero-label">本月支出</span><span class="bz-acc-hero-num">${esc(money(month.total))}</span></div>
      <div class="bz-acc-hero-item"><span class="bz-acc-hero-label">待扣款</span><span class="bz-acc-hero-num">${pending.count ? esc(money(pending.total)) : '—'}</span></div>
    </div>
  </div>
  <div class="bz-acc-grid">
    <div class="bz-acc-card">
      <div class="bz-acc-card-title">资金账户</div>
      ${rowsHtml || '<div class="bz-acc-none">还没有资金账户</div>'}
    </div>
    <div class="bz-acc-card">
      <div class="bz-acc-card-title">待扣款${pending.count ? `<span class="bz-acc-badge">${pending.count}</span>` : ''}</div>
      ${pendingHtml}
    </div>
    <div class="bz-acc-card">
      <div class="bz-acc-card-title">本月消费${month.total > 0 ? `<span class="bz-acc-card-amt">${esc(money(month.total))}</span>` : ''}</div>
      ${monthHtml}
    </div>
    <div class="bz-acc-card">
      <div class="bz-acc-card-title">最近流水</div>
      ${recentHtml}
    </div>
  </div>`;
}

function wireContent(app: App, data: AccountingData): void {
  const host = overlay?.querySelector('[data-acc-content]');
  if (!host) return;

  // 空态（含导入引导）
  const empty = data.records.length === 0 && Object.keys(data.accounts).length === 0;
  if (empty) {
    void (async () => {
      const legacyExists = !!(await fileIfExists(app, LEGACY_LEDGER_PATH));
      const el = uiEmpty({
        icon: 'wallet',
        title: legacyExists ? '记账数据还没搬进来' : '还没有账',
        desc: legacyExists
          ? '检测到 QuickAdd 旧总账（只读冻结中）：导入一次，流水、资金、待扣款全搬过来；导入可重复执行，不会重复。'
          : '点「记一笔」开始记账；资金账户会随录入与转账自动建立。',
      });
      const btns = document.createElement('div');
      btns.className = 'bz-btn-row';
      if (legacyExists) {
        const imp = document.createElement('button');
        imp.className = 'bz-btn bz-btn--primary';
        imp.textContent = '从 QuickAdd 总账导入';
        imp.addEventListener('click', () => void doImport(app));
        btns.appendChild(imp);
      }
      const rec = document.createElement('button');
      rec.className = 'bz-btn';
      rec.textContent = '记一笔';
      rec.addEventListener('click', () => openRecordModal(app, { panel: true }));
      btns.appendChild(rec);
      el.appendChild(btns);
      host.replaceChildren(el);
    })();
    return;
  }

  host.querySelectorAll<HTMLElement>('[data-acc-account]').forEach((el) => {
    const name = (el as HTMLElement).dataset.accAccount ?? '';
    el.addEventListener('click', () => void openAccountDetail(app, name));
    // 右键菜单 / 移动长按抽屉（core item-actions 统一组件）：调余额就近入口（2026-11-28 用户要求），
    // 不用再进明细弹窗兜一圈；桌面右键跟手菜单，移动长按出抽屉（盒头 = 账户名 + 余额）
    const row = data.accounts[name] ?? 0;
    const stock = name === '股票' ? stockAccountOf(data.accounts, data.stocks) : null;
    attachItemActions(el, [
      { icon: 'scale', label: '调余额', onClick: () => void openAdjustDialog(app, name) },
      { icon: 'arrow-left-right', label: '从这里转出', onClick: () => void openTransferDialog(app, { from: name }) },
      { icon: 'list', label: '资金变动明细', onClick: () => void openAccountDetail(app, name) },
    ], {
      sheetClass: 'bz-acc-sheet',
      sheetTitle: name,
      sheetSub: stock ? `余额 ${money(stock.value)}（现金 ${money(stock.cash)} + 持仓 ${money(stock.cost)}）` : money(row),
      menuHeadHtml: `<div class="bz-acc-menu-head"><b>${escapeHtml(name)}</b><span>${escapeHtml(stock ? money(stock.value) : money(row))}</span></div>`,
    });
  });
  host.querySelector('[data-acc-pending-open]')?.addEventListener('click', () => void openPendingManager(app));
  // 待扣款分组行（花呗 19 笔 ¥…）点击 = 打开按该支付方式筛好的扣款管理（2026-11-28 用户要求）
  host.querySelectorAll('[data-acc-pmethod]').forEach((el) => {
    el.addEventListener('click', () => void openPendingManager(app, (el as HTMLElement).dataset.accPmethod));
  });
  // 本月消费分组行（余额宝 ¥…）点击 = 该账户当月的支出明细（2026-11-28 用户要求：对账要看构成，
  // 「本月消费」与「待扣款」本来就不该相等——差在哪些笔还没扣，明细里一眼能看到）
  host.querySelectorAll<HTMLElement>('[data-acc-mrow]').forEach((el) => {
    el.addEventListener('click', () => {
      void openChannelMonthDetail(app, el.dataset.accMrow ?? '', todayKey().slice(0, 7));
    });
  });
  host.querySelectorAll<HTMLElement>('[data-acc-record-id]').forEach((el) => {
    const id = (el as HTMLElement).dataset.accRecordId ?? '';
    const find = (): AccountingRecord | undefined => {
      return data.records.find((r) => r.id === id);
    };
    el.addEventListener('click', () => {
      const rec = find();
      if (rec) void confirmDeleteRecord(app, rec);
      else notice('这笔流水已经不在了', 'info');
    });
    // 行右键/长按（2026-11-28 用户要求）：改金额 / 删除，与各明细弹窗同款
    attachItemActions(el, [
      { icon: 'pencil-line', label: '改金额', onClick: () => {
        const rec = find();
        if (rec) void confirmEditRecordAmount(app, rec, async () => { await refreshPanel(); });
        else notice('这笔流水已经不在了', 'info');
      } },
      { icon: 'credit-card', label: '改支付方式/账户', onClick: () => {
        const rec = find();
        if (rec) void openPaymentEditModal(app, rec, async () => { await refreshPanel(); });
        else notice('这笔流水已经不在了', 'info');
      } },
      { icon: 'trash-2', label: '删除记账', kind: 'danger', onClick: () => {
        const rec = find();
        if (rec) void confirmDeleteRecord(app, rec);
        else notice('这笔流水已经不在了', 'info');
      } },
    ], { sheetTitle: '流水', sheetSub: id, sheetClass: 'bz-acc-sheet' });
  });
}

/* ---------- 导入 ---------- */

async function doImport(app: App): Promise<void> {
  const res = await runLegacyImport(app);
  if (!res) {
    notice(`没找到旧总账（${LEGACY_LEDGER_PATH}），无可导入`, 'warning');
    return;
  }
  const parts: string[] = [];
  if (res.firstImport) parts.push(`流水 ${res.addedRecords} 笔、资金变动 ${res.addedTransfers} 条、待扣款 ${res.addedPendings} 条、资金账户与持仓已搬入`);
  else {
    parts.push(`并入流水 ${res.addedRecords} 笔、变动 ${res.addedTransfers} 条、待扣款 ${res.addedPendings} 条`);
    if (res.legacyHasNewer) parts.push('旧账里有上次导入之后新记的流水：余额没有跟着搬，缺了多少请在「调余额」里补');
  }
  notice(`导入完成：${parts.join('；')}`, 'info', 8000);
  await refreshPanel();
}

/** 场所候选：历史支出记录里出现过的场所，频次降序（联想源） */
function placeCandidates(data: AccountingData): string[] {
  const seen = new Map<string, number>();
  for (const r of data.records) {
    if (r.category !== '支出') continue;
    const p = (r.place ?? '').trim();
    if (!p) continue;
    seen.set(p, (seen.get(p) ?? 0) + 1);
  }
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p).slice(0, 20);
}

/** 支付平台候选：历史流水里用过的平台，频次降序（联想源；常用三家兜底） */
function platformCandidates(data: AccountingData): string[] {
  const seen = new Map<string, number>();
  for (const r of data.records) {
    const p = (r.paymentPlatform ?? '').trim();
    if (!p) continue;
    seen.set(p, (seen.get(p) ?? 0) + 1);
  }
  const hist = [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  for (const seed of ['支付宝', '微信', '京东']) {
    if (!hist.includes(seed)) hist.push(seed);
  }
  return hist.slice(0, 20);
}

/**
 * 资金账户 → 支付平台绑定（2026-11-28 用户拍板首版：余额宝系走支付宝、银行卡走微信；
 * 「后期要再调整的时候就再说」——调整时改这张表）。无绑定的账户不动平台字段。
 */
function platformForChannel(channel: string): string | null {
  if (channel === '余额宝') return '支付宝';
  if (channel === '微信余额') return '微信';
  if (channel === '现金') return '现金';
  if (channel.includes('银行')) return '微信';
  return null;
}

/** 子分类候选 = 联想表[主分类] ∪ 历史流水里该主分类出现过的子分类（去重、trim）。
 *  只看联想表会漏两类：宏时代手输没进表的（如 其他支出-AI/TOKEN）、以及存到别的
 *  主分类名下的（deepseek 在 AI 名下，选 AI 才见）——历史派生把两类都兜住。 */
function subCandidatesFor(data: AccountingData, main: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw: string): void => {
    const s = raw.trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    out.push(s);
  };
  for (const s of data.subcategories?.[main] ?? []) push(s);
  const prefix = main + ' - ';
  for (const r of data.records) {
    const sc = r.subCategory ?? '';
    if (sc.startsWith(prefix)) push(sc.slice(prefix.length));
  }
  return out;
}

/** 账户名清单：accounts 键 + 「现金」兜底（还没有账户时也能记现金账） */
function accountOptions(data: AccountingData): string[] {
  const names = new Set<string>(['现金']);
  for (const k of Object.keys(data.accounts ?? {})) names.add(k);
  return [...names];
}

/* ---------- 录入弹窗 ---------- */

interface RecordModalOpts {
  /** 从面板打开：成功后刷新面板 */
  panel?: boolean;
  /** 预选资金账户（账户明细的「记一笔」入口；在候选表里才生效，否则回落智能默认） */
  presetChannel?: string;
  onDone?: () => void;
}

/** 主分类（subCategory '主 - 子' → 主） */
function mainOf(sub?: string): string {
  const s = sub ?? '';
  const i = s.indexOf(' - ');
  return i > 0 ? s.slice(0, i) : s;
}

/** 记一笔（命令 bz-accounting-record 直达入口）：单弹窗表单 + 智能默认。
 *  收支切换重建分类控件（组件 options 是静态的）；收入侧不问支付方式（入账即渠道，
 *  与宏的收入流水同形：place = paymentChannel = paymentMethod = 账户）。 */
export function openRecordModal(app: App, opts: RecordModalOpts = {}): void {
  initAccountingStore();
  void buildRecordModal(app, opts);
}

async function buildRecordModal(app: App, opts: RecordModalOpts): Promise<void> {
  const data = await loadAccounting();
  let curMode: '支出' | '收入' = '支出';
  const vals = { cat: '', method: '', channel: '', spendingType: '' };
  const today = todayKey();

  const box = document.createElement('div');
  box.className = 'bz-acc-form';

  const modeChoice = uiChoice<'支出' | '收入'>({
    options: [
      { value: '支出', label: '支出' },
      { value: '收入', label: '收入' },
    ],
    value: '支出',
    className: 'bz-acc-mode',
    label: '收入或支出',
    onChange: (v) => {
      curMode = v;
      rebuildModeDependent();
    },
  });
  box.appendChild(modeChoice.el);

  const nameInp = uiInput({ placeholder: '记了什么 / 收了什么' });
  box.appendChild(uiField({ label: '物品名', control: nameInp }));

  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '金额', control: amountInp }));

  const dateInp = uiInput({ type: 'date', value: today });

  // 今日已花预览（2026-12-09 用户要求）：随金额实时算「含本笔」后的今日支出；
  // 补记历史日期不计本笔（那是那天花的，不是今天）。口径 = sumSpendOnDay（消费发生日）。
  const todayHint = document.createElement('div');
  todayHint.className = 'bz-acc-today-hint';
  const syncTodayHint = (): void => {
    const base = sumSpendOnDay(data.records, today);
    const baseCount = countSpendOnDay(data.records, today);
    const amt = Number(amountInp.value);
    const withThis = Number.isFinite(amt) && amt > 0 && dateInp.value === today;
    todayHint.textContent = withThis
      ? `今日已花 ${money(base + amt)} · ${baseCount + 1} 笔（含本笔 ${money(amt)}）`
      : `今日已花 ${money(base)} · ${baseCount} 笔`;
  };
  box.appendChild(todayHint); // 挂在金额与日期之间（append 顺序 = DOM 位置，与声明顺序无关）
  syncTodayHint();
  amountInp.addEventListener('input', syncTodayHint);
  dateInp.addEventListener('input', syncTodayHint);
  dateInp.addEventListener('change', syncTodayHint);

  box.appendChild(uiField({ label: '日期（可补记）', control: dateInp }));

  const catHost = document.createElement('div');
  box.appendChild(uiField({ label: '分类', control: catHost }));

  const subInp = uiInput({ placeholder: '可自定义' });
  const subField = uiField({ label: '子分类', control: subInp });
  box.appendChild(subField);
  const subSuggest = uiSuggest({ anchor: subInp, source: () => subCandidatesFor(data, vals.cat), max: 30 });

  const methodHost = document.createElement('div');
  const methodField = uiField({ label: '支付方式', control: methodHost });
  box.appendChild(methodField);
  const delayedHint = document.createElement('div');
  delayedHint.className = 'bz-acc-delayed-hint';
  delayedHint.textContent = '延迟扣款：先记账进待扣列表，之后再从资金账户扣。';
  box.appendChild(delayedHint);

  const channelHost = document.createElement('div');
  box.appendChild(uiField({ label: '资金账户', control: channelHost, desc: '支出的扣款账户 / 收入的入账账户；延迟扣款时是默认扣款账户' }));

  // --- 从截图识别（ADR-0306）：选账单截图 → AI 提取多笔 → 确认卡入账 ---
  const visionBtn = document.createElement('button');
  visionBtn.className = 'bz-btn bz-btn--md';
  visionBtn.textContent = '从截图识别（支付宝/微信账单）';
  visionBtn.addEventListener('click', () => {
    // 隐藏 file input（knowledge 图版范式：点选弹系统相册/文件，移动端可用）
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/png,image/jpeg,image/webp';
    fileInput.style.display = 'none';
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      fileInput.remove();
      if (!file) return;
      void (async () => {
        try {
          visionBtn.disabled = true;
          visionBtn.textContent = '识别中…（截图将发送至已配置的 AI，按张计费）';
          const buf = await file.arrayBuffer();
          const b64 = arrayBufferToBase64(buf);
          const mime = file.type || 'image/jpeg';
          const payments = await extractPaymentsFromImage(`data:${mime};base64,${b64}`, (await loadAccounting()).categories.支出);
          if (!payments.length) {
            notice('截图里没有识别到付款记录', 'info');
            return;
          }
          const dataNow = await loadAccounting();
          const withDup = markDuplicates(payments, dataNow);
          openVisionConfirmModal(app, withDup, async (picked) => {
            // 确认制：批量入账（direction 定收支——收款/退款记收入；notes 带溯源前缀）
            for (const p of picked) {
              const income = p.direction === 'income';
              // 子分类拼「主 - 子」；支付方式/资金账户用确认卡选的（花呗系 → addRecord 自动延迟扣款）
              const subCategory = p.subCategory ? `${p.category ?? ''} - ${p.subCategory}` : p.category ? p.category : undefined;
              await addRecord({
                date: p.date,
                category: income ? '收入' : '支出',
                itemName: p.merchant,
                amount: p.amount,
                unitPrice: p.amount,
                totalPrice: p.amount,
                place: income ? p.channel : undefined,
                paymentMethod: income ? p.channel : (p.payMethod ?? undefined),
                paymentChannel: income ? p.channel : p.channel,
                subCategory,
                notes: '截图识别',
              });
            }
            notice(`已入账 ${picked.length} 笔（截图识别）`, 'success');
            if (opts.panel) await refreshPanel();
            opts.onDone?.();
          }, dataNow.categories.支出);
        } catch (e) {
          notice(e instanceof Error ? e.message : String(e), 'warning');
        } finally {
          visionBtn.disabled = false;
          visionBtn.textContent = '从截图识别（支付宝/微信账单）';
        }
      })();
    });
    document.body.appendChild(fileInput);
    fileInput.click();
  });
  box.appendChild(visionBtn);

  // --- 高级区（分期 / 场所 / 平台 / 支出区分 / 备注） ---
  const adv = document.createElement('details');
  adv.className = 'bz-acc-adv';
  const advSum = document.createElement('summary');
  advSum.textContent = '更多（分期 · 场所 · 平台 · 支出区分 · 备注）';
  adv.appendChild(advSum);
  const advBody = document.createElement('div');
  advBody.className = 'bz-acc-adv-body';
  adv.appendChild(advBody);

  const instInp = uiInput({ inputmode: 'decimal', placeholder: '期数，如 3' });
  const instField = uiField({ label: '免息分期期数', control: instInp, desc: '录入即拆成多条待扣款（每期一条）' });
  advBody.appendChild(instField);

  const placeInp = uiInput({ placeholder: '实体店 / 拼多多 / 京东…' });
  advBody.appendChild(uiField({ label: '使用场所', control: placeInp }));
  const placeSuggest = uiSuggest({ anchor: placeInp, source: () => placeCandidates(data), max: 20 });

  const platformInp = uiInput({ placeholder: '支付宝 / 微信 / 京东…' });
  advBody.appendChild(uiField({ label: '支付平台', control: platformInp }));
  const platformSuggest = uiSuggest({ anchor: platformInp, source: () => platformCandidates(data), max: 20 });

  const spendTypeHost = document.createElement('div');
  const spendTypeField = uiField({ label: '支出区分', control: spendTypeHost });
  advBody.appendChild(spendTypeField);

  const notesInp = document.createElement('textarea');
  notesInp.className = 'bz-input bz-acc-notes';
  notesInp.rows = 2;
  notesInp.placeholder = '备注（可选）';
  advBody.appendChild(uiField({ label: '备注', control: notesInp }));
  box.appendChild(adv);

  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const footer = document.createElement('div');
  footer.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '记一笔';
  footer.append(cancelBtn, okBtn);
  box.appendChild(footer);

  const { close, popup } = uiModal({
    content: box,
    maxWidth: 420,
    className: 'bz-acc-entry-popup',
    title: '记一笔',
    onClose: () => {
      subSuggest.close();
      placeSuggest.close();
      platformSuggest.close();
    },
  });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());

  const fail = (msg: string): void => {
    errLine.textContent = msg;
  };

  function lastUsed(): LastUsedDefaults | undefined {
    return curMode === '收入' ? data.lastUsed?.income : data.lastUsed?.expense;
  }

  function buildCat(defOverride?: string): void {
    const cats = curMode === '收入' ? data.categories.收入 : data.categories.支出;
    const lastMain = mainOf(lastUsed()?.subCategory ?? '');
    const def = defOverride ?? (cats.includes(lastMain) ? lastMain : cats[0] ?? '');
    const sel = uiSelect<string>({
      options: [...cats.map((c) => ({ value: c, label: c })), OPT_CUSTOM_ITEM],
      value: def,
      placeholder: '选分类',
      onChange: (v) => {
        if (v === OPT_CUSTOM) {
          void (async () => {
            const name = await promptTextModal({ title: '自定义分类', desc: curMode === '收入' ? '新的收入分类（永久保留）' : '新的支出分类（永久保留）', placeholder: '分类名' });
            if (!name) { buildCat(); return; }
            try {
              await addCustomCategory(curMode, name);
              if (!data.categories[curMode].includes(name)) data.categories[curMode].push(name);
              buildCat(name);
            } catch (e) {
              notice(e instanceof Error ? e.message : String(e), 'warning');
              buildCat();
            }
          })();
          return;
        }
        vals.cat = v;
        subInp.value = '';
        syncSub();
      },
    });
    catHost.replaceChildren(sel.el);
    vals.cat = def;
  }

  function buildMethod(defOverride?: string): void {
    const customs = data.customMethods ?? [];
    const options = [...DELAYED_PAYMENT_METHODS, ...customs, ...accountOptions(data)].map((m) => ({ value: m, label: m }));
    const last = lastUsed()?.paymentMethod ?? '';
    const def = defOverride ?? (last && options.some((o) => o.value === last) ? last : '现金');
    const sel = uiSelect<string>({
      options: [...options, OPT_CUSTOM_ITEM],
      value: def,
      placeholder: '选支付方式',
      onChange: (v) => {
        if (v === OPT_CUSTOM) {
          void (async () => {
            const name = await promptTextModal({ title: '自定义支付方式', desc: '如「拼多多月付」；不在延迟扣款清单里 = 即时支付，走资金账户', placeholder: '支付方式名' });
            if (!name) { buildMethod(); return; }
            try {
              await addCustomMethod(name);
              data.customMethods = [...(data.customMethods ?? []), ...(data.customMethods ?? []).includes(name) ? [] : [name]];
              buildMethod(name);
            } catch (e) {
              notice(e instanceof Error ? e.message : String(e), 'warning');
              buildMethod();
            }
          })();
          return;
        }
        vals.method = v;
        syncDelayed();
      },
    });
    methodHost.replaceChildren(sel.el);
    vals.method = def;
    syncDelayed();
  }

  function buildChannel(defOverride?: string): void {
    const names = accountOptions(data);
    const preset = opts.presetChannel && names.includes(opts.presetChannel) ? opts.presetChannel : '';
    const last = lastUsed()?.paymentChannel ?? '';
    const def = defOverride ?? (preset || (names.includes(last) ? last : names[0] ?? ''));
    const sel = uiSelect<string>({
      options: [...names.map((n) => ({ value: n, label: n })), OPT_CUSTOM_ITEM],
      value: def,
      placeholder: '选资金账户',
      onChange: (v) => {
        if (v === OPT_CUSTOM) {
          void (async () => {
            const name = await promptTextModal({ title: '自定义资金账户', desc: '真账户：余额 0 起步，总览/转账/调余额与普通账户一致（可用「调余额」给期初）', placeholder: '账户名' });
            if (!name) { buildChannel(); return; }
            try {
              await addCustomAccount(name);
              if (data.accounts[name] === undefined) data.accounts[name] = 0;
              buildChannel(name);
            } catch (e) {
              notice(e instanceof Error ? e.message : String(e), 'warning');
              buildChannel();
            }
          })();
          return;
        }
        vals.channel = v;
        syncPlatform();
      },
    });
    channelHost.replaceChildren(sel.el);
    vals.channel = def;
    syncPlatform();
  }

  /** 平台随账户带出（绑定表命中才写；手动改过就再选一次账户会覆盖——可改回任意值） */
  function syncPlatform(): void {
    const bound = platformForChannel(vals.channel);
    if (bound) platformInp.value = bound;
  }

  function buildSpendType(): void {
    const types = data.spendingTypes ?? [];
    const last = lastUsed()?.spendingType ?? '';
    const def = types.includes(last) ? last : '';
    const choice = uiChoice<string>({
      options: types.map((t) => ({ value: t, label: t })),
      value: def,
      className: 'bz-acc-spendtype',
      label: '支出区分',
      onChange: (v) => {
        vals.spendingType = v;
      },
    });
    spendTypeHost.replaceChildren(choice.el);
    vals.spendingType = def;
  }

  function syncSub(): void {
    const subs = data.subcategories?.[vals.cat] ?? [];
    subField.style.display = subs.length ? '' : 'none';
  }

  function syncDelayed(): void {
    const delayed = isDelayedMethod(vals.method);
    delayedHint.style.display = delayed ? '' : 'none';
    instField.style.display = vals.method === '分期付款' ? '' : 'none';
  }

  function rebuildModeDependent(): void {
    buildCat();
    buildChannel();
    const income = curMode === '收入';
    methodField.style.display = income ? 'none' : '';
    if (!income) buildMethod();
    spendTypeField.style.display = income ? 'none' : '';
    if (!income) buildSpendType();
    delayedHint.style.display = 'none';
    syncSub();
  }

  okBtn.addEventListener('click', () => {
    const name = nameInp.value.trim();
    const amount = Number(amountInp.value);
    if (!name) return fail('写一下物品名');
    if (!Number.isFinite(amount) || amount <= 0) return fail('金额要大于 0');
    const date = dateInp.value || today;
    const channel = vals.channel || undefined;
    const income = curMode === '收入';
    const sub = subInp.value.trim();
    const subCategory = vals.cat ? (sub ? `${vals.cat} - ${sub}` : vals.cat) : undefined;
    const period = Number(instInp.value);
    const input: NewRecordInput = {
      date,
      category: curMode,
      itemName: name,
      amount,
      subCategory,
      unitPrice: amount,
      totalPrice: amount,
      // 宏的收入流水同形：入账账户也写进 place（删除回滚按 place || paymentChannel 找账户）
      place: income ? channel : placeInp.value.trim() || undefined,
      paymentPlatform: platformInp.value.trim() || undefined,
      paymentMethod: income ? channel : vals.method || undefined,
      paymentChannel: channel,
      spendingType: income ? undefined : vals.spendingType || undefined,
      notes: notesInp.value.trim() || undefined,
      installment:
        !income && vals.method === '分期付款' && Number.isFinite(period) && period >= 2
          ? { period: Math.floor(period), amountPerPeriod: Math.round((amount / Math.floor(period)) * 100) / 100 }
          : undefined,
    };
    void (async () => {
      try {
        // 手输的子分类记进联想表（下次下拉即见；保存失败不拦记账）
        if (vals.cat && sub) { try { await ensureSubcategory(vals.cat, sub); } catch { /* 忽略 */ } }
        const rec = await addRecord(input);
        close();
        notice(
          rec.isDelayedPayment
            ? `已记账（延迟扣款·${rec.paymentMethod}）：${rec.itemName} ${money(recordAmount(rec))}`
            : `已记账：${rec.itemName} ${money(recordAmount(rec))}`,
          'success'
        );
        await refreshPanel();
        opts.onDone?.();
      } catch (e) {
        fail(e instanceof Error ? e.message : String(e));
      }
    })();
  });

  rebuildModeDependent();
  autofocusDesktopOnly(nameInp);
}

/* ---------- 转账 / 调余额 ---------- */

/** 账户间转账（命令 bz-accounting-transfer / 面板「转账」钮 / 账户行右键「从这里转出」） */
export async function openTransferDialog(app: App, presets?: { from?: string; to?: string }, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const names = accountOptions(data);
  if (names.length < 2) {
    notice('还没有两个可转账的账户（先记几笔账或调一次余额）', 'info');
    return;
  }

  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  let from = presets?.from && names.includes(presets.from) ? presets.from : names[0];
  let to = presets?.to && names.includes(presets.to) && presets.to !== from ? presets.to : names.find((n) => n !== from) ?? from;

  const fromSel = uiSelect<string>({ options: names.map((n) => ({ value: n, label: n })), value: from, placeholder: '转出账户', onChange: (v) => { from = v; } });
  box.appendChild(uiField({ label: '转出账户', control: fromSel.el }));
  const toSel = uiSelect<string>({ options: names.map((n) => ({ value: n, label: n })), value: to, placeholder: '转入账户', onChange: (v) => { to = v; } });
  box.appendChild(uiField({ label: '转入账户', control: toSel.el }));
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '金额', control: amountInp }));
  const dateInp = uiInput({ type: 'date', value: todayKey() });
  box.appendChild(uiField({ label: '日期', control: dateInp }));
  const notesInp = uiInput({ placeholder: '备注（可选）' });
  box.appendChild(uiField({ label: '备注', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '转账';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 380, className: 'bz-acc-transfer-popup', title: '账户转账' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const amount = Number(amountInp.value);
    if (from === to) { errLine.textContent = '转出与转入必须是两个不同账户'; return; }
    if (!Number.isFinite(amount) || amount <= 0) { errLine.textContent = '转账金额必须为正数'; return; }
    void (async () => {
      try {
        await transferFunds({ from, to, amount, date: dateInp.value || undefined, notes: notesInp.value.trim() || undefined });
        close();
        notice(`已转账：${from} → ${to} ${money(amount)}`, 'success');
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
}

/** 调整余额（面板「调余额」钮；导入重跑后的余额缺口也走这里补）。
 *  股票账户的「更改金额」记为手续费（2026-11-30 用户要求）：现金少于账面的差额进「手续费汇总」
 *  并计入亏损，现金调增记为手续费退回——弹窗里说明并实时预览，别让人以为是在改一笔本金。 */
export async function openAdjustDialog(app: App, presetAccount?: string, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const names = accountOptions(data);
  const account = presetAccount && names.includes(presetAccount) ? presetAccount : names[0] ?? '';
  if (!account) {
    notice('还没有资金账户', 'info');
    return;
  }
  let cur = account;
  let curBalance = 0;

  const box = document.createElement('div');
  box.className = 'bz-acc-form';

  const accSel = uiSelect<string>({ options: names.map((n) => ({ value: n, label: n })), value: cur, placeholder: '账户', onChange: (v) => { cur = v; void syncBalance(); } });
  box.appendChild(uiField({ label: '账户', control: accSel.el }));
  const hint = document.createElement('div');
  hint.className = 'bz-acc-pending-meta';
  box.appendChild(hint);
  const balanceInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '调整后余额', control: balanceInp }));
  const preview = document.createElement('div');
  preview.className = 'bz-acc-pending-meta';
  box.appendChild(preview);
  const notesInp = uiInput({ placeholder: '为什么调（可选）' });
  box.appendChild(uiField({ label: '说明', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '调整';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 380, className: 'bz-acc-adjust-popup', title: '调整余额' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());

  /** 股票账户：实时预览这次调整会记多少手续费（其余账户口径不变，不预览） */
  function syncPreview(): void {
    const raw = balanceInp.value.trim();
    const nb = Number(raw);
    if (cur !== '股票' || raw === '' || !Number.isFinite(nb)) { preview.textContent = ''; return; }
    const fee = curBalance - nb;
    preview.textContent = Math.abs(fee) < 0.005
      ? '与当前现金一致，不会有变动'
      : fee > 0 ? `将记手续费 ${money(fee)}（计入亏损）` : `将记手续费退回 ${money(-fee)}`;
  }
  balanceInp.addEventListener('input', syncPreview);

  async function syncBalance(): Promise<void> {
    const d = await loadAccounting();
    curBalance = Number(d.accounts[cur] ?? 0) || 0;
    balanceInp.value = String(d.accounts[cur] ?? 0);
    hint.textContent = cur === '股票' ? '差额记为手续费（计入亏损）；调增记为退回' : '';
    syncPreview();
  }
  void syncBalance();

  okBtn.addEventListener('click', () => {
    const nb = Number(balanceInp.value);
    if (!Number.isFinite(nb)) { errLine.textContent = '余额必须是数字'; return; }
    void (async () => {
      try {
        const { delta, snapshot } = await adjustBalance({ account: cur, newBalance: nb, notes: notesInp.value.trim() || undefined });
        close();
        const said = cur === '股票'
          ? (delta < 0 ? `已记手续费 ${money(-delta)}` : `已记手续费退回 ${money(delta)}`)
          : `已调整「${cur}」余额：${delta > 0 ? '+' : '−'}${money(Math.abs(delta))}`;
        notice(said, 'success');
        notifyUndo(
          said,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(snapshot);
              notice('已撤销这次调整', 'info');
              await refreshPanel();
              await onDone?.();
            })();
          },
          { type: 'restore' }
        );
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
}

/* ---------- 待扣款管理 ---------- */

interface PendingRow {
  id: string;
  selected: boolean;
}

/** 待扣款管理（命令 bz-accounting-pending / 面板「待扣款」钮 / 总览分组行点击）：
 *  勾选批量扣款 / 单笔取消；presetMethod = 只看这一种支付方式（总览「花呗 19 笔 ¥…」点进来） */
export async function openPendingManager(app: App, presetMethod?: string): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const names = accountOptions(data);
  // 扣款账户默认余额宝（2026-11-28 用户指定；不在账户表时回落第一个）
  let deductAccount = names.includes('余额宝') ? '余额宝' : names[0] ?? '';
  let rows: PendingRow[] = [];

  const box = document.createElement('div');
  box.className = 'bz-acc-pending';

  const listEl = document.createElement('div');
  listEl.className = 'bz-acc-pending-list';
  box.appendChild(listEl);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-pending-foot';
  const accSel = uiSelect<string>({ options: names.map((n) => ({ value: n, label: n })), value: deductAccount, placeholder: '扣款账户', onChange: (v) => { deductAccount = v; } });
  foot.appendChild(accSel.el);
  const dateInp = uiInput({ type: 'date', value: todayKey() });
  foot.appendChild(dateInp);
  box.appendChild(foot);

  const foot2 = document.createElement('div');
  foot2.className = 'bz-acc-pending-foot';
  // 合并扣款 = 「以月为单位记总账、整体扣除」（2026-11-28 用户拍板）：一笔汇总变动
  const mergedBtn = document.createElement('button');
  mergedBtn.className = 'bz-btn bz-btn--primary';
  const deductBtn = document.createElement('button');
  deductBtn.className = 'bz-btn';
  foot2.append(mergedBtn, deductBtn);
  box.appendChild(foot2);

  const { close } = uiModal({ content: box, maxWidth: 480, className: 'bz-acc-pending-popup', head: true, title: presetMethod ? `延迟扣款 · ${presetMethod}` : '延迟扣款管理' });

  function selectedRows(): PendingRow[] {
    return rows.filter((r) => r.selected);
  }

  function syncBtnLabel(): void {
    const sel = selectedRows();
    const total = sel.reduce((s, r) => {
      const p = data.pendingDeductions.find((x) => x.id === r.id);
      return s + (Number(p?.amount) || 0);
    }, 0);
    mergedBtn.textContent = sel.length ? `合并为一笔扣款 ${money(total)}` : '合并为一笔扣款';
    mergedBtn.disabled = sel.length === 0;
    deductBtn.textContent = sel.length ? `逐笔扣款 ${sel.length} 笔` : '逐笔扣款';
    deductBtn.disabled = sel.length === 0;
  }

  function render(): void {
    const pendings = data.pendingDeductions
      .filter((p) => p.status === 'pending')
      .filter((p) => !presetMethod || p.paymentMethod === presetMethod)
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    const kept = new Set(pendings.map((p) => p.id));
    rows = rows.filter((r) => kept.has(r.id));
    for (const p of pendings) {
      if (!rows.some((r) => r.id === p.id)) rows.push({ id: p.id, selected: false });
    }
    listEl.replaceChildren();
    if (!pendings.length) {
      const empty = uiEmpty({ icon: 'credit-card', title: '没有待扣的账', desc: '用花呗 / 先用后付 / 分期 / 白条记账时，账会先进这里等扣款。' });
      listEl.appendChild(empty);
      foot.style.display = 'none';
      foot2.style.display = 'none';
      return;
    }
    foot.style.display = '';
    foot2.style.display = '';
    // 按月分组（月头 = 合计 + 一键选本月）——「以月为单位记总账」的挑选面
    const byMonth = new Map<string, PendingDeduction[]>();
    for (const p of pendings) {
      const m = (p.date ?? '').slice(0, 7) || '未知月份';
      const list = byMonth.get(m);
      if (list) list.push(p);
      else byMonth.set(m, [p]);
    }
    for (const [month, items] of byMonth) {
      const sum = items.reduce((s, p) => s + (Number(p.amount) || 0), 0);
      const head = document.createElement('div');
      head.className = 'bz-acc-pending-month';
      const label = document.createElement('span');
      label.textContent = `${month} · ${items.length} 笔 · ${money(sum)}`;
      const pickBtn = document.createElement('button');
      pickBtn.className = 'bz-acc-pending-pick';
      const allPicked = items.every((p) => rows.find((r) => r.id === p.id)?.selected);
      pickBtn.textContent = allPicked ? '取消本月' : '选本月';
      pickBtn.addEventListener('click', () => {
        const target = !allPicked;
        for (const p of items) {
          const r = rows.find((x) => x.id === p.id);
          if (r) r.selected = target;
        }
        render();
      });
      head.append(label, pickBtn);
      listEl.appendChild(head);
      for (const p of items) {
        const row = rows.find((r) => r.id === p.id)!;
        const el = document.createElement('div');
        el.className = 'bz-acc-pending-row';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = row.selected;
        cb.addEventListener('change', () => {
          row.selected = cb.checked;
          syncBtnLabel();
        });
        const label2 = document.createElement('div');
        label2.className = 'bz-acc-pending-main';
        const itemName = document.createElement('span');
        itemName.className = 'bz-acc-pending-item';
        itemName.textContent = p.itemName;
        const meta = document.createElement('span');
        meta.className = 'bz-acc-pending-meta';
        meta.textContent = `${p.date.slice(5)} · ${p.paymentMethod}`;
        const amt = document.createElement('span');
        amt.className = 'bz-acc-pending-amt';
        amt.textContent = money(p.amount);
        label2.append(itemName, meta, amt);
        const cancelB = document.createElement('button');
        cancelB.className = 'bz-icon-btn bz-touch-target';
        cancelB.title = '不再扣这笔';
        cancelB.textContent = '✕';
        cancelB.addEventListener('click', () => {
          void (async () => {
            const ok = await openFlowDialog({
              title: '不再扣这笔？',
              message: `${p.itemName} ${money(p.amount)}（${p.paymentMethod}）\n只取消待扣，原流水保留；余额不动。`,
              actions: [
                { label: '保留', value: 'keep' },
                { label: '不再扣', value: 'cancel', danger: true },
              ],
              className: 'bz-acc-flow-dialog',
            });
            if (ok !== 'cancel') return;
            await cancelPending(p.id, '手动取消');
            notice(`已取消待扣：${p.itemName}`, 'info');
            await reloadAndRender();
          })();
        });
        el.append(cb, label2, cancelB);
        // 单笔右键菜单 / 移动长按（2026-11-28 用户要求）：改金额（部分退款）与删除记账
        attachItemActions(el, [
          { icon: 'pencil-line', label: '改金额', onClick: () => void openEditAmountModal(app, p, reloadAndRender) },
          {
            icon: 'trash-2',
            label: '删除记账',
            kind: 'danger',
            onClick: () => {
              void (async () => {
                const ok = await openFlowDialog({
                  title: '删除这笔记账？',
                  message: `${p.itemName} ${money(p.amount)}（${p.date} · ${p.paymentMethod}）\n整条流水删除，花呗待付款里同步消失；删错可撤销。`,
                  actions: [
                    { label: '保留', value: 'keep' },
                    { label: '删除', value: 'delete', danger: true },
                  ],
                  className: 'bz-acc-flow-dialog',
                });
                if (ok !== 'delete') return;
                const out = await deleteRecord(p.recordId);
                if (!out) {
                  notice('找不到对应的记账流水（可能已删）', 'warning');
                  await reloadAndRender();
                  return;
                }
                notifyUndo(
                  `已删除「${p.itemName}」，待扣同步取消`,
                  () => {
                    void (async () => {
                      await restoreDeleteSnapshot(out.snapshot);
                      notice('已恢复这笔记账', 'info');
                      await refreshPanel();
                    })();
                  },
                  { type: 'restore' }
                );
                await reloadAndRender();
              })();
            },
          },
        ], {
          sheetClass: 'bz-acc-sheet',
          sheetTitle: p.itemName,
          sheetSub: `${p.date} · ${p.paymentMethod} · ${money(p.amount)}`,
        });
        listEl.appendChild(el);
      }
    }
    syncBtnLabel();
  }

  async function reloadAndRender(): Promise<void> {
    const fresh = await loadAccounting();
    data.pendingDeductions = fresh.pendingDeductions;
    data.accounts = fresh.accounts;
    rows = [];
    render();
    await refreshPanel();
  }

  function doDeduct(merged: boolean): void {
    const ids = selectedRows().map((r) => r.id);
    if (!ids.length) return;
    void (async () => {
      try {
        const { done, total, snapshot } = await deductPendings(ids, deductAccount, dateInp.value || undefined, {
          merged,
          note: merged ? `延迟扣款汇总: ${presetMethod ?? '多方式'} ${ids.length} 笔（${dateInp.value || todayKey()}）` : undefined,
        });
        close();
        notifyUndo(
          merged
            ? `已整体扣除 ${done} 笔 共 ${money(total)}（${deductAccount}，一笔汇总）`
            : `已扣款 ${done} 笔 共 ${money(total)}（${deductAccount}）`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(snapshot);
              notice('已撤销这笔扣款', 'info');
              await refreshPanel();
            })();
          },
          { type: 'restore' }
        );
        await refreshPanel();
      } catch (e) {
        notice(e instanceof Error ? e.message : String(e), 'warning');
      }
    })();
  }

  mergedBtn.addEventListener('click', () => doDeduct(true));
  deductBtn.addEventListener('click', () => doDeduct(false));

  render();
}

/* ---------- 账户明细 / 删除流水 ---------- */

/** 账户变动明细（总览点账户行弹出；只读） */
export async function openAccountDetail(app: App, account: string): Promise<void> {
  if (account === '股票') return void openStockDetail(app); // 股票专用三段式（2026-11-28 用户要求）
  initAccountingStore();
  const data = await loadAccounting();
  const transfers = data.transferRecords
    .filter((t) => t.fromAccount === account || t.toAccount === account)
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
    .slice(0, 60);

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const balance = document.createElement('div');
  balance.className = 'bz-acc-detail-balance';
  const bLabel = document.createElement('span');
  const bVal = document.createElement('b');
  bVal.textContent = money(data.accounts[account] ?? 0);
  balance.append(bLabel, bVal);
  box.appendChild(balance);

  // 股票账户三段式（2026-11-28 用户要求）：余额行（现金/持仓/账户价值）→ 统计双卡
  // （资金流：转入/转出/净额；盈亏：盈利/亏损/净额，名字按多的一边定）→ 滚动明细。
  // 统计对全量数据算，不受列表 60 条截断影响；桌面双卡左右分栏，移动端上下摞（CSS）。
  if (account === '股票') {
    const stock = stockAccountOf(data.accounts, data.stocks);
    bLabel.textContent = '账户价值（现金 + 持仓成本）';
    bVal.textContent = money(stock.value);
    const sub = document.createElement('span');
    sub.className = 'bz-acc-detail-sub';
    sub.textContent = `现金 ${money(stock.cash)} · 持仓成本 ${money(stock.cost)}`;
    balance.appendChild(sub);

    const st = stockDetailStats(data.records, data.transferRecords);
    const flowNet = st.transferIn - st.transferOut;
    const adjustNet = st.adjustIn - st.adjustOut;
    const pnlNet = st.tradeProfit - st.tradeLoss;
    const stats = document.createElement('div');
    stats.className = 'bz-acc-statgrid';
    const mkCard = (title: string, rows: [string, string][], netLabel: string, netValue: number, positive: boolean): HTMLElement => {
      const card = document.createElement('div');
      card.className = 'bz-acc-statcard';
      const t = document.createElement('div');
      t.className = 'bz-acc-statcard-title';
      t.textContent = title;
      card.appendChild(t);
      for (const [k, v] of rows) {
        const row = document.createElement('div');
        row.className = 'bz-acc-statcard-row';
        const kEl = document.createElement('span');
        kEl.textContent = k;
        const vEl = document.createElement('span');
        vEl.textContent = v;
        row.append(kEl, vEl);
        card.appendChild(row);
      }
      const net = document.createElement('div');
      net.className = 'bz-acc-statcard-net' + (positive ? ' is-pos' : ' is-neg');
      const nk = document.createElement('span');
      nk.textContent = netLabel;
      const nv = document.createElement('b');
      nv.textContent = `${netValue >= 0 ? '+' : '−'}${money(Math.abs(netValue))}`;
      net.append(nk, nv);
      card.appendChild(net);
      return card;
    };
    // 三卡口径（2026-11-28 用户纠错）：调整单列——「快速设置资金」对市值既不是真钱
    // 进出也不是真实盈亏，混进任何一卡都会双重计数
    stats.append(
      mkCard('资金流', [['转入', money(st.transferIn)], ['转出', money(st.transferOut)]], flowNet > 0 ? '净转入' : flowNet < 0 ? '净转出' : '净额', flowNet, flowNet >= 0),
      mkCard('余额调整（历史对市值）', [['调增', money(st.adjustIn)], ['调减', money(st.adjustOut)]], adjustNet >= 0 ? '净调增' : '净调减', adjustNet, adjustNet >= 0),
      mkCard('交易盈亏（卖出实现）', [['盈利', money(st.tradeProfit)], ['亏损', money(st.tradeLoss)]], pnlNet > 0 ? '盈利' : pnlNet < 0 ? '亏损' : '持平', pnlNet, pnlNet >= 0)
    );
    box.appendChild(stats);
  } else {
    bLabel.textContent = '当前余额';
  }

  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  if (!transfers.length) {
    list.appendChild(uiEmpty({ icon: 'arrow-left-right', title: '这个账户还没有变动' }));
  } else {
    for (const t of transfers) {
      const isIn = t.toAccount === account && t.fromAccount !== account;
      const row = document.createElement('div');
      row.className = 'bz-acc-detail-row' + (isIn ? ' is-in' : '');
      const d = document.createElement('span');
      d.className = 'bz-acc-detail-date';
      d.textContent = t.date;
      const w = document.createElement('span');
      w.className = 'bz-acc-detail-what';
      w.textContent = `${TYPE_LABEL[t.type] ?? t.type}${t.notes ? ' · ' + t.notes : ''}`;
      const a = document.createElement('span');
      a.className = 'bz-acc-detail-amt';
      a.textContent = `${isIn ? '+' : '−'}${money(t.amount)}`;
      row.append(d, w, a);
      list.appendChild(row);
    }
  }
  box.appendChild(list);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  // 「记一笔」就近入口（2026-11-28 用户要求）：对着这个账户直接记账，资金账户预选
  const recordBtn = document.createElement('button');
  recordBtn.className = 'bz-btn bz-btn--primary';
  recordBtn.textContent = '记一笔';
  recordBtn.addEventListener('click', () => {
    close();
    openRecordModal(app, { presetChannel: account });
  });
  const adjustBtn = document.createElement('button');
  adjustBtn.className = 'bz-btn';
  adjustBtn.textContent = '调整余额';
  adjustBtn.addEventListener('click', () => {
    close();
    void openAdjustDialog(app, account);
  });
  foot.append(recordBtn, adjustBtn);
  box.appendChild(foot);

  const { close } = uiModal({ content: box, maxWidth: 520, className: 'bz-acc-detail-popup', head: true, title: `${account} · 资金变动` });
}

/** 某月某资金账户的支出明细（总览「本月消费」分组行点开，2026-11-28 用户要求）。
 *  每行标出这笔是否还没扣（花呗/先用后付等延迟扣款）——「本月消费」含未扣的、待扣款只含未扣的，
 *  两边差多少由哪些笔构成，在这里一眼可见。 */
async function openChannelMonthDetail(app: App, channel: string, yearMonth: string): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const records = channelMonthRecords(data.records, channel, yearMonth);
  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const balance = document.createElement('div');
  balance.className = 'bz-acc-detail-balance';
  const label = document.createElement('span');
  label.textContent = `${records.length} 笔 · 合计`;
  const total = document.createElement('b');
  total.textContent = money(records.reduce((s, r) => s + recordAmount(r), 0));
  balance.replaceChildren(label, total);
  box.appendChild(balance);
  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  if (!records.length) {
    list.appendChild(uiEmpty({ icon: 'wallet', title: '这个账户本月没有支出' }));
  } else {
    for (const r of records) {
      const row = document.createElement('div');
      row.className = 'bz-acc-detail-row';
      const d = document.createElement('span');
      d.className = 'bz-acc-detail-date';
      d.textContent = r.date ?? '';
      const w = document.createElement('span');
      w.className = 'bz-acc-detail-what';
      const pending = hasOpenPending(r.id, data.pendingDeductions);
      w.textContent =
        `${r.itemName ?? ''}${r.subCategory ? ' · ' + r.subCategory : ''}` +
        (pending ? `（${r.paymentMethod ?? '延迟扣款'} · 未扣）` : '');
      const a = document.createElement('span');
      a.className = 'bz-acc-detail-amt';
      a.textContent = '−' + money(recordAmount(r));
      row.append(d, w, a);
      list.appendChild(row);
    }
  }
  box.appendChild(list);
  uiModal({ content: box, maxWidth: 520, className: 'bz-acc-detail-popup', head: true, title: `${channel} · ${yearMonth} 支出` });
}

/** 删除一笔流水（可逆）：确认 → 回滚 → notifyUndo */
async function confirmDeleteRecord(app: App, rec: AccountingRecord): Promise<void> {  const res = await openFlowDialog({
    title: '删除这笔流水？',
    message: `${rec.date ?? ''} ${rec.itemName ?? ''} ${money(recordAmount(rec))}\n关联的余额变动与待扣款一并回滚，删错可以撤销。`,
    actions: [
      { label: '保留', value: 'keep' },
      { label: '删除', value: 'delete', danger: true },
    ],
    className: 'bz-acc-flow-dialog',
  });
  if (res !== 'delete') return;
  const out = await deleteRecord(rec.id);
  if (!out) return;
  notifyUndo(
    `已删除「${rec.itemName ?? ''}」`,
    () => {
      void (async () => {
        await restoreDeleteSnapshot(out.snapshot);
        notice('已恢复这笔流水', 'info');
        await refreshPanel();
      })();
    },
    { type: 'restore' }
  );
  await refreshPanel();
}

/* ---------- 改金额（部分退款） ---------- */

/** 改一笔流水的金额（待扣列表右键「改金额」）：流水与待扣同步改，差额按规则进/出账户 */
async function openEditAmountModal(
  app: App,
  pending: import('./types').PendingDeduction,
  onDone: () => Promise<void>
): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const record = data.records.find((r) => r.id === pending.recordId);
  if (!record) {
    notice('找不到对应的记账流水（可能已删）', 'warning');
    return;
  }

  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = `${record.date ?? ''} · ${record.itemName ?? ''} · 现 ${money(recordAmount(record))}`;
  box.appendChild(head);
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00', value: String(recordAmount(record)) });
  box.appendChild(uiField({ label: '改为', control: amountInp, desc: '部分退款就改成实际金额；待扣金额同步更新，差额自动进/出资金账户' }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '改金额';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '改记账金额' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const n = Number(amountInp.value);
    if (!Number.isFinite(n) || n <= 0) { errLine.textContent = '金额要大于 0（全额退款请直接删除这笔）'; return; }
    void (async () => {
      try {
        const out = await updateRecordAmount(pending.recordId, n);
        if (!out) { errLine.textContent = '找不到这条流水'; return; }
        close();
        notice(`已改金额：${record.itemName ?? ''} ${money(out.old)} → ${money(n)}`, 'success');
        notifyUndo(
          `已改金额：${record.itemName ?? ''} ${money(out.old)} → ${money(n)}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已恢复原金额', 'info');
              await refreshPanel();
            })();
          },
          { type: 'restore' }
        );
        await onDone();
        await refreshPanel();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/* ---------- 消费汇总（年报/月报） ---------- */

/** 消费汇总（面板「消费汇总」钮）：年份可选、全年/按月可切，总支出 + 主分类明细 + 收入对照 */
/** 消费汇总（面板「消费汇总」钮）：支出/收入两段，各自主分类明细；
 *  投资按期间净额落一边（净盈余记投资收入、净亏损记投资支出；暂只统计股票账户）。 */
export async function openSpendReport(app: App): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const thisYear = todayKey().slice(0, 4);
  const years = spendYears(data.records);
  if (!years.includes(thisYear)) years.unshift(thisYear);

  let year = thisYear;
  let scope: '全年' | '按月' = '全年';
  let tab: '支出' | '收入' = '支出';
  let month = todayKey().slice(5, 7);

  const box = document.createElement('div');
  box.className = 'bz-acc-report';

  const ctrl = document.createElement('div');
  ctrl.className = 'bz-acc-report-ctrl';
  const yearHost = document.createElement('div');
  ctrl.appendChild(yearHost);
  const scopeHost = document.createElement('div');
  ctrl.appendChild(scopeHost);
  const tabHost = document.createElement('div');
  ctrl.appendChild(tabHost);
  box.appendChild(ctrl);

  const body = document.createElement('div');
  body.className = 'bz-acc-report-body';
  box.appendChild(body);

  uiModal({ content: box, maxWidth: 520, className: 'bz-acc-report-popup', head: true, title: '消费汇总' });

  function pct(amount: number, total: number): string {
    if (total <= 0) return '';
    return `${((amount / total) * 100).toFixed(1)}%`;
  }

  function catRow(kind: '支出' | '收入', c: { category: string; count: number; amount: number }, total: number, yearMonth: string | undefined): HTMLElement {
    const row = document.createElement('button');
    row.className = 'bz-acc-report-row';
    row.title = '查看明细';
    const name = document.createElement('span');
    name.className = 'bz-acc-report-name';
    name.textContent = c.category;
    const count = document.createElement('span');
    count.className = 'bz-acc-report-count';
    count.textContent = `${c.count} 笔`;
    const p = document.createElement('span');
    p.className = 'bz-acc-report-pct';
    p.textContent = pct(c.amount, total);
    const amt = document.createElement('span');
    amt.className = 'bz-acc-report-amt' + (kind === '收入' ? ' is-income' : '');
    amt.textContent = (kind === '收入' ? '+' : '') + money(c.amount);
    row.append(name, count, p, amt);
    row.addEventListener('click', () => void openSpendCategoryDetail(app, kind, year, yearMonth, c.category, render));
    return row;
  }

  /** 投资净额行（「亏损记支出、盈余记收入」）。
   *  数字 = 差额法总盈亏（汇总 − 累计净转入，全量口径不随年/月筛选变——流水口径
   *  被历史对市值的调整污染，用户 2026-11-28 纠错）；下钻 = 账户汇总。 */
  /** 投资两源各自落一行（2026-11-28 用户要求拆开）：股票=差额法累计、利息=期间净额。
   *  亏损行只在支出 tab、盈余行只在收入 tab。 */
  function investRow(bd: SpendBreakdown, kind: '支出' | '收入', yearMonth: string | undefined): HTMLElement[] {
    const out: HTMLElement[] = [];
    // 股票差额行
    if (bd.stockPnl !== 0) {
      const loss = bd.stockPnl < 0;
      if ((kind === '支出') === loss) {
        const row = document.createElement('button');
        row.className = 'bz-acc-report-row';
        row.title = '打开股票明细（收益 tab）';
        const name = document.createElement('span');
        name.className = 'bz-acc-report-name';
        name.textContent = loss ? '投资 · 股票（累计亏损）' : '投资 · 股票（累计盈余）';
        const amt = document.createElement('span');
        amt.className = 'bz-acc-report-amt' + (loss ? '' : ' is-income');
        amt.textContent = money(Math.abs(bd.stockPnl));
        row.append(name, amt);
        row.addEventListener('click', () => void openStockDetail(app));
        out.push(row);
      }
    }
    // 利息行（非股票账户利息/增值期间净额）
    if (bd.interestNet !== 0) {
      const loss = bd.interestNet < 0;
      if ((kind === '支出') === loss) {
        const row = document.createElement('button');
        row.className = 'bz-acc-report-row';
        row.title = '查看各账户盈亏汇总';
        const name = document.createElement('span');
        name.className = 'bz-acc-report-name';
        name.textContent = loss ? '投资 · 利息（净亏损）' : '投资 · 利息（净盈余）';
        const amt = document.createElement('span');
        amt.className = 'bz-acc-report-amt' + (loss ? '' : ' is-income');
        amt.textContent = money(Math.abs(bd.interestNet));
        row.append(name, amt);
        row.addEventListener('click', () => void openInvestPnlDetail(app, year, yearMonth, '利息'));
        out.push(row);
      }
    }
    return out;
  }

  function render(): void {
    // 控件
    const yearSel = uiSelect<string>({
      options: years.map((y) => ({ value: y, label: y === thisYear ? `${y} 年（今年）` : `${y} 年` })),
      value: year,
      placeholder: '年份',
      onChange: (v) => { year = v; render(); },
    });
    yearHost.replaceChildren(yearSel.el);
    const scopeChoice = uiChoice<'全年' | '按月'>({
      options: [{ value: '全年', label: '全年' }, { value: '按月', label: '按月' }],
      value: scope,
      className: 'bz-acc-report-scope',
      label: '汇总口径',
      onChange: (v) => { scope = v; render(); },
    });
    scopeHost.replaceChildren(scopeChoice.el);
    // 支出/收入 tab（2026-11-28 用户要求：一次只看一块）
    const tabChoice = uiChoice<'支出' | '收入'>({
      options: [{ value: '支出', label: '支出' }, { value: '收入', label: '收入' }],
      value: tab,
      className: 'bz-acc-report-scope',
      label: '统计块',
      onChange: (v) => { tab = v; render(); },
    });
    tabHost.replaceChildren(tabChoice.el);

    const yearMonth = scope === '全年' ? undefined : month;
    const bd = spendBreakdown(data, year, yearMonth);
    body.replaceChildren();

    // 按月：月份行（点选切换当月统计；金额按当前 tab 口径，2026-11-28 用户要求）
    if (scope === '按月') {
      const months = spendMonths(data.records, year, tab);
      const mTitle = document.createElement('div');
      mTitle.className = 'bz-acc-report-title';
      mTitle.textContent = `${year} 年各月（${tab}）`;
      body.appendChild(mTitle);
      if (!months.length) {
        body.appendChild(uiEmpty({ icon: 'pie-chart', title: `${year} 年还没有${tab}` }));
        return;
      }
      for (const m of months) {
        const row = document.createElement('button');
        row.className = 'bz-acc-report-mrow' + (m.month === month ? ' is-sel' : '');
        const name = document.createElement('span');
        name.className = 'bz-acc-report-name';
        name.textContent = `${year}-${m.month}`;
        const amt = document.createElement('span');
        amt.className = 'bz-acc-report-amt';
        amt.textContent = money(m.total);
        row.append(name, amt);
        row.addEventListener('click', () => { month = m.month; render(); });
        body.appendChild(row);
      }
    }

    // 当前 tab 的统计明细
    const isExp = tab === '支出';
    const total = isExp ? bd.total : bd.income;
    const title = document.createElement('div');
    title.className = 'bz-acc-report-title';
    title.textContent = `${tab} · ${yearMonth ? year + ' 年 ' + month + ' 月' : year + ' 年'} · ${money(total)}`;
    body.appendChild(title);
    // 收入 tab 专属：清理收入结转（2026-11-28 用户要求——收入归零重记，不影响账户金额）
    if (!isExp) {
      const cleanBtn = document.createElement('button');
      cleanBtn.className = 'bz-acc-manage';
      cleanBtn.textContent = '清理收入结转';
      cleanBtn.addEventListener('click', () => void confirmConsolidateIncome(app, async () => { await render(); }));
      body.appendChild(cleanBtn);
    }
    const cats = isExp ? bd.categories : bd.incomeCategories;
    const invs = investRow(bd, tab, yearMonth);
    if (!cats.length && !invs.length) {
      const none = document.createElement('div');
      none.className = 'bz-acc-none';
      none.textContent = isExp ? '这个期间没有支出' : '这个期间没有收入';
      body.appendChild(none);
      // 另一侧有货就给一键切换（按月模式点错侧的出口，2026-11-28 用户反馈）
      const other = isExp ? bd.income : bd.total;
      if (other > 0) {
        const hint = document.createElement('button');
        hint.className = 'bz-acc-manage';
        hint.textContent = `该月${isExp ? '收入' : '支出'} ${money(other)} → 切到${isExp ? '收入' : '支出'}查看`;
        hint.addEventListener('click', () => { tab = isExp ? '收入' : '支出'; render(); });
        body.appendChild(hint);
      }
    } else {
      for (const c of cats) body.appendChild(catRow(tab, c, total, yearMonth));
      for (const inv of invs) body.appendChild(inv);
    }
  }

  render();
}
/* ---------- 消费汇总·分类明细 ---------- */

/** 点消费汇总的分类行：该分类该期间的流水明细（日期降序，只读） */
export async function openSpendCategoryDetail(
  app: App,
  kind: '支出' | '收入',
  year: string,
  month: string | undefined,
  category: string,
  /** 改完类别后回调（消费汇总弹窗借此实时重算） */
  onChanged?: () => void
): Promise<void> {
  initAccountingStore();
  let selected = new Set<string>();

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const balance = document.createElement('div');
  balance.className = 'bz-acc-detail-balance';
  box.appendChild(balance);
  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  box.appendChild(list);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const changeBtn = document.createElement('button');
  changeBtn.className = 'bz-btn bz-btn--primary';
  foot.appendChild(changeBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 520, className: 'bz-acc-detail-popup', head: true, title: `${category} · ${year}${month ? ' 年 ' + month + ' 月' : ' 年'}` });
  bindFormSubmit(popup, () => changeBtn.click());

  function syncBtn(): void {
    changeBtn.textContent = selected.size ? `改类别（选中 ${selected.size} 笔）` : '勾选流水后可改类别';
    changeBtn.disabled = selected.size === 0;
  }

  async function render(): Promise<void> {
    const data = await loadAccounting();
    const records = kind === '支出'
      ? spendCategoryRecords(data.records, year, month, category)
      : spendIncomeCategoryRecords(data.records, year, month, category);
    const kept = new Set(records.map((r) => r.id));
    selected = new Set([...selected].filter((id) => kept.has(id)));
    const total = records.reduce((s, r) => s + recordAmount(r), 0);
    const bLabel = document.createElement('span');
    bLabel.textContent = `${records.length} 笔 · 合计`;
    const bVal = document.createElement('b');
    bVal.textContent = money(total);
    balance.replaceChildren(bLabel, bVal);
    list.replaceChildren();
    if (!records.length) {
      list.appendChild(uiEmpty({ icon: 'pie-chart', title: '没有这个分类的流水' }));
      foot.style.display = 'none';
      syncBtn();
      return;
    }
    foot.style.display = '';
    for (const r of records) {
      const row = document.createElement('div');
      row.className = 'bz-acc-detail-row bz-acc-detail-row--sel' + (kind === '收入' ? ' is-in' : '');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = selected.has(r.id);
      cb.addEventListener('change', () => {
        if (cb.checked) selected.add(r.id); else selected.delete(r.id);
        syncBtn();
      });
      const d = document.createElement('span');
      d.className = 'bz-acc-detail-date';
      d.textContent = r.date ?? '';
      const w = document.createElement('span');
      w.className = 'bz-acc-detail-what';
      w.textContent = `${r.itemName ?? ''}${r.subCategory ? ' · ' + r.subCategory : ''}${r.paymentChannel ? '（' + r.paymentChannel + '）' : ''}`;
      const a = document.createElement('span');
      a.className = 'bz-acc-detail-amt';
      a.textContent = (kind === '收入' ? '+' : '−') + money(recordAmount(r));
      row.append(cb, d, w, a);
      // 行右键/长按（2026-11-28 用户要求）：改金额 / 删除。
      // 未扣的延迟扣款流水**只能全链路删**（2026-11-28 对账事故）：只删明细会把待扣留成孤儿，
      // 统计与待扣两边永久对不上——那正是当时「余额宝 ≠ 花呗待扣」的残渣来源。
      const openPending = hasOpenPending(r.id, data.pendingDeductions);
      const actions: ItemAction[] = [
        { icon: 'pencil-line', label: '改金额', onClick: () => void confirmEditRecordAmount(app, r, render) },
      ];
      if (openPending) {
        actions.push({
          icon: 'trash-2', label: '删除记账（含未扣待扣）', kind: 'danger',
          onClick: () => {
            void (async () => {
              await confirmDeleteRecord(app, r);
              await render();
              onChanged?.();
            })();
          },
        });
      } else {
        actions.push({
          icon: 'trash-2', label: '删除明细（不动余额）', kind: 'danger',
          onClick: () => {
            void (async () => {
              const ok = await openFlowDialog({
                title: '删除这条明细？',
                message: `${r.date ?? ''} ${r.itemName ?? ''} ${money(recordAmount(r))}
只删明细记录，账户余额不动；统计即时按删除后重算，删错可撤销。`,
                actions: [
                  { label: '保留', value: 'keep' },
                  { label: '删除', value: 'delete', danger: true },
                ],
                className: 'bz-acc-flow-dialog',
              });
              if (ok !== 'delete') return;
              const out = await deleteRecordDetailOnly(r.id);
              if (!out) return;
              notifyUndo(
                `已删除明细「${out.itemName}」（余额不动）`,
                () => {
                  void (async () => {
                    await restoreDeleteSnapshot(out.snapshot);
                    notice('已恢复这条明细', 'info');
                    await refreshPanel();
                  })();
                },
                { type: 'restore' }
              );
              await render();
              await refreshPanel();
              onChanged?.();
            })();
          },
        });
      }
      attachItemActions(row, actions, { sheetTitle: r.itemName ?? '', sheetSub: `${r.date ?? ''} · ${money(recordAmount(r))}` });
      list.appendChild(row);
    }
    syncBtn();
  }

  changeBtn.addEventListener('click', () => {
    const ids = [...selected];
    if (!ids.length) return;
    openChangeCategoryModal(app, ids, async () => {
      await render();
      await refreshPanel();
      onChanged?.();
    });
  });

  await render();
}

/* ---------- 消费汇总·股票盈亏明细 ---------- */

/** 股票盈亏流水（投资行的下钻：增值/亏损调整与卖出盈亏逐笔；只读） */
export async function openInvestPnlDetail(app: App, year: string, month: string | undefined, kind?: '利息'): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const full = investPnlStats(data.records, year, month);
  const st = kind === '利息'
    ? { net: full.byAccount.filter((a) => a.account !== '股票').reduce((s, a) => s + a.amount, 0), byAccount: full.byAccount.filter((a) => a.account !== '股票'), records: full.records.filter((r) => investPnlAccountOf(r) !== '股票') }
    : full;

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const balance = document.createElement('div');
  balance.className = 'bz-acc-detail-balance';
  const bLabel = document.createElement('span');
  bLabel.textContent = `${st.records.length} 笔 · 净额（盈 + / 亏 −）`;
  const bVal = document.createElement('b');
  bVal.textContent = `${st.net >= 0 ? '+' : '−'}${money(Math.abs(st.net))}`;
  balance.append(bLabel, bVal);
  box.appendChild(balance);

  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  if (!st.byAccount.length) {
    list.appendChild(uiEmpty({ icon: 'trending-up', title: '这个期间没有投资盈亏流水' }));
  } else {
    // 账户汇总：点某个账户 → 该账户的盈亏流水明细（2026-11-28 用户要求）
    for (const a of st.byAccount) {
      const row = document.createElement('button');
      row.className = 'bz-acc-detail-row bz-acc-detail-row--link' + (a.amount >= 0 ? ' is-in' : '');
      row.title = '查看该账户明细';
      const w = document.createElement('span');
      w.className = 'bz-acc-detail-what';
      w.textContent = `${a.account} · ${a.count} 笔`;
      const amt = document.createElement('span');
      amt.className = 'bz-acc-detail-amt';
      amt.textContent = `${a.amount >= 0 ? '+' : '−'}${money(Math.abs(a.amount))}`;
      row.append(w, amt);
      row.addEventListener('click', () => void openInvestAccountDetail(app, year, month, a.account));
      list.appendChild(row);
    }
  }
  box.appendChild(list);

  uiModal({
    content: box,
    maxWidth: 520,
    className: 'bz-acc-detail-popup',
    head: true,
    title: `投资盈亏 · ${year}${month ? ' 年 ' + month + ' 月' : ' 年'}`,
  });
}

/** 单账户的投资盈亏流水（账户汇总下钻；日期降序，只读） */
export async function openInvestAccountDetail(
  app: App,
  year: string,
  month: string | undefined,
  account: string
): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const records = investPnlRecordsOf(data.records, year, month, account);
  const net = records.reduce((s, r) => s + recordAmount(r), 0);

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const balance = document.createElement('div');
  balance.className = 'bz-acc-detail-balance';
  const bLabel = document.createElement('span');
  bLabel.textContent = `${records.length} 笔 · 净额（盈 + / 亏 −）`;
  const bVal = document.createElement('b');
  bVal.textContent = `${net >= 0 ? '+' : '−'}${money(Math.abs(net))}`;
  balance.append(bLabel, bVal);
  box.appendChild(balance);

  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  if (!records.length) {
    list.appendChild(uiEmpty({ icon: 'trending-up', title: '这个账户没有盈亏流水' }));
  } else {
    for (const r of records) {
      const amount = recordAmount(r);
      const row = document.createElement('div');
      row.className = 'bz-acc-detail-row' + (amount >= 0 ? ' is-in' : '');
      const d = document.createElement('span');
      d.className = 'bz-acc-detail-date';
      d.textContent = r.date ?? '';
      const w = document.createElement('span');
      w.className = 'bz-acc-detail-what';
      w.textContent = `${r.itemName ?? ''}${r.subCategory ? ' · ' + r.subCategory : ''}`;
      const a = document.createElement('span');
      a.className = 'bz-acc-detail-amt';
      a.textContent = `${amount >= 0 ? '+' : '−'}${money(Math.abs(amount))}`;
      row.append(d, w, a);
      // 行右键/长按：改金额 / 删除明细（不动余额）——清理误记利息的入口（2026-11-28）
      attachItemActions(row, [
        { icon: 'pencil-line', label: '改金额', onClick: () => void confirmEditRecordAmount(app, r, async () => { await refreshPanel(); await openInvestPnlDetail(app, year, month, '利息'); }) },
        {
          icon: 'trash-2', label: '删除明细（不动余额）', kind: 'danger',
          onClick: () => {
            void (async () => {
              const ok = await openFlowDialog({
                title: '删除这条明细？',
                message: `${r.date ?? ''} ${r.itemName ?? ''} ${money(recordAmount(r))}
只删明细记录，账户余额不动；统计即时重算，删错可撤销。`,
                actions: [
                  { label: '保留', value: 'keep' },
                  { label: '删除', value: 'delete', danger: true },
                ],
                className: 'bz-acc-flow-dialog',
              });
              if (ok !== 'delete') return;
              const out = await deleteRecordDetailOnly(r.id);
              if (!out) return;
              notifyUndo(
                `已删除明细「${out.itemName}」（余额不动）`,
                () => {
                  void (async () => {
                    await restoreDeleteSnapshot(out.snapshot);
                    notice('已恢复这条明细', 'info');
                    await refreshPanel();
                  })();
                },
                { type: 'restore' }
              );
              await openInvestPnlDetail(app, year, month, '利息');
              await refreshPanel();
            })();
          },
        },
      ], { sheetTitle: r.itemName ?? '', sheetSub: `${r.date ?? ''} · ${money(recordAmount(r))}` });
      list.appendChild(row);
    }
  }
  box.appendChild(list);

  uiModal({
    content: box,
    maxWidth: 520,
    className: 'bz-acc-detail-popup',
    head: true,
    title: `${account} 盈亏 · ${year}${month ? ' 年 ' + month + ' 月' : ' 年'}`,
  });
}

/* ---------- 改类别弹窗 ---------- */

/** 批量改类别：主分类下拉（支持「＋ 自定义…」）+ 子分类可选；成功后按新类别实时重算 */
function openChangeCategoryModal(
  app: App,
  ids: string[],
  onDone: () => Promise<void>
): void {
  initAccountingStore();
  void (async () => {
    const data = await loadAccounting();
    const cats = data.categories.支出;
    let main = cats[0] ?? '';

    const box = document.createElement('div');
    box.className = 'bz-acc-form';
    const catHost = document.createElement('div');
    box.appendChild(uiField({ label: '新主分类', control: catHost }));
    const subInp = uiInput({ placeholder: '可选（如：AI）' });
    box.appendChild(uiField({ label: '新子分类', control: subInp, desc: '留空 = 只归主分类；手输的会进联想表' }));
    const subSuggest = uiSuggest({ anchor: subInp, source: () => subCandidatesFor(data, main), max: 30 });
    const errLine = document.createElement('div');
    errLine.className = 'bz-acc-form-err';
    box.appendChild(errLine);

    const foot = document.createElement('div');
    foot.className = 'bz-acc-form-foot';
    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'bz-btn';
    cancelBtn.textContent = '取消';
    const okBtn = document.createElement('button');
    okBtn.className = 'bz-btn bz-btn--primary';
    okBtn.textContent = `改类别（${ids.length} 笔）`;
    foot.append(cancelBtn, okBtn);
    box.appendChild(foot);

    const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '改类别', onClose: () => subSuggest.close() });
    bindFormSubmit(popup, () => okBtn.click());
    cancelBtn.addEventListener('click', () => close());

    function buildCat(def?: string): void {
      const sel = uiSelect<string>({
        options: [...cats.map((c) => ({ value: c, label: c })), OPT_CUSTOM_ITEM],
        value: def ?? main,
        placeholder: '选主分类',
        onChange: (v) => {
          if (v === OPT_CUSTOM) {
            void (async () => {
              const name = await promptTextModal({ title: '自定义分类', desc: '新的支出分类（永久保留）', placeholder: '分类名' });
              if (!name) { buildCat(); return; }
              try {
                await addCustomCategory('支出', name);
                if (!data.categories.支出.includes(name)) data.categories.支出.push(name);
                main = name;
                subInp.value = '';
                buildCat(name);
              } catch (e) {
                notice(e instanceof Error ? e.message : String(e), 'warning');
                buildCat();
              }
            })();
            return;
          }
          main = v;
          subInp.value = '';
        },
      });
      catHost.replaceChildren(sel.el);
    }
    buildCat();

    okBtn.addEventListener('click', () => {
      // 子分类当场从输入框读（2026-11-28 实锤 bug 的修复点）
      const sub = subInp.value.trim();
      const subCategory = sub ? `${main} - ${sub}` : main;
      void (async () => {
        try {
          // 手输的新子分类记进联想表（与记账表单共用一张表，永久保留；失败不拦改类别）
          if (sub) { try { await ensureSubcategory(main, sub); } catch { /* 忽略 */ } }
          const { count, snapshot } = await updateRecordCategory(ids, subCategory);
          close();
          notifyUndo(
            `已把 ${count} 笔改归类为「${subCategory}」`,
            () => {
              void (async () => {
                await restoreDeleteSnapshot(snapshot);
                notice('已恢复原类别', 'info');
                await refreshPanel();
                onDone?.();
              })();
            },
            { type: 'restore' }
          );
          await onDone();
        } catch (e) {
          errLine.textContent = e instanceof Error ? e.message : String(e);
        }
      })();
    });
    autofocusDesktopOnly(subInp);
  })();
}

/* ---------- 股票专用明细（现金/持仓/汇总 + 转款/股票收益 双 tab） ---------- */

/** 股票·资金变动（2026-11-28 用户要求重构）：
 *  三段 = 现金（右键：转出/更改金额）、持仓（右键：更改金额/卖出股票）、汇总（现金+持仓）；
 *  双 tab = 转款（真实转入/转出/净 + 逐笔，排除余额调整）/ 股票收益（盈利/亏损/净 + 逐笔，
 *  含增值/亏损调整与卖出盈亏）。 */
export async function openStockDetail(app: App): Promise<void> {
  initAccountingStore();
  let tab: '转款' | '收益' | '买卖' = '转款';

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const head = document.createElement('div');
  head.className = 'bz-acc-detail-balance';
  box.appendChild(head);

  const buckets = document.createElement('div');
  buckets.className = 'bz-acc-statgrid';
  box.appendChild(buckets);

  const tabHost = document.createElement('div');
  tabHost.className = 'bz-acc-report-ctrl';
  box.appendChild(tabHost);

  const statsBox = document.createElement('div');
  statsBox.className = 'bz-acc-report-body';
  box.appendChild(statsBox);

  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  box.appendChild(list);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const sellBtn = document.createElement('button');
  sellBtn.className = 'bz-btn';
  foot.appendChild(sellBtn);
  const transferBtn = document.createElement('button');
  transferBtn.className = 'bz-btn bz-btn--primary';
  transferBtn.textContent = '转出';
  transferBtn.addEventListener('click', () => void openTransferDialog(app, { from: '股票' }, render));
  const cleanBtn = document.createElement('button');
  cleanBtn.className = 'bz-btn';
  cleanBtn.textContent = '清理结转';
  cleanBtn.addEventListener('click', () => void confirmConsolidateStock(app, render));
  foot.append(sellBtn, transferBtn, cleanBtn);
  box.appendChild(foot);

  uiModal({
    content: box, maxWidth: 520, className: 'bz-acc-detail-popup', head: true, title: '股票 · 资金变动',
    onClose: () => stopWatch(),
  });
  // 真·实时：accounting.json 一变（同步 / 其他端写回 / 别处录入）就地重算这个弹窗（300ms 防抖）。
  // 2026-11-30 用户问「金额能不能实时变动」——此前只有总览面板有监听，弹窗里的数字会停住。
  let watchRef: import('obsidian').EventRef | null = null;
  let watchTimer: ReturnType<typeof setTimeout> | null = null;
  function stopWatch(): void {
    if (watchTimer) { clearTimeout(watchTimer); watchTimer = null; }
    if (watchRef) {
      try { app.vault.offref(watchRef); } catch { /* 已卸载 */ }
      watchRef = null;
    }
  }
  watchRef = app.vault.on('modify', (file) => {
    if (!box.isConnected) { stopWatch(); return; }
    if ((file as { path?: string }).path !== accountingFilePath()) return;
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      if (box.isConnected) void render();
    }, 300);
  });

  function stockMenu(kind: '现金' | '持仓'): { actions: Parameters<typeof attachItemActions>[1] } {
    return kind === '现金'
      ? {
          actions: [
            // 买入股票（2026-11-30 用户要求）：现金扣、持仓等额加，不记盈亏
            { icon: 'trending-up', label: '买入股票', onClick: () => void openStockBuyDialog(app, render) },
            { icon: 'arrow-left-right', label: '转出', onClick: () => void openTransferDialog(app, { from: '股票' }, render) },
            { icon: 'scale', label: '更改金额（记手续费）', onClick: () => void openAdjustDialog(app, '股票', render) },
          ],
        }
      : {
          actions: [
            { icon: 'scale', label: '更改金额', onClick: () => void openStockHoldingAdjustDialog(app, render) },
            { icon: 'coins', label: '卖出股票', onClick: () => void openStockSellDialog(app, render) },
          ],
        };
  }

  async function render(): Promise<void> {
    const data = await loadAccounting();
    const stock = stockAccountOf(data.accounts, data.stocks);

    // 汇总头
    const bLabel = document.createElement('span');
    bLabel.textContent = '汇总（现金 + 持仓）';
    const bVal = document.createElement('b');
    bVal.textContent = money(stock.value);
    head.replaceChildren(bLabel, bVal);

    // 现金 / 持仓 两桶（桌面：左键主操作 + 右键菜单；手机：点一下直接弹操作抽屉——
    // 手机上既没有右键、长按也是隐形的，2026-11-30 用户要求手机端好操作）
    buckets.replaceChildren();
    const mkBucket = (kind: '现金' | '持仓', amount: number, onClick: () => void): HTMLElement => {
      const row = document.createElement('button');
      row.className = 'bz-acc-statcard';
      const actions = stockMenu(kind).actions;
      const sheetOpts = { sheetTitle: kind, sheetSub: money(amount), sheetClass: 'bz-acc-sheet' };
      row.title = isMobileEnv() ? '点一下看全部操作' : '点击快捷操作，右键更多操作';
      const t = document.createElement('div');
      t.className = 'bz-acc-statcard-title';
      t.textContent = kind;
      const v = document.createElement('div');
      v.className = 'bz-acc-report-hero-num';
      v.textContent = money(amount);
      row.append(t, v);
      row.addEventListener('click', () => {
        if (isMobileEnv()) { openItemSheet(actions, sheetOpts); return; }
        onClick();
      });
      attachItemActions(row, actions, sheetOpts);
      return row;
    };
    buckets.append(
      mkBucket('现金', stock.cash, () => void openTransferDialog(app, { from: '股票' }, render)),
      mkBucket('持仓', stock.cost, () => void openStockHoldingAdjustDialog(app, render))
    );

    // tab 控件
    const tabChoice = uiChoice<'转款' | '收益' | '买卖'>({
      options: [{ value: '转款', label: '转款' }, { value: '收益', label: '股票收益' }, { value: '买卖', label: '买卖' }],
      value: tab,
      className: 'bz-acc-report-scope',
      label: '明细口径',
      onChange: (v) => { tab = v; void render(); },
    });
    tabHost.replaceChildren(tabChoice.el);

    // 收益/买卖 tab 底部显示「卖出」快捷钮
    sellBtn.style.display = tab === '收益' || tab === '买卖' ? '' : 'none';
    sellBtn.textContent = '卖出股票';

    // 转款 tab 只看真转款（transfer；补录也是 transfer）；买卖（stock_buy/sell）归独立买卖 tab
    const transfers = data.transferRecords
      .filter((tr) => (tr.fromAccount === '股票' || tr.toAccount === '股票') && tr.type === 'transfer')
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
      .slice(0, 60);
    const stockFlows = data.transferRecords
      .filter((tr) => (tr.fromAccount === '股票' || tr.toAccount === '股票') && (tr.type === 'stock_buy' || tr.type === 'stock_sell'))
      .sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1))
      .slice(0, 60);

    list.replaceChildren();
    /** 一行统计：主标签 + 值，口径算式放标签下的小字（手机上不折成多行）；转款/收益/买卖三个 tab 共用 */
    const statRow = (label: string, value = '', income = false, sub = ''): void => {
      const el = document.createElement('div');
      el.className = 'bz-acc-report-row';
      const left = document.createElement('div');
      const a = document.createElement('span');
      a.className = 'bz-acc-report-name';
      a.textContent = label;
      left.appendChild(a);
      if (sub) {
        const s = document.createElement('span');
        s.className = 'bz-acc-rowsub';
        s.textContent = sub;
        left.appendChild(s);
      }
      el.appendChild(left);
      if (value) {
        const b = document.createElement('span');
        b.className = 'bz-acc-report-amt' + (income ? ' is-income' : '');
        b.textContent = value;
        el.appendChild(b);
      }
      statsBox.appendChild(el);
    };
    if (tab === '转款') {
      let tin = 0;
      let tout = 0;
      for (const tr of transfers) {
        const amount = Number(tr.amount) || 0;
        if (tr.toAccount === '股票' && tr.fromAccount !== '股票') tin += amount;
        else if (tr.fromAccount === '股票' && tr.toAccount !== '股票') tout += amount;
      }
      const net = tin - tout;
      statsBox.replaceChildren();
      const st = document.createElement('div');
      st.className = 'bz-acc-report-row';
      const s1 = document.createElement('span');
      s1.className = 'bz-acc-report-name';
      s1.textContent = `转入 ${money(tin)} · 转出 ${money(tout)}`;
      const s2 = document.createElement('span');
      s2.className = 'bz-acc-report-amt' + (net >= 0 ? ' is-income' : '');
      s2.textContent = `${net >= 0 ? '净转入 +' : '净转出 −'}${money(Math.abs(net))}`;
      st.append(s1, s2);
      const addBtn = document.createElement('button');
      addBtn.className = 'bz-acc-manage';
      addBtn.textContent = '＋ 补录转款';
      addBtn.addEventListener('click', () => void openManualTransferDialog(app, render));
      st.appendChild(addBtn);
      statsBox.appendChild(st);
      if (!transfers.length) {
        list.appendChild(uiEmpty({ icon: 'arrow-left-right', title: '还没有转款记录', desc: '历史转款没记过的，用「补录转款」补一条（只记明细，不动余额）。' }));
        return;
      }
      for (const tr of transfers) {
        const isIn = tr.toAccount === '股票' && tr.fromAccount !== '股票';
        const row = document.createElement('div');
        row.className = 'bz-acc-detail-row';
        const d = document.createElement('span');
        d.className = 'bz-acc-detail-date';
        d.textContent = tr.date;
        const w = document.createElement('span');
        w.className = 'bz-acc-detail-what';
        const other = isIn ? tr.fromAccount : tr.toAccount;
        w.textContent = `${isIn ? '转入' : '转出'}${other && other !== '外部' ? '（' + other + '）' : ''}${tr.notes ? ' · ' + tr.notes : ''}`;
        const a = document.createElement('span');
        a.className = 'bz-acc-detail-amt';
        a.textContent = `${isIn ? '+' : '−'}${money(tr.amount)}`;
        row.append(d, w, a);
        // 行右键/长按（2026-11-28 用户要求）：改金额/删除——只改明细记录，余额不动
        attachItemActions(row, [
          { icon: 'pencil-line', label: '改金额', onClick: () => void openTransferEditModal(app, tr, render) },
          {
            icon: 'trash-2', label: '删除明细', kind: 'danger',
            onClick: () => {
              void (async () => {
                const ok = await openFlowDialog({
                  title: '删除这条转款明细？',
                  message: `${tr.date} ${isIn ? '转入' : '转出'} ${money(tr.amount)}\n只删明细记录，余额不动；删错可撤销。`,
                  actions: [
                    { label: '保留', value: 'keep' },
                    { label: '删除', value: 'delete', danger: true },
                  ],
                  className: 'bz-acc-flow-dialog',
                });
                if (ok !== 'delete') return;
                const out = await deleteTransferRecord(tr.id);
                if (!out) return;
                notifyUndo(
                  '已删除转款明细',
                  () => {
                    void (async () => {
                      await restoreDeleteSnapshot(out.snapshot);
                      notice('已恢复明细', 'info');
                      await refreshPanel();
                    })();
                  },
                  { type: 'restore' }
                );
                await render();
              })();
            },
          },
        ], { sheetTitle: `${isIn ? '转入' : '转出'} ${money(tr.amount)}`, sheetSub: tr.date });
        list.appendChild(row);
      }
      return;
    }

    // 买卖 tab（2026-12-21 用户要求升格）：现金与持仓的金额级划转独立成 tab，与转款/收益平级；
    // 说明（备注原文）拼在行文字里，每笔可整笔撤销
    if (tab === '买卖') {
      statsBox.replaceChildren();
      const buys = stockFlows.filter((t) => t.type === 'stock_buy');
      const sells = stockFlows.filter((t) => t.type === 'stock_sell');
      const flowSum = (arr: TransferRecord[]) => arr.reduce((s, t) => s + (Number(t.amount) || 0), 0);
      statRow(`买入 ${buys.length} 笔`, money(flowSum(buys)), false, '现金与持仓互搬，不计盈亏');
      statRow(`卖出 ${sells.length} 笔`, money(flowSum(sells)), true);
      if (!stockFlows.length) {
        list.appendChild(uiEmpty({ icon: 'trending-up', title: '还没有买入/卖出划转', desc: '现金桶右键「买入股票」、持仓桶右键「卖出股票」，记的划转都在这里。' }));
        return;
      }
      for (const flow of stockFlows) {
        const buy = flow.type === 'stock_buy';
        const amount = buy ? -Number(flow.amount) : Number(flow.amount);
        const row = document.createElement('div');
        row.className = 'bz-acc-detail-row' + (amount >= 0 ? ' is-in' : '');
        const d = document.createElement('span');
        d.className = 'bz-acc-detail-date';
        d.textContent = flow.date;
        const w = document.createElement('span');
        w.className = 'bz-acc-detail-what';
        w.textContent = `${buy ? '买入出手' : '卖出回款'}（${flow.notes ?? ''}）`;
        const a = document.createElement('span');
        a.className = 'bz-acc-detail-amt';
        a.textContent = `${amount >= 0 ? '+' : '−'}${money(Math.abs(amount))}`;
        row.append(d, w, a);
        attachItemActions(row, [
          {
            icon: 'rotate-ccw', label: buy ? '撤销这笔买入' : '撤销这笔卖出', kind: 'danger',
            onClick: () => {
              void (async () => {
                const ok = await openFlowDialog({
                  title: buy ? '撤销这笔买入？' : '撤销这笔卖出？',
                  message: `${flow.date} ${money(flow.amount)}\n${buy ? '现金加回、持仓等额减' : '持仓加回、现金等额减'}；不动盈亏流水，撤销后还可恢复。`,
                  actions: [
                    { label: '保留', value: 'keep' },
                    { label: '撤销划转', value: 'delete', danger: true },
                  ],
                  className: 'bz-acc-flow-dialog',
                });
                if (ok !== 'delete') return;
                try {
                  const out = await reverseStockFlow(flow.id);
                  if (!out) return;
                  const said = buy ? `已撤销买入 ${money(out.amount)}` : `已撤销卖出 ${money(out.amount)}`;
                  notice(said, 'success');
                  notifyUndo(
                    said,
                    () => {
                      void (async () => {
                        await restoreDeleteSnapshot(out.snapshot);
                        notice('已恢复这笔划转', 'info');
                        await refreshPanel();
                      })();
                    },
                    { type: 'restore' }
                  );
                  await render();
                } catch (e) {
                  notice(e instanceof Error ? e.message : String(e), 'warning');
                }
              })();
            },
          },
        ], { sheetClass: 'bz-acc-sheet', sheetTitle: `${buy ? '买入出手' : '卖出回款'} ${money(flow.amount)}`, sheetSub: flow.date });
        list.appendChild(row);
      }
      return;
    }

    // 股票收益 tab：总盈亏 = 差额法（汇总 − 累计净转入），是权威口径；
    // 明细汇总（期初 + 增减）与它对比，就是「账算得对不对」的判定（2026-11-30 用户要求）。
    // 汇总只放在最上面这一处，明细行不再逐笔算累计（同日用户要求：读明细不要被累计干扰）；
    // 盈亏明细按**新的在上、旧的在下**排列（买卖划转在独立的买卖 tab，同样新的在上）。
    const tot = stockTotalPnl(data);
    const { profit, loss, feeTotal, feeCount } = stockPnlBreakdown(data);
    const ledger = stockPnlLedger(data);
    const feeIds = new Set(stockFeeRecords(data).map((r) => r.id));
    // 手写说明判定（2026-12-21 用户要求）：程序自动生成的模板文案（ops 里 adjustBalance /
    // setStockHoldingValue 的缺省 notes）不算「用户写的详情」，照旧不显示——免得每行都挂一截「从 X 调整为 Y」的噪音
    const stockNoteAutoRe = /^(?:手续费: 股票现金 从 |持仓调整: )/;
    statsBox.replaceChildren();
    statRow('总盈亏', `${tot.pnl >= 0 ? '盈 +' : '亏 −'}${money(Math.abs(tot.pnl))}`, tot.pnl >= 0,
      `汇总 ${money(tot.worth)} − 净转入 ${money(tot.invested)}`);
    // 明细汇总 vs 总盈亏：两条路算同一件事。对得上只打勾、对不上只打叉（2026-11-30 用户要求）；
    // 差额不进主行（那里要干净），只在不对账时补进下面的小字，方便查是哪边漏了
    statRow('明细汇总', `${ledger.final >= 0 ? '盈 +' : '亏 −'}${money(Math.abs(ledger.final))} ${ledger.reconciles ? '✓' : '✗'}`, ledger.final >= 0,
      `期初 ${money(ledger.opening)} + 增减 ${money(ledger.detailSum)}${ledger.reconciles ? '' : ` · 与总盈亏差 ${money(ledger.final - ledger.total)}`}`);
    statRow(`手续费 ${feeCount} 笔`, `${feeTotal >= 0 ? '−' : '+'}${money(Math.abs(feeTotal))}`, feeTotal < 0, '已计入亏损');
    statRow(`流水口径：盈利 ${money(profit)} · 亏损 ${money(loss)}`);
    const sectionHead = (title: string): void => {
      const h = document.createElement('div');
      h.className = 'bz-acc-grouph';
      h.textContent = title;
      list.appendChild(h);
    };
    // ---- 盈亏明细（新的在上；汇总已在上面，这里不重复算累计）----
    sectionHead('盈亏明细');
    if (!ledger.rows.length) {
      const tip = document.createElement('div');
      tip.className = 'bz-acc-none';
      tip.textContent = '还没有盈亏明细';
      list.appendChild(tip);
    } else {
      for (const item of [...ledger.rows].reverse()) {
        const rec = item.rec;
        const isFee = feeIds.has(rec.id);
        const text = item.opening
          ? `期初结转（${rec.date ?? ''}）`
          : isFee ? (item.amount < 0 ? '手续费' : '手续费退回') : rec.itemName ?? '';
        const row = document.createElement('div');
        row.className = 'bz-acc-detail-row' + (item.amount >= 0 ? ' is-in' : '');
        const d = document.createElement('span');
        d.className = 'bz-acc-detail-date';
        d.textContent = rec.date ?? '';
        const w = document.createElement('span');
        w.className = 'bz-acc-detail-what';
        w.textContent = text;
        const a = document.createElement('span');
        a.className = 'bz-acc-detail-amt';
        a.textContent = `${item.amount >= 0 ? '+' : '−'}${money(Math.abs(item.amount))}`;
        row.append(d, w, a);
        // 手写说明随行显示（2026-12-21 用户要求）：记账时写进「说明」的买卖详情（如「卖出XX 500股@1700」）
        // 存了但从不渲染，这里补一行整宽小字；期初锚是基准，不解释
        const note = item.opening ? '' : (rec.notes ?? '').trim();
        if (note && !stockNoteAutoRe.test(note)) {
          const sub = document.createElement('span');
          sub.className = 'bz-acc-detail-sub';
          sub.textContent = note;
          row.appendChild(sub);
        }
        // 期初锚只读（它是基准，删掉整个对账就塌了）；其余盈亏行挂删除记账，重估行不再挂
        // 「改金额」——改金额对收入记录是改现金差额，重估动的是持仓，改了就双错（2026-12-21 报障）
        if (!item.opening) {
          attachItemActions(row, [
            ...(!isStockHoldingRevalue(rec)
              ? [{ icon: 'pencil-line', label: '改金额', onClick: () => void confirmEditRecordAmount(app, rec, render) }]
              : []),
            {
              icon: 'trash-2', label: '删除记账', kind: 'danger',
              onClick: () => {
                void (async () => {
                  const ok = await openFlowDialog({
                    title: '删除这笔记账？',
                    message: `${rec.date ?? ''} ${rec.itemName ?? ''} ${money(recordAmount(rec))}\n${isStockHoldingRevalue(rec) ? '持仓金额一并还原（现金不动），删错可撤销。' : '关联余额一并回滚，删错可撤销。'}`,
                    actions: [
                      { label: '保留', value: 'keep' },
                      { label: '删除', value: 'delete', danger: true },
                    ],
                    className: 'bz-acc-flow-dialog',
                  });
                  if (ok !== 'delete') return;
                  let out: Awaited<ReturnType<typeof deleteRecord>> = null;
                  try {
                    out = await deleteRecord(rec.id);
                  } catch (e) {
                    // 重估删除的回滚可能撞「持仓不能为负」守卫（后续操作已把持仓改小）——如实提示
                    notice(e instanceof Error ? e.message : String(e), 'warning');
                    return;
                  }
                  if (!out) return;
                  notifyUndo(
                    `已删除「${rec.itemName ?? ''}」`,
                    () => {
                      void (async () => {
                        await restoreDeleteSnapshot(out.snapshot);
                        notice('已恢复这笔流水', 'info');
                        await refreshPanel();
                      })();
                    },
                    { type: 'restore' }
                  );
                  await render();
                })();
              },
            },
          ], { sheetClass: 'bz-acc-sheet', sheetTitle: text, sheetSub: `${rec.date ?? ''} · ${money(recordAmount(rec))}` });
        }
        list.appendChild(row);
      }
    }
  }

  sellBtn.addEventListener('click', () => void openStockSellDialog(app, render));
  void render();
}

/** 持仓金额调整弹窗（输入**调整后的总金额**，差额由程序算并记盈亏；与「调余额」同一语义）。
 *  2026-11-30 用户要求：不让人自己算差额——旧版收「变动额」，算错一次就多出 15 万的假增值。 */
export async function openStockHoldingAdjustDialog(app: App, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const cur = stockAccountOf(data.accounts, data.stocks).cost;
  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = '填调整后的持仓总额，差额自动记盈亏';
  box.appendChild(head);
  const totalInp = uiInput({ inputmode: 'decimal', value: cur.toFixed(2), placeholder: '调整后的持仓总额' });
  box.appendChild(uiField({ label: '调整后持仓金额', control: totalInp, desc: `当前持仓 ${money(cur)}` }));
  const deltaLine = document.createElement('div');
  deltaLine.className = 'bz-acc-pending-meta';
  box.appendChild(deltaLine);
  const syncPreview = (): void => {
    const nb = Number(totalInp.value);
    if (!Number.isFinite(nb)) { deltaLine.textContent = ''; return; }
    const delta = nb - cur;
    deltaLine.textContent = Math.abs(delta) < 0.005
      ? '与当前持仓一致，不会有变动'
      : `将${delta > 0 ? '增值' : '减值'} ${money(Math.abs(delta))}（记股票${delta > 0 ? '收入' : '支出'}）`;
  };
  totalInp.addEventListener('input', syncPreview);
  syncPreview();
  const notesInp = uiInput({ placeholder: '说明（可选）' });
  box.appendChild(uiField({ label: '说明', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '调整';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '持仓更改金额' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const target = Number(totalInp.value);
    if (!Number.isFinite(target) || target < 0) { errLine.textContent = '调整后金额不能为负'; return; }
    void (async () => {
      try {
        const out = await setStockHoldingValue(target, notesInp.value.trim() || undefined);
        close();
        if (!out) { notice('持仓没有变化', 'info'); return; }
        const delta = out.delta;
        notifyUndo(
          `持仓已${delta > 0 ? '增值' : '减值'} ${money(Math.abs(delta))}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已恢复原持仓', 'info');
              await refreshPanel();
              await onDone?.();
            })();
          },
          { type: 'restore' }
        );
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(totalInp);
}

/** 卖出股票弹窗（卖出金额进股票现金，持仓等额减；输入时实时预览两侧变动） */
export async function openStockSellDialog(app: App, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const stock = stockAccountOf(data.accounts, data.stocks);
  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '卖出金额（进股票现金）', control: amountInp, desc: `当前现金 ${money(stock.cash)} · 持仓 ${money(stock.cost)}` }));
  // 与买入弹窗对称的实时预览（2026-11-30 用户问：买/卖的金额能不能当场看到变动）
  const preview = document.createElement('div');
  preview.className = 'bz-acc-pending-meta';
  box.appendChild(preview);
  const syncPreview = (): void => {
    const raw = amountInp.value.trim();
    const nb = Number(raw);
    if (raw === '' || !Number.isFinite(nb) || nb <= 0) { preview.textContent = ''; return; }
    const cut = Math.min(nb, stock.cost);
    preview.textContent =
      `现金 ${money(stock.cash)} → ${money(stock.cash + nb)}；持仓 ${money(stock.cost)} → ${money(stock.cost - cut)}` +
      (cut < nb ? '（超出只进现金）' : '') +
      '；汇总不变';
  };
  amountInp.addEventListener('input', syncPreview);
  const notesInp = uiInput({ placeholder: '说明（可选）' });
  box.appendChild(uiField({ label: '说明', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '卖出';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '卖出股票' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const amount = Number(amountInp.value);
    if (!Number.isFinite(amount) || amount <= 0) { errLine.textContent = '卖出金额要大于 0'; return; }
    void (async () => {
      try {
        const out = await sellStockHolding(amount, notesInp.value.trim() || undefined);
        close();
        notice(`已卖出：${money(amount)} 进股票现金${out.removedFromHolding < amount ? `（持仓余量仅 ${money(out.removedFromHolding)}）` : '，持仓等额减少'}`, 'success');
        notifyUndo(
          `已卖出 ${money(amount)} 到股票现金`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已撤销卖出', 'info');
              await refreshPanel();
              await onDone?.();
            })();
          },
          { type: 'restore' }
        );
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/** 买入股票弹窗（买入金额从股票现金扣除、持仓等额加；**不记盈亏**——2026-11-30 用户要求：
 *  买卖是现金与持仓之间的划转，盈亏只在「持仓 → 更改金额」与手续费里产生） */
export async function openStockBuyDialog(app: App, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const cash = stockAccountOf(data.accounts, data.stocks).cash;
  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = '现金扣、持仓加；不计盈亏';
  box.appendChild(head);
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '买入金额（从股票现金扣除）', control: amountInp, desc: `当前现金 ${money(cash)}` }));
  const preview = document.createElement('div');
  preview.className = 'bz-acc-pending-meta';
  box.appendChild(preview);
  const syncPreview = (): void => {
    const raw = amountInp.value.trim();
    const nb = Number(raw);
    preview.textContent = raw === '' || !Number.isFinite(nb) || nb <= 0
      ? ''
      : nb > cash + 0.005
        ? `股票现金不足（当前 ${money(cash)}）`
        : `现金 ${money(cash)} → ${money(cash - nb)}；持仓等额增加 ${money(nb)}`;
  };
  amountInp.addEventListener('input', syncPreview);
  const notesInp = uiInput({ placeholder: '说明（可选）' });
  box.appendChild(uiField({ label: '说明', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '买入';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '买入股票' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const amount = Number(amountInp.value);
    if (!Number.isFinite(amount) || amount <= 0) { errLine.textContent = '买入金额要大于 0'; return; }
    void (async () => {
      try {
        const out = await buyStockHolding(amount, notesInp.value.trim() || undefined);
        close();
        notice(`已买入：${money(amount)} 进持仓，股票现金同步扣除（不计盈亏）`, 'success');
        notifyUndo(
          `已买入 ${money(amount)}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已撤销买入', 'info');
              await refreshPanel();
              await onDone?.();
            })();
          },
          { type: 'restore' }
        );
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/* ---------- 转款明细修订 / 补录 ---------- */

interface TransferLike {
  id: string;
  amount: number;
  date: string;
}

/** 改转款明细金额（只改记录，余额不动） */
export async function openTransferEditModal(
  app: App,
  tr: TransferLike,
  onDone: () => Promise<void>
): Promise<void> {
  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = `${tr.date} · 现 ${money(tr.amount)}`;
  box.appendChild(head);
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00', value: String(tr.amount) });
  box.appendChild(uiField({ label: '改为', control: amountInp, desc: '只改明细记录，余额不动；历史差额用「调余额」对' }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '改金额';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 340, className: 'bz-acc-adjust-popup', title: '改转款金额' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const n = Number(amountInp.value);
    if (!Number.isFinite(n) || n <= 0) { errLine.textContent = '金额要大于 0'; return; }
    void (async () => {
      try {
        const out = await updateTransferAmount(tr.id, n);
        if (!out) { errLine.textContent = '这条明细已经不在了'; return; }
        close();
        notifyUndo(
          `转款明细 ${money(out.old)} → ${money(n)}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已恢复原金额', 'info');
              await refreshPanel();
            })();
          },
          { type: 'restore' }
        );
        await onDone();
        await refreshPanel();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/** 补录转款（只记明细不动余额）：方向 + 对手账户 + 金额 + 日期 */
export async function openManualTransferDialog(app: App, onDone?: () => void | Promise<void>): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const names = accountOptions(data).filter((n) => n !== '股票');

  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  let direction: '转入' | '转出' = '转入';
  let account = names[0] ?? '';

  const dirChoice = uiChoice<'转入' | '转出'>({
    options: [{ value: '转入', label: '转入（其他账户 → 股票）' }, { value: '转出', label: '转出（股票 → 其他账户）' }],
    value: direction,
    className: 'bz-acc-mode',
    label: '方向',
    onChange: (v) => { direction = v; },
  });
  box.appendChild(dirChoice.el);
  const accHost = document.createElement('div');
  box.appendChild(uiField({ label: '对手账户', control: accHost, desc: '历史对手没在列表里的，用「＋ 自定义…」输入' }));

  function buildAcc(): void {
    const sel = uiSelect<string>({
      options: [...names.map((n) => ({ value: n, label: n })), OPT_CUSTOM_ITEM],
      value: account,
      placeholder: '选账户',
      onChange: (v) => {
        if (v === OPT_CUSTOM) {
          void (async () => {
            const name = await promptTextModal({ title: '自定义账户', desc: '历史对手账户（只作明细标注，不建真账户、余额不动）', placeholder: '账户名' });
            if (!name) { buildAcc(); return; }
            account = name;
            buildAcc();
          })();
          return;
        }
        account = v;
      },
    });
    accHost.replaceChildren(sel.el);
  }
  buildAcc();

  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00' });
  box.appendChild(uiField({ label: '金额', control: amountInp }));
  const dateInp = uiInput({ type: 'date', value: todayKey() });
  box.appendChild(uiField({ label: '日期', control: dateInp }));
  const notesInp = uiInput({ placeholder: '备注（可选）' });
  box.appendChild(uiField({ label: '备注', control: notesInp }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '补录';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 380, className: 'bz-acc-adjust-popup', title: '补录转款' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const amount = Number(amountInp.value);
    if (!Number.isFinite(amount) || amount <= 0) { errLine.textContent = '金额要大于 0'; return; }
    void (async () => {
      try {
        await addManualTransfer({ direction, account, amount, date: dateInp.value || undefined, notes: notesInp.value.trim() || undefined });
        close();
        notice(`已补录转款：${direction} ${money(amount)}（${account}）——余额不动`, 'success');
        await refreshPanel();
        await onDone?.();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/** 收益 tab 的改金额入口（复用 updateRecordAmount + 快照撤销） */
async function confirmEditRecordAmount(
  app: App,
  rec: AccountingRecord,
  onDone: () => Promise<void>
): Promise<void> {
  const box = document.createElement('div');
  box.className = 'bz-acc-form';
  const amountInp = uiInput({ inputmode: 'decimal', placeholder: '0.00', value: String(recordAmount(rec)) });
  box.appendChild(uiField({ label: '改为', control: amountInp, desc: '差额按方向进/出股票账户' }));
  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '改金额';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 340, className: 'bz-acc-adjust-popup', title: `改金额 · ${rec.itemName ?? ''}` });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    const n = Number(amountInp.value);
    if (!Number.isFinite(n) || n === 0) { errLine.textContent = '金额不能为 0'; return; }
    void (async () => {
      try {
        const out = await updateRecordAmount(rec.id, n);
        if (!out) { errLine.textContent = '这条流水已经不在了'; return; }
        close();
        notifyUndo(
          `${rec.itemName ?? ''} ${money(out.old)} → ${money(n)}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已恢复原金额', 'info');
              await refreshPanel();
            })();
          },
          { type: 'restore' }
        );
        await onDone();
        await refreshPanel();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
  autofocusDesktopOnly(amountInp);
}

/** 改支付方式/账户（选错就地修正，ADR-0310）：两个下拉 + 当前值展示；收入隐藏支付方式（无此语义），
 *  只改入账账户。确认后 updateRecordPayment 自动搬账/转换，快照可撤销（余额不足在弹窗内报错，不落盘）。 */
async function openPaymentEditModal(
  app: App,
  rec: AccountingRecord,
  onDone: () => Promise<void>
): Promise<void> {
  initAccountingStore();
  const data = await loadAccounting();
  const box = document.createElement('div');
  box.className = 'bz-acc-form';

  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = `${rec.date ?? ''} · ${rec.itemName ?? ''} · ${money(recordAmount(rec))}`;
  box.appendChild(head);

  const isIncome = rec.category === '收入';
  let method = rec.paymentMethod ?? '';
  let channel = isIncome ? rec.place || rec.paymentChannel || '' : rec.paymentChannel ?? '';
  // 直扣记录没写账户时按实际扣款账户兜底展示（channel || method，同 addRecord 扣款口径）
  if (!isIncome && !channel && !rec.isDelayedPayment) channel = method;

  if (!isIncome) {
    const methodOptions = [...DELAYED_PAYMENT_METHODS, ...(data.customMethods ?? []), ...accountOptions(data)].map(
      (m) => ({ value: m, label: m })
    );
    const methodSel = uiSelect<string>({
      options: methodOptions,
      value: methodOptions.some((o) => o.value === method) ? method : '现金',
      placeholder: '选支付方式',
      onChange: (v) => { method = v; },
    });
    box.appendChild(uiField({
      label: '支付方式',
      control: methodSel.el,
      desc: '花呗/先用后付/分期付款/京东白条 = 延迟扣款（转待扣列表）；其余 = 即时支付走资金账户',
    }));
  }

  const channelOptions = accountOptions(data).map((n) => ({ value: n, label: n }));
  const channelSel = uiSelect<string>({
    options: channelOptions,
    value: channelOptions.some((o) => o.value === channel) ? channel : channelOptions[0]?.value ?? '',
    placeholder: '选资金账户',
    onChange: (v) => { channel = v; },
  });
  box.appendChild(uiField({
    label: isIncome ? '入账账户' : '资金账户',
    control: channelSel.el,
    desc: isIncome ? '收入进账的账户（差额自动搬）' : '即时支付的实际扣款账户（差额自动搬）；延迟扣款时 = 默认扣款账户',
  }));

  const errLine = document.createElement('div');
  errLine.className = 'bz-acc-form-err';
  box.appendChild(errLine);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  okBtn.textContent = '保存';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 360, className: 'bz-acc-adjust-popup', title: '改支付方式/账户' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());
  okBtn.addEventListener('click', () => {
    void (async () => {
      try {
        const out = await updateRecordPayment(rec.id, {
          paymentMethod: isIncome ? undefined : method,
          paymentChannel: channel,
        });
        if (!out) { errLine.textContent = '这条流水已经不在了'; return; }
        close();
        notice(`已改支付方式/账户：${rec.itemName ?? ''}`, 'success');
        notifyUndo(
          `改支付方式/账户：${rec.itemName ?? ''}`,
          () => {
            void (async () => {
              await restoreDeleteSnapshot(out.snapshot);
              notice('已恢复原支付方式/账户', 'info');
              await refreshPanel();
            })();
          },
          { type: 'restore' }
        );
        await onDone();
        await refreshPanel();
      } catch (e) {
        errLine.textContent = e instanceof Error ? e.message : String(e);
      }
    })();
  });
}

/* ---------- 股票历史明细结转清理 ---------- */

/** 清理结转（双确认）：删股票全部历史明细（转款变动 + 投资流水），余额/持仓不动，
 *  一条「期初结转」锁定当前差额法总盈亏；之后明细从零实际记录，两边可对账。 */
async function confirmConsolidateStock(app: App, onDone: () => Promise<void>): Promise<void> {
  const res = await openFlowDialog({
    title: '清理股票历史明细并结转？',
    message:
      '将删除股票的全部历史明细（转款变动 + 投资流水），现金与持仓余额一概不动；' +
      '用一条「期初结转」锁定当前总盈亏（汇总 − 累计净转入）。\n' +
      '之后的转款/收益从零实际记录，明细汇总就能与转账和总金额差额对账。删错可整体撤销。',
    actions: [
      { label: '取消', value: 'keep' },
      { label: '清理结转', value: 'clean', danger: true },
    ],
    className: 'bz-acc-flow-dialog',
  });
  if (res !== 'clean') return;
  const out = await consolidateStockHistory();
  closeAllStockModals();
  notifyUndo(
    `已清理 ${out.removedTransfers} 条转款、${out.removedRecords} 条流水；期初结转已留存：净转入 ${money(out.netIn)}、总盈亏 ${money(out.pnl)}`,
    () => {
      void (async () => {
        await restoreDeleteSnapshot(out.snapshot);
        notice('已恢复全部历史明细', 'info');
        await refreshPanel();
      })();
    },
    { type: 'restore', duration: 10000 }
  );
  await onDone();
  await refreshPanel();
}

/** 关掉股票明细弹窗本体（结转后由外层重开；弹窗壳是本域自建的遮罩面板） */
function closeAllStockModals(): void {
  document.querySelectorAll('.bz-acc-detail-popup').forEach((p) => {
    const mask = p.closest('.bz-overlay-mask');
    mask?.remove();
  });
}

/* ---------- 收入历史结转清理 ---------- */

/** 清理收入结转（双确认）：删全部收入类流水（普通收入/利息/投资锚），收入归零，
 *  账户金额不动；之后的收入从零按正确口径记录。 */
async function confirmConsolidateIncome(app: App, onDone: () => Promise<void>): Promise<void> {
  const res = await openFlowDialog({
    title: '清理收入历史明细并结转？',
    message:
      '将删除全部收入类明细（工资/奖金/利息/投资盈亏等所有收入记录），收入统计归零；' +
      '各账户余额一概不动。之后的收入从零按正确口径记录与汇总。删错可整体撤销。',
    actions: [
      { label: '取消', value: 'keep' },
      { label: '清理结转', value: 'clean', danger: true },
    ],
    className: 'bz-acc-flow-dialog',
  });
  if (res !== 'clean') return;
  const out = await consolidateIncomeHistory();
  notifyUndo(
    `已清理 ${out.removed} 条收入明细，收入归零（账户金额不动）`,
    () => {
      void (async () => {
        await restoreDeleteSnapshot(out.snapshot);
        notice('已恢复全部收入明细', 'info');
        await refreshPanel();
      })();
    },
    { type: 'restore', duration: 10000 }
  );
  await onDone();
  await refreshPanel();
}

/* ---------- 截图识别·确认卡（ADR-0306 确认制） ---------- */

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

interface VisionPickRow {
  payment: ParsedPayment;
  selected: boolean;
}

/** 确认卡：AI 提取的多笔列表（复选默认勾、疑似重复默认不勾；金额/日期/物品名可编辑）→ 批量入账 */
function openVisionConfirmModal(
  app: App,
  payments: ParsedPayment[],
  onConfirm: (picked: ParsedPayment[]) => Promise<void>,
  visionExpenseCats?: string[]
): void {
  initAccountingStore();
  void (async () => {
  const data = await loadAccounting();
  const rows: VisionPickRow[] = payments.map((p) => ({ payment: p, selected: !p.dup }));
  // 分类候选 = 支出分类清单 + 兜底「其他支出」在末尾
  const visionCats = Array.from(new Set<string>([...(visionExpenseCats ?? []), '其他支出']));

  const box = document.createElement('div');
  box.className = 'bz-acc-detail';
  const head = document.createElement('div');
  head.className = 'bz-acc-pending-meta';
  head.textContent = `识别到 ${payments.length} 笔${payments.some((p) => p.dup) ? '（标「疑似重复」的与已有流水撞了，默认未勾）' : ''}；逐笔核对后点确认入账。`;
  box.appendChild(head);

  const list = document.createElement('div');
  list.className = 'bz-acc-detail-list';
  box.appendChild(list);

  const foot = document.createElement('div');
  foot.className = 'bz-acc-form-foot';
  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'bz-btn';
  cancelBtn.textContent = '取消';
  const okBtn = document.createElement('button');
  okBtn.className = 'bz-btn bz-btn--primary';
  foot.append(cancelBtn, okBtn);
  box.appendChild(foot);

  const { close, popup } = uiModal({ content: box, maxWidth: 560, className: 'bz-acc-detail-popup', head: true, title: '截图识别 · 确认入账' });
  bindFormSubmit(popup, () => okBtn.click());
  cancelBtn.addEventListener('click', () => close());

  function syncBtn(): void {
    const sel = rows.filter((r) => r.selected);
    okBtn.textContent = sel.length ? `确认入账 ${sel.length} 笔` : '勾选要入的账';
    okBtn.disabled = sel.length === 0;
  }

  function render(): void {
    list.replaceChildren();
    for (const row of rows) {
      const p = row.payment;
      // 卡片式每笔（全字段确认，2026-11-28 用户要求）：行1 物品名+金额；行2 分类+子分类；行3 支付方式+资金账户；行4 日期+标记
      const card = document.createElement('div');
      card.className = 'bz-acc-vision-card' + (p.dup ? ' bz-acc-vision-dup' : '') + (p.direction === 'income' ? ' is-income' : '');
      const line1 = document.createElement('div');
      line1.className = 'bz-acc-vision-line';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = row.selected;
      cb.addEventListener('change', () => {
        row.selected = cb.checked;
        syncBtn();
      });
      const name = document.createElement('input');
      name.className = 'bz-input bz-acc-vision-name';
      name.value = p.merchant;
      name.addEventListener('input', () => { p.merchant = name.value; });
      const amt = document.createElement('input');
      amt.className = 'bz-input bz-acc-vision-amt';
      amt.type = 'number';
      amt.value = String(p.amount);
      amt.addEventListener('input', () => { p.amount = Number(amt.value); });
      line1.append(cb, name, amt);
      card.appendChild(line1);

      // 行2：分类 + 子分类（子分类联想随分类走，手输确认时进联想表）
      const line2 = document.createElement('div');
      line2.className = 'bz-acc-vision-line';
      let sub = p.subCategory ?? '';
      const catSel = uiSelect<string>({
        options: visionCats.map((c) => ({ value: c, label: c })),
        value: visionCats.includes(p.category ?? '') ? p.category! : '其他支出',
        placeholder: '分类',
        onChange: (v) => {
          p.category = v;
          sub = '';
          subInp.value = '';
        },
      });
      const subInp = uiInput({ placeholder: '子分类（可选）' });
      const subSuggest = uiSuggest({
        anchor: subInp,
        source: () => (data.subcategories?.[p.category ?? ''] ?? []).slice(),
        max: 20,
      });
      subInp.addEventListener('change', () => { sub = subInp.value.trim(); });
      line2.append(catSel.el, subInp);
      card.appendChild(line2);

      // 行3：支付方式 + 资金账户（AI 推断预填，可改；花呗系改后延迟扣款自动生效）
      const line3 = document.createElement('div');
      line3.className = 'bz-acc-vision-line';
      const methodOptions = [...DELAYED_PAYMENT_METHODS, '支付宝', '微信', ...accountOptions(data)].map((m) => ({ value: m, label: m }));
      let method = p.payMethod ?? '';
      if (method && !methodOptions.some((o) => o.value === method)) methodOptions.push({ value: method, label: method });
      const methodSel = uiSelect<string>({
        options: methodOptions,
        value: method || methodOptions[0]?.value || '',
        placeholder: '支付方式',
        onChange: (v) => { method = v; },
      });
      const channelNames = accountOptions(data);
      let channel = p.channel ?? (channelNames.includes('余额宝') ? '余额宝' : channelNames[0] ?? '');
      const channelSel = uiSelect<string>({
        options: channelNames.map((n) => ({ value: n, label: n })),
        value: channel,
        placeholder: '资金账户',
        onChange: (v) => { channel = v; },
      });
      line3.append(methodSel.el, channelSel.el);
      card.appendChild(line3);

      // 行4：日期 + 标记
      const line4 = document.createElement('div');
      line4.className = 'bz-acc-vision-line';
      const date = document.createElement('input');
      date.className = 'bz-input bz-acc-vision-date';
      date.type = 'date';
      date.value = p.date;
      date.addEventListener('input', () => { p.date = date.value; });
      const meta = document.createElement('span');
      meta.className = 'bz-acc-vision-meta';
      meta.textContent = [p.dup ? '疑似重复（与已有流水撞了）' : '', p.direction === 'income' ? '收入' : ''].filter(Boolean).join(' · ') || ' ';
      line4.append(date, meta);
      card.appendChild(line4);
      // 提交前读取行内编辑值（闭包变量由控件 onChange 回写）
      (row as VisionPickRow & { collect?: () => { method: string; channel: string; sub: string } }).collect = () => ({ method, channel, sub });
      list.appendChild(card);
    }
    syncBtn();
  }
  render();

  okBtn.addEventListener('click', () => {
    // 收集每笔的行内编辑值（支付方式/资金账户/子分类）回写 payment
    for (const row of rows) {
      const collect = (row as VisionPickRow & { collect?: () => { method: string; channel: string; sub: string } }).collect;
      if (!collect) continue;
      const { method, channel, sub } = collect();
      row.payment.payMethod = method;
      row.payment.channel = channel;
      row.payment.subCategory = sub;
    }
    const picked = rows.filter((r) => r.selected).map((r) => r.payment).filter((p) => Number.isFinite(p.amount) && p.amount > 0);
    if (!picked.length) return;
      close();
      void onConfirm(picked);
    });
  })();
}
