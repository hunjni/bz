// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import {
  NEWS_HEADING, locateNewsSection, collectDiaryNewsKeys, diaryKeyOf,
  newsDiaryLine, appendNewsToDiary, readExistingNewsKeys, writeNewsToDiary,
} from '../../src/newslog/diary-write';
import { DIARY_DIRECTORY } from '../../src/diary/config';
import { setApp } from '../../src/core/app';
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

afterEach(() => setApp(null as never));

describe('newslog/diary-write：小节定位与去重键', () => {
  it('标题层级无关；小节到下一个同级或更高级标题为止', () => {
    const text = ['# 睡眠', '- 起床', '# 新闻联播内容记录', '## 社会', '- A', '### 子标题不算结束', '- B', '# 随笔', 'x'].join('\n');
    const lines = text.split('\n');
    const sec = locateNewsSection(lines)!;
    expect(sec.start).toBe(2);
    expect(sec.end).toBe(7); // # 随笔
    expect(collectDiaryNewsKeys(text).has('title:a')).toBe(true);
    expect(collectDiaryNewsKeys(text).has('title:b')).toBe(true);
  });

  it('无小节 → null；键提取按 URL 规范化 + 标题', () => {
    expect(locateNewsSection(['# 随笔', '- x'])).toBeNull();
    const text = [
      '# 新闻联播内容记录',
      '## 国内时政',
      '- [标题一](https://a.com/x?utm_source=w) —— 摘要',
      '- 无链接标题 —— 摘要（来源：某源）',
    ].join('\n');
    const keys = collectDiaryNewsKeys(text);
    expect(keys.has('url:https://a.com/x')).toBe(true);
    expect(keys.has('title:标题一')).toBe(true);
    expect(keys.has('title:无链接标题')).toBe(true);
  });

  it('diaryKeyOf：URL 优先，无 URL 用标题', () => {
    expect(diaryKeyOf(mk({ url: 'https://a.com/x/' , title: 'T' }))).toBe('url:https://a.com/x');
    expect(diaryKeyOf(mk({ url: '', title: ' 标 题 ' }))).toBe('title:标 题');
  });
});

describe('newslog/diary-write：插入与格式', () => {
  it('已有分类追加到块尾，其他分类与其他小节一字不动', () => {
    const src = [
      '# 新闻联播内容记录',
      '## 国内时政',
      '- [旧闻](https://old/1) —— 旧摘要',
      '',
      '## 国际',
      '- [旧国际](https://old/2) —— 旧',
      '',
      '# 随笔',
      '自己的字',
    ].join('\n');
    const out = appendNewsToDiary(src, [
      mk({ id: 'a', category: '国内时政', title: '新时政', url: 'https://n/1' }),
      mk({ id: 'b', category: '国际', title: '新国际', url: 'https://n/2' }),
    ]);
    expect(out.added).toBe(2);
    const lines = out.content.split('\n');
    expect(lines).toContain('- [新时政](https://n/1) —— 摘要');
    expect(lines).toContain('- [新国际](https://n/2) —— 摘要');
    const essayAt = lines.indexOf('# 随笔');
    expect(lines[essayAt + 1]).toBe('自己的字');
    expect(out.content).toContain('旧摘要');
  });

  it('缺失分类按固定六类顺序插到后面的分类之前', () => {
    const src = ['# 新闻联播内容记录', '## 科技', '- [科技旧](https://t/1) —— x'].join('\n');
    const out = appendNewsToDiary(src, [mk({ category: '国际', title: '国际新', url: 'https://i/1' })]);
    const lines = out.content.split('\n');
    expect(lines.indexOf('## 国际')).toBeLessThan(lines.indexOf('## 科技'));
    expect(lines[lines.indexOf('## 国际') + 1]).toBe('');
    expect(lines[lines.indexOf('## 国际') + 2]).toBe('- [国际新](https://i/1) —— 摘要');
  });

  it('无小节 → 文末新建，六类块完整', () => {
    const src = ['# 随笔', '一段字'].join('\n');
    const out = appendNewsToDiary(src, [
      mk({ category: '科技', title: '科技一', url: 'https://k/1' }),
      mk({ category: '社会', title: '社会一', url: 'https://s/1' }),
    ]);
    expect(out.content.startsWith(src)).toBe(true);
    expect(out.content).toContain(NEWS_HEADING);
    const lines = out.content.split('\n');
    expect(lines.indexOf('## 科技')).toBeLessThan(lines.indexOf('## 社会'));
  });

  it('去重：同 URL（跟踪参数）/同标题 / 外部键都跳过', () => {
    const src = [
      '# 新闻联播内容记录',
      '## 社会',
      '- [已在](https://a.com/x) —— x',
    ].join('\n');
    const out = appendNewsToDiary(src, [
      mk({ id: '1', title: '已在', url: 'https://a.com/x?utm_source=z' }),
      mk({ id: '2', title: '已在', url: 'https://other' }),
      mk({ id: '3', title: '昨天记过', url: 'https://y/1' }),
      mk({ id: '4', title: '新的', url: 'https://n/1' }),
    ], new Set(['title:昨天记过']));
    expect(out.added).toBe(1);
    expect(out.skipped).toBe(3);
    expect(out.content).toContain('新的');
  });

  it('无 URL 条目降级为「标题 —— 摘要（来源）」', () => {
    expect(newsDiaryLine(mk({ url: '', title: '口述', summary: '一句', source: '某源' }))).toBe('- 口述 —— 一句（来源：某源）');
    expect(newsDiaryLine(mk({ url: '', title: '口述', summary: '', source: '某源' }))).toBe('- 口述（来源：某源）');
    expect(newsDiaryLine(mk({ url: 'https://a/1', title: 'A[B]', summary: '' }))).toBe('- [AB](https://a/1)');
  });

  it('同日重复写入幂等（第二轮 added=0）', () => {
    const first = appendNewsToDiary('', [mk({ title: '同一条', url: 'https://same/1' })]);
    const second = appendNewsToDiary(first.content, [mk({ title: '同一条', url: 'https://same/1' })]);
    expect(first.added).toBe(1);
    expect(second.added).toBe(0);
    expect(second.content).toBe(first.content);
  });
});

describe('newslog/diary-write：写盘薄壳', () => {
  it('写入当天日文件；前一天同名条目跳过', async () => {
    const vault = new MockVault();
    setApp({ vault } as never);
    const prev = `${DIARY_DIRECTORY}/2026-12-05.md`;
    vault.files.set(prev, [
      '# 新闻联播内容记录',
      '## 社会',
      '- [昨天记过](https://y/1) —— x',
    ].join('\n'));
    const today = `${DIARY_DIRECTORY}/2026-12-06.md`;
    vault.files.set(today, ['# 随笔', ''].join('\n'));

    const res = await writeNewsToDiary({ vault } as never, [
      mk({ id: '1', title: '昨天记过', url: 'https://y/1' }),
      mk({ id: '2', title: '今天新的', url: 'https://t/1' }),
    ], NOW);

    expect(res.added).toBe(1);
    expect(res.skipped).toBe(1);
    const text = vault.files.get(today)!;
    expect(text).toContain('# 新闻联播内容记录');
    expect(text).toContain('今天新的');
    expect(text).not.toContain('昨天记过');

    const keys = await readExistingNewsKeys({ vault } as never, NOW);
    expect(keys.has('url:https://t/1')).toBe(true);
    expect(keys.has('url:https://y/1')).toBe(true);
  });

  it('当天日文件缺失 → 按模板铺骨架再写入', async () => {
    const vault = new MockVault();
    setApp({ vault } as never);
    await writeNewsToDiary({ vault } as never, [mk({ title: '第一条', url: 'https://f/1' })], NOW);
    const text = vault.files.get(`${DIARY_DIRECTORY}/2026-12-06.md`)!;
    expect(text).toContain('card_type: 日记');
    expect(text).toContain('新闻联播内容记录');
    expect(text).toContain('第一条');
  });
});
