// @vitest-environment node
import { describe, it, expect, afterEach, vi } from 'vitest';
import { startupNewslogPrompt } from '../../src/newslog/startup';
import { DIARY_DIRECTORY } from '../../src/diary/config';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { MockVault } from '../mock-vault';
import { storageFile } from '../../src/core/storage';

const NOW = new Date(2026, 11, 6, 12, 0, 0).getTime();
const STORAGE = storageFile('newslog.json');
const TODAY = `${DIARY_DIRECTORY}/2026-12-06.md`;

function rss(items: string): string {
  return `<?xml version="1.0"?><rss><channel><item><title>${items}</title><link>https://n/1</link><pubDate>${new Date(NOW - 1000).toUTCString()}</pubDate></item></channel></rss>`;
}

function useSettings(extra: Record<string, unknown> = {}): void {
  setSettingsProvider(() => ({
    storagePath: '.obsidian/plugins/bz/storage',
    newslogAutoPrompt: true,
    ...extra,
  }) as never);
}

afterEach(() => setSettingsProvider(() => ({}) as never));

describe('newslog/startup：启动补抓', () => {
  it('抓到候选 → 写缓存并弹「去勾选」通知', async () => {
    useSettings();
    const vault = new MockVault();
    vault.dirs.add('.obsidian/plugins/bz/storage');
    const notifyFn = vi.fn();
    const httpGet = vi.fn(async () => rss('今日一条'));
    await startupNewslogPrompt({ vault } as never, { now: NOW, httpGet, notifyFn });
    expect(httpGet.mock.calls.length).toBeGreaterThan(0);
    expect(vault.files.get(STORAGE)).toContain('今日一条');
    expect(notifyFn).toHaveBeenCalledTimes(1);
    expect(notifyFn.mock.calls[0][0]).toContain('今日新闻已就绪');
    const opts = notifyFn.mock.calls[0][1] as any;
    expect(opts.action.label).toBe('去勾选');
  });

  it('当天已抓过（缓存可用）→ 不重复抓、不提示', async () => {
    useSettings();
    const vault = new MockVault();
    vault.dirs.add('.obsidian/plugins/bz/storage');
    const httpGet = vi.fn(async () => rss('今日一条'));
    await startupNewslogPrompt({ vault } as never, { now: NOW, httpGet, notifyFn: () => {} });
    const calls = httpGet.mock.calls.length;
    const notifyFn = vi.fn();
    await startupNewslogPrompt({ vault } as never, { now: NOW + 60_000, httpGet, notifyFn });
    expect(httpGet).toHaveBeenCalledTimes(calls);
    expect(notifyFn).not.toHaveBeenCalled();
  });

  it('今天日记已有新闻 → 不抓；**只有昨天有** → 照抓', async () => {
    useSettings();
    const vault = new MockVault();
    vault.dirs.add('.obsidian/plugins/bz/storage');
    vault.files.set(TODAY, [
      '# 新闻联播内容记录',
      '## 社会',
      '- [已记](https://x/1) —— x',
    ].join('\n'));
    const httpGet = vi.fn(async () => rss('今日一条'));
    const notifyFn = vi.fn();
    await startupNewslogPrompt({ vault } as never, { now: NOW, httpGet, notifyFn });
    expect(httpGet).not.toHaveBeenCalled();
    expect(notifyFn).not.toHaveBeenCalled();

    // 只有昨天有新闻：今天的补抓照常跑（ADR-0309 决策 8 的「当天」口径）
    const vault2 = new MockVault();
    vault2.dirs.add('.obsidian/plugins/bz/storage');
    vault2.files.set(`${DIARY_DIRECTORY}/2026-12-05.md`, [
      '# 新闻联播内容记录',
      '## 社会',
      '- [昨天记的](https://y/1) —— x',
    ].join('\n'));
    const httpGet2 = vi.fn(async () => rss('今日一条'));
    const notifyFn2 = vi.fn();
    await startupNewslogPrompt({ vault: vault2 } as never, { now: NOW, httpGet: httpGet2, notifyFn: notifyFn2 });
    expect(httpGet2.mock.calls.length).toBeGreaterThan(0);
    expect(notifyFn2).toHaveBeenCalledTimes(1);
  });

  it('提示关闭 / 全源失败 → 静默不动', async () => {
    useSettings({ newslogAutoPrompt: false });
    const vault = new MockVault();
    const httpGet = vi.fn(async () => null);
    const notifyFn = vi.fn();
    await startupNewslogPrompt({ vault } as never, { now: NOW, httpGet, notifyFn });
    expect(httpGet).not.toHaveBeenCalled();

    useSettings();
    const vault2 = new MockVault();
    vault2.dirs.add('.obsidian/plugins/bz/storage');
    await startupNewslogPrompt({ vault: vault2 } as never, { now: NOW, httpGet, notifyFn });
    expect(httpGet).toHaveBeenCalled();
    expect(notifyFn).not.toHaveBeenCalled();
  });
});
