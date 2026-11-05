// @vitest-environment jsdom
/**
 * 排除名单语义测试（2026-11-05 手动排除起）：条目可为**文件或文件夹**——
 * 精确命中，或位于排除文件夹之下（isUnderFolder 前缀语义）都算被排除；
 * 兄弟目录不误伤；excludePaths 去重追加；removeExcludedNote 精确移除（文件夹条目整条走）。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setSettingsProvider, setSettingsSaver } from '../../src/core/settings-provider';
import { ReviewWatcher } from '../../src/review/watch';
import { ReviewDataManager } from '../../src/review/data';

describe('排除名单语义（文件 + 文件夹，前缀匹配）', () => {
  const state: any = {};
  let watcher: ReviewWatcher;

  beforeEach(() => {
    const vault = new MockVault();
    const app = mockAppWithVault(vault);
    state.reviewExcludedNotes = ['box/a.md', 'box/私人', 'box/日记'];
    setSettingsProvider(() => state);
    setSettingsSaver(async () => {});
    watcher = new ReviewWatcher(app as never, new ReviewDataManager(app as never));
  });

  it('文件条目精确命中；未列入的文件不命中', () => {
    expect(watcher.isExcluded('box/a.md')).toBe(true);
    expect(watcher.isExcluded('box/b.md')).toBe(false);
  });

  it('文件夹条目：其下路径命中（含深层子目录）', () => {
    expect(watcher.isExcluded('box/私人/x.md')).toBe(true);
    expect(watcher.isExcluded('box/私人/子/y.md')).toBe(true);
  });

  it('前缀不误伤：同字头兄弟目录不命中', () => {
    expect(watcher.isExcluded('box/日记本/a.md')).toBe(false); // 「box/日记/」之外
    expect(watcher.isExcluded('box.md')).toBe(false);
  });

  it('excludePaths 去重追加；removeExcludedNote 精确移除（文件夹条目整条走）', async () => {
    await watcher.excludePaths(['box/c.md', 'box/a.md']); // box/a.md 已在 → 去重
    expect(state.reviewExcludedNotes).toEqual(['box/a.md', 'box/私人', 'box/日记', 'box/c.md']);
    await watcher.removeExcludedNote('box/私人');
    expect(state.reviewExcludedNotes).toEqual(['box/a.md', 'box/日记', 'box/c.md']);
    expect(watcher.isExcluded('box/私人/x.md')).toBe(false); // 解除后其下不再被排除
  });
});
