// @vitest-environment jsdom
/**
 * 冲刺会话「题面盲跑」修复回归（2026-11-06 报告：通知「去复习」只弹「已生成题目」不出题面）：
 *  - 根因：面板壳常驻 DOM（entriesContainer 恒非空），收起状态进会话 = 整场冲刺在 display:none
 *    里跑完；修复主刀在 app.ts runSprintSession 先亮面板（UI 单例不可直测），此处钉会话层两道兜底
 *  - 会话终结后取题才返回（等待期间放弃/收场）：题已落库 quiz.json，发引导通知别让生成白跑；
 *    活会话的 skip 重入（seq 失配）不发；空题不发
 *  - 多篇轮次 loading 文案带篇数（防「看着像卡死」被误关），单篇维持旧文案
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SprintSession } from '../../src/review/sprint';
import { sprintLoadingHtml } from '../../src/review/render';
import type { ReviewItem } from '../../src/review/data';
import type { QuizQuestion } from '../../src/review/quiz-core/manager';

// 通知单源换成 spy（其余导出保真，防顺带 import 断供）
vi.mock('../../src/core/notice', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/notice')>();
  return { ...actual, notice: vi.fn() };
});

// review/index 换成可断言假单例（runSprintSession 动态 import 的正是这个模块）：
// panelVisible 可翻转，startSprint 立即结算（真实会话层已被本文件其余用例覆盖）
vi.mock('../../src/review/index', () => ({
  uiManager: {
    panelVisible: false,
    entriesContainer: null,
    startSprint: vi.fn(async () => 'done' as const),
    refreshPanel: vi.fn(async () => undefined),
  },
  openReviewPanel: vi.fn(),
}));

import { notice } from '../../src/core/notice';
import { uiManager, openReviewPanel } from '../../src/review/index';
import { reviewApp } from '../../src/review/app';
import { makeApp } from '../helpers/app';
import { MockVault } from '../mock-vault';
import { setApp } from '../../src/core/app';

function mkItem(name: string, filePath: string): ReviewItem {
  return {
    id: name,
    filePath,
    name,
    reviewStart: new Date().toISOString(),
    stage: 5,
    phase: 'fsrs',
    stability: 10,
    difficulty: 0.5,
    reviewHistory: [],
    totalReviews: 1,
    averageConfidence: 0,
    nextReviewDate: new Date(Date.now() - 1000).toISOString(),
    lastReviewed: new Date(Date.now() - 3600_000).toISOString(),
    lastDifficulty: null,
    completed: false,
  } as ReviewItem;
}
function mkQ(question: string, correct: number[]): QuizQuestion {
  return { question, options: ['甲', '乙', '丙', '丁'], correctIndices: correct };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

/** 挂起式取题：第 i 次调用的 resolver 落在 held[i]，由测试手动放行 */
function setup(queue: ReviewItem[], held: Array<{ resolve: (q: QuizQuestion[] | null) => void }>) {
  const host = document.createElement('div');
  let call = 0;
  const session = new SprintSession({
    app: { vault: {} } as any,
    host,
    queue,
    mode: 'round',
    quiz: null,
    fetchQuestions: async () =>
      new Promise<QuizQuestion[] | null>((resolve) => {
        held[call++] = { resolve };
      }),
    onPassed: async () => undefined,
    onFailed: async () => undefined,
    onExit: () => {},
  });
  return { host, session };
}

describe('会话终结后取题返回的引导通知', () => {
  it('终结（面板收场/放弃）后题才回来 → 发「题目已备好」引导', async () => {
    const held: Array<{ resolve: (q: QuizQuestion[] | null) => void }> = [];
    const { session } = setup([mkItem('A', 'a.md')], held);
    void session.start();
    await flush(); // 进 loading，取题挂起
    session.destroy(); // 模拟等待期间会话被终结
    held[0].resolve([mkQ('Q1', [0])]); // 后台生成照常完成
    await flush();
    expect(notice).toHaveBeenCalledWith('题目已备好，打开复习计划面板可继续做题', 'info');
  });

  it('活会话的 skip 重入（seq 失配）不发通知——发了是噪音', async () => {
    const held: Array<{ resolve: (q: QuizQuestion[] | null) => void }> = [];
    const { session } = setup([mkItem('A', 'a.md')], held);
    void session.start();
    await flush();
    session.skipCurrent(); // 单篇跳过 → 结算屏 + runSeq 递增（会话还活着）
    held[0].resolve([mkQ('Q1', [0])]);
    await flush();
    expect(notice).not.toHaveBeenCalled();
  });

  it('终结后空题返回不发通知（没东西可引导）', async () => {
    const held: Array<{ resolve: (q: QuizQuestion[] | null) => void }> = [];
    const { session } = setup([mkItem('A', 'a.md')], held);
    void session.start();
    await flush();
    session.destroy();
    held[0].resolve(null);
    await flush();
    expect(notice).not.toHaveBeenCalled();
  });
});

describe('loading 文案带篇数', () => {
  it('多篇轮次：round/redo 带本轮篇数', () => {
    expect(sprintLoadingHtml('round', 3)).toContain('正在为本轮复习出题（共 3 篇），请稍候…');
    expect(sprintLoadingHtml('redo', 2)).toContain('正在为本轮待重做笔记重新出题（共 2 篇），请稍候…');
  });
  it('单篇/无参维持旧文案', () => {
    expect(sprintLoadingHtml('single', 1)).toContain('正在获取题目…');
    expect(sprintLoadingHtml()).toContain('正在获取题目…');
    expect(sprintLoadingHtml('round')).toContain('正在获取题目…');
    expect(sprintLoadingHtml('round', 1)).toContain('正在获取题目…');
  });
  it('showLoading 渲染嵌篇数（integration）', async () => {
    const held: Array<{ resolve: (q: QuizQuestion[] | null) => void }> = [];
    const { host, session } = setup([mkItem('A', 'a.md'), mkItem('B', 'b.md')], held);
    void session.start();
    await flush();
    expect(host.innerHTML).toContain('共 2 篇');
  });
});

describe('runSprintSession 面板收起时先亮面板（app.ts 修复主刀）', () => {
  beforeEach(() => {
    setApp(makeApp(new MockVault())); // runSprintSession 首行 getApp()
    (uiManager as any).panelVisible = false;
    vi.mocked(openReviewPanel).mockClear();
    vi.mocked((uiManager as any).startSprint).mockClear();
    (reviewApp as any).dataManager = { loadItems: async () => [] };
    (reviewApp as any)._quizOverride = { ai: {}, manager: {} };
  });
  afterEach(() => {
    (reviewApp as any)._quizOverride = null;
    vi.restoreAllMocks();
  });

  it('面板收起（panelVisible=false）→ 先 openReviewPanel 再进会话', async () => {
    const applySpy = vi.spyOn(reviewApp, 'applyReviewStyles').mockResolvedValue(undefined);
    const panelSpy = vi.spyOn(reviewApp, 'refreshPanel').mockResolvedValue(undefined);
    await reviewApp.runSprintSession([mkItem('A', 'a.md')], 'round');
    expect(openReviewPanel).toHaveBeenCalledTimes(1);
    expect((uiManager as any).startSprint).toHaveBeenCalledTimes(1);
    expect(panelSpy).toHaveBeenCalled();
    expect(applySpy).toHaveBeenCalled();
  });

  it('面板已可见（panelVisible=true）→ 不重复开面板，直接进会话', async () => {
    (uiManager as any).panelVisible = true;
    vi.spyOn(reviewApp, 'applyReviewStyles').mockResolvedValue(undefined);
    vi.spyOn(reviewApp, 'refreshPanel').mockResolvedValue(undefined);
    await reviewApp.runSprintSession([mkItem('A', 'a.md')], 'single');
    expect(openReviewPanel).not.toHaveBeenCalled();
    expect((uiManager as any).startSprint).toHaveBeenCalledTimes(1);
  });
});
