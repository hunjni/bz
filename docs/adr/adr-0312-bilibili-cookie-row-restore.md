# ADR-0312 · B站 Cookie 行回归 + 匿名动态接口风控对策（重试一次 / 412 归风控 / 抓取行反馈）

日期：2026-12-10 · 状态：已采纳 · 关联：ADR-0128（抓取内置与通知收窄）、ADR-0086（clipbook 域）、ticket 127（原 Cookie 行）

## 背景

用户报障「名单里有 4 位 UP 主，剪藏本却从没出现过 B 站内容；点立即抓取也没反应」。实测（2026-12-10，真库 news.json：391 篇入库、platform=B站 恒 0 条、lastFetchAt 正常推进）+ 同参数探针复现：

- B站动态接口（`web-dynamic/v1/feed/space`）对**匿名访问按请求随机风控**：约 50% 回 `code:-352`，约 40% 回 `code:0` 但 items 被剥空，真出数据约 10%；补全浏览器头无改善。2026-08 上线时「引导 buvid3 匿名可抓」的现状已死。
- HTTP 412 时 B站直接回 HTML 挑战页，`JSON.parse` 失败被旧代码归为 `requestFailed`（「聚合讯抓取部分失败」），通知方向说错——实际是「该配 Cookie」。
- 自救通道缺失：Cookie 设置行随 2026-09-12 拍板（新-1）移除，`writeBilibiliCookie` 沦为孤儿函数；CONTEXT「B站 Cookie」词条与代码冲突。
- 「立即抓取」按钮行无任何进行中反馈，一轮几十秒全程静默，体感即「点了没反应」。
- 解药实测成立：扫码登录取得 SESSDATA 后，同网络同参数 **8/8 全过**（4 位 UP × 2 遍，44 条视频条目）。

## 决策

1. **「B站 Cookie（可选）」行回归，落 UP 主名单管理弹窗**（secret 掩码档，凭据口径同 467b30b2；眼钮翻明文）：binding 三函数接回 `writeBilibiliCookie`（孤儿函数回接，含空串=清除语义），弹窗字盒持值、save 落盘失败走 `notifySaveError`。**位置在弹窗内而非数据源组**：它是「抓不到时的自救配置」，与名单同屏语境最贴；2026-09-12 的移除拍板就此反转（拍板语境「数据源组瘦身」不覆盖「匿名通道失效」的新事实）。
2. **单 UP 轮内温和重试一次**：`fetchBilibili` 对单 UP 的 `rejected/requestFailed` 结果隔 `retryDelayMs`（缺省 1200ms，测试传 0 注入）重试一次，仍败才计数——风控按请求抽签，一次重试把匿名通过率从约 10% 拉到约 20-30%；不设更多次，不放大请求量，配 Cookie 后此重试只是保险。
3. **非 JSON 响应归风控**：`fetchBilibiliUp` 的 `JSON.parse` 失败改标 `rejected`（服务端可达、回的是挑战页），`httpGet null` 才是 `requestFailed`——通知方向纠正为「B站接口被风控」（needsCookieNotice），不再误报「部分失败」。
4. **立即抓取行内反馈**：开抓即置行描述「抓取中…」+ info 通知，完成后由既有 `notifyManualFetchResult`/`executeFetchRound` 收口——消灭「点了没反应」体感。

## 后果

- 配好 Cookie 后 B站路恢复可靠产出；news.json `bilibiliCookie` 段为明文凭据（既有契约，随库同步则多端共享）；Cookie 过期（数月级）后回到风控态，通知会重新指回本行。
- 每轮最坏新增一次延迟（失败 UP × 1.2s）+ 一次请求量；测试经 `retryDelayMs=0` 注入不引入真实等待。
- `upManagerSettingsSchema` 契约扩一格（`opts.cookie` / `UpManagerBox.cookie`），旧调用不传即回空串，兼容既有测试。
- CONTEXT「B站 Cookie」词条恢复与实现一致（「弹窗引导配置」重新为真），词条不动。

## 备选方案（未采纳）

| 方案 | 未采纳原因 |
|---|---|
| Cookie 行放数据源组（原位恢复） | 该组已按 2026-09-12 拍板收敛为 8 行；自救配置与名单同屏更贴语境 |
| -352 自动引导重新引导 buvid3 | 实测匿名引导对 -352 无效（IP 指纹级风控），引导只是自我安慰 |
| 指数退避重试多次 | 放大请求量喂风控引擎，收益边际为负；一次重试已覆盖「随机抽签」的半数场景 |
| WBI 签名接入 | 动态接口当前不强制 WBI；登录 Cookie 已实测全通，引入签名徒增维护面 |
