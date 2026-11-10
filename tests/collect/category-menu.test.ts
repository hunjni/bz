// @vitest-environment node
/**
 * 日常收集分类直达（ADR-0294）：
 *  - categoryCommandId / categoryMenuActions 纯映射：分类清单 → 首页右键直达捕获项；
 *  - 注入链路守卫（源码文本断言，先例 knowledge-style-fix.test.ts）：
 *    main.ts 动态注册循环（分类是运行时数据进不了 COMMANDS 静态表，与工具坞直达同款）、
 *    home/ui.ts 挂菜单时把清单插在「收集内容」与「设置」之间、
 *    core/styles.css 桌面菜单限高滚动兜底（平铺 16+2 项 ≈ 570px+，矮窗口防顶出视口）。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_COLLECT_CATEGORIES, categoryCommandId, categoryMenuActions,
} from '../../src/collect';
import { setSettingsProvider } from '../../src/core/settings-provider';

const repo = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');

describe('categoryCommandId / categoryMenuActions（collect 域纯映射）', () => {
  it('命令 id 格式：bz-collect-<分类名>（汉字 id，原用户决策 9）', () => {
    expect(categoryCommandId('故事情节收集')).toBe('bz-collect-故事情节收集');
    expect(categoryCommandId('日常吐槽收集')).toBe('bz-collect-日常吐槽收集');
  });

  it('设置未注入 collectCategories → 回落内置 16 分类，序/图标/命令 id 一一对应', () => {
    const items = categoryMenuActions();
    expect(items.map((a) => a.label)).toEqual(DEFAULT_COLLECT_CATEGORIES.map((c) => c.name));
    expect(items).toHaveLength(16);
    for (const a of items) {
      expect(a.icon).toBe('inbox'); // 与磁贴/ribbon 同源（用户拍板统一图标，不逐条配）
      expect(a.commandId).toBe(categoryCommandId(a.label));
    }
  });

  it('⚙️ 自定义分类即时反映（每次调用现读清单，次序保持设置序）', () => {
    setSettingsProvider(() =>
      ({ collectCategories: [{ name: '灵感速记', file: '灵感速记.md' }, { name: '梦记' }] }) as any);
    try {
      const items = categoryMenuActions();
      expect(items.map((a) => a.label)).toEqual(['灵感速记', '梦记']);
      expect(items.map((a) => a.commandId)).toEqual(['bz-collect-灵感速记', 'bz-collect-梦记']);
    } finally {
      // 摘掉注入，还原「未注入 = 内置 16」口径（settings-provider 单例，本文件内隔离）
      setSettingsProvider(null as any);
    }
  });
});

describe('注入链路守卫（源码文本，ADR-0294）', () => {
  it('main.ts：分类命令走动态注册循环（getCategories × categoryCommandId），卸载随 registeredCommandIds', () => {
    const main = repo('src/main.ts');
    expect(main).toContain('for (const cat of getCategories())');
    expect(main).toContain('categoryCommandId(cat.name)');
    expect(main).toContain('openCategoryCapture(getApp(), cat.name)');
    // 卸载配对：动态 id 必须进 registeredCommandIds（onunload 统一 removeCommand）
    expect(main).toMatch(/categoryCommandId\(cat\.name\);[\s\S]{0,400}registeredCommandIds\.push\(cmdId\)/);
  });

  it('home/ui.ts：collect 分支插注入——「收集内容」之后、「设置」（恒尾项）之前', () => {
    const ui = repo('src/home/ui.ts');
    expect(ui).toContain("import { categoryMenuActions } from '../collect'");
    // 拼装形状：head（收集内容）+ 分类清单 + 尾项（设置），slice(0, -1) 保尾
    expect(ui).toContain("[...menu.slice(0, -1), ...categoryMenuActions(), menu[menu.length - 1]]");
    // 只对 collect 生效（别的域菜单不动）
    expect(ui).toMatch(/if \(d\.id === 'collect'\) menu =/);
  });

  it('core/styles.css：.bz-item-menu 限高滚动兜底在位（70vh + overflow-y）', () => {
    const css = repo('src/core/styles.css');
    const block = css.match(/\.bz-item-menu\s*\{[^}]*\}/);
    expect(block, '缺 .bz-item-menu 规则').not.toBeNull();
    expect(block![0]).toContain('max-height: 70vh');
    expect(block![0]).toContain('overflow-y: auto');
    // 硬约束：不做滚动条薄化/隐藏（sheet-body 的 scrollbar-width: none 是既有例外，不外溢）
    expect(block![0]).not.toContain('scrollbar-width');
  });
});
