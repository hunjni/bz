/**
 * 日常时间记录（自 bz fork v2.0.0 的 daily.ts 移植，2026-11-04；落盘引擎见 ./section-write）：
 * 1. runTaskCheck —— 当天任务完成情况：7 项每日任务经流程框依次打勾，
 *    状态沿用 CONFIG/SCRIPTS/每日任务状态.json（格式不变，bz 时期旧数据直接续用）；
 * 2. REVIEW_TAG / REVIEW_TEMPLATE —— 每日触动点记录的预选标签与内层模板
 *    （命令入口在 ./index：写作内页 preset，落 `# 当日触动点` 小节）；
 * 3. openPlanPicker —— 日程规划：先选「当日 / 明日」，再按日记模板
 *    （CONFIG/TEMPLATE/模板-日记.md，唯一真源）为该日期建文件 / 补规划段；
 * 4. openTodayDiary —— 打开今日日记文件：存在原样打开，缺失按模板建档再打开
 *    （含编辑器右键入口 ensureDiaryEditorMenu）。
 * 标题层级兼容：读侧（判重 / 补写 / 插行）一律按标题文字匹配、层级无关——旧文件不动。
 */
import { moment } from 'obsidian';
import { notice } from '../core/notice';
import { openFlowDialog } from '../core/flow-dialog';
import { enqueueFileTask, jsonFileStore, updateFileSections } from '../core/storage';
import { getApp } from '../core/app';
import { DIARY_DIRECTORY } from './config';
import { ensureDiaryFolder, PLAN_TRACK_HEADING, REVIEW_HEADING } from './section-write';
import { syncPlanMirror } from './plan-mirror';

// ===== 当天任务完成情况 =====

/** 任务状态存储路径（沿用 bz/QuickAdd 的文件与格式，旧数据直接可读） */
export const TASK_STATUS_PATH = 'CONFIG/SCRIPTS/每日任务状态.json';

export interface DailyTaskDef {
  id: string;
  label: string;
  /** 可选项（顺序即弹出顺序） */
  options: string[];
  /** 视为「已完成」的选项 */
  completedOptions: string[];
}

/** 7 项每日任务（顺序即弹出顺序，与原脚本一致） */
export const DAILY_TASKS: DailyTaskDef[] = [
  { id: 'accounting', label: '今天记账了没？', options: ['不需要记', '待记', '已记'], completedOptions: ['不需要记', '已记'] },
  { id: 'review', label: '今天复习了没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
  { id: 'diary', label: '今天写日记了没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
  { id: 'reading', label: '今天阅读了没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
  { id: 'work_summary', label: '今天梳理全部工作内容没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
  { id: 'review_words', label: '今天复习单词没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
  { id: 'review_index', label: '今天复习索引没？', options: ['尚未', '已进行'], completedOptions: ['已进行'] },
];

/** 各任务最早可打勾的小时数（24 小时制；不在表内 = 全天可问，与原脚本一致） */
export const TASK_TIME_RESTRICTIONS: Record<string, number> = {
  accounting: 12,
  diary: 16,
  work_summary: 16,
  review_words: 16,
  review_index: 16,
};

export type TaskStatusData = Record<string, Record<string, boolean>>;

/**
 * 纯函数（node 可测）：从状态库筛出本次要问的任务——
 * 今天已记录（true/false 均算已问过）的跳过；未到时间限制的跳过。
 */
export function selectDueTasks(
  status: TaskStatusData,
  today: string,
  hour: number
): DailyTaskDef[] {
  const todayStatus = status[today] || {};
  return DAILY_TASKS.filter((task) => {
    if (todayStatus[task.id] !== undefined) return false;
    const limitHour = TASK_TIME_RESTRICTIONS[task.id];
    if (limitHour !== undefined && hour < limitHour) return false;
    return true;
  });
}

/** 逐项弹流程框收集回答；取消（ESC/遮罩）视为跳过该项不计入 */
async function collectAnswers(
  tasks: DailyTaskDef[]
): Promise<Record<string, boolean>> {
  const answers: Record<string, boolean> = {};
  for (const task of tasks) {
    const chosen = await openFlowDialog({
      title: '当天任务完成情况',
      message: task.label,
      actions: task.options.map((opt, i) => ({
        label: opt,
        value: opt,
        cta: i === task.options.length - 1,
      })),
    });
    if (chosen === undefined) continue;
    answers[task.id] = task.completedOptions.includes(chosen);
  }
  return answers;
}

/**
 * 当天任务完成情况主流程：筛出待问任务 → 逐项打勾 → 段级合并写回状态文件
 * （updateFileSections：只写今天一段，其他日期/其他写方段落不动）。
 */
export async function runTaskCheck(): Promise<void> {
  const today = moment().format('YYYY-MM-DD');
  const hour = moment().hour();
  let due: DailyTaskDef[];
  try {
    const status = await jsonFileStore<TaskStatusData>(TASK_STATUS_PATH, { defaultValue: {} }).read();
    due = selectDueTasks(status, today, hour);
  } catch (e) {
    console.error('读取每日任务状态失败', e);
    notice('读取任务状态失败，请检查权限', 'error');
    return;
  }

  if (due.length === 0) {
    notice('今天没有待确认的任务');
    return;
  }

  const answers = await collectAnswers(due);
  if (Object.keys(answers).length === 0) return;

  try {
    await updateFileSections<TaskStatusData>(
      TASK_STATUS_PATH,
      (current) => {
        const todayStatus = { ...(current[today] || {}) };
        for (const [id, done] of Object.entries(answers)) {
          todayStatus[id] = done;
        }
        return { [today]: todayStatus };
      },
      { defaultValue: {} }
    );
    const doneCount = Object.values(answers).filter(Boolean).length;
    notice(`已记录 ${Object.keys(answers).length} 项任务（完成 ${doneCount} 项）`, 'success');
  } catch (e) {
    console.error('保存每日任务状态失败', e);
    notice('保存任务状态失败，请检查权限', 'error');
  }
}

/**
 * 记账自动打卡（ADR-0292）：今天记账总账已有记录时，由首页刷新（home/ui 采集落位后）
 * 顺带调用——把「今天记账了没？」写成已答（true），当天任务弹问（runTaskCheck）跳过它。
 * **只在今天尚无值或值为 false（答过「待记」）时写**；已答完成类选项（true，含
 * 「不需要记」）是明确意志，不覆盖。段级合并写回（updateFileSections），其他任务/其他
 * 日期段落不动；失败静默（弹问路径仍在，自动打卡只是「记了就别再问」）。
 */
export async function autoCheckAccountingTask(): Promise<boolean> {
  const today = moment().format('YYYY-MM-DD');
  try {
    const status = await jsonFileStore<TaskStatusData>(TASK_STATUS_PATH, { defaultValue: {} }).read();
    if (status[today]?.accounting === true) return false;
    await updateFileSections<TaskStatusData>(
      TASK_STATUS_PATH,
      (current) => ({ [today]: { ...(current[today] || {}), accounting: true } }),
      { defaultValue: {} }
    );
    return true;
  } catch (e) {
    console.error('记账自动打卡失败', e);
    return false;
  }
}

// ===== 每日触动点记录（preset 常量；命令入口在 ./index，落点路由到 REVIEW_HEADING） =====

/** 触动点记录条目标签（标签表内置同名标签，emoji 🪞） */
export const REVIEW_TAG = '触动点';

/**
 * 触动点记录模板正文。不含首行小节名：块落在 `# 当日触动点` 小节内，小节名由落点提供
 * （写时缺失才建），模板再带一行就会出现两个同文字标题。块首行时间分隔标题由
 * section-write 的 buildEntryTitle 生成（`## 🪞 HH:mm`）。
 */
export const REVIEW_TEMPLATE = [
  '### 触动点',
  '#### 描述经过（具体场景）',
  '- ',
  '#### 分析原因（why→启发）',
  '- ',
  '#### 改进措施（提炼认知点或行动点）',
  '- ',
].join('\n');

// ===== 日程规划（当日 / 明日） =====

/** 日程规划正文标记（重复创建检测用之一；判重不看层级） */
export const PLAN_MARKER = '## 代办事项';

/**
 * 重复检测第二个标记：须与 PLAN_MARKER 同时命中才算「已有日程规划」——
 * 单看 PLAN_MARKER 会被「当日待办」小节误伤（同标题，ADR-0111）。
 * 字面单点在 section-write 的 PLAN_TRACK_HEADING（PlanFlow 打卡镜像同用此小节，ADR-0296）。
 */
export const PLAN_TRACK_MARKER = PLAN_TRACK_HEADING;

/** 日程规划目标：当日 = 今天，明日 = 明天 */
export type PlanTarget = 'today' | 'tomorrow';

/** 日程规划小节标题（模板形态文件由模板提供；追加补写时缺失才补） */
export const PLAN_HEADING = '# 日程规划';

/**
 * 日程三段兜底块（不含 `- [ ]` 空占位——待办行写在 `## 代办事项` 下即可）。
 * 正常路径三段由模板文件自带（extractPlanBlock），本函数只在「模板没有 `# 日程规划`
 * 标题」或「存量旧文件有标题但内容空」时兜底。
 * 完成情况跟踪小节只给标题不带内容：该节 = PlanFlow 今日打卡的只读投影（ADR-0296），
 * 打开日记时镜像自动填；旧「计划完成|实际完成」空表随镜像接管退役（2026-11-11 用户拍板）。
 */
export function buildPlanContent(): string {
  return [
    '## 代办事项',
    '',
    PLAN_TRACK_HEADING,
    '',
    '## 备注',
    '1. ',
    '2. ',
    '3. ',
  ].join('\n');
}

/**
 * 纯函数（node 可测）：从模板原文截取「日程三段」块 = `# 日程规划` 标题之后的全部内容
 * （去首尾空行）。**模板是唯一真源**：用户在模板里改三段，补写跟随，代码里不留第二份
 * 字面量。模板缺标题、或其下为空 → 退回 buildPlanContent() 兜底。
 */
export function extractPlanBlock(template: string): string {
  const lines = template.replace(/\r\n?/g, '\n').split('\n');
  const idx = lines.findIndex((l) => headingLineRe('日程规划').test(l));
  if (idx === -1) return buildPlanContent();
  // 只收首尾空行，行内内容（含 `1. ` 这类行尾空格）与模板逐字一致
  const block = lines.slice(idx + 1).join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return block.trim() ? block : buildPlanContent();
}

/** 纯函数（node 可测）：目标 → 日记日期 YYYY-MM-DD */
export function planDate(
  target: PlanTarget,
  now: ReturnType<typeof moment> = moment()
): string {
  return (target === 'tomorrow' ? now.clone().add(1, 'day') : now.clone()).format('YYYY-MM-DD');
}

/** 纯函数：目标 → 通知文案里的日期称谓 */
export function planDateLabel(target: PlanTarget): string {
  return target === 'tomorrow' ? '明天' : '当天';
}

/**
 * 标题行匹配（整行、任意层级）：hasPlan / 补写判定的统一口径。
 * 层级通配 = 兼容承诺：旧日记里的 `### 代办事项` / `## 日程规划` 与新层级产物一样被认出。
 */
function headingLineRe(text: string): RegExp {
  return new RegExp(`^#{1,6}[ \\t]+${text}[ \\t]*$`, 'm');
}

/** 日记模板真源路径（bz 时期库内已有该文件，自定义骨架直接生效） */
export const DIARY_TEMPLATE_PATH = 'CONFIG/TEMPLATE/模板-日记.md';

/** 模板文件缺失时的内置兜底骨架（正文与模板文件同构，含三段） */
export const FALLBACK_DIARY_TEMPLATE = [
  '---',
  'card_type: 日记',
  '---',
  '',
  '# 睡眠相关',
  '- 起床时间：',
  '- 睡觉时间：',
  '- 睡眠情况：',
  '- 做梦情况：',
  '# 随笔',
  '',
  '# 新闻联播内容记录',
  '',
  '# 日常行为记录',
  '',
  '# 日程规划',
  '',
  buildPlanContent(),
].join('\n');

/** frontmatter 块匹配（首行 `---` 到下一个 `---`） */
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---/;

/**
 * 纯函数（node 可测）：模板原文 + 目标日期 → 待落盘的新日记全文。
 * 产物 = 模板原文（frontmatter 规整后）：删 `title`（模板占位残留）、`date_creation`
 * 改写为 `{目标日期} 00:00:00`（缺失则补）。模板里找不到 `# 日程规划` 标题（用户误删）
 * 时才用 buildPlanContent() 兜底补一段，不阻断创建。
 */
export function buildDiaryFileContent(template: string, date: string): string {
  const src = template.replace(/\r\n?/g, '\n');
  const m = src.match(FRONTMATTER_RE);
  let body = src;
  if (m) {
    const fmLines = m[1].split('\n').filter((l) => !/^\s*title\s*:/.test(l));
    let filled = false;
    const normalized = fmLines.map((l) => {
      if (!/^\s*date_creation\s*:/.test(l)) return l;
      filled = true;
      return `date_creation: ${date} 00:00:00`;
    });
    if (!filled) normalized.push(`date_creation: ${date} 00:00:00`);
    // 正文接缝收敛为恰一个空行，避免多出空行
    const rest = src.slice(m[0].length).replace(/^\n+/, '\n');
    body = ['---', ...normalized, '---', rest].join('\n');
  }
  const normalizedBody = body.replace(/\n+$/, '');
  const withPlan = headingLineRe('日程规划').test(normalizedBody)
    ? normalizedBody
    : normalizedBody + '\n\n' + PLAN_HEADING + '\n\n' + buildPlanContent();
  return withPlan.replace(/\n+$/, '') + '\n\n';
}

/**
 * 纯函数（node 可测）：把日程规划补进**已存在**的日记原文（不新建文件，其余内容一字不动）。
 * 三段块取自 extractPlanBlock(template)；已有「日程规划」标题（任意层级）→ 只补块；
 * 没有 → 先补标题再补块。
 */
export function appendPlanToDiary(content: string, template: string): string {
  const src = content.replace(/\r\n?/g, '\n');
  const hasHeading = headingLineRe('日程规划').test(src);
  return (
    src.replace(/\s+$/, '') +
    '\n\n' +
    (hasHeading ? '' : PLAN_HEADING + '\n\n') +
    extractPlanBlock(template) +
    '\n\n'
  );
}

/** 纯函数（node 可测）：日记原文里是否已有日程规划（双标记同时命中；层级无关） */
export function hasPlan(text: string): boolean {
  const src = text.replace(/\r\n?/g, '\n');
  return headingLineRe('代办事项').test(src) && headingLineRe('完成情况跟踪').test(src);
}

/**
 * 读模板文件原文；读不到（缺失/不可读）→ 内置兜底骨架（不阻断创建）。
 */
export async function readDiaryTemplate(app: any): Promise<string> {
  const f: any = app?.vault?.getAbstractFileByPath?.(DIARY_TEMPLATE_PATH) ?? null;
  if (f) {
    try {
      const text = await app.vault.read(f);
      if (typeof text === 'string' && text.trim()) return text;
    } catch {
      /* 落到内置兜底 */
    }
  }
  console.warn(`日记模板 ${DIARY_TEMPLATE_PATH} 不可读，改用内置骨架`);
  return FALLBACK_DIARY_TEMPLATE;
}

/**
 * 日文件缺失时的建档种子（写日记 / 触动点 / 行为记录共用，section-write 的
 * seedWhenMissing 供给器）：读模板 → frontmatter 规整后的整日骨架。
 * 2026-11-05 修订（用户实测反馈「模板丢了」）：bz 原版缺文件时裸建（标记+块起头），
 * 与用户「日文件带模板骨架」的工作流不符——统一改为按模板建档再插块。
 */
export function diaryTemplateSeed(dateStr: string): () => Promise<string> {
  return async () => buildDiaryFileContent(await readDiaryTemplate(getApp()), dateStr);
}

/**
 * 日程规划落盘：**按日记模板建文件**。
 * - 目标日期文件不存在 → 读模板（缺失用内置兜底）原样落盘（frontmatter 规整）→ 新建；
 * - 文件已存在且已有日程规划（双标记）→ 提示不重复创建，一个字节不写；
 * - 文件已存在但没有 → 只补 `# 日程规划` + 模板三段块，其余一字不动。
 * 写盘走 core/storage 同路径串行队列（键 = 日文件路径），与小节落盘互斥。
 */
export async function planDiary(target: PlanTarget): Promise<void> {
  const date = planDate(target);
  const label = planDateLabel(target);
  const app = getApp();
  const path = `${DIARY_DIRECTORY}/${date}.md`;

  try {
    await ensureDiaryFolder(app);
    const outcome = await enqueueFileTask(path, async () => {
      const f: any = app.vault.getAbstractFileByPath(path) ?? null;
      let existing: string | null = null;
      if (f) {
        try {
          existing = await app.vault.read(f);
        } catch {
          existing = null;
        }
      }

      if (existing !== null && hasPlan(existing)) return 'exists' as const;

      const template = await readDiaryTemplate(app);
      const next =
        existing === null
          ? buildDiaryFileContent(template, date)
          : appendPlanToDiary(existing, template);
      if (f) await app.vault.modify(f, next);
      else await app.vault.create(path, next);
      return existing === null ? ('created' as const) : ('appended' as const);
    });

    if (outcome === 'exists') {
      notice(`${label}（${date}）已有日程规划，不再重复创建`);
    } else if (outcome === 'appended') {
      notice(`已在 ${date} 日记中补充日程规划`, 'success');
    } else {
      notice(`已在 ${date} 日记中创建日程规划`, 'success');
    }
    // 建档/补写后顺带对账完成情况跟踪（ADR-0296 时机 1）；计划笔记缺失时镜像自然跳过
    void syncPlanMirror(date).catch((e) => console.error('[diary-plan-mirror] 日程规划后同步失败', e));
  } catch (e: any) {
    console.error('创建日程规划失败', e);
    notice('创建日程规划失败：' + (e?.message || e), 'error');
  }
}

/**
 * 日程规划入口：先弹流程框选「当日 / 明日」，再为选中日期创建规划。
 * 默认聚焦最后一个动作（= 明日），回车即旧行为；遮罩 / ESC 取消不写。
 */
export async function openPlanPicker(): Promise<void> {
  const chosen = await openFlowDialog({
    title: '日程规划',
    message: '为哪一天的日记创建日程规划？',
    actions: [
      { label: '当日', value: 'today' },
      { label: '明日', value: 'tomorrow' },
    ],
  });
  if (chosen !== 'today' && chosen !== 'tomorrow') return;
  await planDiary(chosen);
}

// ===== 打开今日日记 =====

/** 纯函数（node 可测）：now → 今日日记文件路径（{日记目录}/{YYYY-MM-DD}.md） */
export function todayDiaryPath(now: ReturnType<typeof moment> = moment()): string {
  return `${DIARY_DIRECTORY}/${now.clone().format('YYYY-MM-DD')}.md`;
}

/**
 * 打开今日日记文件：文件已存在 → 原样打开，一个字节不写；
 * 不存在 → 读模板建档后打开（与 planDiary 同一条建档链路）。
 */
export async function openTodayDiary(): Promise<void> {
  const app = getApp();
  const now = moment();
  const path = todayDiaryPath(now);

  try {
    await ensureDiaryFolder(app);
    let created = false;
    await enqueueFileTask(path, async () => {
      if (app.vault.getAbstractFileByPath(path)) return;
      const template = await readDiaryTemplate(app);
      await app.vault.create(path, buildDiaryFileContent(template, now.format('YYYY-MM-DD')));
      created = true;
    });
    await (app.workspace as any).openLinkText?.(path, '', false, { active: true });
    if (created) notice(`已创建并打开今日日记（${path}）`, 'success');
    // 打开即对账（ADR-0296 时机 2 的确定性入口；active-leaf-change 监听覆盖其余打开路径）
    void syncPlanMirror(now.format('YYYY-MM-DD')).catch((e) =>
      console.error('[diary-plan-mirror] 打开今日日记后同步失败', e)
    );
  } catch (e: any) {
    console.error('打开今日日记失败', e);
    notice('打开今日日记失败：' + (e?.message || e), 'error');
  }
}

/**
 * 编辑器右键菜单入口（main.ts onload 调用，plugin.registerEvent 保证卸载自动清理）：
 * editor-menu 里挂「打开今日日记」，与命令 bz-diary-open-today 同一执行函数。
 */
export function ensureDiaryEditorMenu(plugin: any): void {
  try {
    plugin.registerEvent(
      (plugin.app as any).workspace.on('editor-menu', (menu: any) => {
        menu.addItem((item: any) => {
          item.setTitle('打开今日日记').setIcon('file-text').onClick(() => void openTodayDiary());
        });
      })
    );
  } catch (e) {
    /* 注册失败静默（不影响命令入口） */
  }
}

// 触点小节常量重导出（./index 的 preset 路由用；单一事实源在 ./section-write）
export { REVIEW_HEADING };
