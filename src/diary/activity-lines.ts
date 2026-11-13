/**
 * 「# 日常行为记录」小节行模型（ADR-0301，纯函数，node 可测，零 obsidian 依赖）。
 *
 * 该节只有两类合法内容，并且**共用同一个序号序列**：
 *  - 备忘录投影：`- [ ] 3. 标题-08:30`（复选框保留，勾选态与 memo.json 同步）
 *  - 活动快录：  `- 4. 手动添加了几个新文档的复习。-16:29`（无复选框——已做记录，不是待办）
 *
 * 序号规则：小节内单调递增，新行 = 当前最大号 + 1；删除留空号、不重排。
 * 唯一例外是一次性「整理某天三节」命令（renumberAll）：按文件顺序重排 1..N，
 * 把历史遗留的无号行、错号行一次校正（备忘录匹配键不含序号，重排不影响联动）。
 *
 * 其余复选框行（计划残留：聚合行 / 章节行 / 旧投影）：
 *  - 计划残留判定（保守）：文本归一后命中当日计划行 / 任务池任务文本 → 删；
 *  - 一次性整理（aggressive）：凡不是备忘录投影形态的复选框行一律视为脏数据删除。
 */

/** 序号形态：备忘录投影（带复选框）或已编号活动行（无复选框）；点号后空格可省（用户手打常见） */
const NUMBERED_RE = /^(?:- \[[ xX]\]|-)\s*(\d+)\.\s*/;

/** 备忘录投影：`- [ ] 3. 标题-08:30` */
export function isMemoProjectionLine(line: string): boolean {
  return /^- \[[ xX]\] \d+\.\s*.+-\d{2}:\d{2}$/.test(line);
}

/** 小节现有最大序号（备忘录与活动行共用一把尺） */
export function sectionMaxSeq(lines: string[]): number {
  let max = 0;
  for (const l of lines) {
    const m = l.match(NUMBERED_RE);
    if (!m) continue;
    const n = Number(m[1]);
    if (n > max) max = n;
  }
  return max;
}

/** 前导 emoji/装饰符剥离（与 plan-note 的父行/模式行判定同一口径） */
function stripLeadingSymbols(text: string): string {
  return text.trim().replace(/^[^\w\u4e00-\u9fff]+/, '').trim();
}

/**
 * 行文本归一（残留比对键）：剥复选框 → 剥 `N. ` → 剥 `-HH:mm` → 剥「（实 …）」→ 剥前导 emoji。
 * 例：`- [ ] 🗣️ 文献复习 5篇（实 5篇）` 与计划行 `🗣️ 文献复习 5篇（实 13篇）` 归一后都是
 * `文献复习 5篇`。
 */
export function normalizeBareText(text: string): string {
  let s = text.trim();
  s = s.replace(/^- \[[ xX]\]\s*/, '');
  s = s.replace(/^\d+\.\s*/, '');
  s = s.replace(/-\d{2}:\d{2}$/, '');
  s = s.replace(/（实[^）]*）/g, '');
  s = stripLeadingSymbols(s);
  return s.replace(/\s{2,}/g, ' ').trim();
}

export interface NormalizeActivityOptions {
  /** 一次性整理：非备忘录投影形态的复选框行一律删（按格式判归属） */
  aggressive?: boolean;
  /** 计划行 / 任务池任务展示文本（保守清理：只删命中这些文本的复选框行） */
  planTexts?: Set<string>;
  /** 一次性整理：按文件顺序重排 1..N（普通对账不传，保持「新行 max+1、不重排」） */
  renumberAll?: boolean;
}

/**
 * 规范化小节行（纯函数）：
 *  - 清理计划残留（见上）；
 *  - 活动行统一成 `- N. 正文-HH:mm`（历史 `- HH:mm-正文` 形态一并转换）；
 *  - 无号备忘录行补号；
 *  - 其余行（手写散文、空行、用户表格等）原样保留。
 * 返回 changed = 是否有字节变化（调用方据此决定是否写盘）。
 */
export function normalizeActivityLines(
  lines: string[],
  opts: NormalizeActivityOptions = {}
): { lines: string[]; changed: boolean } {
  const planBare = new Set<string>();
  for (const t of opts.planTexts ?? []) {
    const b = normalizeBareText(t);
    if (b) planBare.add(b);
  }

  const out: string[] = [];
  let changed = false;
  let seq = opts.renumberAll ? 0 : sectionMaxSeq(lines);

  for (const line of lines) {
    const memo = line.match(/^- \[([ xX])\] (.+)$/);
    if (memo) {
      const body = memo[2];
      // 备忘录投影（带号 + 时间）→ 保留；renumberAll 时改号
      const numbered = body.match(/^(\d+)\.\s*(.+)-(\d{2}:\d{2})$/);
      if (numbered) {
        if (opts.renumberAll) {
          const next = `- [${memo[1]}] ${++seq}. ${numbered[2]}-${numbered[3]}`;
          if (next !== line) changed = true;
          out.push(next);
        } else {
          out.push(line);
        }
        continue;
      }
      // 无号备忘录行（旧投影）：补号
      const plain = body.match(/^(.+)-(\d{2}:\d{2})$/);
      if (plain) {
        const next = `- [${memo[1]}] ${++seq}. ${plain[1]}-${plain[2]}`;
        out.push(next);
        changed = true;
        continue;
      }
      // 计划残留清理：一次性整理按格式判（非备忘录投影的复选框行一律删）；
      // 日常对账只删命中当日计划文本的行
      const bare = normalizeBareText(line);
      if (opts.aggressive || planBare.has(bare)) {
        changed = true;
        continue;
      }
      out.push(line);
      continue;
    }

    // 已编号活动行：`- 4. 正文-16:29`
    const actNumbered = line.match(/^- (\d+)\.\s*(.+)-(\d{2}:\d{2})$/);
    if (actNumbered) {
      if (opts.renumberAll) {
        const next = `- ${++seq}. ${actNumbered[2]}-${actNumbered[3]}`;
        if (next !== line) changed = true;
        out.push(next);
      } else {
        out.push(line);
      }
      continue;
    }

    // 无号活动行：`- 16:29-正文` → `- N. 正文-16:29`
    const act = line.match(/^- (\d{2}:\d{2})-(.+)$/);
    if (act) {
      out.push(`- ${++seq}. ${act[2]}-${act[1]}`);
      changed = true;
      continue;
    }

    out.push(line);
  }

  return { lines: out, changed };
}
