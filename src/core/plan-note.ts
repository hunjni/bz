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
      text: m[2].replace(META_TAIL_RE, '').replace(/\s{2,}/g, ' ').trim(),
      plan: planTag ? planTag[1] : null,
    });
  }
  return rows;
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

/**
 * 镜像块渲染（纯函数，node 可测）：PlanFlow 每日笔记 + 年度计划 → 日记「完成情况跟踪」小节正文。
 *
 * 结构（ADR-0296 用户拍板「保真镜像」；归堆口径同 planflow 今日打卡区 ADR-0006）：
 *  - 每计划的**第一个非模式行 = 父行**，顶格；该计划的模式行 = 子行，缩进两格**随父行走**
 *    （文件里父行在前子行在后时按原位，子行散在别的家族行之间时归堆到父行下——
 *    PlanFlow 惰性补写的子行常落在文件尾部，按原序会视觉上挂错家族）；
 *  - 父行勾选态按 PlanFlow 语义合成：父行自己勾了 **或** 子行全勾（有子行时）；
 *  - 无 goals 定义（年度计划缺失/解析不出）→ 无模式行判定，全部顶格平铺（退化不炸）；
 *  - 无标签行 / 首行即模式行（父行缺失）→ 顶格（planflow 同款：模式行无父保持顶层）。
 * 展示文本已在 parsePlanCheckinLines 剥掉标签与日期元数据；emoji 与「（实 N篇）」保留。
 */
export function buildPlanMirrorBlock(
  dailyMd: string,
  annualMd: string = ''
): { lines: string[]; total: number; done: number } {
  const rows = parsePlanCheckinLines(dailyMd);
  const goalMap = goalsByPlan(parsePlanGoalSpecs(annualMd));

  // 逐行归类：modeOf = 该行被认作某计划的模式行；parentIdx = 同计划首个非模式行（父行）
  const modeOf = new Map<number, string>();
  const parentIdx = new Map<string, number>(); // 家族名 → 父行下标
  rows.forEach((row, i) => {
    if (!row.plan) return; // 无标签行：顶格，不参与父子
    const specs = goalMap.get(row.plan) ?? [];
    const isMode = specs.some((g) => matchesModeLine(row.text, g));
    if (isMode) {
      modeOf.set(i, row.plan);
      return;
    }
    if (!parentIdx.has(row.plan)) parentIdx.set(row.plan, i);
  });

  // 父行勾选态合成：父勾 或 子全勾
  const childAllChecked = new Map<number, boolean>(); // 父行下标 → 子行全勾
  rows.forEach((row, i) => {
    const plan = modeOf.get(i);
    if (plan === undefined) return;
    const p = parentIdx.get(plan);
    if (p === undefined) return; // 无父：模式行保持顶层，勾选态原样
    childAllChecked.set(p, (childAllChecked.get(p) ?? true) && row.checked);
  });

  const out: string[] = [];
  let total = 0;
  let done = 0;
  const emit = (row: PlanCheckRow, indent: boolean, checked: boolean): void => {
    out.push(`${indent ? '  ' : ''}- [${checked ? 'x' : ' '}] ${row.text}`);
    total++;
    if (checked) done++;
  };

  rows.forEach((row, i) => {
    const childPlan = modeOf.get(i);
    // 有父的子行：随父行走，主循环跳过（父行冲刷时输出）
    if (childPlan !== undefined && parentIdx.has(childPlan)) return;
    const plan = row.plan ?? '';
    const isParent = parentIdx.get(plan) === i;
    emit(row, false, isParent ? row.checked || (childAllChecked.get(i) ?? false) : row.checked);
    if (!isParent) return;
    // 冲刷该家族全部子行（按文件顺序；散在别处的也归位到父行下）
    rows.forEach((child, j) => {
      if (modeOf.get(j) === plan && parentIdx.get(plan) === i) {
        emit(child, true, child.checked);
      }
    });
  });
  return { lines: out, total, done };
}
