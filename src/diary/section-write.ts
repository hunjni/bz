/**
 * 「按标题小节落盘」引擎（自 bz fork v2.0.0 的 daily-write.ts + daily-capture.ts 移植，
 * 2026-11-04 用户定调：日记写入功能行为完全按 bz——内容落到「一天一文件」的准确小节位置）。
 *
 * 目标文件：`{DIARY_DIRECTORY}/{YYYY-MM-DD}.md`（bz 时期存量日文件天然续用）。
 * 落点小节（标题文字匹配、层级无关——`# 随笔` 与存量 `## 随笔` 都命中，不迁移旧文件）：
 *  - `# 随笔` 写日记；`# 当日触动点` 触动点记录；`# 日常行为记录` 行为捕获；
 *    `# 日程规划`（含三段）在 ./daily.ts。
 *  - 标签自带小节（ADR-0302，现为 股票 📈 → `# 股票`）：选贴纸落笔即落该节，缺失插在 `# 随笔` 上面。
 *
 * 块形态（bz 用户裁定，一字不改）：
 *  - 写日记：`**✍️🌙 20:30**` 加粗行 + 空行 + 正文——**不是标题**，任何条目解析正则
 *    （书页 / 首页时间线痕迹源 / 回顾计数）都命中不到：小节块只在文件里，不进书；
 *  - 触动点记录：`## 🪞 21:40` h2 时间分隔标题 + 空行 + 内层模板（小节名占 `#`，时间行占 `##`）；
 *  - 行为记录：单行 `- HH:mm-活动`（QuickAdd format 逐字形态）。
 *
 * 写盘走 core/storage 同路径串行队列（键 = 日文件路径），与条目链路（条目文件路径）、
 * 日程规划建档（同键）互斥不踩踏。通知不在本层发：调用方（写作内页 / 快录弹窗）按
 * 自己的 UI 口径提示（书内 toast / notice），`writeNoticeText` 提供落点三分支文案。
 */
import { enqueueFileTask } from '../core/storage';
import { DIARY_DIRECTORY, getTagEmoji, isTagOwnedSection } from './config';
import { sectionMaxSeq } from './activity-lines';

/** 写日记落点小节（骨架自带；缺失不建——追加文末并说明，存量文件一字不改） */
export const ESSAY_HEADING = '# 随笔';

/** 每日触动点记录落点小节（不在骨架里；缺失则写时文末新建，已有按时间顺序追加） */
export const REVIEW_HEADING = '# 当日触动点';

/** 待办事项小节标记（bz fork ADR-0122 备忘录日记投影用，层级同 bz） */
export const TODO_HEADING = '## 代办事项';

/** 完成情况跟踪小节标记（日程三段之一；PlanFlow 今日打卡的只读投影落点，ADR-0296） */
export const PLAN_TRACK_HEADING = '## 完成情况跟踪';

/** 日常行为记录小节标记（QuickAdd 宏 insertAfter.after 同名，层级上提一级） */
export const ACTIVITY_HEADING = '# 日常行为记录';

/** 触动点块的时间分隔标题层级：h2（小节名占 h1，故差一级） */
const REVIEW_TIME_PREFIX = '## ';
/** 写日记块的标题形态：加粗行（非标题，任何标题正则都不命中） */
const ESSAY_TIME_WRAP = (emojis: string, time: string): string => `**${emojis} ${time}**`;

// ===== 纯函数层（node 可测，零 vault/DOM） =====

/** 标题的层级（`#` 计数；`# 日常行为记录` → 1，`## 代办事项` → 2） */
function headingLevel(heading: string): number {
  const m = heading.match(/^#+/);
  return m ? m[0].length : 1;
}

/**
 * 找小节标记行（精确层级优先，其次兼容旧文件的多一级形态）：
 * 骨架小节历史上曾是 `##` 级，插行侧按「新层级优先、旧层级兜底」两轮查找。
 */
function findMarkerLine(lines: string[], heading: string): number {
  const exact = lines.findIndex((l) => l.trim() === heading);
  if (exact !== -1) return exact;
  const legacy = '#' + heading;
  return lines.findIndex((l) => l.trim() === legacy);
}

/** 小节定位结果：标记行号、命中行实际层级、小节结束行（首个同/更高级标题，无线取文末）、插入锚点 */
interface SectionSpot {
  markerIdx: number;
  level: number;
  sectionEnd: number;
  insertAt: number;
}

/**
 * 定位小节（两个插入入口共用；未命中返回 null）：
 *  - 小节结束按**命中行的实际层级**判定（旧层级文件的切分口径不变）；
 *  - 插入锚点 = 小节内最后一个非空行之后（小节尾部空行结构与后继小节不动）。
 */
function locateSection(lines: string[], heading: string): SectionSpot | null {
  const markerIdx = findMarkerLine(lines, heading);
  if (markerIdx === -1) return null;
  const level = headingLevel(lines[markerIdx]);
  let sectionEnd = lines.length;
  for (let j = markerIdx + 1; j < lines.length; j++) {
    const m = lines[j].match(/^(#+)\s/);
    if (m && m[1].length <= level) {
      sectionEnd = j;
      break;
    }
  }
  let insertAt = markerIdx + 1;
  for (let k = markerIdx + 1; k < sectionEnd; k++) {
    if (lines[k].trim() !== '') insertAt = k + 1;
  }
  return { markerIdx, level, sectionEnd, insertAt };
}

/** 收掉数组尾部空行（追加/建节前的公共步骤） */
function trimTrailingBlanks(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  return out;
}

/**
 * 把一行插入指定小节末尾（单行捕获语义，行为记录用）：
 * 命中 → 插到节内最后一个非空行后；未命中 → 追加文末（不建节）；空文件 → 「标记 + 行」起头。
 */
export function insertIntoSection(
  content: string,
  heading: string,
  line: string
): { content: string; placed: 'section' | 'append-end' } {
  if (!content.trim()) {
    return { content: `${heading}\n${line}\n`, placed: 'section' };
  }

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const spot = locateSection(lines, heading);

  if (!spot) {
    const trimmed = trimTrailingBlanks(lines);
    trimmed.push(line);
    return { content: trimmed.join('\n') + '\n', placed: 'append-end' };
  }

  lines.splice(spot.insertAt, 0, line);
  return { content: lines.join('\n'), placed: 'section' };
}

/**
 * 块插入落点：'section' 命中已有小节；'created' 文末现场新建小节；
 * 'created-above-essay' 标签自带小节插在 `# 随笔` 上面（ADR-0302）；'append-end' 未命中且不许建节
 */
export type SectionBlockPlaced = 'section' | 'created' | 'created-above-essay' | 'append-end';

/**
 * 把多行块插入指定小节末尾（写日记 / 触动点记录落盘用）：
 *  - 块前恒加空行与上一段分隔；块后仅当小节紧贴后继标题时才补空行（不叠双空行）；
 *  - 未命中：createIfNotFound 真 → 文末新建「空行 + 小节标题 + 空行 + 块」（触动点用）；
 *    createAboveEssay 也真 → 改插在 `# 随笔` 上面（标签自带小节，ADR-0302；旧层级 `## 随笔`
 *    同样命中；找不到随笔退文末）；假 → 整块追加文末（写日记用：存量文件不动）；
 *  - 空文件：直接「小节标题 + 空行 + 块」起头（不铺模板骨架）。
 */
export function insertBlockIntoSection(
  content: string,
  heading: string,
  block: string,
  opts: { createIfNotFound?: boolean; createAboveEssay?: boolean } = {}
): { content: string; placed: SectionBlockPlaced } {
  const body = (block || '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  if (!content.trim()) {
    return { content: `${heading}\n\n${body}\n`, placed: 'section' };
  }

  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const spot = locateSection(lines, heading);

  if (spot) {
    const inserted = ['', ...body.split('\n')];
    if (spot.sectionEnd < lines.length && lines[spot.sectionEnd - 1].trim() !== '') inserted.push('');
    lines.splice(spot.insertAt, 0, ...inserted);
    return { content: lines.join('\n'), placed: 'section' };
  }

  const trimmed = trimTrailingBlanks(lines);
  if (opts.createIfNotFound) {
    // 标签自带小节（ADR-0302）：锚 `# 随笔`（旧层级同命中）上面建节，接缝各留恰一空行
    const anchor = opts.createAboveEssay ? findMarkerLine(trimmed, ESSAY_HEADING) : -1;
    if (anchor !== -1) {
      const ins: string[] = [];
      if (anchor > 0 && trimmed[anchor - 1].trim() !== '') ins.push('');
      ins.push(heading, '', ...body.split('\n'), '');
      trimmed.splice(anchor, 0, ...ins);
      return { content: trimmed.join('\n') + '\n', placed: 'created-above-essay' };
    }
    trimmed.push('', heading, '', ...body.split('\n'));
    return { content: trimmed.join('\n') + '\n', placed: 'created' };
  }
  trimmed.push('', ...body.split('\n'));
  return { content: trimmed.join('\n') + '\n', placed: 'append-end' };
}

/**
 * 小节行集合变换：小节内全部行交给 fn（null = 无需改动），小节外永远原样保留；
 * 小节不存在原样返回。与插入版共用 locateSection，兼容口径单源。
 */
export function editSectionLines(
  content: string,
  heading: string,
  fn: (sectionLines: string[]) => string[] | null
): { content: string; changed: boolean } {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const spot = locateSection(lines, heading);
  if (!spot) return { content, changed: false };
  const sectionLines = lines.slice(spot.markerIdx + 1, spot.sectionEnd);
  const next = fn(sectionLines);
  if (!next) return { content, changed: false };
  const rebuilt = [
    ...lines.slice(0, spot.markerIdx + 1),
    ...next,
    ...lines.slice(spot.sectionEnd),
  ];
  return { content: rebuilt.join('\n'), changed: true };
}

// ===== 块构建（纯函数） =====

/** 小节标题的文字部分（通知文案用；`# 当日触动点` → `当日触动点`） */
export function sectionTitle(section: string): string {
  return section.replace(/^#{1,6}[ \t]*/, '');
}

/** 该小节写入是否允许现场建节：触动点（文末）与标签自带小节（`# 随笔` 上面，ADR-0302）允许；随笔缺失 = 存量文件 → 追加文末 */
export function sectionCreatesIfMissing(section: string): boolean {
  return section === REVIEW_HEADING || isTagOwnedSection(section);
}

/** 块首行：写日记 = 加粗行（多类型 emoji 连写）；触动点 = h2 时间分隔标题 */
export function buildEntryTitle(section: string, tags: string[], time: string): string {
  const emojis = tags.map((tag) => getTagEmoji(tag)).join('');
  return section === REVIEW_HEADING ? `${REVIEW_TIME_PREFIX}${emojis} ${time}` : ESSAY_TIME_WRAP(emojis, time);
}

/** 块正文：标题 + 空行 + 正文；正文为空（含纯空白）时只留标题行（bz 语义：正文可留空） */
export function buildEntryBlock(section: string, tags: string[], time: string, content: string): string {
  const title = buildEntryTitle(section, tags, time);
  const body = (content || '').trim();
  return body ? `${title}\n\n${body}` : title;
}

/** 通知文案（纯函数）：落点各分支各自说清楚（调用方决定用什么 UI 呈现） */
export function writeNoticeText(res: DiaryCaptureResult, dateStr: string, section: string): string {
  const name = sectionTitle(section);
  if (res.placed === 'created-above-essay') return `已保存日记（已在 ${dateStr} 日记「随笔」上方新建「${name}」小节）`;
  if (res.placed === 'created') return `已保存日记（已在 ${dateStr} 日记末尾新建「${name}」小节）`;
  if (res.placed === 'append-end') return `已保存日记（${dateStr} 日记里没有「${name}」小节，已追加到文末）`;
  return res.created ? `已保存日记（${dateStr} 日记不存在，已新建）` : '已保存日记';
}

/** 捕获行单行语义：输入换行折叠为空格（QuickAdd 单值输入天然单行） */
export function sanitizeCaptureText(text: string): string {
  return (text || '').replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

/** 日常行为记录行（ADR-0301）：`- {N}. {活动}-{HH:mm}`（与备忘录投影共用小节序号） */
export function buildActivityLine(seq: number, text: string, time: string): string {
  return `- ${seq}. ${sanitizeCaptureText(text)}-${time}`;
}

/**
 * 往「# 日常行为记录」插一条活动（ADR-0301）：序号接小节既有最大号
 * （备忘录投影 + 活动行同一把尺，见 activity-lines.ts），插在节内最后一个非空行后；
 * 小节缺失 → 追加文末（沿用「不代建节」语义）。
 */
export function insertActivityIntoSection(
  content: string,
  heading: string,
  text: string,
  time: string
): { content: string; placed: 'section' | 'append-end' } {
  if (!content.trim()) {
    return { content: `${heading}\n${buildActivityLine(1, text, time)}\n`, placed: 'section' };
  }
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  const spot = locateSection(lines, heading);
  if (!spot) {
    const trimmed = trimTrailingBlanks(lines);
    trimmed.push(buildActivityLine(1, text, time));
    return { content: trimmed.join('\n') + '\n', placed: 'append-end' };
  }
  const section = lines.slice(spot.markerIdx + 1, spot.sectionEnd);
  const line = buildActivityLine(sectionMaxSeq(section) + 1, text, time);
  let at = spot.markerIdx + 1;
  for (let k = spot.markerIdx + 1; k < spot.sectionEnd; k++) {
    if (lines[k].trim() !== '') at = k + 1;
  }
  lines.splice(at, 0, line);
  return { content: lines.join('\n'), placed: 'section' };
}

// ===== 薄壳 IO（本文件内唯一触碰 vault 的一层） =====

/** 小节写入结果（UI 层据此提示）：placed 见 SectionBlockPlaced */
export interface DiaryCaptureResult {
  path: string;
  created: boolean;
  placed: SectionBlockPlaced;
}

/** 目标目录缺失逐段创建（写日记 / 建档共用；失败交写入阶段兜底报错） */
export async function ensureDiaryFolder(app: any): Promise<void> {
  let cur = '';
  for (const p of DIARY_DIRECTORY.split('/')) {
    cur = cur ? `${cur}/${p}` : p;
    if (app?.vault?.getAbstractFileByPath?.(cur)) continue;
    try {
      await app.vault.createFolder(cur);
    } catch {
      /* 并发创建/无权限：由写入阶段兜底报错 */
    }
  }
}

/**
 * 日记小节写入薄壳（单行 / 多行块共用）：确保目录 → 同路径串行队列内
 * 「读原文 → 纯函数变换 → modify/create」。transform 收到磁盘原文（文件缺失时为空串，
 * 除非给了 seedWhenMissing——建档初稿：字面量或异步供给器，./daily.ts 模板链用）。
 * 2026-11-05 修订（用户实测反馈）：写日记等入口缺日文件时**按模板铺骨架再插块**，
 * 不再沿用 bz 原版的「标记 + 块」裸建。队列键 = 日文件路径。
 */
export async function writeDiarySection(
  app: any,
  dateStr: string,
  transform: (existing: string) => { content: string; placed: SectionBlockPlaced },
  opts: { seedWhenMissing?: SectionSeed } = {}
): Promise<DiaryCaptureResult> {
  await ensureDiaryFolder(app);
  const path = `${DIARY_DIRECTORY}/${dateStr}.md`;
  return enqueueFileTask(path, async () => {
    const f = app.vault.getAbstractFileByPath(path) ?? null;
    let existing: string | null = null;
    if (f) {
      try {
        existing = await app.vault.read(f);
      } catch {
        existing = null;
      }
    }
    let base = existing;
    if (base === null) {
      const seed = opts.seedWhenMissing;
      base = typeof seed === 'function' ? await seed() : seed ?? '';
    }
    const next = transform(base);
    if (f) await app.vault.modify(f, next.content);
    else await app.vault.create(path, next.content);
    return { path, created: existing === null, placed: next.placed };
  });
}

/** 捕获一条活动到「# 日常行为记录」末尾（ADR-0301：自动接小节序号；未命中追加文末，不建节） */
export async function captureActivityToDiarySection(
  app: any,
  dateStr: string,
  text: string,
  time: string,
  opts: { seedWhenMissing?: SectionSeed } = {}
): Promise<DiaryCaptureResult> {
  return writeDiarySection(
    app,
    dateStr,
    (existing) => insertActivityIntoSection(existing, ACTIVITY_HEADING, text, time),
    opts
  );
}

/** 影评引用的落点小节（ADR-0307）：影院保存影评 → 当天日文件；日后书/信的引用帮手同节复用 */
export const REFERENCE_HEADING = '# 引用';

/** 引用追加结果：appended = 假表示该链接节内已有（去重，原文件一字不动） */
export interface ReferenceAppendResult extends DiaryCaptureResult {
  appended: boolean;
}

/**
 * 影院保存影评 → 把条目双链挂进当天日文件 `# 引用`（ADR-0307 决策 6 / issue 572）：
 * 节内追加一行 `- [[条目名]]`，同一链接已存在即去重不动；节缺失文末建节（placed 照实报）；
 * 日文件缺失按 seedWhenMissing 铺骨架再插节。这是影院 → 日记的**唯一写口**——
 * 影院侧只调用本函数，不自己拼文件；概览统计只认 `[[ ]]`，不区分手写与自动。
 */
export async function appendReferenceToDiary(
  app: any,
  dateStr: string,
  entryName: string,
  opts: { seedWhenMissing?: SectionSeed } = {}
): Promise<ReferenceAppendResult> {
  const linkLine = `- [[${entryName}]]`;
  let appended = false; // transform 在串行队列里跑，闭包记旗不参与类型面
  const res = await writeDiarySection(app, dateStr, (existing) => {
    const lines = existing.replace(/\r\n?/g, '\n').split('\n');
    const spot = locateSection(lines, REFERENCE_HEADING);
    if (spot) {
      // 去重按链接目标比对（剥 [[]] 与别名、去空白）：手写 `[[名|别名]]` 等形同样认得，不重挂
      const inSection = lines
        .slice(spot.markerIdx + 1, spot.sectionEnd)
        .some((l) => {
          const m = /\[\[([^\]\n]+?)\]\]/.exec(l);
          return !!m && m[1].split('|')[0].trim() === entryName;
        });
      if (inSection) {
        appended = false;
        return { content: existing, placed: 'section' as SectionBlockPlaced };
      }
    }
    appended = true;
    const next = insertBlockIntoSection(existing, REFERENCE_HEADING, linkLine, { createIfNotFound: true });
    return { content: next.content, placed: next.placed };
  }, opts);
  return { ...res, appended };
}

/** 多行块写入日记小节（写日记 / 触动点记录用；createIfNotFound 决定未命中是否现场建节，createAboveEssay 改锚 `# 随笔` 上面） */
export async function writeBlockToDiarySection(
  app: any,
  dateStr: string,
  heading: string,
  block: string,
  opts: { createIfNotFound?: boolean; createAboveEssay?: boolean; seedWhenMissing?: SectionSeed } = {}
): Promise<DiaryCaptureResult> {
  const { createIfNotFound, createAboveEssay, seedWhenMissing } = opts;
  return writeDiarySection(
    app,
    dateStr,
    (existing) => insertBlockIntoSection(existing, heading, block, { createIfNotFound, createAboveEssay }),
    { seedWhenMissing }
  );
}

/** 落盘结果（带小节名）：path 供「保存后打开日记文件」使用 */
export interface DiaryEntryWriteResult extends DiaryCaptureResult {
  section: string;
}

/** 建档种子：字面量初稿，或异步供给器（读模板链）——只在日文件缺失时求值 */
export type SectionSeed = string | (() => Promise<string>);

/**
 * 写入一条日记内容到指定小节（写日记 / 触动点记录共用，无通知——调用方按自己的 UI 提示）。
 * 落点是否建节由 sectionCreatesIfMissing(section) 决定；标签自带小节（ADR-0302）缺失时
 * 插在 `# 随笔` 上面（createAboveEssay），其余建节走文末；seedWhenMissing = 缺日文件时的
 * 建档初稿（写日记/触动点/行为记录统一传 diaryTemplateSeed 按模板铺骨架）。
 */
export async function writeDiaryEntry(
  app: any,
  dateStr: string,
  section: string,
  tags: string[],
  time: string,
  content: string,
  opts: { seedWhenMissing?: SectionSeed } = {}
): Promise<DiaryEntryWriteResult> {
  const block = buildEntryBlock(section, tags, time, content);
  const res = await writeBlockToDiarySection(app, dateStr, section, block, {
    createIfNotFound: sectionCreatesIfMissing(section),
    createAboveEssay: isTagOwnedSection(section),
    seedWhenMissing: opts.seedWhenMissing,
  });
  return { ...res, section };
}
