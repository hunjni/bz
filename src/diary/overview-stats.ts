/* ============================================================
 * bz · 今日概览统计读侧（ADR-0307 · issue 570/571）
 *
 * 纯读侧：日文件按节扫块、条目文件名按天去重、节奏三行（`写过/总天数-应到`）。
 * 开概览时现算（近一年日文件 + 全部条目文件名），不建缓存、不回灌 home。
 *
 * 「写过」口径铁律（ADR-0307 决策 3，账要实）：
 *  - 算：亲手落的块（块首行与首页时间线同一族正则）、`# 日常行为记录` 的行
 *    （活动快录与备忘录投影——都源自当天的用户动作）、日文件里的 `[[双链]]`、
 *    当天有题目条目文件；
 *  - 不算：空骨架日文件（打开即自动建档那种）、plan-mirror 镜像的
 *    「## 代办事项 / ## 完成情况跟踪」勾选（计划同步不许刷账）、
 *    recap「今日回顾」块（`# 📖 HH:mm` 单井号——生成的总结不是落笔，
 *    块首行正则故意只认 `##` 与加粗行，同族正则天然不含它）；
 *  - 不复用 recap `summary.diary`（只数条目文件，口径缺小节块一半）。
 * ============================================================ */
import type { App, TFile } from 'obsidian';
import { DIARY_BLOCK_HEAD_RE, DIARY_DAY_FILE_RE, diaryDateFromEntryPath } from '../core/diary-format';
import { localDayKey } from '../core/ui/str';
import { ACTIVITY_HEADING, ESSAY_HEADING, REVIEW_HEADING, TODO_HEADING } from './section-write';
import { emojiToTagMap, getSortedTagsForAddDialog, sectionForTags } from './config';

/** 节标题裸名（常量带井号，统计只比对文字，层级无关） */
const bare = (h: string): string => h.replace(/^#+\s*/, '').trim();
const ESSAY_TAG = bare(ESSAY_HEADING); // 「随笔」：小节缺省落点，也是块主类型的缺省
const REVIEW_SECTION = bare(REVIEW_HEADING);
const ACTIVITY_SECTION = bare(ACTIVITY_HEADING);
const TODO_SECTION = bare(TODO_HEADING);
const REVIEW_TAG = '触动点'; // 「# 当日触动点」节对应的贴纸名（节名带「当日」前缀，标签不带）
/** 本库约定：新闻联播手记小节（日记模板骨架自带，新闻记录工作流往里追加单行条目，ADR-0307 决策 4 补记） */
const NEWS_SECTION = '新闻联播内容记录';
/** 股票小节/标签名走配置单源（ADR-0302：标签自带小节），配置改了统计跟着改 */
const STOCK_TAG = bare(sectionForTags(['股票']) ?? '# 股票');

/** 块首行正则单源在 core/diary-format（`DIARY_BLOCK_HEAD_RE`，与首页时间线共用）；
 *  捕获组 1 = 可选勾选框（undefined = 快录行无框，`' '` = 未勾投影，x/X = 已勾投影） */
const ACTIVITY_ROW_RE = /^\s*-\s(?:\[([ xX])\]\s*)?\d+\.\s/;
/** 代办事项复选框行（勾选括号 + 行文本）——文本切法与 plan-mirror 的快照键同款，归属按文本对齐 */
const TODO_ROW_RE = /^\s*[-*]\s+\[([ xX])\]\s*(.*)$/;
const WIKI_LINK_RE = /\[\[([^\]\n]+?)\]\]/g;

/** 一份日文件的扫描结果（今日明细的读侧基座） */
export interface DayFileScan {
  /** 亲手落的块总数（全部节；「写过」与主钮两态的判据） */
  blocks: number;
  /** 按主贴纸类型归组的块数：标签名 → 块数。主类型 = 节自有标签（股票/触动点节）
   *  > 块首行首个可识别 emoji（写日记贴纸那套，写日记有多少类型这里就跟多少）
   *  > 缺省「随笔」（小节缺省落点）。清单外类型自动跟，无 hardcode。 */
  typeCounts: Record<string, number>;
  /** `# 日常行为记录` 行数（快录 `- N.` 与备忘录投影 `- [x] N.` 同计） */
  activityRows: number;
  /** 行为行里算「完成」的条数（勾/总的勾数，用户拍板 2026-12-09：快录行无框、
   *  记的就是已发生的事，天然算完成；投影行 `[x]`/`[X]` 算完成、`[ ]` 不算） */
  activityDone: number;
  /** `# 新闻联播内容记录` 单行条目数（新闻记录工作流追加的 `- [标题](链接)` 行） */
  newsItems: number;
  /** 日文件里的 `[[双链]]` 目标（剥别名后去重） */
  links: string[];
  /** 「## 代办事项」checkbox：已勾 / 总数（Q9 口径：勾了 5 个共 10 个 = `5/10`） */
  checkDone: number;
  checkTotal: number;
  /** 「## 代办事项」复选框行原序（文本 + 勾选态）——打卡细项归属的日记侧输入（ADR-0314） */
  checkRows: CheckinRowText[];
}

/** 代办事项复选框行（打卡细项的日记侧原料） */
export interface CheckinRowText {
  text: string;
  checked: boolean;
}

/**
 * 块的主贴纸类型：节自有标签优先（股票/触动点节是写层的落点契约，节名说了算）；
 * 否则认块首行的贴纸 emoji——**最长匹配优先**（防 🧑‍🎨 咬到 🎨），同长按贴纸清单序
 * （首个贴纸 = 主类型，与块首 emoji 连写顺序同源）；认不出（手打非 emoji 标签）退缺省「随笔」。
 */
function primaryTagOf(headLine: string, h1: string): string {
  if (h1 === STOCK_TAG) return STOCK_TAG;
  if (h1 === REVIEW_SECTION) return REVIEW_TAG;
  const text = headLine
    .replace(/^(\*\*|#+\s*)/, '')
    .replace(/\*\*$/, '')
    .replace(/\s*\d{1,2}:\d{2}\s*$/, '')
    .trim();
  const keys = Object.keys(emojiToTagMap).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (text.includes(k)) return emojiToTagMap[k];
  }
  return ESSAY_TAG;
}

/** 扫一份日文件内容（纯函数，node 可测） */
export function scanDayFile(raw: string): DayFileScan {
  const out: DayFileScan = {
    blocks: 0,
    typeCounts: {},
    activityRows: 0,
    activityDone: 0,
    newsItems: 0,
    links: [],
    checkDone: 0,
    checkTotal: 0,
    checkRows: [],
  };
  const links = new Set<string>();
  let h1 = '';
  let h2 = '';
  for (const line of (raw || '').replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim();
    // 块首行先认（`## emoji HH:mm` 本身也是标题行，认完照样参与标题跟踪）
    if (DIARY_BLOCK_HEAD_RE.test(trimmed)) {
      out.blocks++;
      const tag = primaryTagOf(trimmed, h1);
      out.typeCounts[tag] = (out.typeCounts[tag] ?? 0) + 1;
    }
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    if (head) {
      if (line.startsWith('##')) h2 = head[1].trim();
      else {
        h1 = head[1].trim();
        h2 = '';
      }
      continue;
    }
    if (h1 === ACTIVITY_SECTION) {
      const act = ACTIVITY_ROW_RE.exec(line);
      if (act) {
        out.activityRows++;
        if (act[1] !== ' ') out.activityDone++; // 无框快录天然算完成；[ ] 投影不算
      }
    }
    if (h1 === NEWS_SECTION && /^\s*-\s+\[/.test(line)) out.newsItems++;
    if (h2 === TODO_SECTION) {
      const cb = TODO_ROW_RE.exec(line);
      if (cb) {
        out.checkTotal++;
        const checked = cb[1].toLowerCase() === 'x';
        if (checked) out.checkDone++;
        out.checkRows.push({ text: cb[2].trim(), checked });
      }
    }
    for (const m of line.matchAll(WIKI_LINK_RE)) links.add(m[1].split('|')[0].trim());
  }
  out.links = [...links];
  return out;
}

/** 这天算「写过」吗：亲手块 / 行为行 / 新闻联播单行 / 双链，任一即算（镜像勾选与空骨架天然不在数里） */
export function dayWrittenFromScan(scan: DayFileScan): boolean {
  return scan.blocks > 0 || scan.activityRows > 0 || scan.newsItems > 0 || scan.links.length > 0;
}

/* ---------- 节奏三行（`写过/总天数-应到`） ---------- */

export interface PaceRow {
  /** 写过的天数（按天去重） */
  written: number;
  /** 总天数：年 365/366、月当月天数、周 7 */
  total: number;
  /** 应到：年/月/周内第 N 天（理想节奏每天一篇）；欠账 = due − written */
  due: number;
}
export interface PaceRows {
  year: PaceRow;
  month: PaceRow;
  week: PaceRow;
}

const DAY_MS = 86400000;
const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 本周一（周一始，周一=1 … 周日=7 往回退）：节奏周行与落库窗口共用这一个起点 */
export function weekStartDate(now: Date): Date {
  const isoDow = now.getDay() === 0 ? 7 : now.getDay();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - (isoDow - 1));
}

/**
 * 节奏三行（纯函数）。周界**周一始**（Q5 拍板口径：`本周 2/7-4` 的 4 = 周一到当天第 4 天；
 * 与首页活动河的「滚近 7 天」是两种窗口，不同源）。周内「写过」= 集合里落在
 * [本周一, 今天] 的去重天数——跨年那一周由落库窗口（collectWrittenDates 的 since）保证不漏。
 */
export function computePaceRows(writtenDates: Iterable<string>, now: Date): PaceRows {
  const dates = new Set(writtenDates);
  const y = now.getFullYear();
  const m = now.getMonth();
  const isLeap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dueYear = Math.floor((new Date(y, m, now.getDate()).getTime() - new Date(y, 0, 1).getTime()) / DAY_MS) + 1;
  const isoDow = now.getDay() === 0 ? 7 : now.getDay(); // 周一=1 … 周日=7
  let yearWritten = 0;
  let monthWritten = 0;
  let weekWritten = 0;
  const monthPrefix = `${y}-${pad2(m + 1)}-`;
  const weekLo = localDayKey(weekStartDate(now));
  const weekHi = localDayKey(now);
  for (const d of dates) {
    if (d.startsWith(`${y}-`)) yearWritten++;
    if (d.startsWith(monthPrefix)) monthWritten++;
    if (d >= weekLo && d <= weekHi) weekWritten++;
  }
  return {
    year: { written: yearWritten, total: isLeap ? 366 : 365, due: dueYear },
    month: { written: monthWritten, total: new Date(y, m + 1, 0).getDate(), due: now.getDate() },
    week: { written: weekWritten, total: 7, due: isoDow },
  };
}

/* ---------- 今日明细（issue 571） ---------- */

/** 今日明细（动态清单，用户拍板 2026-12-06：有的才上纸，类型跟着写日记贴纸走，不写死）。 */
export interface TodayDetail {
  /** 打卡：勾/总（日文件「## 代办事项」checkbox；总 0 = 今天没镜像出计划 → 不上纸）。
   *  概览纸不再显示总签（ADR-0314 拆细项），数字保留作口径底账。 */
  checkDone: number;
  checkTotal: number;
  /** 打卡细项（ADR-0314）：按计划家族一行一名，空家族不上纸；对不上的行归「其他」殿后 */
  checkGroups: CheckinGroupStat[];
  /** 有落笔的类型清单：[标签名, 笔数]，按写日记贴纸清单序（清单外类型殿后），只含 >0 的 */
  types: [string, number][];
  /** 行为记录总条数（快录 + 备忘录投影；0 → 不上纸，上纸显示 勾/总） */
  activity: number;
  /** 行为里算完成的条数（快录天然算完成 + 已勾投影；用户拍板 2026-12-09） */
  activityDone: number;
  /** 新闻联播单行条目数（0 → 不上纸） */
  news: number;
  /** 引用双链数（0 → 不上纸） */
  links: number;
}

/** 打卡细项一行：家族显示名（父行原名带 emoji）+ 勾/总 */
export interface CheckinGroupStat {
  name: string;
  done: number;
  total: number;
}

/** 打卡细项的家族归属原料（plan-mirror 读侧 `readCheckinAttribution` 准备，纯数据可 node 测） */
export interface CheckinAttribution {
  /** 家族顺序 = 计划笔记首次出现序 */
  planOrder: string[];
  /** 家族显示名：计划名 → 父行文本原名（如「🧘 习惯养成」）；无父行的家族回落计划裸名 */
  displayNames: Record<string, string>;
  /** 可上纸行的归属对（镜像叶子 + 全量任务池行；含当天已勾后移出今日可见集的 carry 行）。
   *  同文本首见优先（buildLeafRows 本身按文本去重，撞车罕见）。 */
  pairs: Array<{ text: string; plan: string }>;
}

/** 「其他」桶名：日记里有、归属表认不出的行（手动加的任务/模型缺位），殿后上纸 */
export const CHECKIN_OTHER = '其他';

/**
 * 打卡细项归组（纯函数，node 可测，ADR-0314）：勾/总**只数日记**（ADR-0307 口径不变），
 * 家族归属**只看模型**——两源按行文本对齐。空家族不上纸（无 0/0 噪音）；归属原料缺位
 * （计划笔记没了/读失败）不炸，全部行落「其他」。
 */
export function groupCheckinRows(
  rows: CheckinRowText[],
  attr: CheckinAttribution | null
): CheckinGroupStat[] {
  if (rows.length === 0) return [];
  const planOf = new Map<string, string>();
  if (attr) for (const p of attr.pairs) if (!planOf.has(p.text)) planOf.set(p.text, p.plan);
  const buckets = new Map<string, { done: number; total: number }>();
  const bump = (key: string, checked: boolean): void => {
    const b = buckets.get(key) ?? { done: 0, total: 0 };
    b.total++;
    if (checked) b.done++;
    buckets.set(key, b);
  };
  for (const r of rows) bump(planOf.get(r.text) ?? CHECKIN_OTHER, r.checked);
  const out: CheckinGroupStat[] = [];
  for (const plan of attr?.planOrder ?? []) {
    const b = buckets.get(plan);
    if (!b || b.total === 0) continue; // 空家族不上纸
    out.push({ name: attr?.displayNames[plan] || plan, done: b.done, total: b.total });
  }
  const other = buckets.get(CHECKIN_OTHER);
  if (other && other.total > 0) out.push({ name: CHECKIN_OTHER, done: other.done, total: other.total });
  return out;
}

/**
 * 组合今日明细（纯函数）：当日日文件扫描（可 null = 今天还没建档）+ 今天的条目文件（kind=diary，
 * 只带用到的字段，主类型 = type 首值、空缺回落「日记」）。块与条目两形态合并同口径；
 * 不复用 recap `summary.diary`——那只数条目文件，口径缺小节块一半。
 */
export function combineTodayDetail(
  scan: DayFileScan | null,
  diaryEntriesToday: { tags: string[] }[],
  checkGroups: CheckinGroupStat[] = []
): TodayDetail {
  const counts: Record<string, number> = { ...(scan?.typeCounts ?? {}) };
  for (const e of diaryEntriesToday) {
    const t = e.tags[0] || '日记';
    counts[t] = (counts[t] ?? 0) + 1;
  }
  const order = getSortedTagsForAddDialog();
  const types = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      return (ia < 0 ? order.length : ia) - (ib < 0 ? order.length : ib);
    });
  return {
    checkDone: scan?.checkDone ?? 0,
    checkTotal: scan?.checkTotal ?? 0,
    checkGroups,
    types,
    activity: scan?.activityRows ?? 0,
    activityDone: scan?.activityDone ?? 0,
    news: scan?.newsItems ?? 0,
    links: scan?.links.length ?? 0,
  };
}

/** 读当日日文件的扫描；没建档 / 读不到 → null（明细各口回落 0） */
export async function readDayScan(
  app: App,
  opts: { diaryDir: string; date: string }
): Promise<DayFileScan | null> {
  const path = `${(opts.diaryDir || '').replace(/\/+$/, '')}/${opts.date}.md`;
  const f = app.vault.getAbstractFileByPath(path);
  if (!f) return null;
  try {
    return scanDayFile(await app.vault.cachedRead(f as TFile));
  } catch {
    return null;
  }
}

/* ---------- 落库：把「写过」的天数集从 vault 里收出来 ---------- */

/**
 * 收集「写过」的日期集（`YYYY-MM-DD`）。窗口 [since, until] 由调用方给：
 * 年行的最远边界是元旦，周行的最远边界是本周一——跨年那一周（如 1 月 1 日是周
 * 五）要数到上个年末的日子，所以窗口取两者更早者，不能只按年收（issue 570 规格轴审查补）。
 *  - 日文件（`{日记目录}/YYYY-MM-DD.md`）：逐份扫内容，`dayWrittenFromScan` 判真才算——
 *    空骨架 / 纯镜像勾选的文件在这里被剔除，所以必须读内容、不能只看文件名；
 *  - 条目文件（题目 `YYMMDDHHmm`）：文件名即日期，不读内容。
 * 旧模型 `YYYY-MM-DD.md` 整篇日记与新日文件同名同型，按新模型口径同路扫描（账从新模型起算）。
 */
export async function collectWrittenDates(
  app: App,
  opts: { diaryDir: string; since: string; until: string }
): Promise<Set<string>> {
  const out = new Set<string>();
  const prefix = (opts.diaryDir || '').replace(/\/+$/, '') + '/';
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(prefix) || f.path.slice(prefix.length).includes('/')) continue;
    const day = DIARY_DAY_FILE_RE.exec(f.path.slice(prefix.length));
    if (day) {
      if (day[1] < opts.since || day[1] > opts.until) continue;
      try {
        const raw = await app.vault.cachedRead(f);
        if (dayWrittenFromScan(scanDayFile(raw))) out.add(day[1]);
      } catch {
        continue; // 读不到的当没写（宁缺勿假）
      }
      continue;
    }
    const date = diaryDateFromEntryPath(f.path);
    if (date && date >= opts.since && date <= opts.until) out.add(date);
  }
  return out;
}
