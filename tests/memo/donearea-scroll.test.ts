// @vitest-environment node
/* ============================================================
 * 已完成折叠区滚动守卫（用户报告 2026-11-11：「已完成拉不到底、取消不了勾选」）
 *
 * 成因：.bz-memo-donearea 是滚动容器 .bz-memo-content 的直接 flex 子项，
 * 而展开动画裁切用的 overflow: hidden 会把 flex 的自动最小高度清零——
 * 列表一超长，收缩量全被折叠区吃掉、条目被自己剪掉，内容区恰好「装得下」
 * 永不溢出，滚动整个失效（桌面/手机同套结构，两端都中）。
 *
 * 修法：donearea 挂 flex-shrink: 0（不吸收收缩 → 内容区恢复溢出 → 整列滚动）；
 * 展开 / 放全「更早 N 条」后视口跟随（新条目全在视口下方，不跟随就是「点了没反应」），
 * 展开的跟随等 bz-memo-area-open 高度动画播完才滚（动画中 scrollHeight 未长满，
 * 提前设 scrollTop 会被钳在低位），时长两侧同源。
 *
 * 本文件只做「样式源 + 行为源」的静态断言（不跑 jsdom，无真实 flex 布局可断），
 * 与 tests/memo/mobile-ui-3fix.test.ts 同款手法。
 * ============================================================ */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8');

/** 取选择器规则块（`.sel { … }`，非全局替换的第一处） */
function ruleBlock(css: string, selector: string): string {
  const at = css.indexOf(selector + ' {');
  expect(at, `样式源里找不到规则 ${selector}`).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at) + 1);
}

describe('memo 已完成折叠区滚动守卫', () => {
  const css = read('src/memo/styles.css');
  const ui = read('src/memo/ui.ts');

  it('donearea 同时挂着 overflow: hidden（动画裁切）与 flex-shrink: 0（不吸收收缩）——缺一必复发', () => {
    const block = ruleBlock(css, '.bz-memo-donearea');
    expect(block).toContain('overflow: hidden');
    expect(block).toContain('flex-shrink: 0');
  });

  it('展开高度动画时长两侧同源：bz-memo-area-open 的 ms 数 = ui.ts 的 DONE_AREA_OPEN_MS', () => {
    const cssMs = css.match(/bz-memo-area-open (\d+)ms/)?.[1];
    const uiMs = ui.match(/DONE_AREA_OPEN_MS = (\d+)/)?.[1];
    expect(cssMs, 'styles.css 里找不到 bz-memo-area-open 时长').toBeTruthy();
    expect(uiMs, 'ui.ts 里找不到 DONE_AREA_OPEN_MS').toBeTruthy();
    expect(uiMs).toBe(cssMs);
  });

  it('视口跟随三处触发点都在：折叠条 click / keydown 展开、放全「更早 N 条」', () => {
    // click 与 keydown 两个 donebar 分支都要置 expand 标记（收起置 '' 不拽视口）
    expect(ui.match(/followDoneView = M\.showDone \? 'expand' : '';/g)?.length).toBe(2);
    expect(ui).toContain("followDoneView = 'earlier';");
    // 渲染侧两个消费分支（展开延时滚 / 放全锚卡即滚）
    expect(ui).toContain("if (follow === 'expand')");
    expect(ui).toContain("} else if (follow === 'earlier')");
    // 标记先取后清：空态早退、后续渲染都不残留
    expect(ui).toContain('const follow = followDoneView;');
    expect(ui).toContain("followDoneView = '';");
  });
});
