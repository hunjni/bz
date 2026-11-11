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

/** 打卡行（元数据剥离后）：checked 勾选态；text 展示文本；plan 所属计划家族（无标签为 null） */
export interface PlanCheckRow {
  checked: boolean;
  text: string;
  plan: string | null;
}

/** 行尾元数据：`#标签`、`🛫/⏳/⛔/📅 日期`（Tasks 风格，PlanFlow 只写 🛫/📅；u 旗标让星平面 emoji 在字符类里整字匹配） */
const META_TAIL_RE = /(\s+#\S+|\s+[🛫⏳⛔📅]\s*\d{4}-\d{2}-\d{2})+$/u;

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
    const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s*(.*)$/);
    if (!m) continue;
    const planTag = m[2].match(/#计划\/([^\s#]+)/);
    rows.push({
      checked: m[1].toLowerCase() === 'x',
      text: displayOf(m[2]),
      plan: planTag ? planTag[1] : null,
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

/** 任务池行（今日到期）：text 展示文本（元数据剥离）；checked 勾选态 */
export interface PoolTaskRow {
  text: string;
  checked: boolean;
}

/**
 * 解析任务池（node 可测）：任务.md 逐行收**到期日 = date** 的任务（`📅 {date}` 元数据，
 * PlanFlow 按到期日派发今天要干的活）；展示文本剥 `#计划/x` 与 🛫/📅 元数据。
 * 任务池缺失/无今日任务返回空数组（调用方按无任务处理）。
 */
export function parsePoolTasks(tasksMd: string, date: string): PoolTaskRow[] {
  const dueRe = new RegExp(`(?:^|\\s)📅\\s*${date}(?:\\s|$)`);
  const out: PoolTaskRow[] = [];
  for (const line of (tasksMd || '').split(/\r?\n/)) {
    const cb = parseCheckboxLine(line);
    if (!cb) continue;
    if (!dueRe.test(cb.tail)) continue;
    out.push({ text: displayOf(cb.tail), checked: cb.checked });
  }
  return out;
}

/**
 * 任务池**全量**展示文本集（node 可测）：任意到期日的任务文本都在内。
 * 行为记录清重用——被 PlanFlow 顺延到别的日期的任务（原昨日投影还留在历史日记里），
 * 按「今日到期」筛不到、清不掉；按全量认领才能把「计划拆的活」从行为记录里根除
 * （显示仍按当日到期口径，全量只服务清重判定）。
 */
export function parsePoolTaskTexts(tasksMd: string): Set<string> {
  const out = new Set<string>();
  for (const line of (tasksMd || '').split(/\r?\n/)) {
    const cb = parseCheckboxLine(line);
    if (!cb) continue;
    const text = displayOf(cb.tail);
    if (text) out.add(text);
  }
  return out;
}

/**
 * 任务池定点回写（纯函数，node 可测）：把**今日到期**且展示文本等于 text 的行翻成 checked
 * ——只动勾选括号，其余字节不动；不增删行。语义与 setPlanCheckState 一致，只是范围过滤
 * 多一道「📅 {date} 到期」判定（任务.md 是全量任务池，只准碰今天的）。
 */
export function setPoolCheckState(
  tasksMd: string,
  date: string,
  text: string,
  checked: boolean
): { content: string; flipped: boolean } {
  const eol = /\r\n/.test(tasksMd) ? '\r\n' : '\n';
  const lines = (tasksMd || '').split(/\r?\n/);
  const dueRe = new RegExp(`(?:^|\\s)📅\\s*${date}(?:\\s|$)`);
  for (let i = 0; i < lines.length; i++) {
    const cb = parseCheckboxLine(lines[i]);
    if (!cb || !dueRe.test(cb.tail)) continue;
    if (displayOf(cb.tail) !== text) continue;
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
}

/**
 * 窄解析年度计划 frontmatter（node 可测）：只抽 `plans:` 下各计划的 goals 条目
 * `name`/`floor`/`unit` 三键。不引 YAML 库——年度计划里有 readerAnchors 这类超长行，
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
      cur = { plan: curPlan, name: stripQuotes(nameM[1]), floor: 0, unit: '' };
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
  }
  return goals.filter((g) => g.name);
}

/** 去引号 + 收尾空白（YAML 标量常见形态） */
function stripQuotes(v: string): string {
  const t = v.trim();
  const m = t.match(/^"(.*)"$/);
  return (m ? m[1] : t).trim();
}

// ===== 父/子判定与镜像块渲染（planflow ADR-0006 同构） =====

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

/** 镜像行（大项或子项）：text 展示文本；checked 勾选态；plan 所属家族 */
export interface PlanMirrorRow {
  text: string;
  checked: boolean;
  plan: string | null;
}

/**
 * 大项/子项拆分渲染（纯函数，node 可测，ADR-0297）：PlanFlow 每日笔记 + 年度计划
 * → 日记两节的正文行——**完成情况跟踪 = 大项，代办事项 = 子项**。
 *
 * 认定口径：
 *  - **子项** = 行匹配某条 `floor > 0` 的量化目标（「拉升 1次」「文献复习 5篇（实 7篇）」）；
 *  - **大项** = 同家族第一个非子项行（「运动」「笔记复习」「阅读」）；目标名与计划名同字面
 *    且无 floor 的单行（「日记」）不是子项，算大项；
 *  - 计划里没有的行两边都不造：家族只有子项行（父行被删）→ 只进代办事项，跟踪不显示；
 *  - 年度计划缺失/解析不出 → 无子项判定，全部算大项（退化不炸）。
 * 勾选态**原样**（ADR-0297 Q3=A 严格 1:1，父行不再合成「子全勾」——双向同步下合成态
 * 会造成「日记显示已勾、计划里未勾」的假象；PlanFlow 面板的完成观感它自己会算）。
 */
export function buildPlanMirrorSplit(
  dailyMd: string,
  annualMd: string = ''
): { parents: PlanMirrorRow[]; children: PlanMirrorRow[] } {
  const rows = parsePlanCheckinLines(dailyMd);
  const goalMap = goalsByPlan(parsePlanGoalSpecs(annualMd));

  const childOf = new Map<number, string>();
  const parentSeen = new Set<string>();
  rows.forEach((row, i) => {
    if (!row.plan) return;
    const specs = goalMap.get(row.plan) ?? [];
    const isChild = specs.some((g) => g.floor > 0 && matchesModeLine(row.text, g));
    if (isChild) {
      childOf.set(i, row.plan);
      return;
    }
    if (!parentSeen.has(row.plan)) parentSeen.add(row.plan);
  });

  const parents: PlanMirrorRow[] = [];
  const children: PlanMirrorRow[] = [];
  rows.forEach((row, i) => {
    const plan = childOf.get(i);
    if (plan !== undefined) {
      children.push({ text: row.text, checked: row.checked, plan });
      return;
    }
    parents.push({ text: row.text, checked: row.checked, plan: row.plan });
  });
  return { parents, children };
}
