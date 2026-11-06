/**
 * QuickAdd 密码本融合·UI 层（2026-11-07）：
 * 1) 添加/编辑弹窗：手机号/自定义字段回填与收集、账号生成条（展开/胶囊/生成填入/手填清记）；
 * 2) 关闭守卫：自定义字段编辑计入 dirty，确认框拦截；
 * 3) 详情卡（桌面账号卡 + 移动 seg）：手机号/自定义字段/生成方式小字有值才显示；
 * 4) 复制动作：copy-phone / copy-cf 走 60s 清空链路、空值守卫；
 * 5) 搜索含 url；
 * 6) 导入：读源防御（坏条目/缺文件）、确认弹窗、批量落盘、幂等去重。
 */
// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setApp, getApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { SafeManager } from '../../src/encrypt/data';
import { PasswordVaultDataManager, type PasswordVaultEntry } from '../../src/password-vault/data';
import { PasswordVaultUIManager } from '../../src/password-vault/ui';
import { runQuickAddImport, readQuickAddEntries, QUICKADD_VAULT_FILE } from '../../src/password-vault/import';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { resetObsidianMocks, hasNotice, clearNotices } from '../mock-obsidian-entry';
import { cancelClipboardClear } from '../../src/core/utils';

function stubClipboard(ok: boolean): { written: string[] } {
  const written: string[] = [];
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: ok
        ? vi.fn(async (t: string) => {
            written.push(t);
          })
        : vi.fn(async () => {
            throw new Error('denied');
          }),
    },
  });
  return { written };
}

describe('QuickAdd 融合·弹窗（ui 层）', () => {
  let vault: MockVault;
  let sm: SafeManager;
  let dm: PasswordVaultDataManager;
  let ui: PasswordVaultUIManager;

  beforeEach(() => {
    resetObsidianMocks();
    clearNotices();
    document.body.innerHTML = '';
    localStorage.clear();
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({ storagePath: 'CONFIG/STORAGE', passwordCharset: '', passwordLength: '16', securityMode: false }) as any);
    sm = new SafeManager('CONFIG/.ENCRYPT');
    dm = new PasswordVaultDataManager(sm);
    ui = new PasswordVaultUIManager(dm, { charset: '', length: '16', securityMode: false });
  });

  afterEach(async () => {
    cancelClipboardClear();
    ui.cleanup();
    sm.lock();
    document.body.innerHTML = '';
  });

  /** 走到「已解锁 + 弹窗打开」：解锁 → openEntryDialog，返回桌面实例弹窗 dlg */
  async function openDialog(editItem: PasswordVaultEntry | null = null): Promise<HTMLElement> {
    await sm.unlock('pw');
    ui.ensureElements();
    ui.openEntryDialog(editItem);
    const dlg = document.querySelector('.bz-password-vault-modal[data-modal="desk"] .bz-password-vault-dialog') as HTMLElement;
    expect(dlg.classList.contains('open') || dlg.parentElement!.classList.contains('open')).toBe(true);
    return dlg;
  }

  const f = (dlg: HTMLElement, name: string) => dlg.querySelector(`[data-f="${name}"]`) as HTMLInputElement;

  it('编辑态回填：手机号进框、自定义字段行渲染、账号生成条收起', async () => {
    const item: PasswordVaultEntry = {
      id: 'pw-x', platform: '硅基服务', url: '', account: 'u1', password: 'p', note: '',
      createdAt: '2026-01-01T00:00:00.000Z', fav: false,
      phone: '13800138000',
      customFields: { 密保问题: '母校', 恢复码: 'abcd' },
    };
    const dlg = await openDialog(item);
    expect(f(dlg, 'phone').value).toBe('13800138000');
    expect(dlg.querySelectorAll('.bz-password-vault-customrow').length).toBe(2);
    expect((dlg.querySelector('.bz-password-vault-customrow .bz-password-vault-customkey') as HTMLInputElement).value).toBe('密保问题');
    expect((dlg.querySelector('.bz-password-vault-customrow .bz-password-vault-customval') as HTMLInputElement).value).toBe('母校');
    // 生成条默认收起（hidden 属性）
    expect((dlg.querySelector('[data-acctgen]') as HTMLElement).hidden).toBe(true);
  });

  it('添加态：自定义字段区空态占位，不渲染行', async () => {
    const dlg = await openDialog(null);
    expect(dlg.querySelectorAll('.bz-password-vault-customrow').length).toBe(0);
    expect(dlg.querySelector('.bz-password-vault-customempty')?.textContent).toContain('暂无自定义字段');
  });

  it('账号生成条：展开 → 选胶囊「字母」→ 生成填入 → 双实例同值且全字母', async () => {
    const dlg = await openDialog(null);
    const mobDlg = document.querySelector('.bz-password-vault-modal[data-modal="mob"] .bz-password-vault-dialog') as HTMLElement;
    (dlg.querySelector('[data-act="acct-gen"]') as HTMLElement).click();
    const strip = dlg.querySelector('[data-acctgen]') as HTMLElement;
    expect(strip.hidden).toBe(false);
    // 7 档胶囊齐全；点选「字母」
    const pills = [...strip.querySelectorAll('.bz-password-vault-acctgen-pill')] as HTMLElement[];
    expect(pills.length).toBe(7);
    (pills.find((p) => p.textContent === '字母')! as HTMLElement).click();
    (strip.querySelector('[data-acctgen-len]') as HTMLInputElement).value = '10';
    (dlg.querySelector('[data-act="acct-gen-run"]') as HTMLElement).click();
    const deskVal = f(dlg, 'account').value;
    expect(deskVal).toMatch(/^[A-Za-z]{10}$/);
    expect(f(mobDlg, 'account').value).toBe(deskVal); // 双实例同内容（对齐 genPw 语义）
    // 生成后选择条收起
    expect(strip.hidden).toBe(true);
  });

  it('保存链路：添加态生成账号 → addItem 收到 accountGen=所选类型；手填覆盖 → accountGen 清', async () => {
    const dlg = await openDialog(null);
    f(dlg, 'platform').value = '硅基服务';
    // 生成账号（显式点选「数字+字母」胶囊——会话记忆可能被上一个用例改过）
    (dlg.querySelector('[data-act="acct-gen"]') as HTMLElement).click();
    const pills = [...dlg.querySelectorAll('.bz-password-vault-acctgen-pill')] as HTMLElement[];
    (pills.find((p) => p.textContent === '数字+字母')! as HTMLElement).click();
    (dlg.querySelector('[data-act="acct-gen-run"]') as HTMLElement).click();
    f(dlg, 'password').value = 'p@ss';
    (dlg.querySelector('[data-act="save"]') as HTMLElement).click();
    await vi.waitFor(() => expect(dm.pwData.length).toBe(1));
    // 等保存链路走完（弹窗 force 直关即 addItem 全链完成、按钮已复位）再开编辑弹窗
    await vi.waitFor(() => expect(dlg.closest('.bz-password-vault-modal')!.classList.contains('open')).toBe(false));
    expect(dm.pwData[0].accountGen).toBe('数字+字母');

    // 编辑态手填覆盖 → accountGen 清（保存后 undefined）
    ui.openEntryDialog(dm.pwData[0]);
    const dlg2 = document.querySelector('.bz-password-vault-modal[data-modal="desk"] .bz-password-vault-dialog') as HTMLElement;
    const acct = f(dlg2, 'account');
    acct.value = '手填账号';
    acct.dispatchEvent(new Event('input'));
    (dlg2.querySelector('[data-act="save"]') as HTMLElement).click();
    await vi.waitFor(() => expect(dm.pwData[0].account).toBe('手填账号'));
    expect(dm.pwData[0].accountGen).toBeUndefined();
  });

  it('自定义字段收集：非空对才收（key/value 均非空），删除行生效', async () => {
    const dlg = await openDialog(null);
    f(dlg, 'platform').value = 'P';
    f(dlg, 'account').value = 'a';
    f(dlg, 'password').value = 'p';
    // 加两行：一对填全、一对留空 key（值经 input 事件入 pairs——直接赋 .value 不算编辑）
    (dlg.querySelector('[data-act="custom-add"]') as HTMLElement).click();
    (dlg.querySelector('[data-act="custom-add"]') as HTMLElement).click();
    const rows = [...dlg.querySelectorAll('.bz-password-vault-customrow')];
    const rk = rows[0].querySelector('.bz-password-vault-customkey') as HTMLInputElement;
    const rv = rows[0].querySelector('.bz-password-vault-customval') as HTMLInputElement;
    rk.value = '密保问题';
    rk.dispatchEvent(new Event('input'));
    rv.value = '母校';
    rv.dispatchEvent(new Event('input'));
    // 第二行留空 → 保存时丢弃
    (dlg.querySelector('[data-act="save"]') as HTMLElement).click();
    await vi.waitFor(() => expect(dm.pwData.length).toBe(1));
    // 等保存链路走完（弹窗直关）再开编辑弹窗，防上一次保存还在写盘时点击被 disabled 吞掉
    await vi.waitFor(() => expect(dlg.closest('.bz-password-vault-modal')!.classList.contains('open')).toBe(false));
    expect(dm.pwData[0].customFields).toEqual({ 密保问题: '母校' });

    // 编辑态删光行 → 保存后 customFields 为空表
    ui.openEntryDialog(dm.pwData[0]);
    const dlg2 = document.querySelector('.bz-password-vault-modal[data-modal="desk"] .bz-password-vault-dialog') as HTMLElement;
    expect(dlg2.querySelectorAll('.bz-password-vault-customrow').length).toBe(1);
    (dlg2.querySelector('.bz-password-vault-customrm') as HTMLElement).click();
    expect(dlg2.querySelectorAll('.bz-password-vault-customrow').length).toBe(0);
    (dlg2.querySelector('[data-act="save"]') as HTMLElement).click();
    await vi.waitFor(() => expect(Object.keys(dm.pwData[0].customFields || {}).length).toBe(0));
  });

  it('手机号随保存落盘', async () => {
    const dlg = await openDialog(null);
    f(dlg, 'platform').value = 'P';
    f(dlg, 'account').value = 'a';
    f(dlg, 'password').value = 'p';
    f(dlg, 'phone').value = '13900139000';
    (dlg.querySelector('[data-act="save"]') as HTMLElement).click();
    await vi.waitFor(() => expect(dm.pwData.length).toBe(1));
    expect(dm.pwData[0].phone).toBe('13900139000');
  });

  it('关闭守卫：自定义字段编辑计入 dirty → 确认框拦截，「放弃修改」才真关', async () => {
    const dlg = await openDialog(null);
    (dlg.querySelector('[data-act="custom-add"]') as HTMLElement).click();
    (dlg.querySelector('[data-act="cancel"]') as HTMLElement).click();
    // dirty → 走 confirmDiscard：弹窗还在、确认框出现在 body
    await vi.waitFor(() => expect(document.getElementById('__shared_confirm_popup__')).toBeTruthy());
    expect(dlg.closest('.bz-password-vault-modal')!.classList.contains('open')).toBe(true);
    // 「放弃修改」= actions[0]（占 __shared_confirm_cancel__ id）→ 真关
    (document.getElementById('__shared_confirm_cancel__') as HTMLElement).click();
    await vi.waitFor(() => expect(dlg.closest('.bz-password-vault-modal')!.classList.contains('open')).toBe(false));
  });
});

describe('QuickAdd 融合·详情卡与复制（ui 层）', () => {
  let vault: MockVault;
  let sm: SafeManager;
  let dm: PasswordVaultDataManager;
  let ui: PasswordVaultUIManager;

  beforeEach(() => {
    resetObsidianMocks();
    clearNotices();
    document.body.innerHTML = '';
    localStorage.clear();
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({ storagePath: 'CONFIG/STORAGE', passwordCharset: '', passwordLength: '16', securityMode: false }) as any);
    sm = new SafeManager('CONFIG/.ENCRYPT');
    dm = new PasswordVaultDataManager(sm);
    ui = new PasswordVaultUIManager(dm, { charset: '', length: '16', securityMode: false });
  });

  afterEach(() => {
    cancelClipboardClear();
    ui.cleanup();
    sm.lock();
    document.body.innerHTML = '';
  });

  async function showWithEntry(extra: Partial<PasswordVaultEntry>): Promise<HTMLElement> {
    await sm.unlock('pw');
    await dm.addItem({ platform: '硅基服务', account: 'u1', password: 'p', ...extra });
    ui.show();
    await vi.waitFor(() => expect(document.querySelector('.bz-password-vault-rows .bz-password-vault-plrow')).toBeTruthy());
    (document.querySelector('.bz-password-vault-rows .bz-password-vault-plrow') as HTMLElement).click();
    await vi.waitFor(() => expect(document.querySelector('.bz-password-vault-acctcard')).toBeTruthy());
    return document.querySelector('.bz-password-vault-acctcard') as HTMLElement;
  }

  it('有值才显示：手机号行 + 自定义字段分节 + 生成方式小字；无值条目三样全无', async () => {
    const card = await showWithEntry({
      phone: '13800138000',
      customFields: { 密保问题: '母校' },
      accountGen: '数字+字母',
      passwordGen: '数字+符号',
    });
    expect(card.querySelector('.bz-password-vault-phonerow')?.textContent).toContain('13800138000');
    expect(card.querySelector('[data-act="copy-phone"]')).toBeTruthy();
    expect(card.querySelectorAll('.bz-password-vault-cfrow').length).toBe(1);
    expect(card.querySelector('[data-act="copy-cf"]')).toBeTruthy();
    expect(card.querySelector('.meta')?.textContent).toContain('账号 数字+字母');
    expect(card.querySelector('.meta')?.textContent).toContain('密码 数字+符号');

    // 无值条目：三样全无（空 accountGen/passwordGen 也不出「手动输入」噪音）
    ui.cleanup();
    ui = new PasswordVaultUIManager(dm, { charset: '', length: '16', securityMode: false });
    const plain = await showWithEntry({});
    expect(plain.querySelector('.bz-password-vault-phonerow')).toBeNull();
    expect(plain.querySelector('.bz-password-vault-cfdetails')).toBeNull();
    expect(plain.querySelector('.meta')?.textContent).not.toContain('手动输入');
  });

  it('copy-phone：有值复制进剪贴板（60s 清空链路）；空值守卫提示', async () => {
    const { written } = stubClipboard(true);
    const card = await showWithEntry({ phone: '13800138000' });
    (card.querySelector('[data-act="copy-phone"]') as HTMLElement).click();
    await vi.waitFor(() => expect(hasNotice('手机号已复制（60 秒后自动清空）')).toBe(true));
    expect(written).toEqual(['13800138000']);

    // 空值：手机号行与复制按钮不渲染（无值无按钮，守卫只作分发层兜底）
    ui.cleanup();
    ui = new PasswordVaultUIManager(dm, { charset: '', length: '16', securityMode: false });
    const plain = await showWithEntry({});
    expect(plain.querySelector('[data-act="copy-phone"]')).toBeNull();
  });

  it('copy-cf：按按钮 data-cf-key 复制对应字段值', async () => {
    const { written } = stubClipboard(true);
    const card = await showWithEntry({ customFields: { 恢复码: 'AB12-CD34' } });
    (card.querySelector('[data-act="copy-cf"]') as HTMLElement).click();
    await vi.waitFor(() => expect(hasNotice('「恢复码」已复制（60 秒后自动清空）')).toBe(true));
    expect(written).toEqual(['AB12-CD34']);
  });

  it('移动端 seg：手机号/自定义字段/生成方式与桌面卡同构', async () => {
    await sm.unlock('pw');
    await dm.addItem({ platform: '硅基服务', account: 'u1', password: 'p', phone: '13800138000', customFields: { 恢复码: 'X1' }, accountGen: '汉字' });
    ui.show();
    await vi.waitFor(() => expect(document.querySelector('.bz-password-vault-rows .bz-password-vault-plrow')).toBeTruthy());
    (document.querySelector('.bz-password-vault-rows .bz-password-vault-plrow') as HTMLElement).click();
    await vi.waitFor(() => expect(document.querySelector('.bz-password-vault-acctcard')).toBeTruthy());
    // 移动实例始终同步渲染：平台卡 → 进详情页
    const mobCard = document.querySelector('.bz-password-vault-moblist .bz-password-vault-mobcard') as HTMLElement;
    mobCard.click();
    await vi.waitFor(() => expect(document.querySelector('.bz-password-vault-mobpage.open')).toBeTruthy());
    const seg = document.querySelector('.bz-password-vault-seg')!;
    expect(seg.querySelector('.bz-password-vault-phonerow')?.textContent).toContain('13800138000');
    expect(seg.querySelector('.bz-password-vault-cfrow')?.textContent).toContain('恢复码');
    expect(seg.querySelector('.segmeta')?.textContent).toContain('账号 汉字');
  });
});

describe('QuickAdd 融合·搜索与导入', () => {
  let vault: MockVault;
  let sm: SafeManager;
  let dm: PasswordVaultDataManager;

  beforeEach(() => {
    resetObsidianMocks();
    clearNotices();
    document.body.innerHTML = '';
    localStorage.clear();
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({ storagePath: 'CONFIG/STORAGE', passwordCharset: '', passwordLength: '16', securityMode: false }) as any);
    sm = new SafeManager('CONFIG/.ENCRYPT');
    dm = new PasswordVaultDataManager(sm);
  });

  afterEach(() => {
    sm.lock();
    document.body.innerHTML = '';
  });

  it('search 并入 url 一路：按网址关键词命中', async () => {
    await sm.unlock('pw');
    await dm.addItem({ platform: 'A', account: 'x', password: 'p1', url: 'https://siliconflow.cn/u' });
    await dm.addItem({ platform: 'B', account: 'y', password: 'p2', url: 'https://example.com' });
    const hits = dm.search('siliconflow');
    expect(hits.length).toBe(1);
    expect(hits[0].platform).toBe('A');
  });

  it('readQuickAddEntries：坏 JSON 报错、非对象与无密码条目计入 bad', async () => {
    await sm.unlock('pw');
    const app = getApp() as any;
    await vault.adapter.write(QUICKADD_VAULT_FILE, 'not-json{');
    expect(await readQuickAddEntries(app)).toEqual({ ok: false, error: expect.stringContaining('损坏') });
    await vault.adapter.write(QUICKADD_VAULT_FILE, JSON.stringify({
      entries: [
        { website: 'A', username: 'u', password: 'p', phone: '1' },
        '垃圾字符串',
        { website: 'B', username: 'u2' }, // 无密码 → bad
      ],
    }));
    const r = await readQuickAddEntries(app);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.entries.length).toBe(1);
      expect(r.bad).toBe(2);
    }
  });

  it('runQuickAddImport：确认后批量落盘、字段映射正确；重跑全跳过（幂等）', async () => {
    await sm.unlock('pw');
    const app = getApp() as any;
    await vault.adapter.write(QUICKADD_VAULT_FILE, JSON.stringify({
      entries: [
        { website: '硅基服务', url: 'https://s.cn', username: 'u1', phone: '138', password: 'p1', notes: '主号', created: '2026-01-01T00:00:00.000Z', usernameTypes: '数字+字母', passwordTypes: '手动输入', customFields: { 密保问题: '母校' } },
        { website: '腾讯云', username: 'u2', password: 'p2' },
      ],
    }));
    // 确认弹窗点「导入」（标准双动作：ok id）
    const p = runQuickAddImport(app, dm);
    await vi.waitFor(() => expect(document.getElementById('__shared_confirm_ok__')).toBeTruthy());
    (document.getElementById('__shared_confirm_ok__') as HTMLElement).click();
    const r = await p;
    expect(r).toEqual({ imported: 2, skipped: 0, bad: 0 });
    expect(dm.pwData.length).toBe(2);
    expect(dm.pwData[0].platform).toBe('硅基服务'); // unshift：整批按源序压入队首
    const e1 = dm.pwData.find((d) => d.platform === '硅基服务')!;
    expect(e1.account).toBe('u1');
    expect(e1.phone).toBe('138');
    expect(e1.note).toBe('主号');
    expect(e1.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(e1.accountGen).toBe('数字+字母');
    expect(e1.customFields).toEqual({ 密保问题: '母校' });
    expect(hasNotice(/已导入 2 条密码/)).toBe(true);
    expect(hasNotice(/确认无误后可停用 QuickAdd 密码本宏/)).toBe(true);

    // 重跑：全部已存在 → 不出确认框直接提示，不产生双份（幂等）
    clearNotices();
    const r2 = await runQuickAddImport(app, dm);
    expect(r2?.imported).toBe(0);
    expect(r2?.skipped).toBe(2);
    expect(dm.pwData.length).toBe(2);
    expect(hasNotice(/全部已存在，没有新条目/)).toBe(true);

    // 取消分支：源里加一条新的 → 确认框出现 → 点取消 → 不动数据
    clearNotices();
    await vault.adapter.write(QUICKADD_VAULT_FILE, JSON.stringify({
      entries: [
        { website: '硅基服务', username: 'u1', password: 'p1' },
        { website: '腾讯云', username: 'u2', password: 'p2' },
        { website: '新平台', username: 'u3', password: 'p3' },
      ],
    }));
    const p3 = runQuickAddImport(app, dm);
    await vi.waitFor(() => expect(document.getElementById('__shared_confirm_popup__')).toBeTruthy());
    (document.getElementById('__shared_confirm_cancel__') as HTMLElement).click();
    expect(await p3).toBeNull();
    expect(dm.pwData.length).toBe(2);
    expect(hasNotice(/已导入/)).toBe(false);
  });

  it('runQuickAddImport：文件缺失 → error 通知，不动数据', async () => {
    await sm.unlock('pw');
    const r = await runQuickAddImport(getApp() as any, dm);
    expect(r).toBeNull();
    expect(hasNotice(/未找到 QuickAdd 密码本数据/)).toBe(true);
    expect(dm.pwData.length).toBe(0);
  });
});
