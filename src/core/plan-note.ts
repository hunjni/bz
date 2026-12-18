/**
 * PlanFlow 每日笔记只读解析单点（ADR-0296）。
 *
 * PlanFlow（外部插件，ADR-0132/票 304 起只读接入）把年度计划拆到每日笔记
 * `{PLAN_NOTE_ROOT}/计划{year}/每日/{date}.md`，`## ✅ 今日打卡` 小节内逐行打卡。
 * 笔记里的两层结构（planflow ADR-0006）：
 *  - **父行**：每个 daily 计划一条（计划名 [+ action]，如「运动」/「笔记复习」）；
 *  - **子行（模式行）**：量化目标（goals 里 floor > 0）各一条，形如「拉升 1次」「文献复习 5篇（实 7篇）」。
 * 每行尾部带 `#计划/<家族>` 标签与 `🛫/📅` 日期元数据。
 *
 * 这里是 bz 侧唯一的路径常量与解析真源：
 *  - home 计划卡只数勾（parsePlanCheckins）；
 *  - diary 完成情况跟踪镜像取结构化行 + 父/子判定（buildPlanMirrorBlock，ADR-0296）。
 * 全程只读，绝不写 PlanFlow 的任何文件。
 */

// ===== 路径与标题（唯一真源；home/diary 两家共用，别处不得再写字面量） =====

/** PlanFlow 计划根目录（planflow 默认 rootPath；用户改过则本侧不命中，计数隐藏属已知限制） */
export const PLAN_NOTE_ROOT = 'CONFIG/计划';

/** 每日笔记路径：`CONFIG/计划/计划2026/每日/2026-11-11.md`（year 取自日期前四位，零依赖 moment） */
export function planDailyNotePath(date: string): string {
  return `${PLAN_NOTE_ROOT}/计划${date.slice(0, 4)}/每日/${date}.md`;
}

/** 年度计划笔记路径（goals 定义所在；解析不出 → 镜像退化为平铺，不炸） */
export function planAnnualNotePath(date: string): string {
  return `${PLAN_NOTE_ROOT}/计划${date.slice(0, 4)}/年度计划.md`;
}

/** 任务池路径（PlanFlow 计划骨架文件之一：阅读/写作按章节分解的任务都在这，ADR-0297 补记） */
export function planTaskPoolPath(date: string): string {
  return `${PLAN_NOTE_ROOT}/计划${date.slice(0, 4)}/任务.md`;
}

/** 打卡小节标题（`## ✅ 今日打卡`；层级宽容 2-6 级，home ADR-0132 同款正则） */
export const PLAN_CHECKIN_HEADING_RE = /^#{2,6}\s+✅\s*今日打卡\s*$/;

// ===== 行解析 =====

/** 打卡行（元数据剥离后）：checked 勾选态；text 展示文本；plan 所属计划家族（无标签为 null）；indent 前导空白数 */
export interface PlanCheckRow {
  checked: boolean;
  text: string;
  plan: string | null;
  /** 前导空白字符数（ADR-0017 次行用制表符缩进；顶层行 = 0） */
  indent: number;
}

/** 行尾元数据：`#标签`、`🛫/⏳/⛔/📅 日期`（Tasks 风格，PlanFlow 只写 🛫/📅；u 旗标让星平面 emoji 在字符类里整字匹配） */
// 行尾元数据：`#标签` 与 🛫/⏳/⛔/📅 日期，⏰ 完成时刻另带可选时分（`⏰ 2026-11-21 15:56`）。
// ⏰ 必须在列表里：2026-11-22 加「完成当日可见」时只补了提取、漏了剥离，已勾行的展示文本
// 会整段残留标签与日期，定点回写按展示文本匹配就永远对不上（看得见、翻不动）。
const META_TAIL_RE = /(\s+#\S+|\s+[🛫⏳⛔📅⏰]\s*\d{4}-\d{2}-\d{2}(?:\s*\d{2}:\d{2})?)+$/u;

/**
 * 结构化解析打卡小节（node 可测）：小节内复选框行逐条收（`- [x]`/`* [X]`，缩进保留判定交给
 * 调用方——PlanFlow 当前全平铺）；下一标题即止；无小节返回空数组。
 * 展示文本 = 去行尾元数据（标签/日期），emoji 与「（实 N篇）」这类正文保留。
 */
export function parsePlanCheckinLines(dailyMd: string): PlanCheckRow[] {
  const lines = (dailyMd || '').split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (PLAN_CHECKIN_HEADING_RE.test(lines[i])) { start = i; break; }
  }
  if (start < 0) return [];
  const rows: PlanCheckRow[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s/.test(line)) break; // 下一个标题 = 小节结束
    const m = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (!m) continue;
    const planTag = m[3].match(/#计划\/([^\s#]+)/);
    rows.push({
      checked: m[2].toLowerCase() === 'x',
      text: displayOf(m[3]),
      plan: planTag ? planTag[1] : null,
      indent: m[1].length,
    });
  }
  return rows;
}

/** 行尾展示文本（解析与定点回写共用一条剥离口径，单源） */
function displayOf(tail: string): string {
  return tail.replace(META_TAIL_RE, '').replace(/\s{2,}/g, ' ').trim();
}

/** 复选框行共通解析：`- [x] 正文…` → { checked, tail }；非复选框行 null */
function parseCheckboxLine(line: string): { checked: boolean; tail: string } | null {
  const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
  return m ? { checked: m[1].toLowerCase() === 'x', tail: m[2] } : null;
}

// ===== 任务池（任务.md，ADR-0297 补记：代办事项的章节任务源） =====

/** 任务池行：text 展示文本（元数据剥离）；raw 行尾原文（含计划标签/日期/完成时刻，代办事项整行镜像用）；checked 勾选态；plan 所属计划；start/due 计划日期；completedAt 完成时刻日（⏰，ADR-0022 口径） */
export interface PoolTaskRow {
  text: string;
  raw: string;
  checked: boolean;
  plan: string | null;
  start: string | null;
  due: string | null;
  completedAt: string | null;
}

/** 任务池行元数据：`#计划/x` 与 🛫/📅/⏰ 日期 */
const POOL_TAG_RE = /#计划\/([^\s#]+)/;
const POOL_START_RE = /🛫\s*(\d{4}-\d{2}-\d{2})/;
const POOL_DUE_RE = /📅\s*(\d{4}-\d{2}-\d{2})/;
const POOL_DONE_RE = /⏰\s*(\d{4}-\d{2}-\d{2})/;

/**
 * 解析任务池**全量**（node 可测）：任务.md 逐行收复选框行，剥 `#计划/x` 与 🛫/📅 元数据，
 * 保留计划归属与日期——今日叶子集合（到期/顺延）由调用方按日期筛。
 */
export function parsePoolTasksAll(tasksMd: string): PoolTaskRow[] {
  const out: PoolTaskRow[] = [];
  for (const line of (tasksMd || '').split(/\r?\n/)) {
    const cb = parseCheckboxLine(line);
    if (!cb) continue;
    const tag = cb.tail.match(POOL_TAG_RE);
    out.push({
      text: displayOf(cb.tail),
      raw: cb.tail.trim(),
      checked: cb.checked,
      plan: tag ? tag[1] : null,
      start: cb.tail.match(POOL_START_RE)?.[1] ?? null,
      due: cb.tail.match(POOL_DUE_RE)?.[1] ?? null,
      completedAt: cb.tail.match(POOL_DONE_RE)?.[1] ?? null,
    });
  }
  return out;
}

/** 任务池全量展示文本集（行为记录残留清理用：历史投影里的任务行同样认领） */
export function parsePoolTaskTexts(tasksMd: string): Set<string> {
  const out = new Set<string>();
  for (const t of parsePoolTasksAll(tasksMd)) if (t.text) out.add(t.text);
  return out;
}

/**
 * 任务池行是否属于某日的「今日叶子」：今日到期（含已勾的记录）、顺延未勾，
 * 或**当天勾掉**的叶（⏰ 完成时刻日 = 当天——完成留痕，不即勾即消失，ADR-0301 补记）
 */
export function isPoolRowVisible(
  t: Pick<PoolTaskRow, 'checked' | 'start' | 'due' | 'completedAt'>,
  date: string
): boolean {
  if (t.checked) return t.due === date || t.completedAt === date;
  const effStart = t.start ?? t.due;
  return !!effStart && effStart <= date;
}

/**
 * 任务池行是否属于某搁置目标（2026-12-18）：展示文本 = `{目标名}（…）`，前缀匹配与
 * planflow 书组归属的已知名规则同款。搁置书的**未勾**叶不进代办事项；当天已勾叶照常
 * 留痕（完成记录不因勾选/搁置消失，ADR-0301 同款原则）。
 */
export function isShelvedPoolRow(text: string, shelved?: Set<string>): boolean {
  if (!shelved || shelved.size === 0) return false;
  for (const n of shelved) if (text.startsWith(`${n}（`)) return true;
  return false;
}

/**
 * 任务池定点回写（纯函数，node 可测）：把**今日叶子**（到期=date、顺延未勾，或当天勾掉的）且
 * 展示文本等于 text 的行翻成 checked——只动勾选括号，其余字节不动；不增删行。语义与
 * setPlanCheckState 一致，只是范围过滤多一道「今日叶子」判定（任务.md 是全量任务池，只准碰今天的活）。
 */
export function setPoolCheckState(
  tasksMd: string,
  date: string,
  text: string,
  checked: boolean
): { content: string; flipped: boolean } {
  const eol = /\r\n/.test(tasksMd) ? '\r\n' : '\n';
  const lines = (tasksMd || '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const cb = parseCheckboxLine(lines[i]);
    if (!cb) continue;
    // 双形态匹配：代办事项整行镜像后回写的原文（含计划标签/日期/完成时刻）与旧版剥离形态都认
    if (displayOf(cb.tail) !== text && cb.tail.trim() !== String(text).trim()) continue;
    const row = {
      checked: cb.checked,
      start: cb.tail.match(POOL_START_RE)?.[1] ?? null,
      due: cb.tail.match(POOL_DUE_RE)?.[1] ?? null,
      // 与 parsePoolTasksAll 同口径：当天勾掉的叶靠它留在今日叶子里——可见性认它，回写就得一样认，
      // 否则这类叶子看得见却翻不动（勾错了个到期日不在今天的任务，就再也取消不了）
      completedAt: cb.tail.match(POOL_DONE_RE)?.[1] ?? null,
    };
    if (!isPoolRowVisible(row, date)) continue;
    if (cb.checked === checked) return { content: tasksMd, flipped: false };
    lines[i] = lines[i].replace(/^(\s*[-*]\s+\[)([ xX])(\])/, `$1${checked ? 'x' : ' '}$3`);
    return { content: lines.join(eol), flipped: true };
  }
  return { content: tasksMd, flipped: false };
}

/**
 * 定点回写（纯函数，node 可测，ADR-0297）：把打卡小节里**展示文本等于 text** 的复选框行
 * 翻成 checked——只动那一行的勾选括号，行内其余字节（emoji/正文/（实 N篇）/标签/日期元数据）
 * 一律不动；不增删行。首条命中即止；无命中或已是目标态 → 原样返回（flipped=false）。
 * 这是 bz 唯一被授权写 PlanFlow 每日笔记的方式（ADR-0132 契约修订：只读 + 勾选态定点回写）。
 */
export function setPlanCheckState(
  dailyMd: string,
  text: string,
  checked: boolean
): { content: string; flipped: boolean } {
  const eol = /\r\n/.test(dailyMd) ? '\r\n' : '\n';
  const lines = (dailyMd || '').split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (PLAN_CHECKIN_HEADING_RE.test(lines[i])) { start = i; break; }
  }
  if (start < 0) return { content: dailyMd, flipped: false };
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s/.test(line)) break; // 下一个标题 = 小节结束
    const m = line.match(/^(\s*[-*]\s+\[)([ xX])(\]\s*.*)$/);
    if (!m) continue;
    if (displayOf(m[3].slice(1)) !== text) continue;
    const nowChecked = m[2].toLowerCase() === 'x';
    if (nowChecked === checked) return { content: dailyMd, flipped: false };
    lines[i] = `${m[1]}${checked ? 'x' : ' '}${m[3]}`;
    return { content: lines.join(eol), flipped: true };
  }
  return { content: dailyMd, flipped: false };
}

/** 勾/总数（home 计划卡口径，ADR-0132 原语义：复选框行计数，下一标题截断） */
export function parsePlanCheckins(dailyMd: string): { done: number; total: number } {
  const rows = parsePlanCheckinLines(dailyMd);
  return { done: rows.filter((r) => r.checked).length, total: rows.length };
}

// ===== 年度计划 goals（父/子判定用） =====

/** 量化目标定义（年度计划.md frontmatter `plans.<计划>.goals[]` 的窄抽取） */
export interface PlanGoalSpec {
  /** 所属计划名（= 打卡行的 `#计划/<家族>` 标签字面，如「笔记复习」「运动」） */
  plan: string;
  /** 目标名（如「拉升」「文献复习」） */
  name: string;
  /** 每日下限（floor；缺失/非正 = 0，不产生模式行判定配额） */
  floor: number;
  /** 计量单位（如「次」「篇」「组」；可空） */
  unit: string;
  /** 目标模式（reading/review/diary/exercise/writing/chore/…；缺省空串） */
  mode: string;
  /** 搁置标记（planflow goals[].shelved，2026-12-18）：被搁置的章节型目标整本退出今日——未勾任务池叶不进代办事项（与 planflow 今日打卡同口径）；缺省未搁置 */
  shelved?: boolean;
}

/**
 * 窄解析年度计划 frontmatter（node 可测）：只抽 `plans:` 下各计划的 goals 条目
 * `name`/`floor`/`unit`/`mode` 与 `shelved`（搁置标记，2026-12-18）键。不引 YAML 库——年度计划里有 readerAnchors 这类超长行，
 * 逐行状态机最稳：frontmatter 边界（首两个 `---`）→ `plans:` 顶层键 → 两空格 `名:`
 * 为计划名 → 该计划 `goals:` 列表下的 `- name:` 开新 goal（缩进按实际层级宽收，
 * 真实文件为 6 空格；floor/unit 归当前 goal，真实文件为 8 空格）。
 * 解析不出（无 frontmatter / 无 plans）返回空数组 → 调用方退化为平铺。
 */
export function parsePlanGoalSpecs(annualMd: string): PlanGoalSpec[] {
  const lines = (annualMd || '').replace(/\r\n?/g, '\n').split('\n');
  // frontmatter 边界：首行 `---` 到下一个 `---`；没有就整个不认
  if ((lines[0] ?? '').trim() !== '---') return [];
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break; }
  }
  if (end === -1) return [];

  const goals: PlanGoalSpec[] = [];
  let inPlans = false;
  let curPlan = '';
  let inGoals = false;
  let cur: PlanGoalSpec | null = null;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      // 顶层键：进/出 plans 块
      inPlans = /^plans\s*:\s*$/.test(line.trim());
      inGoals = false;
      curPlan = '';
      cur = null;
      continue;
    }
    if (!inPlans) continue;
    if (/^ {2}\S/.test(line)) {
      // 两空格键 = 计划名（新计划开始，上一个计划的 goals 列表结束）
      const nameM = line.match(/^ {2}([^:\s]+)\s*:\s*$/);
      curPlan = nameM ? nameM[1] : '';
      inGoals = false;
      cur = null;
      continue;
    }
    if (/^ {4}\S/.test(line)) {
      // 四空格键 = 计划属性（label/daily/action…）；`goals:` 开启目标列表，其余属性关闭它
      inGoals = /^ {4}goals\s*:\s*$/.test(line);
      cur = null;
      continue;
    }
    if (!inGoals || !curPlan) continue;
    const nameM = line.match(/^\s+-\s+name\s*:\s*(.+)$/);
    if (nameM) {
      cur = { plan: curPlan, name: stripQuotes(nameM[1]), floor: 0, unit: '', mode: '' };
      goals.push(cur);
      continue;
    }
    if (!cur) continue;
    const floorM = line.match(/^\s+floor\s*:\s*(.+)$/);
    if (floorM) {
      const n = parseFloat(stripQuotes(floorM[1]));
      if (Number.isFinite(n) && n > 0) cur.floor = n;
      continue;
    }
    const unitM = line.match(/^\s+unit\s*:\s*(.+)$/);
    if (unitM && !/^\s+-\s/.test(line)) cur.unit = stripQuotes(unitM[1]);
    const modeM = line.match(/^\s+mode\s*:\s*(.+)$/);
    if (modeM && !/^\s+-\s/.test(line)) cur.mode = stripQuotes(modeM[1]);
    const shelvedM = line.match(/^\s+shelved\s*:\s*(.+)$/);
    if (shelvedM && !/^\s+-\s/.test(line) && stripQuotes(shelvedM[1]) === 'true') cur.shelved = true;
  }
  return goals.filter((g) => g.name);
}

/** 去引号 + 收尾空白（YAML 标量常见形态） */
function stripQuotes(v: string): string {
  const t = v.trim();
  const m = t.match(/^"(.*)"$/);
  return (m ? m[1] : t).trim();
}

// ===== 大项 / 叶子判定（日记三节投影，ADR-0301） =====

/** 模式行匹配（planflow matchesModeLine 同款）：去前导 emoji 后，floor>0 时须含配额字样，否则须全等目标名 */
export function matchesModeLine(text: string, goal: PlanGoalSpec): boolean {
  const stripped = text.trim().replace(/^[^\w\u4e00-\u9fff]+/, '').trim();
  if (goal.floor > 0) {
    return stripped.startsWith(goal.name) && stripped.includes(`${goal.floor}${goal.unit || ''}`);
  }
  return stripped === goal.name;
}

/** goals 按所属计划名分桶（= 打卡行的 `#计划/<家族>` 标签字面） */
function goalsByPlan(goals: PlanGoalSpec[]): Map<string, PlanGoalSpec[]> {
  const out = new Map<string, PlanGoalSpec[]>();
  for (const g of goals) {
    const arr = out.get(g.plan);
    if (arr) arr.push(g);
    else out.set(g.plan, [g]);
  }
  return out;
}

/** 镜像行（大项或叶子）：text 展示文本；checked 勾选态；plan 所属家族 */
export interface PlanMirrorRow {
  text: string;
  checked: boolean;
  plan: string | null;
}

/** 三节投影模型：大项（第一层计划行）+ 最末可勾叶 + 计划顺序 + 复习计划名 */
export interface PlanMirrorModel {
  parents: PlanMirrorRow[];
  leaves: PlanMirrorRow[];
  /** 计划家族在每日笔记里的首次出现顺序 */
  planOrder: string[];
  /** 带 review 模式目标的计划名（复习文档行的落位家族） */
  reviewPlans: string[];
  /** 各计划被搁置的目标名（planflow goals[].shelved，2026-12-18）：未勾任务池叶不进代办事项；无搁置不挂键 */
  shelvedByPlan?: Map<string, Set<string>>;
}

/** 去前导 emoji/装饰符（父行判定用；与 matchesModeLine 剥法同款） */
function stripLeadingSymbols(text: string): string {
  return text.trim().replace(/^[^\w\u4e00-\u9fff]+/, '').trim();
}

/**
 * 父行判定：计划名本身，或「计划名 + 空白 + 动作/时长」（buildCheckLine 的 duration/action）。
 * 模式行（floor>0 目标）先一步认领，故同名目标行不会被误判成父行。
 */
function isParentRowText(text: string, plan: string): boolean {
  const s = stripLeadingSymbols(text);
  return s === plan || s.startsWith(plan + ' ');
}

/**
 * 三节模型（纯函数，node 可测，ADR-0301）：
 *
 *  - **大项（parents）**= 每个计划家族里第一条「计划名行」（不带量的父行）——阅读 / 运动 /
 *    笔记复习 / 日记 / 日常生活 / 复盘；没有父行的家族（父行被删）不产大项。
 *  - **叶子（leaves）**= 除大项外、**没有缩进子行**的最末可勾行：
 *      有次行（分次勾选）取次行；否则取量化子项行；生活事项 / 章节任务取自身。
 *    大项下面的聚合子项（拉伸 2次、文献复习 5篇（实 N篇））有次行时被次行替代，无次行时
 *    它就是叶子。
 *  - 无 `#计划/` 标签的临时任务不属于任何家族，整行忽略。
 *  - 年度计划缺失 → 无模式判定，父行判定仍按「计划名行」工作（退化不炸）。
 */
export function buildPlanMirrorModel(dailyMd: string, annualMd: string = ''): PlanMirrorModel {
  const rows = parsePlanCheckinLines(dailyMd);
  const goalMap = goalsByPlan(parsePlanGoalSpecs(annualMd));
  // 搁置目标按计划分桶（buildLeafRows 收任务池叶时未勾叶整本剔除，与 planflow 今日打卡同口径）
  const shelvedByPlan = new Map<string, Set<string>>();
  for (const specs of goalMap.values()) {
    for (const g of specs) {
      if (!g.shelved) continue;
      let set = shelvedByPlan.get(g.plan);
      if (!set) shelvedByPlan.set(g.plan, (set = new Set()));
      set.add(g.name);
    }
  }

  // 家族顺序 = 文件首次出现顺序
  const planOrder: string[] = [];
  const byPlan = new Map<string, number[]>();
  rows.forEach((row, i) => {
    if (!row.plan) return;
    const arr = byPlan.get(row.plan);
    if (arr) arr.push(i);
    else {
      byPlan.set(row.plan, [i]);
      planOrder.push(row.plan);
    }
  });

  const parents: PlanMirrorRow[] = [];
  const leaves: PlanMirrorRow[] = [];
  const reviewPlans: string[] = [];

  for (const plan of planOrder) {
    const specs = goalMap.get(plan) ?? [];
    if (specs.some((g) => g.mode === 'review')) reviewPlans.push(plan);
    const idxs = byPlan.get(plan)!;
    const isMode = (i: number): boolean =>
      specs.some((g) => g.floor > 0 && matchesModeLine(rows[i].text, g));
    // review 模式的量化行是「N 篇」聚合，真正的叶子是逐篇文档（plan-mirror 按当天复习事实补行）
    const isReviewAggregate = (i: number): boolean =>
      specs.some((g) => g.mode === 'review' && g.floor > 0 && matchesModeLine(rows[i].text, g));

    // 缩进父子：indent 大于栈顶的行 = 栈顶的子行（ADR-0017 次行）；同/更浅缩进先出栈。
    const parentOf = new Map<number, number>();
    const stack: number[] = [];
    for (const i of idxs) {
      while (stack.length > 0 && rows[stack[stack.length - 1]].indent >= rows[i].indent) stack.pop();
      if (stack.length > 0) parentOf.set(i, stack[stack.length - 1]);
      stack.push(i);
    }
    const hasChild = new Set<number>(parentOf.values());

    // 父行 = 家族里第一条「顶层、非模式行、计划名行」
    let parentIdx = -1;
    for (const i of idxs) {
      if (parentOf.has(i) || isMode(i)) continue;
      if (isParentRowText(rows[i].text, plan)) {
        parentIdx = i;
        break;
      }
    }

    if (parentIdx >= 0) {
      const r = rows[parentIdx];
      parents.push({ text: r.text, checked: r.checked, plan });
    }
    for (const i of idxs) {
      if (i === parentIdx) continue;
      if (hasChild.has(i)) continue; // 聚合行：叶子在下一层
      if (isReviewAggregate(i)) continue; // 复习聚合行：叶子 = 当天复习过的文档
      const r = rows[i];
      leaves.push({ text: r.text, checked: r.checked, plan });
    }
  }

  return {
    parents,
    leaves,
    planOrder,
    reviewPlans,
    // 无搁置不挂键：既有的整对象断言/解构零扰动
    ...(shelvedByPlan.size > 0 ? { shelvedByPlan } : {}),
  };
}
