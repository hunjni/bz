/**
 * 复习轮次数据层（ADR-0298）：存量缺省 / 新增条目 / 重新开始一轮的字段与守卫。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { resetObsidianMocks } from '../mock-obsidian-entry';
import { setApp } from '../../src/core/app';
import { ReviewDataManager, REVIEW_FILE_PATH } from '../../src/review/data';

function seedItem(over: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    id: 'r1', filePath: 'A.md', name: 'A', reviewStart: now,
    stage: 9, phase: 'fsrs', stability: 5, difficulty: 0.4,
    reviewHistory: [{ timestamp: now, stage: 10, rating: 'good', stability: 5, difficulty: 0.4, round: 1 }],
    totalReviews: 1, averageConfidence: 0, nextReviewDate: now,
    lastReviewed: now, lastDifficulty: 'good', completed: false,
    ...over,
  };
}

describe('复习轮次（ADR-0298）', () => {
  beforeEach(() => {
    resetObsidianMocks();
    setApp(null as any);
    document.body.innerHTML = '';
  });

  it('addItem：新条目 = 第 1 轮、非 pending', async () => {
    const vault = new MockVault();
    vault.files.set('A.md', '正文');
    const app = mockAppWithVault(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    const item = await dm.addItem('A.md', 'A');
    expect(item.round).toBe(1);
    expect(item.roundPending).toBe(false);
    const raw = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(raw[0].round).toBe(1);
  });

  it('loadItems：存量条目无 round → 读作第 1 轮（不批量回写）', async () => {
    const vault = new MockVault();
    vault.files.set('A.md', '正文');
    const legacy = seedItem();
    delete (legacy as any).round;
    vault.files.set(REVIEW_FILE_PATH, JSON.stringify([legacy]));
    const app = mockAppWithVault(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    const items = await dm.loadItems();
    expect(items[0].round).toBe(1);
    // 读不落盘：原始 JSON 里仍无 round 字段
    expect(JSON.parse(vault.files.get(REVIEW_FILE_PATH)!)[0].round).toBeUndefined();
  });

  it('restartRound：FSRS 条目 → 下一轮、阶梯归零、立即到期、历史保留', async () => {
    const vault = new MockVault();
    vault.files.set('A.md', '正文');
    vault.files.set(REVIEW_FILE_PATH, JSON.stringify([seedItem({ nextReviewDate: new Date(Date.now() + 86400000).toISOString() })]));
    const app = mockAppWithVault(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    const before = (await dm.loadItems())[0];
    expect(before.round).toBe(1);

    const round = await dm.restartRound('A.md');
    expect(round).toBe(2);

    const after = (await dm.loadItems())[0];
    expect(after.round).toBe(2);
    expect(after.roundPending).toBe(true);
    expect(after.stage).toBe(0);
    expect(after.phase).toBe('ladder');
    expect(after.stability).toBe(1);
    expect(after.difficulty).toBe(0.3);
    expect(after.completed).toBe(false);
    expect(after.pendingRedo).toBe(false);
    expect(new Date(after.nextReviewDate!).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(after.roundResets).toHaveLength(1);
    expect(after.reviewHistory).toHaveLength(1); // 历史原样保留，不带边界记录
    expect(after.reviewHistory[0].round).toBe(1);
  });

  it('restartRound：阶梯没走完 → 拒绝（防手滑清进度）', async () => {
    const vault = new MockVault();
    vault.files.set('A.md', '正文');
    vault.files.set(REVIEW_FILE_PATH, JSON.stringify([seedItem({ stage: 4, phase: 'ladder', stability: 1 })]));
    const app = mockAppWithVault(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    await expect(dm.restartRound('A.md')).rejects.toThrow('阶梯尚未走完');
  });

  it('restartRound：文件缺失（挂起条目）→ 拒绝', async () => {
    const vault = new MockVault();
    vault.files.set(REVIEW_FILE_PATH, JSON.stringify([seedItem({ filePath: 'GONE.md' })]));
    const app = mockAppWithVault(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    await expect(dm.restartRound('GONE.md')).rejects.toThrow('文件已不存在');
  });
});
