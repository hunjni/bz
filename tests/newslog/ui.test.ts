// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { renderNewslogBody } from '../../src/newslog/ui';
import type { NewsItem } from '../../src/newslog/data';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();

function mk(over: Partial<NewsItem>): NewsItem {
  return {
    id: 'x', title: '标题', url: 'https://example.com/a', summary: '摘要',
    source: '中新网', category: '社会', publishedAt: NOW, isYesterday: false,
    ...over,
  };
}

describe('newslog/ui：候选列表渲染', () => {
  it('六类分组只显示有内容的组；每行一个复选框', () => {
    const body = document.createElement('div');
    renderNewslogBody(body, [
      mk({ id: '1', title: '社会一', category: '社会' }),
      mk({ id: '2', title: '科技一', category: '科技', url: 'https://t/1' }),
    ], { emptyText: '空', onCollect: () => {} });
    const names = Array.from(body.querySelectorAll('.bz-newslog-group-name')).map((n) => n.textContent);
    expect(names).toEqual(['科技', '社会']); // 固定顺序：科技在生活文化前、社会后
    expect(body.querySelectorAll('.bz-newslog-check')).toHaveLength(2);
    expect(body.querySelectorAll('.bz-newslog-collect-one')).toHaveLength(2);
  });

  it('空列表显示空态文案', () => {
    const body = document.createElement('div');
    renderNewslogBody(body, [], { emptyText: '今天没有候选' });
    expect(body.textContent).toContain('今天没有候选');
  });

  it('勾选态与收集按钮：点击复选框/行触发 onToggle，点收集只触发 onCollect', () => {
    const onToggle = vi.fn();
    const onCollect = vi.fn();
    const body = document.createElement('div');
    const item = mk({ id: '1', title: '一条' });
    renderNewslogBody(body, [item], { emptyText: '', selected: new Set(), onToggle, onCollect });

    const box = body.querySelector<HTMLInputElement>('.bz-newslog-check')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(onToggle).toHaveBeenCalledWith('1', true);

    const row = body.querySelector<HTMLElement>('.bz-newslog-item')!;
    row.click();
    expect(onToggle).toHaveBeenCalledTimes(2);

    body.querySelector<HTMLButtonElement>('.bz-newslog-collect-one')!.click();
    expect(onCollect).toHaveBeenCalledWith(item);
    expect(onToggle).toHaveBeenCalledTimes(2); // 收集按钮不冒泡成勾选
  });

  it('已收集标记与选中态', () => {
    const body = document.createElement('div');
    renderNewslogBody(body, [mk({ id: '1' })], {
      emptyText: '', selected: new Set(['1']), collected: new Set(['1']),
    });
    expect(body.querySelector('.bz-newslog-item')!.classList.contains('is-selected')).toBe(true);
    expect(body.querySelector('.bz-newslog-collected')!.textContent).toBe('已收集');
  });
});
