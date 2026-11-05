/**
 * 今日已复习列表（自 bz fork 移植 2026-11-05，ticket 276；BZG 皮 = core uiModal 壳 +
 * 本域 styles.css 的 bz-review-today-* 规则）：
 * - collectTodayReviewed（纯函数）：筛「当天已复习」条目（isReviewedToday 口径），附当天
 *   复习次数（reviewHistory 当天条数，历史缺失按 1 兜底）与最后评级（lastDifficulty），
 *   按 lastReviewed 倒序（最近复习的在上）。
 * - showTodayReviewed：只读弹窗（零写盘）；点击条目 → 先关列表 → 新标签页打开原文并
 *   **强制阅读模式**（openFile({ state: { mode: 'preview' } })）；挂起记录（文件缺失）→
 *   标灰删除线，点击 warning 提示不报错。
 */
import { type App, type TFile } from 'obsidian';
import { notice } from '../core/notice';
import { uiModal } from '../core/ui';
import type { ReviewDataManager, ReviewItem } from './data';
import { isReviewedToday, sameLocalDay } from './count';
import { RATING_NAMES, RATING_COLORS } from './stats';

/** 今日已复习条目（列表行数据） */
export interface TodayReviewedEntry {
  filePath: string;
  name: string;
  /** 最后一次复习时间（ISO；恒有值——isReviewedToday 已保证） */
  lastReviewed: string;
  /** 当天复习次数（reviewHistory 当天条数；历史缺失按 1 兜底） */
  countToday: number;
  /** 最后评级（again/hard/good/easy；旧数据可能缺） */
  lastRating: string | null;
  /** 运行时：文件在 vault 中已不存在（挂起记录） */
  isMissing: boolean;
}

/** 收集今天复习过的条目（纯函数）：isReviewedToday 筛选 + lastReviewed 倒序 */
export function collectTodayReviewed(items: ReviewItem[], now: Date): TodayReviewedEntry[] {
  return items
    .filter((i) => isReviewedToday(i, now))
    .map((i) => {
      const todayHistory = (i.reviewHistory || []).filter((h) => h && sameLocalDay(h.timestamp, now));
      return {
        filePath: i.filePath,
        name: i.name,
        lastReviewed: i.lastReviewed as string,
        countToday: Math.max(todayHistory.length, 1),
        lastRating: i.lastDifficulty ?? null,
        isMissing: !!i.isMissing,
      };
    })
    .sort((a, b) => b.lastReviewed.localeCompare(a.lastReviewed));
}

/** 新标签页打开原文并强制阅读模式（bz 先例） */
function openInReadingMode(app: App, filePath: string): void {
  const file = app.vault.getAbstractFileByPath(filePath);
  if (!file || (file as TFile).extension !== 'md') {
    notice('文件不存在或已被移动', 'warning');
    return;
  }
  const leaf = app.workspace.getLeaf('tab');
  void leaf.openFile(file as TFile, { state: { mode: 'preview' } });
}

/** 本地 HH:MM（当天列表用钟点即可，相对时间反而不直观） */
function hhmm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 打开今日已复习弹窗（命令 bz-review-today 唯一入口；读 review.json 只读，不改数据） */
export async function showTodayReviewed(app: App, dm: ReviewDataManager): Promise<void> {
  const now = new Date();
  const items: ReviewItem[] = await dm.loadItems();
  const entries = collectTodayReviewed(items, now);

  const body = document.createElement('div');
  body.className = 'bz-review-today';

  if (!entries.length) {
    const empty = document.createElement('div');
    empty.className = 'bz-review-today-empty';
    empty.textContent = '今天还没有复习记录';
    body.appendChild(empty);
  } else {
    const list = document.createElement('div');
    list.className = 'bz-review-today-list';
    for (const entry of entries) {
      const row = document.createElement('div');
      row.className = 'bz-review-today-row' + (entry.isMissing ? ' is-missing' : '');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      const name = document.createElement('span');
      name.className = 'bz-review-today-name';
      name.textContent = entry.isMissing ? `${entry.name}（挂起）` : entry.name;
      name.title = entry.filePath;
      const meta = document.createElement('span');
      meta.className = 'bz-review-today-meta';
      const time = document.createElement('span');
      time.textContent = hhmm(entry.lastReviewed);
      meta.appendChild(time);
      const count = document.createElement('span');
      count.textContent = `${entry.countToday} 次`;
      meta.appendChild(count);
      if (entry.lastRating && RATING_NAMES[entry.lastRating as keyof typeof RATING_NAMES]) {
        const rating = document.createElement('span');
        rating.textContent = RATING_NAMES[entry.lastRating as keyof typeof RATING_NAMES];
        rating.style.color = RATING_COLORS[entry.lastRating as keyof typeof RATING_COLORS] || '';
        meta.appendChild(rating);
      }
      row.appendChild(name);
      row.appendChild(meta);
      const open = (): void => {
        // 挂起记录（文件缺失）不尝试打开，warning 提示不报错
        if (entry.isMissing) {
          notice('文件不存在或已被移动', 'warning');
          return;
        }
        // 打开原文前先关列表：新标签页在遮罩后面，不关看不见
        close();
        openInReadingMode(app, entry.filePath);
      };
      row.addEventListener('click', open);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
      list.appendChild(row);
    }
    body.appendChild(list);
  }

  const { close } = uiModal({
    content: body,
    maxWidth: 440,
    head: true,
    title: entries.length ? `今日已复习（${entries.length}）` : '今日已复习',
    className: 'bz-review-today-pop',
  });
}
