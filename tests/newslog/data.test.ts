// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  NEWS_CATEGORIES, DEFAULT_NEWS_SOURCES, DEFAULT_PER_CATEGORY, NEWS_WINDOW_MS,
  localDateStr, yesterdayStr, normalizeUrl, normalizeTitle, itemId,
  dedupeItems, withinWindow, sortByTimeDesc, capPerCategory, clampPerCategory,
  groupByCategory, normalizeSources, emptyCache, normalizeCache, cacheUsable,
  type NewsItem,
} from '../../src/newslog/data';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();

function mk(over: Partial<NewsItem> = {}): NewsItem {
  return {
    id: 'x',
    title: '标题',
    url: 'https://example.com/a',
    summary: '',
    source: '源',
    category: '社会',
    publishedAt: NOW - 60_000,
    isYesterday: false,
    ...over,
  };
}

describe('newslog/data：分类与内置源', () => {
  it('六类固定顺序（面板与日记二级标题同源）', () => {
    expect([...NEWS_CATEGORIES]).toEqual(['国内时政', '国际', '财经', '科技', '社会', '生活文化']);
  });

  it('内置源：分类合法、URL 唯一、启用默认、六类都有源', () => {
    expect(DEFAULT_NEWS_SOURCES.length).toBeGreaterThanOrEqual(10);
    const urls = new Set<string>();
    for (const s of DEFAULT_NEWS_SOURCES) {
      expect(s.name.trim()).not.toBe('');
      expect(s.url).toMatch(/^https?:\/\//);
      expect(NEWS_CATEGORIES).toContain(s.category);
      expect(urls.has(normalizeUrl(s.url))).toBe(false);
      urls.add(normalizeUrl(s.url));
    }
    for (const c of NEWS_CATEGORIES) {
      expect(DEFAULT_NEWS_SOURCES.some((s) => s.category === c), `分类 ${c} 无内置源`).toBe(true);
    }
    expect(DEFAULT_PER_CATEGORY).toBe(10);
  });

  it('normalizeSources：空/非法回落内置表；坏条目丢弃；同 URL 去重', () => {
    expect(normalizeSources([]).length).toBe(DEFAULT_NEWS_SOURCES.length);
    expect(normalizeSources(null).length).toBe(DEFAULT_NEWS_SOURCES.length);
    const out = normalizeSources([
      { name: 'A', url: 'https://a.com/feed', category: '科技' },
      { name: 'A2', url: 'https://a.com/feed/', category: '科技' },
      { name: '', url: 'https://b.com', category: '社会' },
      { name: 'C', url: 'https://c.com', category: '瞎编' },
      { name: 'D', url: 'https://d.com', category: '国际', enabled: false },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0].name).toBe('A');
    expect(out[1].enabled).toBe(false);
  });
});

describe('newslog/data：URL / 去重 / 窗口 / 截断', () => {
  it('normalizeUrl 去 fragment、跟踪参数与尾斜杠', () => {
    expect(normalizeUrl('https://a.com/x/?utm_source=wx&utm_medium=1&id=2#top')).toBe('https://a.com/x?id=2');
    expect(normalizeUrl('https://a.com/')).toBe('https://a.com/');
    expect(normalizeUrl('not a url')).toBe('not a url');
  });

  it('normalizeTitle 压空白并小写', () => {
    expect(normalizeTitle('  A   B ')).toBe('a b');
  });

  it('dedupeItems：同 URL（规范化后）与同标题只留先到的一条', () => {
    const items = [
      mk({ id: '1', url: 'https://a.com/x', title: '新闻一' }),
      mk({ id: '2', url: 'https://a.com/x/?utm_source=z', title: '新闻一（转）' }),
      mk({ id: '3', url: 'https://b.com/y', title: ' 新闻一 ' }),
      mk({ id: '4', url: 'https://c.com/z', title: '新闻二' }),
      mk({ id: '5', url: '', title: '' }),
    ];
    expect(dedupeItems(items).map((i) => i.id)).toEqual(['1', '4']);
  });

  it('withinWindow：24h 内保留，超窗/未来过远丢弃；sortByTimeDesc 倒序', () => {
    const items = [
      mk({ id: 'old', publishedAt: NOW - NEWS_WINDOW_MS - 1 }),
      mk({ id: 'ok', publishedAt: NOW - 60_000 }),
      mk({ id: 'future', publishedAt: NOW + 11 * 60 * 1000 }),
      mk({ id: 'bad', publishedAt: NaN }),
    ];
    expect(withinWindow(items, NOW).map((i) => i.id)).toEqual(['ok']);
    expect(sortByTimeDesc([
      mk({ id: 'a', publishedAt: 1 }), mk({ id: 'b', publishedAt: 3 }), mk({ id: 'c', publishedAt: 2 }),
    ]).map((i) => i.id)).toEqual(['b', 'c', 'a']);
  });

  it('capPerCategory：每类上限，类别间独立', () => {
    const items = [
      mk({ id: 's1', category: '社会', publishedAt: 5 }),
      mk({ id: 's2', category: '社会', publishedAt: 4 }),
      mk({ id: 's3', category: '社会', publishedAt: 3 }),
      mk({ id: 't1', category: '科技', publishedAt: 2 }),
    ];
    expect(capPerCategory(items, 2).map((i) => i.id)).toEqual(['s1', 's2', 't1']);
    expect(clampPerCategory(1)).toBe(5);
    expect(clampPerCategory(99)).toBe(20);
    expect(clampPerCategory('x')).toBe(10);
  });

  it('groupByCategory：固定六类顺序，空类也返回', () => {
    const groups = groupByCategory([mk({ category: '科技' })]);
    expect(groups.map((g) => g.category)).toEqual([...NEWS_CATEGORIES]);
    expect(groups.find((g) => g.category === '科技')!.items).toHaveLength(1);
    expect(groups.find((g) => g.category === '社会')!.items).toHaveLength(0);
  });

  it('日期：本地日与前一天', () => {
    expect(localDateStr(NOW)).toBe('2026-12-06');
    expect(yesterdayStr(NOW)).toBe('2026-12-05');
  });

  it('itemId 稳定（同 URL 不同跟踪参数同 id）', () => {
    expect(itemId('https://a.com/x?utm_source=1', 't')).toBe(itemId('https://a.com/x', 't'));
  });
});

describe('newslog/data：缓存归一', () => {
  it('坏数据 → 空缓存；条目坏字段丢弃', () => {
    expect(normalizeCache(null)).toEqual(emptyCache());
    expect(normalizeCache('x')).toEqual(emptyCache());
    const c = normalizeCache({
      fetchedAt: 123,
      date: '2026-12-06',
      items: [
        mk({ id: 'ok' }),
        { id: 'bad', title: '缺分类/时间' },
        null,
      ],
    });
    expect(c.fetchedAt).toBe(123);
    expect(c.items.map((i) => i.id)).toEqual(['ok']);
  });

  it('cacheUsable：仅当天且抓过', () => {
    expect(cacheUsable({ ...emptyCache(), date: '2026-12-06', fetchedAt: 1 }, NOW)).toBe(true);
    expect(cacheUsable({ ...emptyCache(), date: '2026-12-05', fetchedAt: 1 }, NOW)).toBe(false);
    expect(cacheUsable({ ...emptyCache(), date: '2026-12-06', fetchedAt: 0 }, NOW)).toBe(false);
  });
});
