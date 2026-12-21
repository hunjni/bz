// @vitest-environment node
/**
 * 记账 UI 的两处接线（读源码文本断言）。
 *
 * 一、弹窗自身回刷。2026-11-30 用户报障「股票卖出之后持仓金额没有变化」：数据其实扣了持仓
 * （292,223.90 → 143,645.80），但股票明细弹窗里的数字停在卖出前——`refreshPanel()` 只重画
 * 背后的总览面板，不会重画这个弹窗。修法是给改动弹窗一个 `onDone` 回调，股票明细把自己的
 * `render` 传进去。
 * 二、持仓调整的口径。同日用户要求直接输入「调整后的总金额」，差额与盈亏由程序算——旧版收
 * 「变动额」，算错一次就多出 154,513 的假增值。
 *
 * 这类弹窗没有 DOM 级测试，按仓库惯例用源码文本守卫把接线钉死：改签名/漏传回调会直接红。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ui = readFileSync(join(process.cwd(), 'src/accounting/ui.ts'), 'utf8');

const callbacks = (name: string): number => ui.split(name).length - 1;

describe('持仓调整的口径（2026-11-30 用户要求）', () => {
  it('收「调整后总额」，差额由程序算并记盈亏（不再收「变动额」）', () => {
    expect(ui).toContain('调整后持仓金额');
    expect(ui).toContain('await setStockHoldingValue(');
    expect(ui).not.toContain('adjustStockHolding(');
  });
});

describe('股票账户的买入与手续费（2026-11-30 用户要求）', () => {
  it('现金桶右键菜单有「买入股票」，弹窗完成后回刷弹窗', () => {
    expect(callbacks("label: '买入股票', onClick: () => void openStockBuyDialog(app, render)")).toBe(1);
    expect(callbacks('await buyStockHolding(')).toBe(1);
    // 买入不记盈亏：买入弹窗里不出现任何盈亏流水的写入口
    expect(ui).not.toMatch(/openStockBuyDialog[\s\S]{0,2500}setStockHoldingValue\(/);
  });

  it('现金桶「更改金额」标明记手续费，走 adjustBalance（股票账户的差额在 ops 里记成手续费）', () => {
    expect(callbacks("label: '更改金额（记手续费）', onClick: () => void openAdjustDialog(app, '股票', render)")).toBe(1);
    expect(ui).toContain('差额记为手续费（计入亏损）');
    expect(ui).toContain('将记手续费 ${money(fee)}（计入亏损）');
  });

  it('收益页：手续费单列、汇总只在顶部且与总盈亏对比、盈亏明细新在上', () => {
    expect(ui).toContain('const { profit, loss, feeTotal, feeCount } = stockPnlBreakdown(data)');
    expect(ui).toContain('const ledger = stockPnlLedger(data)');
    expect(ui).toContain('手续费 ${feeCount} 笔');
    // 汇总只在最上面一处；明细行不再逐笔算累计（2026-11-30 用户要求）
    expect(ui).toContain("${ledger.reconciles ? '✓' : '✗'}");
    expect(ui).not.toContain("与总盈亏一致");
    expect(ui).not.toContain('item.running');
    // 明细「新的在上、旧的在下」
    expect(ui).toContain('[...ledger.rows].reverse()');
  });

  it('买卖升格为第三个 tab（2026-12-21 用户要求）：与转款/收益平级，收益 tab 不再堆买卖段', () => {
    expect(ui).toContain("{ value: '买卖', label: '买卖' }");
    expect(ui).toContain("let tab: '转款' | '收益' | '买卖' = '转款';");
    // 旧的内嵌段头彻底退场
    expect(ui).not.toContain('买卖明细 · 不计盈亏（买 ');
    // 收益/买卖 tab 都给底部「卖出」快捷钮
    expect(ui).toContain("sellBtn.style.display = tab === '收益' || tab === '买卖' ? '' : 'none';");
  });

  it('买卖 tab：统计行 + 逐笔划转（说明括号内联）+ 整笔撤销；空态指引入口', () => {
    expect(ui).toContain('买入 ${buys.length} 笔');
    expect(ui).toContain("${buy ? '买入出手' : '卖出回款'}（${flow.notes ?? ''}）");
    expect(ui).toContain('await reverseStockFlow(flow.id)');
    expect(callbacks("label: buy ? '撤销这笔买入' : '撤销这笔卖出'")).toBe(1);
    expect(ui).toContain("uiEmpty({ icon: 'trending-up', title: '还没有买入/卖出划转'");
  });
});

/* 2026-11-30 用户要求：手机端也要好用——点击即出操作、窄屏不挤列、文案短 */
describe('手机端可用性（简洁 + 点击可达）', () => {
  it('手机点桶直接弹操作抽屉（不靠右键/长按这种隐形的入口），桌面仍保留单击主操作', () => {
    expect(ui).toContain('if (isMobileEnv()) { openItemSheet(actions, sheetOpts); return; }');
    expect(ui).toContain("row.title = isMobileEnv() ? '点一下看全部操作'");
    expect(ui).toMatch(/import \{ attachItemActions, openItemSheet \} from '\.\.\/core\/item-actions'/);
    expect(ui).toMatch(/import \{ isMobileEnv \} from '\.\.\/core\/mobile'/);
  });

  it('明细行保持三列、不出现累计列（手机 343px 宽下不挤）', () => {
    expect(ui).not.toContain('bz-acc-pnl-row');
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).not.toContain('.bz-acc-pnl-row');
    expect(css).not.toContain('.bz-acc-pnl-run');
    expect(css).toMatch(/\.bz-acc-rowsub \{ display: block;/);
  });

  it('新增文案都短（弹窗说明不超过一句短话，便于手机上不折成多行）', () => {
    expect(ui).toContain("head.textContent = '现金扣、持仓加；不计盈亏';");
    expect(ui).toContain("head.textContent = '填调整后的持仓总额，差额自动记盈亏';");
    expect(ui).toContain("? '差额记为手续费（计入亏损）；调增记为退回'");
    expect(ui).toContain("'；汇总不变';");
  });
});

/* 2026-11-30 用户问：「买入 / 卖出时金额能不能实时变动」——两件事都要有 */
describe('金额实时变动（输入预览 + 数据变化就地重算）', () => {
  it('买入与卖出弹窗都有输入预览：现金/持仓变动当场算出来（卖出与买入对称）', () => {
    // 买入：现金 → 现金 − 金额
    expect(ui).toContain('现金 ${money(cash)} → ${money(cash - nb)}；持仓等额增加 ${money(nb)}');
    // 卖出：现金 → 现金 + 金额；持仓 → 持仓 − min(金额, 持仓)
    expect(ui).toContain('现金 ${money(stock.cash)} → ${money(stock.cash + nb)}；持仓 ${money(stock.cost)} → ${money(stock.cost - cut)}');
    const previews = (ui.match(/amountInp\.addEventListener\('input', syncPreview\)/g) || []).length;
    expect(previews).toBe(2); // 买入 + 卖出
  });

  it('股票明细弹窗监听 accounting.json 变化就地重算（同步 / 其他端写回 / 别处录入），关闭时摘监听', () => {
    expect(ui).toContain("app.vault.on('modify'");
    expect(ui).toContain('onClose: () => stopWatch()');
    expect(ui).toContain('function stopWatch(): void');
    expect(ui).toContain('if (box.isConnected) void render();');
    expect(ui).toContain('if (!box.isConnected) { stopWatch(); return; }');
  });
});

describe('股票明细弹窗（openStockDetail）的改动入口', () => {
  it('四个改动弹窗都接受 onDone，且成功后回调（失败/取消不回调）', () => {
    for (const fn of [
      'openTransferDialog',
      'openAdjustDialog',
      'openManualTransferDialog',
      'openStockHoldingAdjustDialog',
      'openStockSellDialog',
    ]) {
      const at = ui.indexOf(`export async function ${fn}(`);
      expect(at, `${fn} 找不到声明`).toBeGreaterThanOrEqual(0);
      const line = ui.slice(at, ui.indexOf('\n', at));
      expect(line, `${fn} 缺 onDone 参数`).toContain('onDone?: () => void | Promise<void>');
    }
    // 转账/调余额/补录各 1 处；持仓调整与卖出各 2 处（成功 + 撤销恢复）
    expect(callbacks('await onDone?.()')).toBeGreaterThanOrEqual(7);
  });

  it('股票明细里的每个入口都把 render 传进去（卖出后持仓/现金/汇总立刻重算）', () => {
    expect(callbacks('openStockSellDialog(app, render)')).toBeGreaterThanOrEqual(2); // 持仓右键 + 底部卖出钮
    expect(callbacks('openStockHoldingAdjustDialog(app, render)')).toBeGreaterThanOrEqual(2); // 右键 + 持仓桶点击
    expect(callbacks("openTransferDialog(app, { from: '股票' }, render)")).toBeGreaterThanOrEqual(3); // 底部钮 + 现金右键 + 现金桶
    expect(callbacks("openAdjustDialog(app, '股票', render)")).toBeGreaterThanOrEqual(1); // 现金右键「更改金额」
    expect(callbacks('openManualTransferDialog(app, render)')).toBeGreaterThanOrEqual(1); // 补录转款
  });
});

/* 2026-12-09：改支付方式/账户（ADR-0310）——最近流水行右键/长按菜单入口 + 弹窗接线 */
describe('改支付方式/账户（ADR-0310）', () => {
  it('最近流水行菜单有「改支付方式/账户」，弹窗完成后回刷面板，成功走 updateRecordPayment + 快照撤销', () => {
    expect(callbacks("label: '改支付方式/账户', onClick: () => {")).toBe(1);
    expect(ui).toContain('openPaymentEditModal(app, rec, async () => { await refreshPanel(); })');
    expect(ui).toContain('async function openPaymentEditModal(');
    expect(ui).toContain("title: '改支付方式/账户'");
    expect(ui).toContain('await updateRecordPayment(');
    expect(callbacks('await restoreDeleteSnapshot(out.snapshot)')).toBeGreaterThanOrEqual(1);
  });

  it('收入记录隐藏支付方式（只改入账账户）；文案短（手机可用）', () => {
    expect(ui).toContain('if (!isIncome) {');
    expect(ui).toContain("isIncome ? '入账账户' : '资金账户'");
    expect(ui).toContain("isIncome ? '收入进账的账户（差额自动搬）' : '即时支付的实际扣款账户（差额自动搬）；延迟扣款时 = 默认扣款账户'");
  });
});

/* 2026-12-09 用户报障「大的大小的小」：font: inherit 的行按钮必须跟显式字号，
 * 否则钉到继承值（应用基线，手机端尤其大）——待扣款行有 13px 所以正常，账户/本月消费行没跟所以被吹大 */
describe('行按钮字号钉死（2026-12-09 用户报障）', () => {
  it('font: inherit 的行按钮都跟了显式 font-size（accrow/mrow 13px，与 prow 同字号）', () => {
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).toMatch(/\.bz-acc-accrow \{[^}]*font: inherit; font-size: 13px;/);
    expect(css).toMatch(/\.bz-acc-mrow \{[^}]*font: inherit; font-size: 13px;/);
  });
});

/* 2026-12-09 用户要求：今日花了多少钱 + 本月总汇总——hero 补「今日支出」、
 * 「本月消费」卡标题带总额、录入弹窗金额下方今日已花动态预览行 */
describe('今日支出与本月总汇总（2026-12-09 用户要求）', () => {
  it('总览 hero 有「今日支出」，排在「本月支出」前面（时间范围由近到远），口径 = sumSpendOnDay', () => {
    expect(ui).toContain('const todaySpend = sumSpendOnDay(data.records, today)');
    expect(ui).toContain('今日支出</span>');
    const todayIdx = ui.indexOf('今日支出</span>');
    const monthIdx = ui.indexOf('本月支出</span>');
    expect(todayIdx).toBeGreaterThan(-1);
    expect(monthIdx).toBeGreaterThan(todayIdx);
  });

  it('「本月消费」卡标题旁带总额（紧贴标题靠左，2026-12-09 用户拍板；total > 0 才出，空月不出 ¥0）；样式落地', () => {
    expect(ui).toContain('本月消费${month.total > 0');
    expect(ui).toContain('bz-acc-card-amt');
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).toMatch(/\.bz-acc-card-amt \{[^}]*font-weight: 700;/);
    expect(css).not.toMatch(/\.bz-acc-card-amt \{[^}]*margin-left/);
  });

  it('手机端 hero 数字组靠左重排（flex-end 只留给桌面分角，2026-12-09 用户拍板）', () => {
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).toMatch(/\.bz-acc-hero-side \{ margin-left: 0; gap: 18px; justify-content: flex-start; \}/);
  });

  it('录入弹窗金额下方有今日已花预览行：随金额/日期实时重算，补记历史不计本笔；样式落地', () => {
    expect(ui).toContain("todayHint.className = 'bz-acc-today-hint'");
    // 「含本笔」只在金额有效且日期=今天时出现（补记历史不算今天花的）
    expect(ui).toContain('const withThis = Number.isFinite(amt) && amt > 0 && dateInp.value === today');
    expect(ui).toContain('今日已花 ${money(base + amt)} · ${baseCount + 1} 笔（含本笔 ${money(amt)}）');
    expect(ui).toContain('今日已花 ${money(base)} · ${baseCount} 笔');
    // 预览行挂在金额与日期之间（append 顺序在两个 uiField 之间）
    expect(ui.indexOf('box.appendChild(todayHint)')).toBeGreaterThan(ui.indexOf("uiField({ label: '金额', control: amountInp })"));
    expect(ui.indexOf('box.appendChild(todayHint)')).toBeLessThan(ui.indexOf("uiField({ label: '日期（可补记）', control: dateInp })"));
    // 金额与日期变化都重算
    expect(ui).toContain("amountInp.addEventListener('input', syncTodayHint)");
    expect(ui).toContain("dateInp.addEventListener('input', syncTodayHint)");
    expect(ui).toContain("dateInp.addEventListener('change', syncTodayHint)");
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).toContain('.bz-acc-today-hint');
  });
});

/* 2026-12-21 用户要求：记账时写进「说明」的股票买卖详情（如「卖出XX 500股@1700」）要能看见——
 * 盈亏明细行挂整行小字；程序模板文案不算手写，照旧不显示 */
describe('盈亏明细行显示手写说明（2026-12-21 用户要求）', () => {
  it('盈亏明细行把说明渲染成整行小字（期初锚不显示）', () => {
    expect(ui).toContain("const note = item.opening ? '' : (rec.notes ?? '').trim();");
    expect(ui).toContain("sub.className = 'bz-acc-detail-sub'");
    expect(callbacks('row.appendChild(sub)')).toBe(1);
  });

  it('程序模板文案过滤（手续费/持仓调整缺省 notes 不显示）；样式跨满三列不挤日期列', () => {
    expect(ui).toContain('/^(?:手续费: 股票现金 从 |持仓调整: )/');
    const css = readFileSync(join(process.cwd(), 'src/accounting/styles.css'), 'utf8');
    expect(css).toMatch(/\.bz-acc-detail-row \.bz-acc-detail-sub \{ grid-column: 1 \/ -1;/);
  });

  it('重估行不挂「改金额」（改金额对收入记录是改现金差额，会错改现金）；删除回滚撞守卫时如实提示', () => {
    expect(ui).toContain('!isStockHoldingRevalue(rec)');
    expect(ui).toContain('let out: Awaited<ReturnType<typeof deleteRecord>> = null;');
  });
});

/* 2026-12-21 用户报障「手机端点输入框没光标、不弹键盘、无法输入」（买卖/记一笔都偶发）：
 * rAF 聚焦不在触摸手势上下文里，Android IME 时灵时不灵——不灵时输入框已持焦而 IME 未挂上，
 * 后续点击「已持焦输入框」不再触发 focus 事件，整个输入框就死了。修法：弹窗自动聚焦收口到
 * autofocusDesktopOnly（isMobileEnv 早退），手机端首点输入框 = 新手势必挂 IME；桌面保留自动聚焦 */
describe('移动端弹窗不自动聚焦输入框（2026-12-21 用户报障）', () => {
  it('全部 rAF 聚焦收口到助手：isMobileEnv 早退、桌面保留、不再有裸聚焦点', () => {
    expect(ui).toContain('function autofocusDesktopOnly(inp: HTMLElement): void {');
    expect(ui).toContain('if (isMobileEnv()) return;');
    // rAF 聚焦全文件只剩助手体内 1 处（桌面路径）；其余弹窗一律走助手
    const rafFocus = ui.match(/requestAnimationFrame\(\(\) => \w+\.focus\(\)\)/g) || [];
    expect(rafFocus.length).toBe(1);
    // 定义 1 处 + 调用 10 处（录入/命名/金额/子分类/持仓调整/买卖/转款/调整各弹窗）
    expect(callbacks('autofocusDesktopOnly(')).toBe(11);
  });
});

/* 2026-12-21 用户报障「重启后第一次能输、之后全局无键盘直到重启」：Android WebView 对
 * input[type=number] 专用 IME 的会话改绑有卡死竞态——数字框输入会话结束后切文本框时
 * IME 挂死，任何输入框从此无光标无键盘。修法：金额类输入弃用 type=number，改
 * type=text + inputmode=decimal（手机照样弹数字键盘，不触发专用 IME 改绑） */
describe('金额输入走 inputmode=decimal 而非 type=number（2026-12-21 用户报障）', () => {
  it('域内不再创建 type=number 输入框；11 处金额框统一 decimal 虚拟键盘', () => {
    expect(ui).not.toContain("type: 'number'");
    expect(callbacks("inputmode: 'decimal'")).toBe(11);
  });
});
