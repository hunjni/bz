/**
 * 影院查重纯函数层（自 bz fork 票 306 移植，2026-11-05）。
 * 双口径：确认重复 = 豆瓣指纹相同（movie:/book: 前缀 + subject id）；疑似重复 = 名称归一相同。
 * 纯数据层（node 可测）；裁决窗 UI 在 ui.ts。
 */
import type { CinemaItem } from './state';

/** 豆瓣链接 → 指纹（`movie:sid` / `book:sid`；无链接返回 null） */
export function doubanFingerprint(it: CinemaItem): string | null {
  const url = it.doubanUrl;
  if (!url) return null;
  const m = url.match(/(?:movie|book)\.douban\.com\/subject\/(\d+)/);
  if (!m) return null;
  const kind = url.includes('book.douban.com') ? 'book' : 'movie';
  return `${kind}:${m[1]}`;
}

/** 名称归一（去书名号/空格/标点，小写） */
export function normalizeName(name: string): string {
  return name.replace(/[《》\s\p{P}]/gu, '').toLowerCase();
}

/** 保留推荐计分（信息越全分越高） */
export function keepScore(it: CinemaItem): number {
  let s = 0;
  if (it.poster) s += 1;
  if (it.doubanUrl) s += 2;
  if (it.doubanRating) s += 1;
  if (it.rating) s += 1;
  if (it.review) s += 2;
  if (it.director) s += 1;
  if (it.actors) s += 1;
  return s;
}

export interface DupeGroup {
  /** 组内条目（按 keepScore 降序——首个为推荐保留项） */
  items: CinemaItem[];
  /** 确认重复（豆瓣指纹相同）还是疑似（名称归一相同） */
  confirmed: boolean;
}

/** 全库查重：先按豆瓣指纹分组，再按名称归一分组（去除已分入指纹组的） */
export function findDuplicateGroups(items: CinemaItem[]): DupeGroup[] {
  const groups: DupeGroup[] = [];

  // 1) 豆瓣指纹分组
  const byFp = new Map<string, CinemaItem[]>();
  for (const it of items) {
    const fp = doubanFingerprint(it);
    if (!fp) continue;
    if (!byFp.has(fp)) byFp.set(fp, []);
    byFp.get(fp)!.push(it);
  }
  const fingerprinted = new Set<string>();
  for (const [, group] of byFp) {
    if (group.length < 2) continue;
    for (const it of group) fingerprinted.add(it.name);
    groups.push({ items: [...group].sort((a, b) => keepScore(b) - keepScore(a)), confirmed: true });
  }

  // 2) 名称归一分组（排除已分入指纹组的）
  const byName = new Map<string, CinemaItem[]>();
  for (const it of items) {
    if (fingerprinted.has(it.name)) continue;
    const nn = normalizeName(it.name);
    if (!nn) continue;
    if (!byName.has(nn)) byName.set(nn, []);
    byName.get(nn)!.push(it);
  }
  for (const [, group] of byName) {
    if (group.length < 2) continue;
    // 组内指纹撞车 → 升级为确认
    const fps = new Set(group.map(doubanFingerprint).filter(Boolean));
    const confirmed = fps.size < group.filter((it) => doubanFingerprint(it)).length;
    groups.push({ items: [...group].sort((a, b) => keepScore(b) - keepScore(a)), confirmed });
  }

  return groups;
}

/** 搬补：把被删条目的用户数据（评分/影评/重看/片单）搬到保留条目——只补不覆盖 */
export function mergeUserData(keep: CinemaItem, remove: CinemaItem): CinemaItem {
  const merged = { ...keep };
  if (!merged.rating && remove.rating) merged.rating = remove.rating;
  if (!merged.review && remove.review) merged.review = remove.review;
  if (!merged.watchedDate && remove.watchedDate) merged.watchedDate = remove.watchedDate;
  if (!merged.rewatches.length && remove.rewatches.length) merged.rewatches = remove.rewatches;
  const lists = new Set([...merged.lists, ...remove.lists]);
  merged.lists = [...lists];
  return merged;
}
