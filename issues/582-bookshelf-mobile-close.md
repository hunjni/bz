# 582: 书库移动端关闭钮——右上角素圆点，≤768px 露出

日期：2026-12-09
用户拍板：grilling 五问收敛——Q1 照日记 ADR-0230 范式 A（素圆点、桌面不动）；Q2 清点同病同修；Q3 桌面零改动；Q4 断点跟本域既有 768；Q5「点匾关闭」隐性出口保留
关联：583/584/585 同批 · 无 ADR（照既有范式补钮，不难逆、不惊讶、无真权衡）
状态：计划中（ready-for-agent）
Blocked by：无（可立即开工）

## 背景

书库面板（`bz-bookshelf-open`）移动端 ≤768px 被样式撑满全屏，遮罩 0 像素点不到、触屏无 ESC，唯一出口是毫无视觉提示的「点『书库 LIBRARY』匾」隐性交互（面板事件委托里写死移动端点匾收面板）。用户报「移动端没有关闭按钮」属实。全仓清点：同壳 overlay 大页中书库是唯一没有可见关闭钮的（clipbook/favorites/belongings/home/dock/accounting 均有）。

## 设计

- 照范式 A（常挂钮 + CSS 媒体查询显隐；先例：gameshelf `bz-gs-close`、diary `bz-diary-close`、设置面板手册查看器 `bz-manv-close`）：面板骨架常挂一枚右上角**素圆点关闭钮**（形态同日记：x 图标 + 素圆点），点击走域内既有 `closeOverlay`。
- 显隐纯 CSS：默认 `display: none`，≤768px 露出——规则放进本域**既有**的移动端媒体块，断点跟本域口径（768），不引新断点；720–768px 区间面板同样满屏，必须覆盖。
- 距顶 `max(44px, env(safe-area-inset-top, 0px))`（同日记/手册查看器）；热区按仓惯例外扩（touch-target 系）。
- 桌面（>768px）不露钮，出口维持点遮罩/ESC；桌面窄窗口 ≤768px 面板同样满屏，露出按钮属受益方、非桌面行为变更。
- 「点匾关闭」隐性出口**保留不动**（Q5：病是可发现性不是出口多余）。

## 改动面

- `src/bookshelf/layouts/wall/render.ts`——面板骨架加钮
- `src/bookshelf/ui.ts`——事件委托接线 `closeOverlay`
- `src/bookshelf/styles.css`——默认隐藏 + 768 块露出 + 定位（注意别压统计横滑区）
- 域守卫测试按仓内文本断言惯例补「移动端关闭钮在场」

## 测试

- `node scripts/test-domain.mjs bookshelf` 绿。
- 测试库窄窗口（≤768px）肉眼：钮可见、点击收面板、不压统计横滑区；全宽桌面钮不出现、点遮罩/ESC 照旧；点匾关闭照旧。

## 不在本轮

- core 抽共享移动端关闭钮组件（8 域实现归一）——推翻「各域自建」惯例，超出补钮范围，记 585 备查。
- checkup / people 同病修复 → 583 / 584。
