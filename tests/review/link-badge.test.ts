/**
 * 复习双链徽章（ADR-0298）：命中/别名跳过/嵌入跳过/不在计划/幂等/快照就地刷新/开关/
 * 实时预览外壳（无内层 <a> 的 .cm-hmd-internal-link）补挂。
 * 徽章不插节点：链上写 data-bz-badge / data-bz-state，显示交给 CSS ::after。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { resetObsidianMocks } from '../mock-obsidian-entry';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import {
  decorateReviewLinks,
  setReviewBadgeSnapshot,
  isAliasLink,
  linkpathOf,
  __resetReviewLinkBadgesForTests,
} from '../../src/review/link-badge';
import type { ReviewItem } from '../../src/review/data';

const PATH = '卡片盒/A.md';

function item(over: Partial<ReviewItem> = {}): ReviewItem {
  return {
    id: 'r1', filePath: PATH, name: 'A', reviewStart: '2026-10-01T00:00:00.000Z',
    stage: 1, phase: 'ladder', stability: 1, difficulty: 0.3,
    reviewHistory: [], totalReviews: 1, averageConfidence: 0,
    // 票 565 拆弹：原写死 2026-12-01T00:00Z，真实时钟跨过该时刻后 linkBadgeState
    // （内部 now=new Date()）把 is-new 判成 is-overdue——到期日改相对未来，与运行日期解耦
    nextReviewDate: new Date(Date.now() + 7 * 86400e3).toISOString(), lastReviewed: null, lastDifficulty: null,
    completed: false, round: 1, roundPending: false,
    ...over,
  };
}

/** mock app：补 metadataCache.getFirstLinkpathDest（linktext → vault 路径） */
function makeBadgeApp(map: Record<string, string>) {
  const vault = new MockVault();
  vault.files.set(PATH, '正文');
  const app: any = mockAppWithVault(vault);
  app.metadataCache.getFirstLinkpathDest = (linkpath: string) => {
    const p = map[linkpath];
    return p ? { path: p } : null;
  };
  setApp(app);
  __resetReviewLinkBadgesForTests(app);
  return app;
}

function mount(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

const badgeOf = (root: ParentNode) => root.querySelector('[data-bz-badge]') as HTMLElement | null;

beforeEach(() => {
  resetObsidianMocks();
  setApp(null as any);
  setSettingsProvider(() => ({} as any));
  document.body.innerHTML = '';
  __resetReviewLinkBadgesForTests(null);
});

describe('isAliasLink / linkpathOf', () => {
  it('普通链、标题链不算别名；自定义显示文本算别名', () => {
    expect(isAliasLink('A', 'A')).toBe(false);
    expect(isAliasLink('A > 小节', 'A#小节')).toBe(false);
    expect(isAliasLink('我的叫法', 'A')).toBe(true);
    expect(isAliasLink('folder/A', 'folder/A')).toBe(false);
  });

  it('linkpath 去标题锚点/别名分隔', () => {
    expect(linkpathOf('A#小节')).toBe('A');
    expect(linkpathOf('A|别名')).toBe('A');
  });
});

describe('decorateReviewLinks', () => {
  it('指向计划条目的双链挂徽章（2/1 + is-new）', () => {
    makeBadgeApp({ A: PATH });
    setReviewBadgeSnapshot([item()]);
    const el = mount('<p><a class="internal-link" data-href="A">A</a></p>');
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    const anchor = badgeOf(el);
    expect(anchor).not.toBeNull();
    expect(anchor!.getAttribute('data-bz-badge')).toBe('2/1');
    expect(anchor!.getAttribute('data-bz-state')).toBe('is-new');
    expect(anchor!.getAttribute('data-bz-review-path')).toBe(PATH);
    // 不插节点、不改链接文本
    expect(el.querySelectorAll('.bz-rv-link-badge').length).toBe(0);
    expect(el.querySelector('a')!.textContent).toBe('A');
    expect(el.querySelector('a')!.getAttribute('data-bz-src')).toBe('B.md');
  });

  it('别名链 / 嵌入链 / 不在计划 / 断链 一律不标', () => {
    makeBadgeApp({ A: PATH, B: '卡片盒/B.md' });
    setReviewBadgeSnapshot([item()]);
    const el = mount(
      '<p><a class="internal-link" data-href="A">我的叫法</a></p>' +
      '<span class="internal-embed"><a class="internal-link" data-href="A">A</a></span>' +
      '<p><a class="internal-link" data-href="B">B</a></p>' +
      '<p><a class="internal-link" data-href="不存在">不存在</a></p>'
    );
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    expect(el.querySelectorAll('[data-bz-badge]')).toHaveLength(0);
  });

  it('幂等：同一块重复装饰只留一枚', () => {
    makeBadgeApp({ A: PATH });
    setReviewBadgeSnapshot([item({ round: 2, stage: 4 })]);
    const el = mount('<p><a class="internal-link" data-href="A">A</a></p>');
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    expect(el.querySelectorAll('[data-bz-badge]')).toHaveLength(1);
    expect(badgeOf(el)!.getAttribute('data-bz-badge')).toBe('5/2');
  });

  it('开关关闭 → 不装饰', () => {
    makeBadgeApp({ A: PATH });
    setSettingsProvider(() => ({ reviewLinkBadge: false } as any));
    setReviewBadgeSnapshot([item()]);
    const el = mount('<p><a class="internal-link" data-href="A">A</a></p>');
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    expect(badgeOf(el)).toBeNull();
  });

  it('快照晚到：渲染时先记源路径，快照到达后扫屏补挂', () => {
    makeBadgeApp({ A: PATH });
    const el = mount('<p><a class="internal-link" data-href="A">A</a></p>');
    decorateReviewLinks(el, { sourcePath: 'B.md' }); // 快照此时为空
    expect(badgeOf(el)).toBeNull();
    expect(el.querySelector('a')!.getAttribute('data-bz-src')).toBe('B.md');
    setReviewBadgeSnapshot([item()]); // 快照晚到 → 扫屏用渲染时记下的源路径解析
    expect(badgeOf(el)!.getAttribute('data-bz-badge')).toBe('2/1');
  });
});

describe('实时预览外壳（无内层 <a>）', () => {
  it('只给 .cm-hmd-internal-link + data-href 也能补挂', () => {
    makeBadgeApp({ A: PATH });
    const el = mount('<span class="cm-hmd-internal-link" data-href="A">A</span>');
    setReviewBadgeSnapshot([item()]); // 触发扫屏
    const span = el.querySelector('.cm-hmd-internal-link') as HTMLElement;
    expect(span.getAttribute('data-bz-badge')).toBe('2/1');
  });

  it('外壳没有 data-href 时退回显示文本解析；别名文本解析不到则不标', () => {
    makeBadgeApp({ A: PATH });
    const el = mount('<span class="cm-hmd-internal-link">A</span><span class="cm-hmd-internal-link">我的叫法</span>');
    setReviewBadgeSnapshot([item()]);
    const spans = el.querySelectorAll('.cm-hmd-internal-link');
    expect(spans[0].getAttribute('data-bz-badge')).toBe('2/1');
    expect(spans[1].hasAttribute('data-bz-badge')).toBe(false);
  });
});

describe('快照刷新', () => {
  it('评级/重置后徽章就地更新；移出计划后摘除', () => {
    makeBadgeApp({ A: PATH });
    setReviewBadgeSnapshot([item()]);
    const el = mount('<p><a class="internal-link" data-href="A">A</a></p>');
    decorateReviewLinks(el, { sourcePath: 'B.md' });
    expect(badgeOf(el)!.getAttribute('data-bz-badge')).toBe('2/1');

    // 第 2 轮开始且未复习 → */2
    setReviewBadgeSnapshot([item({ round: 2, roundPending: true, stage: 0 })]);
    expect(badgeOf(el)!.getAttribute('data-bz-badge')).toBe('*/2');

    // 移出复习计划 → 属性摘除
    setReviewBadgeSnapshot([]);
    expect(document.querySelector('[data-bz-badge]')).toBeNull();
  });
});
