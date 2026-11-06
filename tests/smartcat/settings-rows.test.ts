// @vitest-environment node
/**
 * 票 2 设置融合 schema 契约测试：小橘设置页三行新行——
 *  - 「电源」组「启用小橘」（直绑 smartcatEnabled，缺省关；2026-10-29 撤下的一行经拍板恢复进域页）；
 *  - 「记忆来源」组「读取笔记库」（bindConfig noteSource + onChange 回调——关=清空笔记记忆库，
 *    对账入口 smartcatNoteSourceChanged）；
 *  - 「记忆来源」组「禁止读取目录」（multi path 行，写回 settings 归一 + 回调，对账入口
 *    smartcatExcludedDirectoriesChanged）。
 * 语义自 bz（票 103 电源 / 票 307 ADR-0134）融合移植。
 */
import { describe, it, expect } from 'vitest';
import { smartcatSettingsSchema } from '../../src/smartcat/ui';
import { setSettingsProvider, setSettingsSaver } from '../../src/core/settings-provider';
import { DEFAULT_SETTINGS } from '../../src/settings';

function build(hooks: { onNoteSourceChanged?: (on: boolean) => void; onExcludedDirectoriesChanged?: () => void } = {}) {
  const config: any = { noteSource: true };
  const settings: any = { smartcatExcludedDirectories: ['我的/日记', '私密'], smartcatEnabled: false };
  setSettingsProvider(() => settings);
  setSettingsSaver(async () => {});
  const schema = smartcatSettingsSchema({
    getConfig: () => config,
    saveConfig: async () => {},
    settingsKeys: { enabled: false },
    onNoteSourceChanged: hooks.onNoteSourceChanged,
    onExcludedDirectoriesChanged: hooks.onExcludedDirectoriesChanged,
  });
  return { schema, config, settings };
}

function rowOf(schema: ReturnType<typeof smartcatSettingsSchema>, name: string): any {
  for (const g of schema.groups) {
    const row = g.rows.find((r) => (r as { name?: string }).name === name);
    if (row) return row;
  }
  throw new Error(`小橘设置页缺行：${name}`);
}

describe('小橘设置页三行（票 2 设置融合）', () => {
  it('电源组：「启用小橘」toggle 直绑 smartcatEnabled，组排最前', () => {
    const { schema } = build();
    expect(schema.groups[0].name).toBe('电源');
    const row = rowOf(schema, '启用小橘');
    expect(row.type).toBe('toggle');
    expect(row.binding.key).toBe('smartcatEnabled');
  });

  it('缺省口径：DEFAULT_SETTINGS.smartcatEnabled === false、smartcatExcludedDirectories 为空', () => {
    expect(DEFAULT_SETTINGS.smartcatEnabled).toBe(false);
    expect(DEFAULT_SETTINGS.smartcatExcludedDirectories).toEqual([]);
  });

  it('读取笔记库：绑定 config.noteSource，翻转写入并触发回调', () => {
    const seen: boolean[] = [];
    const { schema, config } = build({ onNoteSourceChanged: (on) => seen.push(on) });
    const row = rowOf(schema, '读取笔记库');
    expect(row.type).toBe('toggle');
    row.binding.set(false);
    expect(config.noteSource).toBe(false);
    row.onChange?.(false);
    expect(seen).toEqual([false]);
  });

  it('禁止读取目录：get 归一读 settings，onChange 写回去重 + 触发回调', () => {
    let fired = 0;
    const { schema, settings } = build({ onExcludedDirectoriesChanged: () => { fired++; } });
    const row = rowOf(schema, '禁止读取目录');
    expect(row.type).toBe('path');
    expect(row.binding.get()).toEqual(['我的/日记', '私密']);
    row.onChange(['私密', '私密', '']); // normalizeMemoryDirectories 去重；'' 保留为库根
    expect(settings.smartcatExcludedDirectories).toEqual(['私密', '']);
    expect(fired).toBe(1);
  });
});
