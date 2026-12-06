# 581: 全文门禁与交付

日期：2026-12-06
用户拍板：实现流程收尾
关联：ADR-0309 · 依赖 577/578/579
状态：计划中
Blocked by：577、578、579（580 为仓库外文档，不阻塞代码门禁）

## 背景

新闻记录四个功能票完成后，需要按仓库门禁一次性验证并合回主干；未合回的分支不算交付，也不许进真库。

## 设计

- worktree 内跑 `node scripts/test-affected.mjs --since master` 与 `npx tsc --noEmit`。
- 测试库人眼验收：`debug-open.json` 直达 `bz-newslog-open`，在手机 Obsidian 看面板、写入日记、收集。
- 代码审查（code-review）：重点看移动端面板、遮罩命中、串行写入、去重边界。
- 合回 master 并提交；提交信息按 Conventional Commits，标题主句 ≥ 4 字。

## 改动面

- 无新增功能；修正门禁暴露的问题。

## 测试

- 全量受影响测试全绿 + 类型检查干净 + 自审 diff。

## 不在本轮

- 发版、真库构建（合回主干后才允许）。
