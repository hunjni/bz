/**
 * RSS / Atom 轻量解析（单一实现，ADR-0002：共享层归属 core）。
 *
 * 2026-12-06 自剪藏本 `clipbook/news-fetcher.ts` 原样上收（issue 575）：新闻记录域
 * （newslog）也要拉 RSS，而域间禁止反向静态依赖；剪藏本保留同名 re-export，
 * 现有调用点与测试零改。
 *
 * 口径（逐字沿用，勿凭直觉改）：
 * - 条目块 = `<item>` 或 `<entry>`；标题/链接/guid/时间/正文/摘要六字段，缺标题且缺链接跳过；
 * - 文本节点先 CDATA、再剥标签 + 实体解码；Atom 的 `<link href>` 兜底；
 * - 坏 XML / 空串 → 空数组，不抛。
 */
export interface RssItem {
  title: string;
  link: string;
  guid: string;
  pubDate: string;
  content: string;
  summary: string;
}

/** XML 文本节点解码（CDATA 已剥后的实体回写） */
export function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
}

/** 取标签内文本（先找 CDATA，再回退裸文本 + 实体解码）；无 → null */
function tagText(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  if (!m) return null;
  const cdata = m[1].match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  const raw = cdata ? cdata[1] : m[1].replace(/<[^>]+>/g, '');
  return decodeXmlEntities(raw).trim() || null;
}

/** 轻量解析 RSS/Atom → 条目数组（单条解析失败跳过；坏 XML → 空数组） */
export function parseRssXml(xml: string): RssItem[] {
  const out: RssItem[] = [];
  const blocks = String(xml || '').match(/<(?:item|entry)[\s>][\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const block of blocks) {
    const title = tagText(block, 'title') || '';
    // RSS: <link>text</link>；Atom: <link href="..."/>（可能多个，取第一个带 href 的）
    let link = tagText(block, 'link') || '';
    if (!link) {
      const hrefM = block.match(/<link[^>]*href=["']([^"']+)["']/i);
      link = hrefM ? decodeXmlEntities(hrefM[1]).trim() : '';
    }
    const guid = tagText(block, 'guid') || tagText(block, 'id') || '';
    const pubDate = tagText(block, 'pubDate') || tagText(block, 'published') || tagText(block, 'updated') || '';
    const content = tagText(block, 'content:encoded') || tagText(block, 'content') || '';
    const summary = tagText(block, 'description') || tagText(block, 'summary') || '';
    if (!title && !link) continue;
    out.push({ title, link, guid, pubDate, content, summary });
  }
  return out;
}
