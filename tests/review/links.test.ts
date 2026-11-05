// @vitest-environment node
/**
 * 一级出链收集测试（自 bz fork 移植 2026-11-05，links.ts 纯函数）：
 * 正文 + frontmatter 合并、断链/非 md/重复丢弃。
 */
import { describe, expect, it } from 'vitest';
import { collectOutgoingLinks, type LinkTarget, type LinkResolver } from '../../src/review/links';

const dest = (path: string, ext = 'md'): LinkTarget => ({
  path,
  basename: path.split('/').pop()!.replace(/\.md$/, ''),
  extension: ext,
});

describe('collectOutgoingLinks', () => {
  const resolve: LinkResolver = (link) => {
    if (link === '断链') return null;
    if (link === '附件.png') return dest('附件.png', 'png');
    return dest(`卡片盒/${link}.md`);
  };

  it('正文 links + frontmatterLinks 合并', () => {
    const out = collectOutgoingLinks(
      { links: [{ link: 'A' }], frontmatterLinks: [{ link: 'B' }] },
      'src.md',
      resolve
    );
    expect(out.map((t) => t.path)).toEqual(['卡片盒/A.md', '卡片盒/B.md']);
  });

  it('断链与非 .md 丢弃；解析后重复去重（正文与 frontmatter 指同一篇）', () => {
    const out = collectOutgoingLinks(
      { links: [{ link: 'A' }, { link: '断链' }, { link: '附件.png' }], frontmatterLinks: [{ link: 'A' }] },
      'src.md',
      resolve
    );
    expect(out.map((t) => t.path)).toEqual(['卡片盒/A.md']);
  });

  it('cache 为 null → 空数组', () => {
    expect(collectOutgoingLinks(null, 'src.md', resolve)).toEqual([]);
  });
});
