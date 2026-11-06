/**
 * QuickAdd 密码本存量导入（QuickAdd 融合 2026-11-07，password-port-detail.md §六）。
 *
 * 数据源：vault 内 `CONFIG/SCRIPTS/文档处理/password_vault.json`——QuickAdd「密码本」宏的
 * 明文库（路径硬编码，同 diary 日常时间记录的兼容决定；**只读不动**，导入后原地留作冷备份）。
 * 映射（十字段）：website→platform / url→url / username→account / phone→phone / password→password
 * / notes→note / created→createdAt / customFields→customFields / usernameTypes→accountGen /
 * passwordTypes→passwordGen；id 重发本域格式，fav=false。
 * 去重：platform+account+password 三元相同 → 跳过（幂等，可重复执行不产生双份）。
 * 落盘：批量一次 save（37 条逐条 addItem＝37 次整表重加密，不值得）；save 失败回滚内存快照。
 * 确认弹窗穿域皮 `bz-pwv-flow-dialog`（openFlowDialog 单源）。
 */
import type { App } from 'obsidian';
import { openFlowDialog } from '../core/flow-dialog';
import { notice } from '../core/notice';
import { normalizeCustomFields, type PasswordVaultEntry } from './data';

/** QuickAdd 密码本数据文件（明文，只读；导入后原地保留作冷备份） */
export const QUICKADD_VAULT_FILE = 'CONFIG/SCRIPTS/文档处理/password_vault.json';

/** QuickAdd 条目形态（只取导入要用的字段，其余忽略） */
interface QuickAddEntry {
  website?: unknown;
  url?: unknown;
  username?: unknown;
  phone?: unknown;
  password?: unknown;
  notes?: unknown;
  created?: unknown;
  customFields?: unknown;
  usernameTypes?: unknown;
  passwordTypes?: unknown;
}

/** 去重键：platform+account+password 三元（NUL 分隔防拼串歧义） */
export function quickAddDedupeKey(platform: string, account: string, password: string): string {
  return `${platform || ''}\u0000${account || ''}\u0000${password || ''}`;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));

/** 字段映射（纯函数，node 可测）：QuickAdd 条目 → 本域条目；id 重发、createdAt 保真 */
export function mapQuickAddEntry(e: QuickAddEntry): PasswordVaultEntry {
  return {
    id: `pw-${Date.now()}-${Math.random()}`,
    platform: str(e.website),
    url: str(e.url),
    account: str(e.username),
    password: str(e.password),
    note: str(e.notes),
    createdAt: str(e.created) || new Date().toISOString(),
    fav: false,
    phone: str(e.phone),
    customFields: normalizeCustomFields(e.customFields),
    accountGen: str(e.usernameTypes) || undefined,
    passwordGen: str(e.passwordTypes) || undefined,
  };
}

/**
 * 读 + 解析 + 防御（纯层拆出便于测试）：文件缺失/坏 JSON 返回 error；
 * 条目须为对象且密码非空（密码本条目无密码无意义，QuickAdd 保存时也强制必填），
 * 不合格者计入 bad。
 */
export async function readQuickAddEntries(
  app: App
): Promise<{ ok: true; entries: QuickAddEntry[]; bad: number } | { ok: false; error: string }> {
  const adapter = (app as any).vault?.adapter;
  if (!adapter) return { ok: false, error: '无法访问库文件' };
  try {
    if (!(await adapter.exists(QUICKADD_VAULT_FILE))) {
      return { ok: false, error: '未找到 QuickAdd 密码本数据（CONFIG/SCRIPTS/文档处理/password_vault.json）' };
    }
    const content = await adapter.read(QUICKADD_VAULT_FILE);
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      return { ok: false, error: 'QuickAdd 密码本数据损坏（非合法 JSON）' };
    }
    const list = Array.isArray((parsed as any)?.entries) ? (parsed as any).entries : [];
    const entries: QuickAddEntry[] = [];
    let bad = 0;
    for (const item of list) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        bad++;
        continue;
      }
      if (!str((item as QuickAddEntry).password).trim()) {
        bad++; // 无密码条目不导入（QuickAdd 侧本就强制必填，出现即脏数据）
        continue;
      }
      entries.push(item as QuickAddEntry);
    }
    return { ok: true, entries, bad };
  } catch (e: any) {
    return { ok: false, error: '读取 QuickAdd 密码本失败：' + (e?.message || e) };
  }
}

/** 导入执行结果（调用方据此刷新 UI / 通知） */
export interface ImportOutcome {
  imported: number;
  skipped: number;
  bad: number;
}

/**
 * 导入主流程（需要已解锁的数据管理器 + 已就绪的 app；确认弹窗穿域皮）：
 * 读源 → 三元去重 → 确认 → 批量一次落盘（失败回滚内存）。返回结果供调用方收口。
 */
export async function runQuickAddImport(
  app: App,
  dm: { pwData: PasswordVaultEntry[]; save(): Promise<void> }
): Promise<ImportOutcome | null> {
  const raw = await readQuickAddEntries(app);
  if (!raw.ok) {
    notice(raw.error, 'error');
    return null;
  }
  const existing = new Set(
    dm.pwData.map((d) => quickAddDedupeKey(d.platform || '', d.account || '', d.password || ''))
  );
  const fresh: PasswordVaultEntry[] = [];
  let skipped = 0;
  for (const e of raw.entries) {
    const mapped = mapQuickAddEntry(e);
    if (existing.has(quickAddDedupeKey(mapped.platform, mapped.account, mapped.password))) {
      skipped++;
      continue;
    }
    existing.add(quickAddDedupeKey(mapped.platform, mapped.account, mapped.password)); // 源内互重也只收一条
    fresh.push(mapped);
  }
  if (!fresh.length) {
    notice(
      raw.entries.length
        ? `QuickAdd 密码本 ${raw.entries.length} 条全部已存在，没有新条目`
        : 'QuickAdd 密码本没有可导入的条目',
      'info'
    );
    return { imported: 0, skipped, bad: raw.bad };
  }
  const badNote = raw.bad ? `，${raw.bad} 条无法识别跳过` : '';
  const skippedNote = skipped ? `，跳过 ${skipped} 条已存在` : '';
  const v = await openFlowDialog({
    title: '导入 QuickAdd 密码本',
    message: `将导入 ${fresh.length} 条 QuickAdd 密码本条目${skippedNote}${badNote}，与现有条目合并。原文件不动，可重复执行。`,
    className: 'bz-pwv-flow-dialog',
    actions: [
      { label: '取消', value: 'cancel' },
      { label: '导入', value: 'ok', cta: true },
    ],
  });
  if (v !== 'ok') return null;
  const snap = dm.pwData.map((d) => ({ ...d })); // 内存快照：写盘失败回滚（saveWithRollback 同口径）
  try {
    dm.pwData.unshift(...fresh);
    await dm.save();
  } catch (e: any) {
    dm.pwData = snap;
    notice('导入失败：' + (e?.message || e) + '（未写入，可重试）', 'error');
    return null;
  }
  notice(`已导入 ${fresh.length} 条密码${skippedNote}。确认无误后可停用 QuickAdd 密码本宏`, 'success');
  return { imported: fresh.length, skipped, bad: raw.bad };
}
