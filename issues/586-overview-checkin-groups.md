# 586: 今日概览打卡细项——「打卡 N/N」总签退役，按计划家族一行一名

日期：2026-12-12
用户拍板：总签完全替换；每细项一行、明细行密度；无标题散项归「其他」；零待办家族不显示；全勾 ✓+变淡；家族名带 emoji 原名；纸摊着时自动重算；7 项问答不掺；细项行点击=收纸（契约不变）
关联：ADR-0307（今日概览）、ADR-0314（本票决策）、ADR-0301（三节镜像）、issue 571（今日明细原口径）
状态：已交付（2026-12-12，feat 0b1d32bb 快进合回主干 + 生产构建直出真库 BZG；门禁全量 701 文件 10371 例全绿 + tsc 干净；不推送——本机口径）
Blocked by：无

## 背景

今日概览纸今日明细里的「打卡 0/61」是一枚平铺总签，看不出哪个计划家族拖账。拆细项的难点是数据源：日记 `## 代办事项` 是平铺清单（只有任务池行自带家族标签），光看日记推不出归属。

## 设计（ADR-0314）

- **两源分工**：勾/总只数日记（ADR-0307 口径不变），家族归属只看镜像模型——`plan-mirror` 新增只读 `readCheckinAttribution`（与 `syncPlanMirror` 共用 `readMirrorInputs` 读路），两源按行文本对齐。
- **归属对超集**：镜像叶子 + 全量任务池行（raw/裸 text 双键，兜 carry 行）+ 复习文档行；计划缺失 → 全落「其他」。
- **上纸**：每家族一行（左父行原名带 emoji、右勾/总），明细行密度；空家族不上纸；「其他」殿后；全勾 ✓+变淡；总签退役。
- **实时跟手**：纸摊着时 今日日记/计划/任务池/review.json modify/create → 350ms 防抖重跑 `fillOverviewStats`（令牌护栏照旧）。

## 改动面

- `src/diary/overview-stats.ts`：`scanDayFile` 收代办复选框行（`checkRows`）；新 `CheckinGroupStat`/`CheckinAttribution`/`groupCheckinRows`（纯函数）；`TodayDetail.checkGroups`；`combineTodayDetail` 第三参。
- `src/diary/plan-mirror.ts`：抽 `readMirrorInputs`（sync 与读侧共用）；新 `readCheckinAttribution`。
- `src/diary/render.ts`：`overviewCheckinHTML`（家族行 + 全勾 ✓/变淡）；`overviewDetailHTML` 摘除打卡总签；`bookPanelHTML` 加 `.bz-diary-ov-ck` 空壳。
- `src/diary/ui.ts`：`ovCkEl` 接线；`fillOverviewStats` 归组装配；`scheduleOverviewStats` + 四目标文件监听（modify/create）+ 计时器收尾。
- `src/diary/styles.css`：`.bz-diary-ov-ck*` 家族行样式（触屏 user-select 名单补位）。

## 测试

- `overview-stats.test.ts`：`checkRows` 断言；`groupCheckinRows` 全套（归组/空家族/其他/attr=null/首见优先/渲染）；`combineTodayDetail` 空账对账补 `checkGroups`。
- `plan-mirror.test.ts`：`readCheckinAttribution`（家族序/显示名/超集/carry 行/复习行/缺计划 null）。
- `ui-book.test.ts`：概览断言改细项块（无计划笔记 → 「其他 1/2」兜底可见）。
- 门禁：`node scripts/test-affected.mjs --since master` + `npx tsc --noEmit`。

## 不在本轮

- 细项行点击跳转日记对应组（用户拍板维持收纸契约）。
- 7 项每日任务问答上纸（无血缘，ADR-0307 既定）。
- 发版/changelog regen（发版机流程）。
