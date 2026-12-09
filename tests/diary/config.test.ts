// @vitest-environment node
import { describe, expect, it, beforeEach } from 'vitest';
import {
  applyDirectories,
  applyPinnedFirst,
  buildTagMaps,
  bookDirectory,
  DIARY_DIRECTORY,
  emojiToTagMap,
  LETTER_DIRECTORY,
  movieDirectory,
  getParentPrimaryTag,
  getPinnedTags,
  getSortedTagsForAddDialog,
  getSubTagsOfPrimary,
  getTagEmoji,
  isSubTag,
  isTagOwnedSection,
  loadTagsConfig,
  normalizeTagsConfig,
  resetTagsConfig,
  sectionForTags,
  tagToEmojiMap,
} from '../../src/diary/config';

// 回归：模块加载时即构建 emoji 映射（设置项「标签配置」移除后不依赖设置应用流程）
// 此断言位于 beforeEach 之前，真实反映模块顶层状态
if (emojiToTagMap['📖'] !== '日记' || tagToEmojiMap['日记'] !== '📖') {
  throw new Error('config 模块加载后 emoji 映射未构建——缺少模块顶层 buildTagMaps() 调用');
}

beforeEach(() => {
  resetTagsConfig();
});

describe('emoji 映射', () => {
  beforeEach(() => {
    buildTagMaps();
  });

  it('默认映射：主标签与二级标签', () => {
    expect(tagToEmojiMap['日记']).toBe('📖');
    expect(tagToEmojiMap['四川']).toBe('🀄');
    expect(emojiToTagMap['📖']).toBe('日记');
    expect(emojiToTagMap['🀄']).toBe('四川');
  });

  it('组合 emoji 作为键（🧑‍🎨 艺术）', () => {
    expect(tagToEmojiMap['艺术']).toBe('🧑‍🎨');
    expect(emojiToTagMap['🧑‍🎨']).toBe('艺术');
  });

  it('未知标签回退 📖', () => {
    expect(getTagEmoji('不存在的标签')).toBe('📖');
  });
});

describe('标签辅助函数', () => {
  it('isSubTag / getParentPrimaryTag', () => {
    expect(isSubTag('四川')).toBe(true);
    expect(isSubTag('日记')).toBe(false);
    expect(getParentPrimaryTag('四川')).toBe('旅游');
    expect(getParentPrimaryTag('日记')).toBeNull();
  });

  it('getSubTagsOfPrimary', () => {
    const subs = getSubTagsOfPrimary('旅游')!;
    expect(subs.map((s) => s.tag)).toEqual(['四川', '大理']);
    expect(getSubTagsOfPrimary('日记')).toBeNull();
  });

  it('getSortedTagsForAddDialog 隐藏有二级标签的主标签', () => {
    const sorted = getSortedTagsForAddDialog();
    expect(sorted).not.toContain('旅游');
    expect(sorted).not.toContain('收藏');
    expect(sorted).toContain('四川');
    expect(sorted).toContain('日记');
    // 二级标签按配置顺序
    expect(sorted.indexOf('四川')).toBeLessThan(sorted.indexOf('大理'));
  });
});

describe('标签自带小节（ADR-0302）', () => {
  it('股票 📈 默认映射 + 进写弹窗清单，位置在 代码 之后、做饭 之前', () => {
    expect(tagToEmojiMap['股票']).toBe('📈');
    expect(emojiToTagMap['📈']).toBe('股票');
    const sorted = getSortedTagsForAddDialog();
    expect(sorted).toContain('股票');
    expect(sorted.indexOf('股票')).toBeGreaterThan(sorted.indexOf('代码'));
    expect(sorted.indexOf('股票')).toBeLessThan(sorted.indexOf('做饭'));
  });

  it('sectionForTags / isTagOwnedSection', () => {
    expect(sectionForTags(['股票'])).toBe('# 股票');
    expect(sectionForTags(['股票', '随笔'])).toBe('# 股票');
    expect(sectionForTags(['日记'])).toBeNull();
    expect(isTagOwnedSection('# 股票')).toBe(true);
    expect(isTagOwnedSection('# 随笔')).toBe(false);
  });
});

describe('置顶（2026-12-09）：股票/随笔默认置顶 + 前置分区', () => {
  beforeEach(() => {
    resetTagsConfig();
  });

  it('默认置顶标签 = 随笔、股票（配置序）', () => {
    expect(getPinnedTags()).toEqual(['随笔', '股票']);
  });

  it('applyPinnedFirst：置顶恒居最前、其余保持传入序', () => {
    // 频次排序后的任意序：置顶两个提出去，剩下原序不动
    const sorted = ['骑行', '梦', '股票', '代码', '随笔', '日记'];
    expect(applyPinnedFirst(sorted)).toEqual(['随笔', '股票', '骑行', '梦', '代码', '日记']);
  });

  it('applyPinnedFirst：无置顶（全取消）返回原数组', async () => {
    const { setSettingsProvider } = await import('../../src/core/settings-provider');
    setSettingsProvider(() => ({ diaryTags: { 梦: { emoji: '🌙' } } }) as any);
    loadTagsConfig();
    expect(getPinnedTags()).toEqual([]);
    const sorted = ['骑行', '梦', '代码'];
    expect(applyPinnedFirst(sorted)).toEqual(sorted);
    resetTagsConfig();
  });

  it('置顶不影响 getSortedTagsForAddDialog 原序（概览口径不动）', () => {
    const sorted = getSortedTagsForAddDialog();
    // 概览/旧弹窗走原函数时股票仍在配置序位（代码后、做饭前），不因置顶提前
    expect(sorted.indexOf('股票')).toBeGreaterThan(sorted.indexOf('代码'));
    expect(sorted.indexOf('股票')).toBeLessThan(sorted.indexOf('做饭'));
  });
});

describe('自定义标签集合（2026-12-09）：加载/规范化/落盘', () => {
  beforeEach(() => {
    resetTagsConfig();
  });

  it('normalizeTagsConfig：过滤脏数据，缺 emoji/空名剔除', () => {
    const cfg = normalizeTagsConfig({
      新标签: { emoji: '🆕', pinned: true },
      坏名: { emoji: '' },
      '  ': { emoji: '❌' },
      nonObject: '字符串',
      二级: { emoji: '📂', subTags: [{ tag: '叶子', emoji: '🌿' }, { tag: '', emoji: '❌' }], section: '  # 小节  ' },
    })!;
    expect(cfg['新标签']).toEqual({ emoji: '🆕', pinned: true });
    expect(cfg['坏名']).toBeUndefined();
    expect(cfg['  ']).toBeUndefined();
    expect(cfg['nonObject']).toBeUndefined();
    // 有效二级 + 小节 trim；坏二级剔除
    expect(cfg['二级'].subTags).toEqual([{ tag: '叶子', emoji: '🌿' }]);
    expect(cfg['二级'].section).toBe('# 小节');
  });

  it('normalizeTagsConfig：空/全脏返回 null（回落默认）', () => {
    expect(normalizeTagsConfig(undefined)).toBeNull();
    expect(normalizeTagsConfig({})).toBeNull();
    expect(normalizeTagsConfig('字符串')).toBeNull();
    expect(normalizeTagsConfig([1, 2])).toBeNull();
    expect(normalizeTagsConfig({ 坏: { emoji: '' } })).toBeNull();
  });

  it('loadTagsConfig：自定义清单生效（emoji 映射随之重建），缺失回落默认', async () => {
    const { setSettingsProvider } = await import('../../src/core/settings-provider');
    setSettingsProvider(() => ({ diaryTags: { 新标签: { emoji: '🆕' }, 随笔: { emoji: '✍️', pinned: true }, 股票: { emoji: '📈', section: '# 股票', pinned: false } } }) as any);
    loadTagsConfig();
    expect(getTagEmoji('新标签')).toBe('🆕');
    expect(getSortedTagsForAddDialog()).toContain('新标签');
    // 自定义里股票取消置顶 → 置顶只剩随笔
    expect(getPinnedTags()).toEqual(['随笔']);
    // 缺失回落默认
    setSettingsProvider(() => ({}) as any);
    loadTagsConfig();
    expect(getSortedTagsForAddDialog()).not.toContain('新标签');
    expect(getPinnedTags()).toEqual(['随笔', '股票']);
    resetTagsConfig();
  });

  it('commitTagsConfig：写设置键 + 重载运行时（含 emoji 映射）', async () => {
    const { setSettingsProvider } = await import('../../src/core/settings-provider');
    const holder: Record<string, unknown> = {};
    setSettingsProvider(() => holder as any);
    await (await import('../../src/diary/config')).commitTagsConfig({ 我的: { emoji: '🧪', pinned: true } });
    expect(holder.diaryTags).toEqual({ 我的: { emoji: '🧪', pinned: true } });
    expect(getPinnedTags()).toEqual(['我的']);
    expect(getTagEmoji('我的')).toBe('🧪');
    expect(getSortedTagsForAddDialog()).toEqual(['我的']); // 加密不进入，自定清单无其他标签
    resetTagsConfig();
  });
});

describe('applyDirectories 设置应用', () => {
  it('diaryDirectory / letterDirectory 生效', () => {
    applyDirectories({ diaryDirectory: '日记2', letterDirectory: '信件2' });
    expect(DIARY_DIRECTORY).toBe('日记2');
    expect(LETTER_DIRECTORY).toBe('信件2');
  });

  it('缺省回退默认目录（我的/日记、我的/信）', () => {
    applyDirectories({});
    expect(DIARY_DIRECTORY).toBe('我的/日记');
    expect(LETTER_DIRECTORY).toBe('我的/信');
  });

  it('影视/书库目录跨域实时解析并回退默认（本域无独立设置键；D6：函数实时 resolve 非启动快照）', () => {
    applyDirectories({});
    expect(typeof movieDirectory()).toBe('string');
    expect(movieDirectory().length).toBeGreaterThan(0);
    expect(typeof bookDirectory()).toBe('string');
    expect(bookDirectory().length).toBeGreaterThan(0);
  });

  it('D6 回归：改影院目录设置后 movieDirectory 实时跟随（不再等重启/applyDirectories 快照）', async () => {
    applyDirectories({});
    const { setSettingsProvider } = await import('../../src/core/settings-provider');
    setSettingsProvider(() => ({ cinemaFolderPath: '影视新家', bookshelfFolderPath: '书架新家' }) as any);
    expect(movieDirectory()).toBe('影视新家');
    expect(bookDirectory()).toBe('书架新家');
    // 回落：空值/空白回默认目录
    setSettingsProvider(() => ({ cinemaFolderPath: '  ' }) as any);
    expect(movieDirectory()).toBe('我的/娱乐');
    setSettingsProvider(() => {
      throw new Error('设置未注入');
    });
    expect(bookDirectory()).toBe('书库');
    setSettingsProvider(() => ({}) as any);
  });

  it('N6 回归：目录配置带尾斜杠时 trim（与 data.ts collectMdPaths 同口径 normalize）', () => {
    applyDirectories({ diaryDirectory: '我的/日记/', letterDirectory: '我的/信//' });
    expect(DIARY_DIRECTORY).toBe('我的/日记'); // 双斜杠尾随一并清掉：监听侧 startsWith(dir+'/') 不再恒不命中
    expect(LETTER_DIRECTORY).toBe('我的/信');
    applyDirectories({ diaryDirectory: '  ' }); // 空白回落默认
    expect(DIARY_DIRECTORY).toBe('我的/日记');
    applyDirectories({});
  });
});
