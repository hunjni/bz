// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { parseRssXml, decodeXmlEntities } from '../../src/core/rss';

describe('core/rss：RSS / Atom 轻量解析（issue 575）', () => {
  it('RSS 2.0：标题/链接/guid/时间/摘要齐全', () => {
    const xml = `<?xml version="1.0"?><rss><channel>
      <item>
        <title><![CDATA[今日要闻]]></title>
        <link>https://example.com/a</link>
        <guid>g-1</guid>
        <pubDate>Sun, 06 Dec 2026 10:00:00 +0800</pubDate>
        <description><![CDATA[摘要]]></description>
      </item>
    </channel></rss>`;
    expect(parseRssXml(xml)).toEqual([{
      title: '今日要闻',
      link: 'https://example.com/a',
      guid: 'g-1',
      pubDate: 'Sun, 06 Dec 2026 10:00:00 +0800',
      content: '',
      summary: '摘要',
    }]);
  });

  it('Atom：link href 兜底、published / content / summary', () => {
    const xml = `<feed><entry>
      <title>Atom 标题</title>
      <link rel="alternate" href="https://example.com/b"/>
      <id>atom-1</id>
      <published>2026-12-06T10:00:00+08:00</published>
      <content type="html">正文</content>
      <summary>提要</summary>
    </entry></feed>`;
    const [it] = parseRssXml(xml);
    expect(it.link).toBe('https://example.com/b');
    expect(it.guid).toBe('atom-1');
    expect(it.pubDate).toBe('2026-12-06T10:00:00+08:00');
    expect(it.content).toBe('正文');
    expect(it.summary).toBe('提要');
  });

  it('实体解码与 CDATA 外的裸文本', () => {
    expect(decodeXmlEntities('A &amp; B &lt;x&gt; &quot;q&quot; &#39;s&#39; &#x4e2d;')).toBe('A & B <x> "q" \'s\' 中');
    const [it] = parseRssXml('<item><title>A &amp; B</title><link>https://a/?x=1&amp;y=2</link></item>');
    expect(it.title).toBe('A & B');
    expect(it.link).toBe('https://a/?x=1&y=2');
  });

  it('缺标题且缺链接的条目跳过；坏 XML / 空串 → 空数组', () => {
    expect(parseRssXml('<item><description>无题</description></item>')).toEqual([]);
    expect(parseRssXml('not xml')).toEqual([]);
    expect(parseRssXml('')).toEqual([]);
  });
});
