/**
 * 今日回顾 R3：一键生成总结写进日记（设计稿 .scratch/design-recap-reliability.md R3 节）。
 *
 * 职责分两半，均不碰 UI：
 *  1. generateRecapContent——把 buildRecap 的当天聚合（摘要数字+时间轴条目文本）喂既有 AI 通道
 *     （core/ai createAI，模型/密钥走用户设置），产出一段口语化中文总结（150~300 字，第二人称）；
 *     未配置 AI / 调用失败 / 返回空内容（思考型模型 reasoning 吃光 max_tokens 的既有坑，
 *     对策：createAI 默认 8192 tokens 头寸 + 空内容即降级）→ 纯数字模板总结，不写盘，
 *     由调用方（ui 层）弹通知给「写入日记/复制」动作。
 *  2. writeRecapEntry——把总结作为一段带「今日回顾」标记的条目式块写进**当天日记文件**
 *     （2026-11-04 用户裁定：今日回顾写到当天的日记文件里，落点文末）。块首行 = bz 条目模型
 *     同款 `# 📖 HH:mm` 标题；替换语义 = 同队列内先删旧「今日回顾」块再文末追加新块
 *     （读-改-写一次完成，无踩踏窗口；失败 = 文件保持原样，下次生成自愈）。
 *     全程走 diary 域 section-write 写壳（函数级动态 import，不改 diary 任何文件——
 *     依赖方向 ADR-0002：recap ← diary 延迟解析）。
 *
 * 条目标识：正文首行标记「【今日回顾】」做稳定标识（ADR-0130 起正文不参与格式解析，
 * 一级标题行也安全，但标记仍是跨域识别的最稳依据）；写入标签用常规 ['日记']。
 */
import type { App, TFile } from 'obsidian';
import { createAI, getAIProvider } from '../core/ai';
import { getApp } from '../core/app';
import { tryGetSettings } from '../core/settings-provider';
import { diaryDateFromEntryPath, parseDiaryEntryFile } from '../core/diary-format';
import type { DiaryEntry } from '../diary/types';
import { fmtHM, localDayStr, settingDir } from './aggregate';
import type { RecapData, RecapSummary, RecapDomain } from './aggregate';

/** 写入条目的正文首行标记（识别「今日回顾」条目的唯一稳定依据，见文件头注释） */
export const RECAP_MARKER = '【今日回顾】';


/* ---------- 纯函数：数字段 / 模板 / 提示词 / 条目正文 ---------- */

/** 关键数字段（读取失败的域不计入——数字不可信宁可不写）；opts.excludeDiary（日记隐私门，ADR-0285）
 *  时日记数字段一并剔除——AI 永远看不到日记痕迹；不传 opts 的本地写回路径不受影响 */
export function numbersSegments(summary: RecapSummary, failed: RecapDomain[], opts?: { excludeDiary?: boolean }): string[] {
  const segs: string[] = [];
  if (!failed.includes('diary') && !opts?.excludeDiary) segs.push(`日记 ${summary.diary} 条`);
  if (!failed.includes('cinema')) segs.push(`影视 ${summary.movies} 部`);
  if (!failed.includes('bookshelf')) segs.push(`读完 ${summary.books} 本`);
  if (!failed.includes('memo')) segs.push(`完成 ${summary.memoDone} 个备忘录`);
  if (!failed.includes('pomodoro')) segs.push(`番茄 ${summary.pomodoros} 个 ${summary.pomodoroMinutes} 分钟`);
  return segs;
}

/** 末尾一行关键数字（如「今日数字：日记 2 条 · 影视 1 部…」；全失败返回空串） */
export function numbersLine(summary: RecapSummary, failed: RecapDomain[]): string {
  const segs = numbersSegments(summary, failed);
  return segs.length ? `今日数字：${segs.join(' · ')}` : '';
}

/** 降级模板总结（设计稿口径：「今天：日记 N 条、影视 N 部、读完 N 本、完成 N 个备忘录、番茄 N 个 M 分钟」） */
export function templateSummary(summary: RecapSummary, failed: RecapDomain[]): string {
  const segs = numbersSegments(summary, failed);
  return segs.length ? `今天：${segs.join('、')}` : '今天：暂时没有可用的记录';
}

/** AI 输入摘要：数字 + 时间轴痕迹文本（一行一条，域口径与面板时间轴一致）；
 *  excludeDiary（日记隐私门，ADR-0285）：剔除日记数字段与日记时间轴条目——AI 永远看不到日记痕迹 */
export function buildRecapDigest(data: RecapData, opts?: { excludeDiary?: boolean }): string {
  const lines: string[] = [];
  const nums = numbersSegments(data.summary, data.failed, opts);
  if (nums.length) lines.push(`【今日数字】${nums.join('、')}`);
  if (data.items.length) {
    lines.push('【今日痕迹】');
    for (const it of data.items) {
      if (opts?.excludeDiary && it.domain === 'diary') continue;
      lines.push(`- ${it.timeLabel} ${it.text}`);
    }
  }
  return lines.join('\n');
}

/** 生成总结的提示词（口语化、第二人称、150~300 字、只输出正文） */
export function buildSummaryPrompt(digest: string): string {
  return [
    '你是用户的私人日记助手「bz」。根据下面这位用户今天的生活记录，写一段今日总结，直接说给用户本人听：',
    '- 口语化，像朋友聊天一样自然，温暖不油腻',
    '- 全程用第二人称「你」',
    '- 150~300 字：可以点名今天看过的影视、读过的书、完成的备忘录、专注的时段，结尾给一句轻松的观察或祝愿',
    '- 只输出总结正文：不要标题、不要列表、不要「以下是总结」之类的说明',
    '',
    digest,
  ].join('\n');
}

/** AI 返回净化：trim 即可——ADR-0130 起条目正文不参与格式解析，行首 markdown 标题行安全
 *  （旧格式下行首 `# ` 会被头行正则误切，需全角化消毒；条目文件化后该坑不复存在）。 */
export function sanitizeSummaryText(text: string): string {
  return String(text || '').trim();
}

/** 组装写入条目的完整正文：标记行 + 正文（+ AI 模式的末尾关键数字行） */
export function buildEntryContent(
  body: string,
  summary: RecapSummary,
  failed: RecapDomain[],
  opts: { withNumbers: boolean }
): string {
  const parts = [RECAP_MARKER, body.trim()];
  if (opts.withNumbers) {
    const nums = numbersLine(summary, failed);
    if (nums) parts.push('', nums);
  }
  return parts.join('\n');
}

/** 是否「今日回顾」条目（正文首行标记；trim 容忍写盘/解析的空白差异） */
export function isRecapEntry(e: DiaryEntry): boolean {
  return isRecapMarkedText(e.content);
}

/** 正文是否带「今日回顾」标记（解析层与条目层共用同一判定；content 与 body 两处调用） */
export function isRecapMarkedText(text: string): boolean {
  return typeof text === 'string' && text.trimStart().startsWith(RECAP_MARKER);
}

/** 去掉标记行后的可读文本（复制动作用） */
export function entryTextWithoutMarker(content: string): string {
  const lines = content.split('\n');
  if (lines.length && lines[0].trim() === RECAP_MARKER) return lines.slice(1).join('\n').trim();
  return content.trim();
}

/* ---------- AI 生成（不写盘） ---------- */

export interface RecapGenerateResult {
  /** false = 数据全不可用，连模板也没有（degradeReason 给人话原因） */
  ok: boolean;
  /** ai = AI 生成（应自动写入）；template = 降级模板（应弹通知给「写入日记/复制」，不自动写） */
  mode: 'ai' | 'template';
  /** 完整条目正文（writeRecapEntry 直接可用） */
  content: string;
  /** 未走 AI 的人话原因（ai 模式为 null） */
  degradeReason: string | null;
}

/** AI 配置解析（未配置给人话原因；配置正常返回 null） */
async function aiUnavailableReason(): Promise<string | null> {
  try {
    await getAIProvider();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * 生成今日总结内容（不写盘）：AI 成功 → mode 'ai'；未配置/失败/空内容 → mode 'template'。
 * 抛错仅发生在「五域全失败」等无米之炊场景（ok=false）。
 */
export async function generateRecapContent(data: RecapData): Promise<RecapGenerateResult> {
  const summary = data.summary;
  const failed = data.failed;

  // 全域读取失败：数字与痕迹都不可信，不生成也不写
  if (failed.length >= 5) {
    return { ok: false, mode: 'template', content: '', degradeReason: '今天的数据暂时读不到，请稍后再试' };
  }

  const template = () =>
    templateSummary(summary, failed);

  // AI 未配置 → 直接模板（理由带引导，供通知展示）
  const unavailable = await aiUnavailableReason();
  if (unavailable) {
    return { ok: true, mode: 'template', content: buildEntryContent(template(), summary, failed, { withNumbers: false }), degradeReason: `未配置 AI 服务（${unavailable}），已生成数字模板总结` };
  }

  try {
    const ai = createAI();
    // 日记隐私门（ADR-0285）：AI 输入剔除日记数字与痕迹（写回本地的数字行/模板不受影响——本地写盘非上传）
    const excludeDiary = tryGetSettings()?.diaryPrivacyGuard !== false;
    const raw = await ai.chat(buildSummaryPrompt(buildRecapDigest(data, { excludeDiary })));
    const text = sanitizeSummaryText(String(raw || ''));
    if (!text) {
      // 思考型模型 reasoning 吃光 max_tokens 时 content 为空串（项目既有坑）→ 降级模板
      return { ok: true, mode: 'template', content: buildEntryContent(template(), summary, failed, { withNumbers: false }), degradeReason: 'AI 返回了空内容，已生成数字模板总结' };
    }
    return { ok: true, mode: 'ai', content: buildEntryContent(text, summary, failed, { withNumbers: true }), degradeReason: null };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn('[recap] AI 总结生成失败，降级数字模板:', e);
    return { ok: true, mode: 'template', content: buildEntryContent(template(), summary, failed, { withNumbers: false }), degradeReason: `AI 调用失败（${msg}），已生成数字模板总结` };
  }
}

/* ---------- 日记写入 / 替换 / 探活（全程 diary 既有 API，函数级动态 import） ---------- */

export type RecapWriteOutcome = 'written' | 'replaced';

/**
 * 查找今天「今日回顾」所在文件路径（条目文件 ADR-0130 旧路径 + 当天日文件，命中返回完整路径）。
 * 只读扫描：条目文件按文件名前缀圈定当日 → 逐篇读正文首行标记；日文件直接读正文查标记。
 */
export async function findRecapEntryPath(app: App, now: number = Date.now()): Promise<string | null> {
  try {
    const dir = settingDir(['diaryDirectory'], '');
    const dateStr = localDayStr(now);
    const files = ((app.vault as any).getMarkdownFiles?.() || []) as { path: string }[];
    const candidates = files
      .map((f) => f.path)
      .filter((p) => p.startsWith(`${dir}/`) && diaryDateFromEntryPath(p) === dateStr);
    for (const p of candidates) {
      const f = app.vault.getAbstractFileByPath(p) as TFile | null;
      if (!f) continue;
      const parsed = parseDiaryEntryFile(await app.vault.read(f));
      if (isRecapMarkedText(parsed.body)) return p;
    }
    // 当天日文件（bz 模型，2026-11-04 起今日回顾的落点）：标记在回顾块内而非文件首行，
    // 判定用包含（标记串足够特异）
    const dayPath = `${dir}/${dateStr}.md`;
    const dayFile = app.vault.getAbstractFileByPath(dayPath) as TFile | null;
    if (dayFile && (await app.vault.read(dayFile)).includes(RECAP_MARKER)) return dayPath;
    return null;
  } catch {
    return null;
  }
}

/** 日文件里条目式块的首行形态（bz 条目模型标题：`# emoji HH:mm`，层级一级） */
const DAY_ENTRY_HEAD_RE = /^#\s+\S+\s+\d{1,2}:\d{2}\s*$/;

/**
 * 纯函数（node 可测）：把日文件里已有的「今日回顾」块删掉，再在文末追加新块。
 * 块 = 首行命中 DAY_ENTRY_HEAD_RE 的标题行到下一个一级条目标题/文末；判定旧块的依据
 * = 块正文（去标记行后仍以标记开头，正文首行即标记）含「今日回顾」标记。空文件 →
 * 直接以新块起头（不铺骨架——建档铺骨架是日程规划/打开今日日记的职责）。
 */
export function replaceRecapBlock(
  existing: string,
  block: string
): { content: string; placed: 'section' | 'created' | 'append-end' } {
  const lines = existing.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    if (DAY_ENTRY_HEAD_RE.test(lines[i])) {
      let j = i + 1;
      while (j < lines.length && !DAY_ENTRY_HEAD_RE.test(lines[j])) j++;
      const body = lines.slice(i + 1, j).join('\n');
      if (isRecapMarkedText(body.trimStart())) {
        i = j; // 旧「今日回顾」块整块跳过 = 删除
        continue;
      }
    }
    out.push(lines[i]);
    i++;
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  const body = block.replace(/\s+$/, '');
  out.push(...(out.length ? ['', ...body.split('\n')] : body.split('\n')));
  return { content: out.join('\n') + '\n', placed: 'section' };
}

/**
 * 把总结写进当天日记文件（文末追加 `# 📖 HH:mm` 条目式块；同日已有 → 替换不叠块）。
 * 队列内一次「读-改-写」：删旧块与追加新块同任务完成，无中间态。
 *
 * @returns 'replaced' = 替换了已有块；'written' = 新写入
 */
export async function writeRecapEntry(content: string, now: number = Date.now()): Promise<RecapWriteOutcome> {
  const dateStr = localDayStr(now);
  const timeStr = fmtHM(now);

  // 函数级动态 import（依赖方向 ADR-0002：recap ← diary 延迟解析；不改 diary 任何文件）
  const { writeDiarySection } = await import('../diary/section-write');
  const { getTagEmoji } = await import('../diary/config');

  const block = `# ${getTagEmoji('日记')} ${timeStr}\n\n${content.trim()}`;
  const app = getApp();
  const hadOld = (await findRecapEntryPath(app as App, now)) !== null;
  await writeDiarySection(app, dateStr, (existing) => replaceRecapBlock(existing, block));

  // 格式切换迁移（2026-11-04）：BZG 旧版曾把回顾写成条目文件——顺手清掉，保住「一天只有一篇回顾」。
  // 只删带标记的条目文件，普通条目绝不碰；清理失败不致命（下次生成重试）。
  try {
    const store = await import('../diary/store');
    const olds = await store.listDateEntries(dateStr).catch(() => [] as DiaryEntry[]);
    if (olds.some(isRecapEntry)) {
      await store.removeDiaryEntries(dateStr, isRecapEntry);
    }
  } catch (e) {
    console.warn('[recap] 清理旧版回顾条目文件失败（下次生成会重试）:', e);
  }
  return hadOld ? 'replaced' : 'written';
}

/** 今天是否已写过「今日回顾」条目（只读；原 home 动作行按钮文案判定依据，该入口 2026-09-17 已摘） */
export async function hasRecapEntry(app: App, now: number = Date.now()): Promise<boolean> {
  return (await findRecapEntryPath(app, now)) !== null;
}
