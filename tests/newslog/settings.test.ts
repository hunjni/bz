// @vitest-environment node
import { describe, it, expect, afterEach } from 'vitest';
import { newslogSettingsSchema, newslogSettingsSnapshot } from '../../src/newslog/settings';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { DEFAULT_SETTINGS } from '../../src/settings';

afterEach(() => setSettingsProvider(() => ({}) as never));

describe('newslog/settings：设置 schema', () => {
  it('三组：新闻源（自绘）/ 抓取（条数 + 启动提示）', () => {
    const schema = newslogSettingsSchema();
    expect(schema.groups.map((g) => g.name)).toEqual(['新闻源', '抓取']);
    const rows = schema.groups.flatMap((g) => g.rows);
    const num = rows.find((r) => r.type === 'number') as any;
    expect(num.binding.key).toBe('newslogPerCategory');
    expect(num.min).toBe(5);
    expect(num.max).toBe(20);
    const toggle = rows.find((r) => r.type === 'toggle') as any;
    expect(toggle.binding.key).toBe('newslogAutoPrompt');
  });

  it('绑定键都已在 DEFAULT_SETTINGS 登记（防契约漂移）', () => {
    const keys = newslogSettingsSchema()
      .groups.flatMap((g) => g.rows)
      .map((r) => (r as any).binding?.key)
      .filter(Boolean);
    for (const k of keys) expect(k in DEFAULT_SETTINGS, `${k} 未登记`).toBe(true);
  });

  it('snapshot 归一：缺省回落内置源 / 10 条 / 提示开', () => {
    setSettingsProvider(() => ({}) as never);
    const snap = newslogSettingsSnapshot();
    expect(snap.sources.length).toBeGreaterThanOrEqual(10);
    expect(snap.perCategory).toBe(10);
    expect(snap.autoPrompt).toBe(true);
    setSettingsProvider(() => ({ newslogPerCategory: 99, newslogAutoPrompt: false }) as never);
    const snap2 = newslogSettingsSnapshot();
    expect(snap2.perCategory).toBe(20);
    expect(snap2.autoPrompt).toBe(false);
  });
});
