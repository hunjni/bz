# 575: RSS 解析上收 core（新闻记录前置）

日期：2026-12-06
用户拍板：grilling Q1–Q11 定案「复用现有抓取底座、新域不反向依赖剪藏本」
关联：ADR-0002 · 依赖无
状态：计划中
Blocked by：无（可立即开始）

## 背景

剪藏本的 `parseRssXml`（含标签取值与 XML 实体解码）是插件里唯一现成的 RSS/Atom 解析实现。新闻记录域要用它，但域间禁止反向静态依赖（ADR-0002：core 才是共享层）。先做前置提取，后续新域只依赖 core。

## 设计

- 新增 `src/core/rss.ts`：`RssItem` 类型 + `parseRssXml(xml)` + 实体解码函数，逐字迁自剪藏本，行为不变。
- 剪藏本改为从 core 引，保留原导出名（兼容现有测试与调用点）。

## 改动面

- 新增 `src/core/rss.ts`；修改 `src/clipbook/news-fetcher.ts`（删本地实现、改 re-export）。

## 测试

- 现有 `tests/clipbook/*` 全绿（RSS 解析、去重、窗口裁剪）。
- 新增 core 侧解析用例：RSS 2.0 / Atom / CDATA / 实体 / 坏条目跳过。

## 不在本轮

- 不改剪藏本抓取行为、不换解析器、不动 news.json。
