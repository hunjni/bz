// @vitest-environment jsdom
/**
 * 书库默认排序「在读优先」升级（ADR-0287）。
 *
 * 同 migrateAutoUpdateDefault 三层范式：
 *  1. DEFAULT_SETTINGS 缺省改 reading-first（新库直接生效）；
 *  2. 老库 data.json 里躺着 DEFAULT 补出的 'recent'（保存过设置的老库全是）—— 合并默认值
 *     压不过它，得一次性迁移；date/author 是 recent 的别名值，一并升级；
 *  3. 迁移只做一次（打过标记），此后用户显式选回 recent 的保持 recent。
 */
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, migrateBookshelfReadingFirstSort } from '../../src/settings';

describe('书库默认排序在读优先（ADR-0287）', () => {
  it('缺省 reading-first，且是合法选项集的一员', () => {
    expect(DEFAULT_SETTINGS.bookshelfSortMode).toBe('reading-first');
    expect(DEFAULT_SETTINGS.bookshelfSortDefaultedOn).toBe(false);
  });

  it('存量 recent / 别名值 date、author 一次性升为 reading-first，并打标记', () => {
    for (const legacy of ['recent', 'date', 'author']) {
      const raw: Record<string, unknown> = { bookshelfSortMode: legacy };
      expect(migrateBookshelfReadingFirstSort(raw)).toBe(true);
      expect(raw.bookshelfSortMode).toBe('reading-first');
      expect(raw.bookshelfSortDefaultedOn).toBe(true);
    }
  });

  it('存量缺键（从未有过该键的裸对象）也升缺省档', () => {
    const raw: Record<string, unknown> = {};
    expect(migrateBookshelfReadingFirstSort(raw)).toBe(true);
    expect(raw.bookshelfSortMode).toBe('reading-first');
    expect(raw.bookshelfSortDefaultedOn).toBe(true);
  });

  it('time / title 尊重存量不动', () => {
    const raw: Record<string, unknown> = { bookshelfSortMode: 'title' };
    expect(migrateBookshelfReadingFirstSort(raw)).toBe(true);
    expect(raw.bookshelfSortMode).toBe('title');
    expect(raw.bookshelfSortDefaultedOn).toBe(true);
    const raw2: Record<string, unknown> = { bookshelfSortMode: 'time' };
    expect(migrateBookshelfReadingFirstSort(raw2)).toBe(true);
    expect(raw2.bookshelfSortMode).toBe('time');
  });

  it('迁过之后用户显式选回 recent 的保持 recent（不会每次启动又翻掉）', () => {
    const raw: Record<string, unknown> = { bookshelfSortMode: 'recent', bookshelfSortDefaultedOn: true };
    expect(migrateBookshelfReadingFirstSort(raw)).toBe(false);
    expect(raw.bookshelfSortMode).toBe('recent');
  });

  it('没有设置对象（从未写过 data.json，新装）→ 不动，交给 DEFAULT_SETTINGS', () => {
    expect(migrateBookshelfReadingFirstSort(null)).toBe(false);
    expect(migrateBookshelfReadingFirstSort(undefined)).toBe(false);
  });
});
