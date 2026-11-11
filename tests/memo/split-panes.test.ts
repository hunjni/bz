// @vitest-environment node
/* ============================================================
 * 备忘录桌面双栏守卫（ADR-0295，2026-11-11 用户拍板「全部推荐」）：
 * 桌面列表分未完成上块 / 已完成下块（uiHSplitter 可拖、各自滚、可见滚动条），
 * 折叠条桌面退役（移动保留）、memoShowArchivedByDefault 退役、memoDonePaneH 记忆。
 *
 * 静态断言手法（同 tests/memo/mobile-ui-3fix.test.ts / donearea-scroll.test.ts）：
 * jsdom 无真实布局，flex/grid 几何断不了，样式契约全部钉源码文本。
 * ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

describe('memo 桌面双栏（ADR-0295）', () => {
  const ui = read('src/memo/ui.ts');
  const render = read('src/memo/render.ts');
  const css = read('src/memo/styles.css');
  const coreCss = read('src/core/ui/components.css');
  const settingsType = read('src/settings.ts');
  const memoSettings = read('src/memo/settings.ts');

  it('渲染分叉与分割接线：panetop/done-scroll 两块 + uiHSplitter + memoDonePaneH 记忆', () => {
    expect(ui).toContain('uiHSplitter');
    expect(ui).toContain('data-memo-panetop');
    expect(ui).toContain('data-memo-done-scroll');
    expect(ui).toContain("load: () => (donePaneH > 0 ? donePaneH : null)");
    expect(ui).toContain("rec['memoDonePaneH'] = h");
    // 分割条每次渲染重建：先摘旧实例（flush 尾值），关面板卸载
    expect(ui).toContain('paneSplitDetach?.()');
    expect(ui).toMatch(/if \(paneSplitDetach\) \{\s*paneSplitDetach\(\);/);
    // 双栏只在桌面：移动单列分支保留折叠条
    expect(ui).toContain('const split = !isMobileEnv()');
    expect(ui).toContain('doneBarHtml(M.showDone, done.length)');
  });

  it('渲染单源：donePaneHeadHtml 是下块头行（不可点计数牌），折叠条仍供移动端', () => {
    expect(render).toContain('export function donePaneHeadHtml');
    expect(render).toMatch(/donePaneHeadHtml[\s\S]*?bz-memo-done-head/);
    expect(render).toContain('export function doneBarHtml');
  });

  it('样式契约：content 不滚、两块各自滚 + position:relative（offsetTop 同系）、doneonly 吃满', () => {
    expect(css).toMatch(/\.bz-memo-content\.bz-memo-split \{ overflow: hidden; \}/);
    expect(css).toMatch(/\.bz-memo-panetop \{ flex: 1 1 auto; min-height: 0; overflow-y: auto; \}/);
    expect(css).toMatch(/\.bz-memo-done-scroll \{ flex: 1 1 auto; min-height: 0; overflow-y: auto; \}/);
    // 视口跟随的布局几何判据依赖：卡片 offsetTop 必须落在所在滚动容器坐标系
    expect(css).toMatch(/\.bz-memo-panetop,\s*\n\.bz-memo-done-scroll \{ position: relative; \}/);
    expect(css).toMatch(/\.bz-memo-panedone \{[^}]*height: 35%/);
    expect(css).toContain('.bz-memo-content.bz-memo-doneonly .bz-memo-panetop { display: none; }');
    // 移动折叠条/折叠区样式不得被双栏批误删
    expect(css).toContain('.bz-memo-donearea { display: grid');
    expect(css).toContain('.bz-memo-donebar {');
  });

  it('滚动条例外：两块挂 core 单点类 .bz-scroll-show；core 有该类且是「显式恢复」非自绘', () => {
    expect(ui).toContain('bz-memo-panetop bz-scroll-show');
    expect(ui).toContain('bz-memo-done-scroll bz-scroll-show');
    expect(coreCss).toMatch(/\.bz-scroll-show, \.bz-scroll-show \* \{\s*scrollbar-width: auto;/);
    expect(coreCss).toContain('.bz-scroll-show::-webkit-scrollbar');
    // 例外段只重开显示/占宽，不画 thumb（自绘禁令不变，ui-scrollbar 守卫同规）
    const seg = coreCss.slice(coreCss.indexOf('.bz-scroll-show'));
    expect(seg).not.toContain('::-webkit-scrollbar-thumb');
  });

  it('设置换键：memoShowArchivedByDefault 零残留（退役），memoDonePaneH 类型与缺省在册', () => {
    expect(settingsType).not.toContain('memoShowArchivedByDefault');
    expect(memoSettings).not.toContain('memoShowArchivedByDefault');
    expect(settingsType).toContain('memoDonePaneH: number;');
    expect(settingsType).toContain('memoDonePaneH: 0,');
    expect(ui).toContain('M.showDone = false; // 折叠态只服务移动端折叠条');
  });
});
