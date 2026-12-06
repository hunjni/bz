# 576: 新闻记录域——当天抓取与候选面板

日期：2026-12-06
用户拍板：grilling Q1–Q8（六类、独立首页模块、全屏面板）
关联：ADR-0309 · 依赖 575
状态：计划中
Blocked by：575（RSS 解析上收 core）

## 背景

用户要在手机上运行「抓当天新闻 → 勾选 → 写日记」。电脑端靠联网搜索技能，手机端只能由插件自己请求固定源。插件已有 requestUrl 通道与 RSS 抓取经验，本票落地域骨架与只读候选流。

## 设计

- 新域 `src/newslog/`：六类固定顺序「国内时政 / 国际 / 财经 / 科技 / 社会 / 生活文化」。
- 内置 11 个 RSS 源（中新网国内/滚动/国际/财经/社会/文化/体育、华尔街见闻、IT之家、少数派、界面新闻），按分类归属；每类最多 10 条。
- 抓取窗口最近 24 小时，昨日条目标「昨日」；URL 规范化 + 标题双去重；每源失败不影响其他源。
- 结果缓存 `storage/newslog.json`（`fetchedAt / date / items`），当天再次打开不重抓。
- 面板全屏（移动端 `.bz-panel-mtop`），按六类分组只读展示；桌面 760px 居中卡。
- 首页第 22 张卡「新闻记录」+ 命令 `bz-newslog-open`；设置入口按日常收集同款走域内 ⚙ 弹窗（579 补内容），不占设置面板导航。
- 数据体检接入：`jsonScanTargets` + `SEGMENT_FIELDS` + 契约锁。
- ADR-0309 + CONTEXT 词条 + 模块数 21→22。

## 改动面

- 新增 `src/newslog/{index,data,fetch,ui,styles.css}.ts`、`tests/newslog/{data,fetch,ui}.test.ts`、`docs/adr/0309-newslog-daily-news-to-diary.md`。
- 修改 `src/main.ts`、`src/core/domain-icons.ts`、`src/home/shared.ts`、`src/settings.ts`、`src/checkup/files.ts`、`src/checkup/checks-drift.ts`、`tests/checkup/contract.test.ts`、`scripts/build-css.mjs`、`manifest.json`、`package.json`、`CONTEXT.md`。

## 测试

- 抓取：正常 XML、坏 XML、超时/失败源、24h 边界、每类截断、URL/标题去重、昨日标记。
- 缓存：当天命中不重抓、跨天失效、损坏回落。
- 面板：六类分组、加载/空态/全失败提示、移动端全屏类挂载。

## 不在本轮

- 勾选写日记（577）、收集（578）、设置页与启动提示（579）。
