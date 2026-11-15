/**
 * 批量移出弹窗·阶段筛选 DOM 接线（batch-ui.ts）：chips 渲染十档计数、多选过滤只改可见集
 * （行 hidden 切换、清单顺序不重排）、勾选跨过滤保留、「移出 N 条」按全部已勾计数（含不可见）、
 * 「全选」只作用于可见集（半选按可见集算）、0 条档灰态禁用、ok 后真实执行链移除全部已勾
 * （跨过滤勾选一并移出，round 2 同档命中）。
 */
import { makeApp } from '../helpers/app';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MockVault } from '../mock-vault';
import { resetObsidianMocks, getNoticeMessages } from '../mock-obsidian-entry';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { ReviewDataManager, REVIEW_FILE_PATH } from '../../src/review/data';
import { openReviewBatchRemove } from '../../src/review/batch-ui';

const DAY0 = 86400e3;

function seedVault(vault: MockVault) {
  const now = Date.now();
  const mk = (filePath: string, stage: number, extra: Record<string, unknown> = {}) => ({
    id: filePath.replace(/\.md$/, ''),
    filePath,
    name: filePath.replace(/\.md$/, ''),
    reviewStart: new Date(now).toISOString(),
    stage,
    phase: stage >= 9 ? 'fsrs' : 'ladder',
    stability: 1,
    difficulty: 0.3,
    reviewHistory: [],
    totalReviews: 0,
    averageConfidence: 0,
    nextReviewDate: new Date(now + DAY0).toISOString(),
    lastReviewed: null,
    lastDifficulty: null,
    completed: false,
    ...extra,
  });
  // 第1阶段×1（a）｜第2阶段×1（挂起 e，文件不在 vault）｜第4阶段×3（b1 b2 + round2 f）｜第10阶段×2（c1 阶梯末档 d FSRS）
  vault.files.set('a.md', '');
  vault.files.set('b1.md', '');
  vault.files.set('b2.md', '');
  vault.files.set('c1.md', '');
  vault.files.set('d.md', '');
  vault.files.set('f.md', '');
  vault.files.set(
    REVIEW_FILE_PATH,
    JSON.stringify([
      mk('a.md', 0),
      mk('e.md', 1), // 文件缺失 → 挂起
      mk('b1.md', 3),
      mk('b2.md', 3),
      mk('f.md', 3, { round: 2 }),
      mk('c1.md', 9, { phase: 'ladder' }),
      mk('d.md', 9, { phase: 'fsrs', stability: 2, difficulty: 5 }),
    ])
  );
}

/** 弹窗内取 chip（按「第 n 阶段」文案前缀）与行（按 data-stage） */
const chipOf = (n: number): HTMLButtonElement =>
  [...document.querySelectorAll<HTMLButtonElement>('.bz-review-batch-stage')].find((b) =>
    b.textContent!.startsWith(`第 ${n} 阶段`)
  )!;
const rowsOf = (n: number): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('.bz-review-batch-row')].filter((r) => r.dataset.stage === String(n));

beforeEach(() => {
  resetObsidianMocks();
  document.body.innerHTML = '';
  setApp(null as any);
  // reviewTreeBadge=false：本测只管弹窗接线与移出语义，跳过文件树染色（applyReviewStyles 早退）
  setSettingsProvider(() => ({ reviewTreeBadge: false }) as any);
});

describe('批量移出·阶段筛选', () => {
  it('chips 十档计数渲染：空档灰态禁用，文案带计数，间隔提示悬浮', async () => {
    const vault = new MockVault();
    seedVault(vault);
    const app = makeApp(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    await openReviewBatchRemove(app, dm);

    const chips = [...document.querySelectorAll<HTMLButtonElement>('.bz-review-batch-stage')];
    expect(chips).toHaveLength(10);
    const texts = chips.map((c) => c.textContent);
    expect(texts[0]).toBe('第 1 阶段 (1)');
    expect(texts[3]).toBe('第 4 阶段 (3)');
    expect(texts[9]).toBe('第 10 阶段 (2)');
    expect(texts[1]).toBe('第 2 阶段 (1)');
    // 0 条档灰态禁用（第 3/5~9 阶段）
    for (const n of [3, 5, 6, 7, 8, 9]) expect(chips[n - 1].disabled).toBe(true);
    for (const n of [1, 2, 4, 10]) expect(chips[n - 1].disabled).toBe(false);
    expect(chips[3].title).toBe('固定间隔 1d');
    expect(chips[9].title).toContain('FSRS');
    // 挂起条目在第 2 档可见且灰态
    const missingRow = rowsOf(2)[0];
    expect(missingRow.classList.contains('is-missing')).toBe(true);
    expect(missingRow.textContent).toContain('（挂起）');
  });

  it('过滤只改可见集；勾选跨过滤保留、计数按全部已勾；全选只作用于可见集', async () => {
    const vault = new MockVault();
    seedVault(vault);
    const app = makeApp(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    await openReviewBatchRemove(app, dm);

    const popup = document.querySelector('.bz-overlay-popup.bz-review-batch-pop')!;
    expect(popup).toBeTruthy();
    const okBtn = document.getElementById('bz-review-batch-ok') as HTMLButtonElement;
    const all = popup.querySelector<HTMLInputElement>('.bz-review-batch-all')!;
    const visRows = () => [...popup.querySelectorAll<HTMLElement>('.bz-review-batch-row')].filter((r) => !r.hidden);
    expect(visRows()).toHaveLength(7); // 无筛选全量
    expect(okBtn.textContent).toBe('移出 0 条');

    // 选第 4 阶段 → 只见 3 行（含 round2 f，不看轮次），全选 = 勾满可见集
    const chip4 = chipOf(4);
    chip4.click();
    expect(chip4.classList.contains('is-on')).toBe(true);
    expect(chip4.getAttribute('aria-pressed')).toBe('true');
    expect(visRows().map((r) => r.dataset.stage)).toEqual(['4', '4', '4']);
    all.click();
    expect(okBtn.textContent).toBe('移出 3 条');
    expect(all.checked).toBe(true);

    // 再选第 1 阶段（多选过滤）：新可见集 4 行、旧勾选保留 → 计数 3、全选半选
    chipOf(1).click();
    expect(visRows().map((r) => r.dataset.stage)).toEqual(['1', '4', '4', '4']);
    expect(okBtn.textContent).toBe('移出 3 条'); // 勾选跨过滤保留
    expect(all.checked).toBe(false);
    expect(all.indeterminate).toBe(true); // 半选按可见集算
    // 全选补勾新可见的第 1 阶段行
    all.click();
    expect(okBtn.textContent).toBe('移出 4 条');

    // 手动取消 a 行勾选 → 计数回落 3
    const aBox = visRows()[0].querySelector<HTMLInputElement>('.bz-review-batch-check')!;
    expect(aBox.value).toBe('a.md');
    aBox.click();
    expect(okBtn.textContent).toBe('移出 3 条');

    // 逐个清掉两档筛选 → 全量 7 行恢复、清单顺序不重排，勾选仍是 b1/b2/f
    chipOf(1).click();
    chipOf(4).click();
    expect(chipOf(4).classList.contains('is-on')).toBe(false);
    expect(visRows()).toHaveLength(7);
    expect(okBtn.textContent).toBe('移出 3 条');
    const checkedPaths = [...popup.querySelectorAll<HTMLInputElement>('.bz-review-batch-check:checked')].map(
      (b) => b.value
    );
    expect(checkedPaths.sort()).toEqual(['b1.md', 'b2.md', 'f.md']);
  });

  it('ok 后真实执行链：跨过滤勾选一并移出（单趟落盘 + 撤销通知），弹窗关闭', async () => {
    const vault = new MockVault();
    seedVault(vault);
    const app = makeApp(vault);
    setApp(app);
    const dm = new ReviewDataManager(app);
    await openReviewBatchRemove(app, dm);

    chipOf(4).click();
    const all = document.querySelector('.bz-overlay-popup .bz-review-batch-all') as HTMLInputElement;
    all.click(); // 勾满第 4 阶段可见集（b1/b2/f）
    (document.getElementById('bz-review-batch-ok') as HTMLButtonElement).click();
    // 弹窗已关、review.json 只剩未勾 4 条（a/e 挂起/c1/d），round2 f 与 b1/b2 同档移出
    expect(document.querySelector('.bz-overlay-popup.bz-review-batch-pop')).toBeNull();
    await vi.waitFor(() =>
      expect(getNoticeMessages().some((n) => n.includes('已移出 3 条复习记录'))).toBe(true)
    );
    const left = JSON.parse(vault.files.get(REVIEW_FILE_PATH)!)
      .map((i: any) => i.filePath)
      .sort();
    expect(left).toEqual(['a.md', 'c1.md', 'd.md', 'e.md']);
  });
});
