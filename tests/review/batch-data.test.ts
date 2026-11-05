// @vitest-environment jsdom
/**
 * 批量移出数据口子测试（2026-11-05 自 bz 移植，data.ts removeItemsForUndo / restoreItems）：
 * 单趟落盘、按计划序返回被移除条目（含进度字段）、原样插回不重置进度、同路径跳过。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { ReviewDataManager, REVIEW_FILE_PATH } from '../../src/review/data';

function seed(vault: MockVault): void {
  vault.files.set(REVIEW_FILE_PATH, JSON.stringify([
    { id: 'r1', filePath: 'box/a.md', name: 'a', reviewStart: '2026-01-01T00:00:00Z', stage: 3, phase: 'ladder', stability: 4.2, difficulty: 0.4, reviewHistory: [{ timestamp: '2026-11-05T01:00:00Z', stage: 3, rating: 'good' }], totalReviews: 7, averageConfidence: 0, nextReviewDate: '2026-11-09T00:00:00Z', lastReviewed: '2026-11-05T01:00:00Z', lastDifficulty: 'good', completed: false, pendingRedo: true },
    { id: 'r2', filePath: 'box/b.md', name: 'b', reviewStart: '2026-01-02T00:00:00Z', stage: 0, phase: 'ladder', stability: 1, difficulty: 0.3, reviewHistory: [], totalReviews: 0, averageConfidence: 0, nextReviewDate: '2026-11-06T00:00:00Z', lastReviewed: null, lastDifficulty: null, completed: false },
    { id: 'r3', filePath: 'box/c.md', name: 'c', reviewStart: '2026-01-03T00:00:00Z', stage: 9, phase: 'fsrs', stability: 30, difficulty: 5, reviewHistory: [], totalReviews: 20, averageConfidence: 0, nextReviewDate: '2027-01-01T00:00:00Z', lastReviewed: '2026-10-01T00:00:00Z', lastDifficulty: 'easy', completed: false },
  ]));
}

describe('removeItemsForUndo / restoreItems', () => {
  let vault: MockVault;
  let dm: ReviewDataManager;

  beforeEach(() => {
    vault = new MockVault();
    vault.files.set('box/a.md', 'a');
    vault.files.set('box/b.md', 'b');
    vault.files.set('box/c.md', 'c');
    setApp(mockAppWithVault(vault) as never);
    setSettingsProvider(() => ({ storagePath: 'CONFIG/STORAGE' }) as never);
    seed(vault);
    dm = new ReviewDataManager(mockAppWithVault(vault) as never);
  });

  it('移除选中路径，按计划序返回被移除条目（进度字段原样带回）', async () => {
    const removed = await dm.removeItemsForUndo(['box/c.md', 'box/a.md']);
    expect(removed.map((i) => i.filePath)).toEqual(['box/a.md', 'box/c.md']); // 计划序（a 在前）
    expect(removed[0].stage).toBe(3);
    expect(removed[0].pendingRedo).toBe(true);
    const rest = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(rest.map((i: any) => i.filePath)).toEqual(['box/b.md']);
  });

  it('未命中路径静默跳过', async () => {
    const removed = await dm.removeItemsForUndo(['box/nope.md']);
    expect(removed).toEqual([]);
    const rest = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(rest).toHaveLength(3);
  });

  it('restoreItems 原样插回（不走 addItem 重置进度），同路径已存在跳过', async () => {
    const removed = await dm.removeItemsForUndo(['box/a.md', 'box/c.md']);
    await dm.restoreItems(removed);
    const restored = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(restored.map((i: any) => i.filePath).sort()).toEqual(['box/a.md', 'box/b.md', 'box/c.md']);
    const a = restored.find((i: any) => i.filePath === 'box/a.md');
    expect(a.stage).toBe(3);
    expect(a.totalReviews).toBe(7);
    expect(a.pendingRedo).toBe(true);
    // 同路径已存在再插回 → 跳过不重复
    await dm.restoreItems(removed);
    const again = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(again).toHaveLength(3);
  });

  it('插回落盘剥离运行时字段（isMissing 等不落盘）', async () => {
    const removed = await dm.removeItemsForUndo(['box/a.md']);
    removed[0].isMissing = true;
    await dm.restoreItems(removed);
    const raw = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!);
    expect(raw.some((i: any) => i.isMissing)).toBe(false);
  });
});
