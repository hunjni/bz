// @vitest-environment node
/**
 * 长按抽屉垫底避让手势区（2026-12-09 真机反馈）回归测试。
 *
 * 病因：本移动端 webview 里 env(safe-area-inset-bottom) 恒为 0（先例 reward-dialog.css
 * 顶距同款结论），旧垫底 `calc(16px + env())` 实际只有 16px，末项（删除）坐进
 * Android 三键导航条/手势区没法点。
 * 口径：垫底 = 基础间距 + max(48px, env())——48px ≈ 三键导航条整高，导航条只压纯留白；
 * 真有安全区的机型走 max() 取大者不叠加。
 *
 * 样式断言读源文件文本（jsdom 不解析 css 文件；先例 walkthrough-fix-c.test.ts）。
 * .bz-item-sheet 是 core 共享组件（9 个域复用），改 core 即全域生效；
 * cinema 的 cn-sheet-skin 以更高优先级覆盖 core padding，须单独断言同口径。
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const rule = (css: string, sel: string) =>
  css.match(new RegExp(`${sel.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\s*\\{([^}]*)\\}`));

describe('长按抽屉垫底避让手势区（.bz-item-sheet）', () => {
  it('core 抽屉：垫底 = 16px 基距 + max(48px, env(safe-area-inset-bottom, 0px))，不再裸写 env()', () => {
    const css = repo('src/core/styles.css');
    const sheet = rule(css, '.bz-item-sheet');
    expect(sheet, '缺 .bz-item-sheet 规则').not.toBeNull();
    expect(sheet![1]).toMatch(
      /padding:\s*10px 14px calc\(var\(--bz-space-lg\) \+ max\(48px, env\(safe-area-inset-bottom, 0px\)\)\)/
    );
    // 旧口径（裸 env() = 本 webview 恒 0 = 没垫）不得回归
    expect(sheet![1]).not.toMatch(/\+\s*env\(/);
  });

  it('cinema 皮肤抽屉（cn-sheet-skin 覆盖 core padding）：同口径垫底', () => {
    const css = repo('src/cinema/styles.css');
    const skin = rule(css, '.bz-item-sheet.cn-sheet-skin');
    expect(skin, '缺 .bz-item-sheet.cn-sheet-skin 规则').not.toBeNull();
    expect(skin![1]).toMatch(/calc\(14px \+ max\(48px, env\(safe-area-inset-bottom,0px\)\)\)/);
    // 旧口径不得回归
    expect(css).not.toContain('14px + env(safe-area-inset-bottom,0px)');
  });
});
