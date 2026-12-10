// @vitest-environment jsdom
/**
 * 剪藏本详情 B站播放器嵌入判定（ADR-0313）：clipBiliEmbedOf 单元。
 * news 来源 + platform=B站 + url 可解析视频 id 三条同时成立才嵌；嵌入位置选择器契约
 * （[data-clip-md] / [data-clip-mob-md] 之前的兄弟节点）由 mountBiliPlayerBefore 私有胶水执行。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { resetObsidianMocks } from '../mock-obsidian-entry';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { clipBiliEmbedOf } from '../../src/clipbook/ui';
import type { ClipArticle } from '../../src/clipbook/types';

const art = (over: Partial<ClipArticle>): ClipArticle => ({
  id: 'x', origin: 'news', title: 'T', url: 'https://www.bilibili.com/video/BV1abc1234567',
  site: 'B站', domain: 'bilibili.com', author: 'UP甲', srcName: 'UP甲', typeLabel: '', timeText: '', timeTs: 0,
  summary: '', body: '', tags: [], notePath: null, st: 'unread', clipped: false, backlinks: [],
  raw: { platform: 'B站' },
  ...over,
});

beforeEach(() => {
  resetObsidianMocks();
  setApp(mockAppWithVault(new MockVault()));
  setSettingsProvider(() => ({ storagePath: 'CONFIG/STORAGE' } as any));
});

describe('clipBiliEmbedOf', () => {
  it('B站 news 条目 → 外链播放器地址（含 bvid）', () => {
    const src = clipBiliEmbedOf(art({}));
    expect(src).toBeTruthy();
    expect(src!).toContain('bvid=BV1abc1234567');
  });
  it('非 B站平台 / clip 来源 / 解析不出 id → null 不嵌', () => {
    expect(clipBiliEmbedOf(art({ raw: { platform: '知乎日报' }, url: 'https://daily.zhihu.com/story/1' }))).toBeNull();
    expect(clipBiliEmbedOf(art({ origin: 'clip', notePath: 'a.md' }))).toBeNull();
    expect(clipBiliEmbedOf(art({ url: 'https://b23.tv/BV1abc1234567' }))).toBeNull();
    expect(clipBiliEmbedOf(art({ url: '' }))).toBeNull();
  });
});
