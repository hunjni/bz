// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  plainText, toNewsItem, buildCandidates, fetchFromSources,
  type NewsHttpGet, type SourceFetchResult,
} from '../../src/newslog/fetch';
import { NEWS_WINDOW_MS, type NewsSource } from '../../src/newslog/data';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();
const FEED: NewsSource = { name: '测试源', url: 'https://feed.example/rss', category: '财经' };

function rss(items: string): string {
  return `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
}

function itemXml(title: string, link: string, pub: string, desc = ''): string {
  return `<item><title><![CDATA[${title}]]></title><link>${link}</link><pubDate>${pub}</pubDate><description><![CDATA[${desc}]]></description></item>`;
}

const iso = (ts: number): string => new Date(ts).toUTCString();

describe('newslog/fetch：文本与单条映射', () => {
  it('plainText：剥标签/脚本、解实体、压空白、截断', () => {
    expect(plainText('<p>A &amp; <b>B</b></p><script>x</script>')).toBe('A & B');
    expect(plainText('x'.repeat(100), 10)).toBe(`${'x'.repeat(10)}…`);
  });

  it('toNewsItem：窗口内保留并标昨日；超窗/未来过远/坏时间丢弃', () => {
    const today = toNewsItem(FEED, {
      title: '今天的新闻', link: 'https://a.com/1', guid: '', pubDate: iso(NOW - 3600_000), content: '', summary: '摘要',
    }, NOW)!;
    expect(today.isYesterday).toBe(false);
    expect(today.category).toBe('财经');
    expect(today.summary).toBe('摘要');

    const yest = toNewsItem(FEED, {
      title: '昨晚的新闻', link: 'https://a.com/2', guid: '', pubDate: iso(NOW - 20 * 3600_000), content: '', summary: '',
    }, NOW)!;
    expect(yest.isYesterday).toBe(true);

    expect(toNewsItem(FEED, {
      title: '太旧', link: 'https://a.com/3', guid: '', pubDate: iso(NOW - NEWS_WINDOW_MS - 1), content: '', summary: '',
    }, NOW)).toBeNull();
    expect(toNewsItem(FEED, {
      title: '无日期', link: 'https://a.com/4', guid: '', pubDate: '', content: '', summary: '',
    }, NOW)).toBeNull();
  });

  it('摘要与标题相同 → 留空；缺链接用 guid', () => {
    const it = toNewsItem(FEED, {
      title: '同文', link: '', guid: 'https://a.com/g', pubDate: iso(NOW), content: '', summary: '同文',
    }, NOW)!;
    expect(it.url).toBe('https://a.com/g');
    expect(it.summary).toBe('');
  });
});

describe('newslog/fetch：候选聚合', () => {
  it('多源合并 → 24h → 倒序 → 去重 → 每类截断', () => {
    const feedA: NewsSource = { name: 'A', url: 'https://a/rss', category: '社会' };
    const feedB: NewsSource = { name: 'B', url: 'https://b/rss', category: '科技' };
    const ok: SourceFetchResult[] = [
      { feed: feedA, xml: rss([
        itemXml('社会一', 'https://s/1', iso(NOW - 2000)),
        itemXml('社会一', 'https://s/1?utm_source=x', iso(NOW - 2500)),
        itemXml('社会二', 'https://s/2', iso(NOW - 3000)),
        itemXml('社会三', 'https://s/3', iso(NOW - 4000)),
        itemXml('太旧', 'https://s/9', iso(NOW - NEWS_WINDOW_MS - 1)),
      ].join('')) },
      { feed: feedB, xml: rss(itemXml('科技一', 'https://t/1', iso(NOW - 500))) },
      { feed: { ...feedA, name: '坏源' }, xml: null },
    ];
    const items = buildCandidates(ok, NOW, 2);
    expect(items.map((i) => i.title)).toEqual(['科技一', '社会一', '社会二']);
    expect(items.find((i) => i.title === '社会一')!.source).toBe('A');
  });

  it('全部坏 XML → 空候选（不抛）', () => {
    const items = buildCandidates([{ feed: FEED, xml: 'not xml' }], NOW, 10);
    expect(items).toEqual([]);
  });
});

describe('newslog/fetch：抓取编排', () => {
  it('单源失败不拖垮其他源；统计失败名与成功数', async () => {
    const xml = rss(itemXml('一条', 'https://n/1', iso(NOW - 1000)));
    const httpGet: NewsHttpGet = async (url) => (url.includes('bad') ? null : xml);
    const sources: NewsSource[] = [
      { name: '好源', url: 'https://good/rss', category: '国际' },
      { name: '坏源', url: 'https://bad/rss', category: '国际' },
      { name: '停用源', url: 'https://off/rss', category: '国际', enabled: false },
    ];
    const res = await fetchFromSources(sources, httpGet, NOW, 10);
    expect(res.succeeded).toBe(1);
    expect(res.failed).toEqual(['坏源']);
    expect(res.items).toHaveLength(1);
  });

  it('全部失败 → 空候选 + 全部失败名', async () => {
    const sources: NewsSource[] = [{ name: 'A', url: 'https://a', category: '社会' }];
    const res = await fetchFromSources(sources, async () => null, NOW, 10);
    expect(res.succeeded).toBe(0);
    expect(res.items).toEqual([]);
    expect(res.failed).toEqual(['A']);
  });
});
