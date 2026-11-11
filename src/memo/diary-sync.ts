/**
 * 备忘录日记同步编排层（自 bz fork ADR-0122 移植，2026-11-05；ADR-0297 换靶 2026-11-11）。
 * 维护同步不变量：**所有未完成备忘录条目，都在今天日记 `# 日常行为记录` 小节有投影行**。
 * （原落点 `## 代办事项`，ADR-0297 起该节腾给计划子项镜像，投影整体迁至日常行为记录，
 * 与活动快录行混居——活动行 `- HH:mm-活动` 无复选框无序号，不匹配投影正则互不误伤；
 * 历史投影行由「当日迁移」一次性搬入，语义不变。）
 *
 * 五个正向触发点：添加/勾选/恢复/标题编辑/删除（ui.ts 落盘成功后调用，失败静默降级不拦主流程）。
 * 顺延（Rollover）：插件启动 + 当天首次打开面板，补齐所有历史未完成条目的投影行。
 * 反向同步（日记 → 面板，仅今天）：vault modify 监听今天日文件，300ms 去抖 diff
 *   → 勾选态翻转/标题改动回写 memo.json；判删行 → 删条目 + notifyUndo 撤销。
 *
 * 写盘全部经 diary 域 section-write 的 `writeDiarySection`（同路径串行队列键，与 diary
 * 写层互斥）；读侧同理入队。回声抑制靠快照幂等（自己写的 modify 事件到达时状态一致 → 零动作）。
 *
 * 设置开关 `memoDiarySync`（默认开）：关 = 双向全停（纯本地备忘录回退）。
 */
import { moment } from 'obsidian';
import type { App, EventRef, TAbstractFile, TFile } from 'obsidian';
import { ACTIVITY_HEADING, editSectionLines, insertBlockIntoSection, writeDiarySection } from '../diary/section-write';
import { buildDiaryFileContent, readDiaryTemplate } from '../diary/daily';
import { DIARY_DIRECTORY } from '../diary/config';
import { enqueueFileTask } from '../core/storage';
import { notify, notifyUndo } from '../core/notice';
import { tryGetSettings } from '../core/settings-provider';
import { MemoData } from './data';
import type { MemoItem } from './types';
import {
  appendLine,
  buildProjectionLine,
  collectProjections,
  itemKey,
  itemKeyOf,
  parseProjectionLine,
  itemTime,
  maxWrittenSeq,
  projectionKey,
  tfRemove,
  tfSetChecked,
  tfSetTitle,
} from './diary-projection';

// ===== 模块状态 =====

let initialized = false;
let cancelled = false;
let appRef: App | null = null;
/** vault modify 监听（自持引用，卸载顺序无关） */
let modifyRef: EventRef | null = null;
let modifyApp: App | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/** 今天日记投影行快照：key → { checked, time }（反向删行/改题判定与回声抑制） */
let lastSeen = new Map<string, { checked: boolean; time: string }>();
let lastSeenDate = '';
/** 顺延已完成标记（每天一次；force 供测试） */
let rolloverDoneDate = '';

function syncEnabled(): boolean {
  return (tryGetSettings() as any)?.memoDiarySync !== false;
}

function todayStr(): string {
  return moment().format('YYYY-MM-DD');
}

function diaryPath(date: string): string {
  return `${DIARY_DIRECTORY}/${date}.md`;
}

// ===== 读侧（入同路径串行队列，与写互斥） =====

/** 用 editSectionLines 的「收集器」用法抽出小节行（不改动内容） */
function sectionLinesOf(content: string): string[] {
  let out: string[] = [];
  editSectionLines(content, ACTIVITY_HEADING, (lines) => {
    out = lines;
    return null;
  });
  return out;
}

async function readSectionLines(date: string): Promise<string[]> {
  const app = appRef;
  if (!app) return [];
  const path = diaryPath(date);
  return enqueueFileTask(path, async () => {
    const f = app.vault.getAbstractFileByPath(path);
    if (!f || !('stat' in f)) return [];
    try {
      return sectionLinesOf(await app.vault.read(f as TFile));
    } catch {
      return [];
    }
  });
}

/** 重读今天小节并刷新 lastSeen 快照（写侧钩子尾调，保证事件到达时状态一致 → 回声零动作） */
async function refreshLastSeen(date: string): Promise<void> {
  const projections = collectProjections(await readSectionLines(date));
  const next = new Map<string, { checked: boolean; time: string }>();
  for (const p of projections) {
    const key = projectionKey(p);
    if (!next.has(key)) next.set(key, { checked: p.checked, time: p.time });
  }
  lastSeen = next;
  lastSeenDate = date;
}

// ===== 顺延（不变量补齐） =====

/** 建档初稿：文件缺失时读日记模板给出「骨架+日程三段」的完整初稿；已存在返回 undefined */
async function seedForMissing(date: string): Promise<string | undefined> {
  const app = appRef;
  if (!app) return undefined;
  if (app.vault.getAbstractFileByPath(diaryPath(date))) return undefined;
  return buildDiaryFileContent(await readDiaryTemplate(app), date);
}

/**
 * ADR-0297 当日迁移（纯函数，node 可测）：`## 代办事项` 里的投影行整段搬去
 * `# 日常行为记录`（保留勾选态与行序）——该节腾给计划子项镜像（diary/plan-mirror）。
 * 非投影行（空行/用户手写行）原位不动；搬完再跑 = 零移动（幂等）；无投影行原样返回。
 */
export function migrateProjectionToActivity(content: string): { content: string; moved: number } {
  let projLines: string[] = [];
  const res = editSectionLines(content, '## 代办事项', (lines) => {
    projLines = lines.filter((l) => parseProjectionLine(l) !== null);
    if (projLines.length === 0) return null;
    return lines.filter((l) => parseProjectionLine(l) === null);
  });
  if (projLines.length === 0 || !res.changed) return { content, moved: 0 };
  const moved = insertBlockIntoSection(res.content, ACTIVITY_HEADING, projLines.join('\n'), {
    createIfNotFound: true,
  }).content;
  return { content: moved, moved: projLines.length };
}

/** 迁移落盘（一次/天，随顺延触发；文件缺失跳过；零移动不写盘不触发事件） */
async function migrateProjectionOnce(today: string): Promise<void> {
  const app = appRef;
  if (!app) return;
  const path = diaryPath(today);
  if (!app.vault.getAbstractFileByPath(path)) return;
  await enqueueFileTask(path, async () => {
    const f = app.vault.getAbstractFileByPath(path) as TFile | null;
    if (!f) return;
    let existing: string;
    try {
      existing = await app.vault.read(f);
    } catch {
      return;
    }
    const m = migrateProjectionToActivity(existing);
    if (m.moved === 0) return;
    await app.vault.modify(f, m.content);
    notify(`已把代办事项里的 ${m.moved} 条备忘录投影搬去「日常行为记录」（该节让给今日计划子项）`, {
      type: 'success',
      dedupeKey: 'memo-diary-sync-migrate',
    });
  });
}

/**
 * 顺延：把所有历史未完成且今天无投影行的条目补进今天小节。
 * 每天（每插件会话）只跑一次；文件缺失按日记模板建档（含骨架与 `# 日常行为记录`），
 * 小节缺失才现场建节。ADR-0297：顺延前先做一次投影迁移（代办事项 → 日常行为记录）。
 */
export async function runMemoRollover(force = false): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled()) return;
  const today = todayStr();
  if (!force && rolloverDoneDate === today) return;
  rolloverDoneDate = today;
  try {
    await migrateProjectionOnce(today);
  } catch (e) {
    console.error('[memo-diary-sync] 投影迁移失败（不拦顺延）', e);
  }
  try {
    const items = await MemoData.loadItems();
    const pending = items
      .filter((i) => !i.completed)
      .sort((a, b) => a.created.localeCompare(b.created));
    await writeDiarySection(
      app,
      today,
      (existing) => ({
        content: rollOverContent(existing, pending),
        placed: 'section' as const,
      }),
      { seedWhenMissing: await seedForMissing(today) }
    );
    await refreshLastSeen(today);
  } catch (e) {
    console.error('[memo-diary-sync] rollover', e);
    notify('备忘录日记顺延失败，本次启动跳过', { type: 'error', dedupeKey: 'memo-diary-sync-rollover' });
  }
}

/**
 * 顺延内容变换（纯逻辑内联）：命中已有小节 → 补缺失行；小节已存在但无行可补 → 一字不动；
 * 无小节 → 文末建节；空文件（未给 seed 的旧口径兜底）→ 标记起头。
 */
function rollOverContent(existing: string, pending: MemoItem[]): string {
  if (!existing.trim()) {
    let seq = 0;
    const body: string[] = [];
    for (const it of pending) {
      seq += 1;
      body.push(buildProjectionLine(seq, it.title, itemTime(it), false));
    }
    return body.length ? `${ACTIVITY_HEADING}\n\n${body.join('\n')}\n` : `${ACTIVITY_HEADING}\n`;
  }

  let found = false;
  const res = editSectionLines(existing, ACTIVITY_HEADING, (section) => {
    found = true;
    const keys = new Set(collectProjections(section).map(projectionKey));
    let seq = maxWrittenSeq(section);
    const add: string[] = [];
    for (const it of pending) {
      const key = itemKeyOf(it);
      if (keys.has(key)) continue;
      seq += 1;
      add.push(buildProjectionLine(seq, it.title, itemTime(it), false));
    }
    return add.length ? appendLines(section, add) : null;
  });
  if (res.changed) return res.content;
  if (found) return existing; // 小节已存在、只是没有新行可补 → 文件一字不动

  // 小节不存在：文末建节（空行 + 标记 + 空行 + 行）
  let seq = 0;
  const body: string[] = [];
  for (const it of pending) {
    seq += 1;
    body.push(buildProjectionLine(seq, it.title, itemTime(it), false));
  }
  const block = body.join('\n');
  return insertBlockIntoSection(existing, ACTIVITY_HEADING, block, { createIfNotFound: true }).content;
}

/** 多行追加（尾部空行结构不动） */
function appendLines(lines: string[], add: string[]): string[] {
  let out = lines;
  for (const l of add) out = appendLine(out, l);
  return out;
}

// ===== 面板侧单向钩子（ui.ts 在数据落盘成功后调用；失败静默降级不拦主流程） =====

/** 新增条目 → 追加投影行（序号接当天最大号） */
export async function syncItemAdded(it: MemoItem): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled() || it.completed) return;
  const today = todayStr();
  try {
    await writeDiarySection(app, today, (existing) => {
      if (!existing.trim()) {
        return { content: `${ACTIVITY_HEADING}\n\n${buildProjectionLine(1, it.title, itemTime(it), false)}\n`, placed: 'section' as const };
      }
      const res = editSectionLines(existing, ACTIVITY_HEADING, (section) =>
        appendLine(section, buildProjectionLine(maxWrittenSeq(section) + 1, it.title, itemTime(it), false))
      );
      if (res.changed) return { content: res.content, placed: 'section' as const };
      const created = insertBlockIntoSection(existing, ACTIVITY_HEADING, buildProjectionLine(1, it.title, itemTime(it), false), {
        createIfNotFound: true,
      });
      return { content: created.content, placed: created.placed };
    }, { seedWhenMissing: await seedForMissing(today) });
    await refreshLastSeen(today);
  } catch (e) {
    handleSyncError(e, '写入日记备忘录');
  }
}

/** 完成/恢复 → 今天投影行勾选态同步 */
export async function syncItemChecked(it: MemoItem, checked: boolean): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled()) return;
  const today = todayStr();
  try {
    await writeDiarySection(app, today, (existing) => {
      const res = editSectionLines(existing, ACTIVITY_HEADING, tfSetChecked(itemKeyOf(it), checked));
      return { content: res.content, placed: 'section' as const };
    });
    await refreshLastSeen(today);
  } catch (e) {
    handleSyncError(e, checked ? '同步日记打钩' : '同步日记退钩');
  }
}

/** 编辑条目标题 → 今天投影行文本同步（保留序号/勾选态/时间） */
export async function syncItemTitle(oldTitle: string, newTitle: string, created: string): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled() || oldTitle === newTitle) return;
  const today = todayStr();
  try {
    await writeDiarySection(app, today, (existing) => {
      const res = editSectionLines(existing, ACTIVITY_HEADING, tfSetTitle(itemKey(oldTitle, created), newTitle));
      return { content: res.content, placed: 'section' as const };
    });
    await refreshLastSeen(today);
  } catch (e) {
    handleSyncError(e, '同步日记备忘录标题');
  }
}

/** 删除条目 → 今天投影行删除 */
export async function syncItemDeleted(it: MemoItem): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled()) return;
  const today = todayStr();
  try {
    await writeDiarySection(app, today, (existing) => {
      const res = editSectionLines(existing, ACTIVITY_HEADING, tfRemove(itemKeyOf(it)));
      return { content: res.content, placed: 'section' as const };
    });
    await refreshLastSeen(today);
  } catch (e) {
    handleSyncError(e, '同步日记备忘录删除');
  }
}

/** 撤销删除 → 面板条目恢复后重写投影行（序号接当天最大号；「撤销 = 两边都恢复」） */
export async function syncItemReAdded(it: MemoItem): Promise<void> {
  if (it.completed) return;
  await syncItemAdded(it);
}

function handleSyncError(e: unknown, what: string): void {
  console.error('[memo-diary-sync]', e);
  notify(`${what}失败`, { type: 'error', dedupeKey: 'memo-diary-sync' });
}

// ===== 反向同步（日记 → 面板，仅今天） =====

function onVaultModify(file: TAbstractFile): void {
  if (cancelled || !appRef || !syncEnabled()) return;
  const today = todayStr();
  if (!file || file.path !== diaryPath(today)) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void processDiaryModify(today);
  }, 300);
}

/** 反向处理：lastSeen → 现状 diff（删行/勾选/改题）；首次见到当天只建快照不动作（防启动误删）。
 *  改题与删行的区分：lastSeen 里消失的键，若现状存在**同时刻且未被任何条目精确认领**的行，
 *  判定为改题（标题变了、时间后缀没变）；找不到才判定删行。 */
export async function processDiaryModify(today: string): Promise<void> {
  const app = appRef;
  if (!app || cancelled || !syncEnabled()) return;
  try {
    const projections = collectProjections(await readSectionLines(today));
    const current = new Map<string, { checked: boolean; title: string; time: string }>();
    for (const p of projections) {
      const key = projectionKey(p);
      if (!current.has(key)) current.set(key, { checked: p.checked, title: p.title, time: p.time });
    }

    if (lastSeenDate !== today) {
      lastSeen = snapshotOf(current);
      lastSeenDate = today;
      return;
    }

    const items = await MemoData.loadItems();
    const byKey = new Map<string, MemoItem>();
    for (const it of items) {
      const key = itemKeyOf(it);
      if (!byKey.has(key)) byKey.set(key, it);
    }

    // 1) 键精确命中：勾选态/标题 diff（手动加行/无号行/重复条目不认领）
    const claimed = new Set<string>();
    for (const [key, info] of current) {
      const it = byKey.get(key);
      if (!it) continue;
      claimed.add(key);
      if (info.checked && !it.completed) await MemoData.completeItem(it.id);
      else if (!info.checked && it.completed) await MemoData.updateItem(it.id, { completed: null });
      if (info.title !== it.title) await MemoData.updateItem(it.id, { title: info.title });
    }

    // 2) 快照里有、现状无：同时刻新行 = 改题；否则 = 删行（带撤销；撤销 = 两边都恢复）
    for (const [key, seen] of lastSeen) {
      if (claimed.has(key) || current.has(key)) continue;
      const it = byKey.get(key);
      if (!it) continue;
      const edited = [...current.entries()].find(
        ([k, info]) => !claimed.has(k) && !byKey.has(k) && info.time === seen.time
      );
      if (edited) {
        claimed.add(edited[0]);
        const info = edited[1];
        if (info.checked && !it.completed) await MemoData.completeItem(it.id);
        else if (!info.checked && it.completed) await MemoData.updateItem(it.id, { completed: null });
        if (info.title !== it.title) await MemoData.updateItem(it.id, { title: info.title });
      } else {
        await MemoData.deleteItem(it.id);
        notifyUndo(`已删除备忘录「${it.title}」（日记行被删除）`, () => {
          void (async () => {
            try {
              await MemoData.restoreItem(it, 0);
              await syncItemReAdded(it);
            } catch (e) {
              handleSyncError(e, '撤销删除');
            }
          })();
        });
      }
    }

    lastSeen = snapshotOf(current);
    lastSeenDate = today;
  } catch (e) {
    console.error('[memo-diary-sync] modify', e);
  }
}

/** 现状 → 快照形状（只留勾选态与时间） */
function snapshotOf(current: Map<string, { checked: boolean; time: string }>): Map<string, { checked: boolean; time: string }> {
  const out = new Map<string, { checked: boolean; time: string }>();
  for (const [key, info] of current) out.set(key, { checked: info.checked, time: info.time });
  return out;
}

// ===== 生命周期 =====

/**
 * 幂等初始化（index.ts ensureMemoReminders 启动顺延 / openMemoPanel 首开顺延入口共用）：
 * 注册 vault modify 监听并跑当天顺延。
 */
export function ensureMemoDiarySync(app: App): void {
  if (!syncEnabled()) return;
  if (initialized) {
    void runMemoRollover();
    return;
  }
  initialized = true;
  cancelled = false;
  appRef = app;
  modifyApp = app;
  modifyRef = app.vault.on('modify' as any, onVaultModify as any);
  void runMemoRollover();
}

/** 卸载清理（index.ts unloadMemo 调用） */
export function unloadMemoDiarySync(): void {
  cancelled = true;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (modifyRef && modifyApp) {
    try {
      modifyApp.vault.offref(modifyRef);
    } catch {
      /* 忽略 */
    }
  }
  modifyRef = null;
  modifyApp = null;
  appRef = null;
  lastSeen = new Map();
  lastSeenDate = '';
  rolloverDoneDate = '';
  initialized = false;
}
