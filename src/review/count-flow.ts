/**
 * 复习（按数量）主流程（自 bz fork 移植 2026-11-05；BZG 皮 = core uiModal，做题引擎 =
 * quiz-core 会话契约——与做题练习面板同一套弹窗）。命令 bz-review-count「今日复习」。
 *
 * 流程（bz 行为逐环）：篇数弹窗（候选文件夹 + 可用篇数 + 上次输入记忆 + ⚙️ 设置深链）→
 * selectCountReview 选篇（待重做 FIFO→逾期→今天到期，剩余名额历史:新=70:30 阶段分桶轮转）→
 * 逐篇 regenerateQuestions 全新生成 → quiz-core 弹窗做题 → 正确率自动评级（≥90 简单 /
 * ≥70 一般 / ≥50 困难 / <50 忘了）→ applyCountScheduling 排期（ADR-0044：待重做通过只清
 * 标记不写排期；老条目 force 评级；新文件先加入再评）→ 单篇结果卡（查看原文档/下一篇/结束）→
 * 汇总页（总正确率 + 每篇行 + 重做本篇 + 结束这次复习）。
 */
import { type App, type TFile } from 'obsidian';
import { notice } from '../core/notice';
import { uiModal, uiInput, uiBtn, uiDialogActions } from '../core/ui';
import { getSettings, saveSettings } from '../core/settings-provider';
import type { ReviewDataManager } from './data';
import { collectFolderFiles, eligibleCount, selectCountReview, type CountPick } from './count';
import { showNotePreview } from './preview';
import type { Rating } from './fsrs';

/** 单篇会话结果（汇总页行数据） */
export interface CountSessionResult {
  filePath: string;
  name: string;
  kind: CountPick['kind'];
  bucket: string | null;
  correct: number;
  wrong: number;
  total: number;
  accuracy: number;
  rating: Rating;
  failed: boolean;
}

const RATING_NAMES: Record<string, string> = { again: '忘了', hard: '困难', good: '一般', easy: '简单' };
const RATING_COLORS: Record<string, string> = { again: '#ff4757', hard: '#ff9f43', good: '#52c41a', easy: '#7bed9f' };
const KIND_NAMES: Record<string, string> = { redo: '待重做', overdue: '逾期', 'due-today': '今天到期', new: '新文件', stage: '复习' };

/** 候选统计（篇数弹窗上限与空态） */
async function countStats(app: App, dm: ReviewDataManager): Promise<{ folder: string; files: string[]; available: number }> {
  const folder = ((getSettings() as any).reviewCountFolder || '卡片盒/笔记盒').trim();
  const files = collectFolderFiles(app, folder);
  const items = await dm.loadItems();
  return { folder, files, available: eligibleCount(files, items, new Date()) };
}

/** 篇数弹窗（命令唯一入口）：默认预填上次输入/设置默认、上限 = 可用候选、钳制；
 *  空候选时弹窗仍打开（空态文案 + ⚙️ 设置入口常驻可达——候选为空时设置不被锁死）。 */
export function openCountReviewModal(app: App, dm: ReviewDataManager): void {
  void (async () => {
    const stats = await countStats(app, dm);
    const s = getSettings() as any;
    const def = Math.max(1, Number(s.reviewCountDefault) || 5);
    const last = Math.max(0, Number(s.reviewCountLastInput) || 0);
    const initial = Math.max(1, Math.min(last || def, stats.available));
    const hasCandidates = stats.available > 0;

    const body = document.createElement('div');
    body.className = 'bz-review-count';

    const info = document.createElement('p');
    info.className = 'bz-review-count-info';
    info.textContent = `候选：${stats.folder}（可用 ${stats.available} 篇）`;
    body.appendChild(info);

    let input: HTMLInputElement | null = null;
    if (hasCandidates) {
      input = uiInput({ type: 'number', value: String(initial) });
      input.min = '1';
      input.max = String(stats.available);
      input.className = 'bz-review-count-input';
      body.appendChild(input);
    } else {
      const empty = document.createElement('p');
      empty.className = 'bz-review-count-empty';
      empty.textContent = '该文件夹下没有可复习的笔记，可在设置中调整候选文件夹';
      body.appendChild(empty);
    }

    const { close } = uiModal({
      content: body,
      maxWidth: 400,
      head: true,
      title: '今日复习（按数量）',
      className: 'bz-review-count-pop',
    });

    // ⚙️ 设置深链（常驻可达；空候选也能修正候选文件夹）
    const settingsBtn = uiBtn({ label: '设置', onClick: () => {
      close();
      void import('../settings-panel').then((m) => m.openSettingsPanel(app, 'review'));
    } });
    settingsBtn.classList.add('bz-review-count-settings');

    const actions = uiDialogActions({
      okText: hasCandidates ? '开始复习' : '关闭',
      okTone: 'primary',
      onOk: () => {
        close();
        if (!hasCandidates || !input) return;
        const raw = parseInt(input.value, 10);
        const n = Number.isFinite(raw) && raw > 0 ? raw : def;
        void startCountSession(app, dm, n);
      },
      onCancel: () => close(),
    });
    // 「设置」放动作行左侧（次要钮位）
    actions.row.insertBefore(settingsBtn, actions.cancelBtn);
    body.appendChild(actions.row);
    if (input) {
      setTimeout(() => {
        input!.focus();
        input!.select();
      }, 0);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          actions.okBtn.click();
        }
      });
    }
  })();
}

/** 开始一次按数量会话：钳制 → 选篇 → 记忆输入 → AI 就绪检查 → 逐篇循环 */
async function startCountSession(app: App, dm: ReviewDataManager, count: number): Promise<void> {
  const stats = await countStats(app, dm);
  if (!stats.available) {
    notice(`「${stats.folder}」下没有可复习的笔记`, 'warning');
    return;
  }
  const n = Math.min(Math.max(1, Math.floor(count) || 1), stats.available);
  if (n !== count) notice(`本次共 ${n} 篇（可用 ${stats.available} 篇）`, 'info');
  const picks = selectCountReview(
    stats.files,
    await dm.loadItems(),
    n,
    new Date(),
    Math.min(100, Math.max(0, Number((getSettings() as any).reviewCountHistoryRatio) || 70))
  );
  if (!picks.length) {
    notice('没有可复习的笔记', 'warning');
    return;
  }
  const s = getSettings() as any;
  if (s && s.reviewCountLastInput !== n) {
    s.reviewCountLastInput = n;
    await saveSettings();
  }
  // AI 就绪检查（bz 口径：未配置 → 明确中止，不静默降级）
  const { reviewApp } = await import('./app');
  const quiz = await reviewApp.quizWithAI();
  if (!quiz || !quiz.ai) {
    notice('AI 服务未配置，无法按数量复习', 'warning');
    return;
  }
  await countReviewLoop(app, dm, picks, 0, []);
}

/** 逐篇循环：进篇逐篇全新出题 → 单篇做题 → 收集结果 → 末篇/结束进汇总页 */
async function countReviewLoop(
  app: App,
  dm: ReviewDataManager,
  picks: CountPick[],
  index: number,
  results: CountSessionResult[]
): Promise<void> {
  if (index >= picks.length) {
    await showCountSummary(app, picks, results);
    return;
  }
  const pick = picks[index];
  const file = app.vault.getAbstractFileByPath(pick.filePath) as TFile | null;
  if (!file) {
    await countReviewLoop(app, dm, picks, index + 1, results);
    return;
  }
  // 逐篇出题：清旧题 → AI 全新生成（复用 reviewApp.regenerateQuestions）；失败/空题跳过该篇
  const { reviewApp } = await import('./app');
  const questions = await reviewApp.regenerateQuestions(pick.filePath);
  if (!questions.length) {
    // 区分原因：文档内容为空（无任何报错通知）→ 明确提示，避免误判为 AI 异常
    let contentEmpty = false;
    try {
      contentEmpty = !(await app.vault.read(file)).trim();
    } catch {
      contentEmpty = true;
    }
    notice(
      contentEmpty ? `「${file.basename}」内容为空，无法出题，已跳过` : `「${file.basename}」出题失败，已跳过`,
      'warning'
    );
    await countReviewLoop(app, dm, picks, index + 1, results);
    return;
  }
  const isLast = index >= picks.length - 1;
  const out = await runCountItem(app, dm, pick, file, questions, isLast ? '查看汇总' : '下一篇');
  if (out === null) {
    await showCountSummary(app, picks, results); // 用户提前结束：汇总已完成部分
    return;
  }
  results.push(out);
  await countReviewLoop(app, dm, picks, index + 1, results);
}

/** 单篇做题会话：quiz-core 弹窗做题 → 排期写入 → 结果卡（查看原文档/下一篇/结束）。
 *  返回该篇结果；「结束这次复习」返回 null（进汇总页）。redoSemantic=true 为汇总页「重做本篇」：
 *  通过（≥70%）仅清待重做标记不写排期（ADR-0044）。 */
async function runCountItem(
  app: App,
  dm: ReviewDataManager,
  pick: CountPick,
  file: TFile,
  questions: any[],
  nextLabel: string,
  redoSemantic: boolean = false
): Promise<CountSessionResult | null> {
  const { quizUI } = await import('./quiz-core');
  return new Promise((resolve) => {
    let settled = false;
    quizUI.startReviewSession({
      questions,
      onComplete: async (q: { correct: number; wrong: number; total: number; accuracy: number }) => {
        const { reviewApp } = await import('./app');
        const rating = reviewAppAccuracyToRating(q.accuracy);
        await applyCountScheduling(app, dm, pick, file.basename, rating, redoSemantic);
        const result: CountSessionResult = {
          filePath: pick.filePath,
          name: file.basename,
          kind: pick.kind,
          bucket: pick.bucket,
          correct: q.correct,
          wrong: q.wrong,
          total: q.total,
          accuracy: q.accuracy,
          rating,
          failed: rating === 'again' || rating === 'hard',
        };
        if (settled) return;
        settled = true;
        resolve(await showResultCard(app, result, nextLabel));
      },
    });
  });
}

/** 正确率 → 评级（bz/BZG 冲刺引擎同阈值） */
function reviewAppAccuracyToRating(accuracy: number): Rating {
  if (accuracy >= 90) return 'easy';
  if (accuracy >= 70) return 'good';
  if (accuracy >= 50) return 'hard';
  return 'again';
}

/** 排期写入（bz ADR-0044 语义）：普通篇（逾期/今天到期/新文件/阶段采样）评级即排期 +
 *  autoPending（<70% 置待重做，force 越时间门禁——会话会选到未来排期篇目）；新文件先加入
 *  再评；待重做/重做语义——≥70% 仅清标记不写排期，<70% 保持待重做。 */
async function applyCountScheduling(
  app: App,
  dm: ReviewDataManager,
  pick: CountPick,
  name: string,
  rating: Rating,
  redoSemantic: boolean
): Promise<void> {
  const { reviewApp } = await import('./app');
  const items = await dm.loadItems();
  const item = items.find((i) => i.filePath === pick.filePath);
  const failed = rating === 'again' || rating === 'hard';
  try {
    if (redoSemantic || pick.kind === 'redo') {
      if (item && !failed) {
        await dm.updateItem(pick.filePath, (it) => {
          it.pendingRedo = false;
        });
      }
    } else if (item) {
      await reviewApp.markReview(pick.filePath, rating, { autoPending: true, force: true });
    } else {
      // 新文件：先入计划（首次评级 = 唯一排期来源）
      try {
        await dm.addItem(pick.filePath, name);
      } catch {
        /* 并发已加入 → 忽略 */
      }
      await reviewApp.markReview(pick.filePath, rating, { autoPending: true, force: true });
    }
  } catch (e) {
    console.error('[review] 按数量排期写入异常', e);
  }
  await reviewApp.applyReviewStyles(app);
}

/** 单篇结果卡（BZG 皮，信息结构按 bz）：kind 标签 + 分桶 + 正确/总数 + 自动标记色条 +
 *  查看原文档（内嵌预览，不推进）/ 下一篇（末篇「查看汇总」）/ 结束这次复习。
 *  遮罩/ESC 关闭 = 结束这次复习（进汇总页，已答内容不丢）。 */
function showResultCard(
  app: App,
  result: CountSessionResult,
  nextLabel: string
): Promise<CountSessionResult | null> {
  return new Promise((resolve) => {
    const body = document.createElement('div');
    body.className = 'bz-review-count-card';

    const name = document.createElement('div');
    name.className = 'bz-review-count-card-name';
    name.textContent = result.name;
    body.appendChild(name);

    const tag = document.createElement('div');
    tag.className = 'bz-review-count-card-tag';
    tag.textContent = `${KIND_NAMES[result.kind] || ''}${result.bucket ? ` · ${result.bucket}` : ''}`;
    body.appendChild(tag);

    const score = document.createElement('div');
    score.className = 'bz-review-count-card-score';
    score.textContent = `${result.correct}/${result.total}`;
    body.appendChild(score);

    const detail = document.createElement('div');
    detail.className = 'bz-review-count-card-detail';
    detail.textContent = `答对 ${result.correct} 题 · 答错 ${result.wrong} 题`;
    body.appendChild(detail);

    const pill = document.createElement('div');
    pill.className = 'bz-review-count-card-pill';
    pill.style.color = RATING_COLORS[result.rating] || '';
    pill.textContent = `正确率 ${result.accuracy}% · 自动标记：${RATING_NAMES[result.rating]}`;
    body.appendChild(pill);

    const settle = (out: CountSessionResult | null): void => {
      close();
      resolve(out);
    };
    const viewBtn = uiBtn({ label: '查看原文档', onClick: () => void showNotePreview(app, result.filePath, result.name) });
    const nextBtn = uiBtn({ label: nextLabel || '下一篇', tone: 'primary', onClick: () => settle(result) });
    const endBtn = uiBtn({ label: '结束这次复习', onClick: () => settle(null) });
    const row = document.createElement('div');
    row.className = 'bz-review-count-card-actions';
    row.appendChild(viewBtn);
    row.appendChild(nextBtn);
    row.appendChild(endBtn);
    body.appendChild(row);

    const { close } = uiModal({
      content: body,
      maxWidth: 400,
      head: true,
      title: '本篇完成',
      className: 'bz-review-count-card-pop',
      requestClose: () => settle(null),
    });
  });
}

/** 汇总页（BZG 皮，信息结构按 bz）：总正确率大数字 + 每篇一行（正确率/通过绿/未通过红/
 *  查看原文档/重做本篇；未完成篇「已跳过」）+ 结束这次复习。 */
async function showCountSummary(app: App, picks: CountPick[], results: CountSessionResult[]): Promise<void> {
  const { uiManager } = await import('./index');
  await uiManager?.refreshPanel();
  const done = results.filter((r) => r.total > 0);
  const totalCorrect = done.reduce((s, r) => s + r.correct, 0);
  const totalQ = done.reduce((s, r) => s + r.total, 0);
  const acc = totalQ > 0 ? Math.round((totalCorrect / totalQ) * 100) : 0;

  const body = document.createElement('div');
  body.className = 'bz-review-count-summary';

  const head = document.createElement('div');
  head.className = 'bz-review-count-summary-head';
  const big = document.createElement('div');
  big.className = 'bz-review-count-summary-acc';
  big.textContent = `${acc}%`;
  const sub = document.createElement('div');
  sub.className = 'bz-review-count-summary-sub';
  sub.textContent = `总正确率（已完成 ${done.length}/${picks.length} 篇）`;
  head.appendChild(big);
  head.appendChild(sub);
  body.appendChild(head);

  const list = document.createElement('div');
  list.className = 'bz-review-count-summary-list';
  const byPath = new Map(results.map((r) => [r.filePath, r]));
  picks.forEach((p, idx) => {
    const r = byPath.get(p.filePath);
    const row = document.createElement('div');
    row.className = 'bz-review-count-summary-row';
    const name = document.createElement('span');
    name.className = 'bz-review-count-summary-name';
    name.textContent = r ? r.name : (p.filePath.split('/').pop() || '').replace(/\.md$/, '');
    name.title = p.filePath;
    row.appendChild(name);
    if (!r) {
      const skipped = document.createElement('span');
      skipped.className = 'bz-review-count-summary-skip';
      skipped.textContent = '已跳过';
      row.appendChild(skipped);
    } else {
      const st = document.createElement('span');
      st.className = 'bz-review-count-summary-stat';
      st.textContent = `${r.correct}/${r.total}（${r.accuracy}%）`;
      row.appendChild(st);
      const status = document.createElement('span');
      status.className = 'bz-review-count-summary-status' + (r.failed ? ' is-failed' : '');
      status.textContent = r.failed ? '未通过' : '通过';
      row.appendChild(status);
    }
    const viewBtn = uiBtn({
      label: '查看原文档',
      onClick: () => void showNotePreview(app, p.filePath, name.textContent || ''),
    });
    viewBtn.classList.add('bz-btn--sm');
    row.appendChild(viewBtn);
    if (r) {
      const redoBtn = uiBtn({
        label: '重做本篇',
        onClick: () => {
          void redoOne(app, p, idx, picks, results, () => {
            close();
          });
        },
      });
      redoBtn.classList.add('bz-btn--sm');
      row.appendChild(redoBtn);
    }
    list.appendChild(row);
  });
  body.appendChild(list);

  const { close } = uiModal({
    content: body,
    maxWidth: 560,
    head: true,
    title: '复习汇总',
    className: 'bz-review-count-summary-pop',
  });
  const endBtn = uiBtn({ label: '结束这次复习', tone: 'primary', onClick: () => close() });
  const row = document.createElement('div');
  row.className = 'bz-review-count-summary-actions';
  row.appendChild(endBtn);
  body.appendChild(row);
}

/** 重做本篇（bz 语义）：重新出题单篇重做（redoSemantic——通过只清标记不写排期、未通过保持
 *  待重做），完成后刷新汇总页。 */
async function redoOne(
  app: App,
  pick: CountPick,
  idx: number,
  picks: CountPick[],
  results: CountSessionResult[],
  onClosed: () => void
): Promise<void> {
  const file = app.vault.getAbstractFileByPath(pick.filePath) as TFile | null;
  if (!file) return;
  const { reviewApp } = await import('./app');
  const questions = await reviewApp.regenerateQuestions(pick.filePath);
  if (!questions.length) {
    notice('重做失败：无题目可用', 'warning');
    return;
  }
  onClosed(); // 关掉当前汇总页，重做完重新出
  const { dataManager } = await import('./index');
  const out = await runCountItem(app, dataManager!, pick, file, questions, '返回汇总', true);
  if (out === null) return; // 重做中点「结束这次复习」→ 会话结束（不回汇总）
  results[idx] = out;
  await showCountSummary(app, picks, results);
}
