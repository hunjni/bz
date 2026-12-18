# 588: 读书报告/概览的评分统计——平均分、高分榜

日期：2026-12-18
用户拍板：ADR-0315 打分落地时统计面挂账本票
关联：ADR-0315 · 依赖无
状态：挂账（未开工）

## 背景

我的评分（ADR-0315）已落 md frontmatter「评分」/ EPUB `BsMark.rating`，读书报告（`src/reading-report`）尚不消费——「今年读了 N 本，平均 x 分、最高分是哪本」没有出口。

## 挂点（已探明）

- `stats.ts` frontmatter 读取区（:262 起逐书循环，fm 读法现成）+ Weave 聚合映射（:66 起「缺 field 补缺省」）——EPUB 分值从书库标记取（经 `loadReviewedEpubBooks`/`rebuildItems` 供数，或直读 BsMark.rating）。
- 报告维度挂 `report.ts`；影院年书「我的评分」统计（`cinema/yearbook`，ADR-0240 avgRating）是现成范式。

## 想要什么（开工时与用户对齐）

- 年度/月度平均分、最高分榜、评分分布散点（仿影院年书第 13 幕）——形态未定。
