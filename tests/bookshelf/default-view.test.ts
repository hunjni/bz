// @vitest-environment node
/**
 * 书架墙默认视图接线 + 设置 schema 测试（issue 194）
 * - applyDefaultView：每次冷开读设置（openBookshelf/openReportView 两路径先调用），非法值回落；
 * - schema：外观 + 目录 + 显示组契约（移动端默认全屏组已随特性退役删除）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { M, resetBookshelfState, applyDefaultView } from '../../src/bookshelf/state';
import { bookshelfSettingsSchema } from '../../src/bookshelf/settings';
import { DEFAULT_SETTINGS } from '../../src/settings';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { resetSkinPackState } from '../../src/core/skin-pack';
import { seedRemoteSkins } from '../skin-pack-helpers';

describe('bookshelf applyDefaultView（issue 194）', () => {
  afterEach(() => {
    setSettingsProvider(() => ({} as any));
    resetBookshelfState();
  });

  it('未配置 → 全部筛选 + 在读优先排序（ADR-0287 缺省档；side 非法值回落 all 同口径）', () => {
    setSettingsProvider(() => ({} as any));
    applyDefaultView();
    expect(M.side).toBe('all');
    expect(M.sortMode).toBe('reading-first');
  });

  it('合法配置生效（未读筛选 + 书名排序）；存量排序值零感知映射', () => {
    setSettingsProvider(() => ({ bookshelfDefaultSide: 'unread', bookshelfSortMode: 'title' } as any));
    applyDefaultView();
    expect(M.side).toBe('unread');
    expect(M.sortMode).toBe('title');
    // 现行选项值 'time'（issue 218 三档）→ 时长最长（票 3 修：此前不被消费端认得，落到 recent）
    setSettingsProvider(() => ({ bookshelfSortMode: 'time' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('time');
    // 存量别名值（issue 218：date/author 是旧缺省 recent 的别名；ADR-0287 后迁移改写为
    // reading-first，此处同语义走新缺省档）——progress → time 映射不变
    setSettingsProvider(() => ({ bookshelfSortMode: 'date' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('reading-first');
    setSettingsProvider(() => ({ bookshelfSortMode: 'progress' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('time');
    setSettingsProvider(() => ({ bookshelfSortMode: 'author' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('reading-first');
    // ADR-0287：'recent' 是合法显式选项——必须尊重，不得被缺省升级翻掉
    setSettingsProvider(() => ({ bookshelfSortMode: 'recent' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('recent');
    // ADR-0287 新档
    setSettingsProvider(() => ({ bookshelfSortMode: 'reading-first' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('reading-first');
    // ADR-0288 新档（进度优先）
    setSettingsProvider(() => ({ bookshelfSortMode: 'progress-first' } as any));
    applyDefaultView();
    expect(M.sortMode).toBe('progress-first');
  });

  it('非法值回落（未知 side 回 all、未知排序回当前缺省档 reading-first——ADR-0287）', () => {
    setSettingsProvider(() => ({ bookshelfDefaultSide: 'bogus', bookshelfSortMode: 'size' } as any));
    applyDefaultView();
    expect(M.side).toBe('all');
    expect(M.sortMode).toBe('reading-first');
  });
});

describe('bookshelf 设置 schema（issue 194）', () => {
  afterEach(() => resetSkinPackState());

  it('组序：外观 → 目录 → 显示；外观组皮肤行 + 显示组两行键与选项集契约（issue 246 收编、issue 218 排序三档）', () => {
    // 主题行 = 内置首套雪松白 + 四套远端皮肤（就绪后才进选项，ADR-0199）
    seedRemoteSkins('bookshelf', ['noir', 'kraft', 'velvet', 'mono']);
    const schema = bookshelfSettingsSchema();
    expect(schema.groups.map((g) => g.name)).toEqual(['外观', '目录', '显示']);
    // 外观组（标准化）：布局占位单卡 + 主题行 choiceCards 五选一（layoutKey 联动），onChange 热切换
    const look = schema.groups[0];
    expect(look.rows).toHaveLength(2);
    const [layout, skin] = look.rows as any[];
    expect(layout.type).toBe('choiceCards');
    expect(layout.binding).toMatchObject({ key: 'bookshelfLayout' });
    expect(layout.options).toHaveLength(1);
    expect(layout.options[0].value).toBe('default');
    expect(skin.type).toBe('choiceCards');
    expect(skin.name).toBe('面板主题');
    expect(skin.layoutKey).toBe('bookshelfLayout');
    expect(skin.options.every((o: any) => o.layout === 'default')).toBe(true);
    expect(skin.binding).toMatchObject({ key: 'bookshelfSkin' });
    expect(skin.options.map((o: any) => o.value)).toEqual(['nordic', 'noir', 'kraft', 'velvet', 'mono']);
    expect(skin.options.every((o: any) => typeof o.prevClass === 'string')).toBe(true);
    expect(typeof skin.onChange).toBe('function');
    const view = schema.groups[2];
    expect(view.rows).toHaveLength(2);
    const [side, sort] = view.rows as any[];
    expect(side.type).toBe('select');
    expect(side.name).toBe('默认筛选');
    expect(side.binding).toMatchObject({ key: 'bookshelfDefaultSide' });
    expect(side.options.map((o: any) => o.value)).toEqual(['all', 'reading', 'unread', 'done']);
    expect(sort.type).toBe('select');
    expect(sort.name).toBe('默认排序');
    expect(sort.binding).toMatchObject({ key: 'bookshelfSortMode' });
    expect(sort.options.map((o: any) => o.value)).toEqual(['reading-first', 'progress-first', 'recent', 'time', 'title']);
    // 默认值与选项集一致
    expect(DEFAULT_SETTINGS.bookshelfDefaultSide).toBe('all');
    expect(DEFAULT_SETTINGS.bookshelfSortMode).toBe('reading-first'); // ADR-0287：缺省升「在读优先」（存量 recent 由 migrateBookshelfReadingFirstSort 一次性升级）
    expect(DEFAULT_SETTINGS.bookshelfSkin).toBe('nordic');
  });
});
