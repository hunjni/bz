/**
 * 记账转发命令的子功能直达（ADR-0292 补记：首页右键四项）：
 *  - 带 sub：执行前放 `globalThis.__BZ_ACCOUNTING_SUB__`（宏主入口读到即跳主菜单）；
 *  - QuickAdd 不在：不出命令、不放标记（免得残留标记劫持下一次主菜单）。
 * jsdom 环境（缺省）：失败分支走 notice()，要 document（node 环境跑不了——与
 * accounting.test.ts 分文件的原因）。
 */
import { describe, it, expect } from 'vitest';
import type { App } from 'obsidian';
import { runAccounting, ACCOUNTING_SUB_FLAG } from '../../src/home/accounting';

describe('runAccounting 子功能直达（ADR-0292 补记：右键四项）', () => {
  /** 探针假命令表：execute 时记下当时的直达标记（bz 先放标记、QuickAdd 命令同步链路内被脚本读走） */
  function probeExecute(app: { commands: { commands: Record<string, { name?: string }> } }): { id: string | null; flagAtExecute: unknown } {
    const seen: { id: string | null; flagAtExecute: unknown } = { id: null, flagAtExecute: undefined };
    const g = globalThis as Record<string, unknown>;
    const original = g[ACCOUNTING_SUB_FLAG];
    g[ACCOUNTING_SUB_FLAG] = undefined;
    runAccounting({
      commands: {
        ...app.commands,
        executeCommandById(id: string): unknown {
          seen.id = id;
          seen.flagAtExecute = g[ACCOUNTING_SUB_FLAG];
          return Promise.resolve();
        },
      },
    } as unknown as App, '现有资金');
    g[ACCOUNTING_SUB_FLAG] = original;
    return seen;
  }

  it('带 sub：执行前放直达标记（脚本读到即跳主菜单），命令 id = 解析出的 quickadd:choice:*', () => {
    const seen = probeExecute({ commands: { commands: { 'quickadd:choice:aaa': { name: 'QuickAdd: 消费记录' } } } });
    expect(seen.id).toBe('quickadd:choice:aaa');
    expect(seen.flagAtExecute).toBe('现有资金');
  });

  it('QuickAdd 不在：不出命令、不放标记（免得残留标记劫持下一次主菜单）', () => {
    const g = globalThis as Record<string, unknown>;
    g[ACCOUNTING_SUB_FLAG] = undefined;
    runAccounting({ commands: { commands: {} } } as unknown as App, '记账');
    expect(g[ACCOUNTING_SUB_FLAG]).toBeUndefined();
  });
});
