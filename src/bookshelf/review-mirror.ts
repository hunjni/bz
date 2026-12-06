/* ============================================================
 * 书评镜像（ADR-0308 / issue 574）：`我的/书籍` 手记 = 书评种子源，单向回流书库。
 *
 * 缘起：用户在 `我的/书籍/*.md` 手记读书笔记（中文键：书名/书评/开始日期/封面），
 * 而书架墙的「标记读完」写在 `书库` 目录树的 .md 里（英文键 `bookReview`）——书评永远落在
 * 藏书票不读的那边，日记墙只收 bookReview 非空的书，书页因此永远空一书评。
 *
 * 机制：按「书名 = basename / title（剥《》与 .md）」匹配书库对应笔记，把非空
 * `书评` 经 processFrontMatter 回流进 `bookReview`。**只填空、不覆盖**（2026-12-06
 * 真相源重裁：借书卡加了「写书评」编辑器，面板写的书评是最高真相；`我的/书籍` 只做
 * 首次种子——字段非空一律尊重）。`书评` 为空的源跳过（空 ≠ 想清空书库侧）；
 * 匹配不上的源跳过（镜像只回流，不造笔记）。
 *
 * 读取走 cachedRead + readDiaryFrontmatterFieldRaw（不依赖 metadataCache 时序，
 * 启动早期索引未就绪也照跑）；块标量写法（`书评: |`）不支持——本库手记格式为单行。
 *
 * 时机：main.ts onLayoutReady 挂 vault modify/create（按文件去抖）+ 挂载时顺带跑
 * 一轮——复刻 diary/plan-mirror 的接线范式（ADR-0301）。
 * ============================================================ */
import type { App, TFile } from 'obsidian';
import { readDiaryFrontmatterFieldRaw } from '../core/diary-format';
import { resolveFolderPath } from './data';

/** 本库约定：书评手记目录（用户手写读书笔记的位置，ADR-0308 定为书评真相源） */
const NOTES_DIR = '我的/书籍';

interface SourceReview {
  path: string;
  /** 匹配名：basename 剥《》与 .md */
  name: string;
  review: string;
}

function stripWraps(name: string): string {
  return name
    .replace(/\.md$/i, '')
    .replace(/^《+/, '')
    .replace(/》+$/, '')
    .trim();
}

/** 读 frontmatter 单键原始值（同库影视的影评同款读法；缺键/无 frontmatter → 空） */
async function rawFmValue(app: App, f: TFile, key: string): Promise<string> {
  try {
    return (readDiaryFrontmatterFieldRaw(await app.vault.cachedRead(f), key) ?? '').trim();
  } catch {
    return '';
  }
}

/** 收集手记目录下非空 `书评` 的源 */
async function collectSourceReviews(app: App): Promise<SourceReview[]> {
  const prefix = `${NOTES_DIR}/`;
  const out: SourceReview[] = [];
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(prefix)) continue;
    const review = await rawFmValue(app, f, '书评');
    if (review === '|' || review === '>') {
      console.warn(`[bookshelf-review-mirror] ${f.path} 的书评是块标量写法，暂不支持，跳过`);
      continue;
    }
    if (!review) continue;
    out.push({ path: f.path, name: stripWraps(f.basename || f.path), review });
  }
  return out;
}

/** 书库侧匹配：basename 精确优先，title 兜底（书库笔记 title 与文件名可能不同） */
async function findTarget(app: App, name: string, folderPath: string): Promise<TFile | null> {
  const prefix = `${folderPath}/`;
  const targets = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(prefix));
  for (const f of targets) {
    if (stripWraps(f.basename) === name) return f;
  }
  for (const f of targets) {
    if (stripWraps(await rawFmValue(app, f, 'title')) === name) return f;
  }
  return null;
}

/**
 * 跑一轮回流。返回实际写入的条数（值相同 = 幂等不写）。
 * 写入走 processFrontMatter（书库域唯一 fm 写通道，YAML 序列化兜底）。
 */
export async function syncBookReviews(app: App): Promise<number> {
  const folderPath = resolveFolderPath();
  if (!folderPath) return 0;
  let filled = 0;
  for (const s of await collectSourceReviews(app)) {
    const target = await findTarget(app, s.name, folderPath);
    if (!target) continue;
    const current = await rawFmValue(app, target, 'bookReview');
    if (current) continue; // 只填空（2026-12-06 真相源重裁）：目标已有书评——面板「写书评」写的或此前回流的——一律尊重，不覆盖
    await app.fileManager.processFrontMatter(target, (fm: Record<string, unknown>) => {
      fm['bookReview'] = s.review;
    });
    filled++;
    console.log(`[bookshelf-review-mirror] 书评回流：${s.name}`);
  }
  return filled;
}

/* ---------- 接线（plan-mirror 同款：modify/create 去抖 + 挂载跑一轮） ---------- */

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function scheduleSync(app: App, path: string): void {
  if (!path.startsWith(`${NOTES_DIR}/`)) return;
  const old = timers.get(path);
  if (old) clearTimeout(old);
  timers.set(
    path,
    setTimeout(() => {
      timers.delete(path);
      void runSync(app);
    }, 800)
  );
}

async function runSync(app: App): Promise<void> {
  try {
    const n = await syncBookReviews(app);
    if (n > 0) console.log(`[bookshelf-review-mirror] 本轮回流 ${n} 条书评`);
  } catch (e) {
    console.warn('[bookshelf-review-mirror] 同步失败', e);
  }
}

/** main.ts onLayoutReady 调用；registerEvent 保证卸载自动清理 */
export function ensureBookshelfReviewMirror(plugin: any): void {
  try {
    plugin.registerEvent((plugin.app as any).vault.on('modify', (f: TFile) => scheduleSync(plugin.app, f.path)));
    plugin.registerEvent((plugin.app as any).vault.on('create', (f: TFile) => scheduleSync(plugin.app, f.path)));
  } catch (e) {
    console.warn('[bookshelf-review-mirror] 监听注册失败', e);
    return;
  }
  setTimeout(() => void runSync(plugin.app), 1500); // 挂载后顺带跑一轮（等首屏索引缓一缓，少读两遍）
}

/** main.ts onunload 调用（registerEvent 已自动摘监听，这里收尾去抖定时器） */
export function unloadBookshelfReviewMirror(): void {
  for (const k of Object.keys(timers)) {
    clearTimeout(timers.get(k)!);
    timers.delete(k);
  }
}
