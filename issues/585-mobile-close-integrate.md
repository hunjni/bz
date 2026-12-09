# 585: 三域关闭钮合流收口——门禁、单条 fix 提交、合回主干

日期：2026-12-09
用户拍板：单条 `fix(bookshelf,checkup,people)` 提交（一条日志正文）；不推送（本机口径）；生产构建直出真库列为可选尾步、需用户点头
关联：依赖 582、583、584
状态：计划中（ready-for-agent）
Blocked by：582、583、584

## 背景

三域同病同修共享一条 worktree 分支（单条 fix 提交的前提，582–584 串行认领、文件集不相交）；按仓规「未合回的分支不算交付」，收口票负责验证、提交、合回与收账。

## 设计

- 共享 worktree（仓库外、从最新 master 分叉）；582–584 各自改完即跑各自域门禁。
- 收口：`node scripts/test-affected.mjs --since master` + `npx tsc --noEmit` + code-review（自审 + diff 审查）→ 单条 Conventional Commits 提交（标题主句 ≥4 字，正文即更新日志正文）→ 合回主仓 master。
- 收账：582–584 状态行 → 已交付（附门禁结果）、`PROGRESS.md` 每票一节（最新在上）、重跑 changelog 生成。
- **不推送**：本机 `origin` 推的是 fork，fork master 是另一条历史，推送与否、三线整合方向由用户拍板。

## 改动面

- 无新代码；582–584 的累计 diff。

## 测试

- `test-affected --since master` 全绿 + `tsc --noEmit` 干净 + diff 审查通过。

## 不在本轮

- core 共享移动端关闭钮组件（8 域实现归一，推翻「各域自建」惯例）。
- 发版、升级提示数据（changelog-data.ts 由发版流程管）。
- 推送、生产构建直出真库（后者需用户点头后才做）。
