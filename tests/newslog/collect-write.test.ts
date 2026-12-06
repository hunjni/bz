// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildCollectContent, normalizeReason, defaultCollectCategory,
  rememberCollectCategory, collectNews,
} from '../../src/newslog/collect-write';
import { setSettingsProvider, setSettingsSaver } from '../../src/core/settings-provider';
import { MockVault } from '../mock-vault';
import type { NewsItem } from '../../src/newslog/data';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();

function mk(over: Partial<NewsItem> = {}): NewsItem {
  return {
    id: 'x', title: '标题', url: 'https://example.com/a', summary: '摘要',
    source: '中新网', category: '社会', publishedAt: NOW - 60_000, isYesterday: false,
    ...over,
  };
}

const CATS = [
  { name: '日常信息收集', file: '日常信息收集.md' },
  { name: '日常社会事件收集', file: '日常社会事件收集.md' },
];

function useSettings(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const s: Record<string, unknown> = {
    collectFolderPath: '我的/日常收集',
    collectCategories: CATS,
    newslogCollectCategory: '',
    ...extra,
  };
  setSettingsProvider(() => s as never);
  return s;
}

afterEach(() => {
  setSettingsProvider(() => ({}) as never);
  setSettingsSaver(async () => {});
});

describe('newslog/collect-write：内容行与理由', () => {
  it('有 URL：markdown 链接 + 摘要 + 收集理由', () => {
    expect(buildCollectContent(mk(), '以后写稿用')).toBe(
      '[标题](https://example.com/a) —— 摘要（收集理由：以后写稿用）'
    );
  });

  it('理由留空省略括号；多行理由压成单行', () => {
    expect(buildCollectContent(mk(), '  ')).toBe('[标题](https://example.com/a) —— 摘要');
    expect(normalizeReason('第一行\n\n第二行  第三行')).toBe('第一行 第二行 第三行');
    expect(buildCollectContent(mk(), '第一行\n第二行')).toBe(
      '[标题](https://example.com/a) —— 摘要（收集理由：第一行 第二行）'
    );
  });

  it('无 URL / 无摘要的降级形态', () => {
    expect(buildCollectContent(mk({ url: '', summary: '' }), '')).toBe('标题');
    expect(buildCollectContent(mk({ url: '', summary: '一句' }), '')).toBe('标题 —— 一句');
  });
});

describe('newslog/collect-write：分类记忆', () => {
  it('默认分类：上次有效 → 它；无效/为空 → 第一项；空分类清单回落 collect 内置表', () => {
    useSettings({ newslogCollectCategory: '日常社会事件收集' });
    expect(defaultCollectCategory()).toBe('日常社会事件收集');
    useSettings({ newslogCollectCategory: '已删除的分类' });
    expect(defaultCollectCategory()).toBe('日常信息收集');
    useSettings({ collectCategories: [] });
    // 空分类 = 回落内置 17 分类（collect 域口径），仍非空
    expect(defaultCollectCategory()).not.toBe('');
  });

  it('rememberCollectCategory 写键并落盘', async () => {
    const s = useSettings();
    let saved = 0;
    setSettingsSaver(async () => { saved++; });
    await rememberCollectCategory('日常社会事件收集');
    expect(s.newslogCollectCategory).toBe('日常社会事件收集');
    expect(saved).toBe(1);
    await rememberCollectCategory('日常社会事件收集');
    expect(saved).toBe(1); // 同值不重复落盘
  });
});

describe('newslog/collect-write：写盘', () => {
  it('批量写入同一分类，条目带时间戳与理由', async () => {
    useSettings();
    const vault = new MockVault();
    const res = await collectNews({ vault } as never, [
      mk({ id: '1', title: '新闻一', url: 'https://n/1' }),
      mk({ id: '2', title: '新闻二', url: 'https://n/2', summary: '' }),
    ], '日常社会事件收集', '同一主题');
    expect(res).not.toBeNull();
    const text = vault.files.get(res!.path)!;
    expect(res!.category).toBe('日常社会事件收集');
    expect(res!.count).toBe(2);
    expect(text).toContain('## 非文件收集');
    expect(text).toContain('[新闻一](https://n/1) —— 摘要（收集理由：同一主题）');
    expect(text).toContain('[新闻二](https://n/2)（收集理由：同一主题）');
    expect(text).toMatch(/- \d{2}\/\d{2}\/\d{2}-\d{2}:\d{2}:\d{2} /);
  });

  it('无条目 → null，不建文件', async () => {
    useSettings();
    const vault = new MockVault();
    expect(await collectNews({ vault } as never, [], '日常信息收集', '')).toBeNull();
    expect(vault.files.size).toBe(0);
  });
});
