# ADR-0295 · 首页活动河启动预热 + 快照兜底 + 单轮采集 IO 去重——骨架屏退出「启动风暴」窗口

日期：2026-11-11（实测同日拍板）· 状态：已采纳（同日实现）· 关联：issue 290（DOM 常驻三态）、ADR-0104（markup 单源）、ADR-0002（域边界/动态 import）、ADR-0132（首页外部插件卡范式，idle 启动闸同款）、ADR-0292（记账卡，refresh 写回快照的挂点）

## 背景

用户报障「现在每次打开内容首页都要等很长时间（30 秒级），手机和电脑都慢，重启后第一次最明显」。埋点实测（主库真机，8713 md，CONFIG/STORAGE 全量数据）：

- 采集链本身无罪：空闲窗口整条 `collectRiver` **161 ms**（测试库干净环境 276 ms）；
- **启动风暴**：Obsidian 启动后约 30 秒内（16+ 插件同时初始化、metadataCache 建 8713 文件索引、Syncthing 整库扫描、杀软逐一检），同一份代码跑到 **8083 ms**，连 698 字节的 home.json 都要等 6.6 s——打开首页撞进这个窗口 = 骨架挂满风暴；
- 一轮采集内部还有结构性浪费：`collectRecap`×7 天对 memo.json / pomodoro.json / weave-data.json（EPUB）各读 7 遍，计数波再各 1 遍——同一文件单轮最多被读 9 次。

## 决策

1. **启动后台预热**：main.ts 首屏空闲（`requestIdleCallback` / 8 s 兜底，游戏库 startupSync 同款范式）调 `home.prewarmHome`——快照回读先行（毫秒级），全量采集随后；成功后 H.river/H.order 暖好 + 快照回写。用户任何时刻打开首页都直接出内容，刷新链照常在后台重采（`refreshRiverAndRender` 语义不变）。
2. **只填不改的竞态闸**：预热只允许在「面板从未创建」（`!H.currentOverlay`）时落 H，且 H.river 仅空时填——用户先开了首页，预热结果整体丢弃，刷新链全权接管，零竞态写入；不与 ui 的 refreshSeq 代次协议交互（预热根本不渲染）。
3. **快照兜底**：`home-river.json`（数据根，`saveRiverSnapshot`/`loadRiverSnapshot`，enqueueFileTask 同路径串行）。每次成功采集回写（ui 刷新链与预热双写者，串行队列防互踩）；冷启动先渲染快照再等新数据——预热没跑完（用户比 idle 还快）也不出骨架。回读宽校验（today.dateStr + days 形状），坏数据一律 null 宁缺勿假；**不设新鲜度门槛**，旧快照也先渲染，刷新到达即替换。
4. **单轮采集 IO 去重**：`collectRecap` 增可选第三参 `RecapSharedIO`（memo/pomodoro/EPUB 三源**在途 Promise**），collectRiver 每轮建一份传给 7 天 recap 并自用计数波——同一文件单轮 9 遍降为 1 遍。存 Promise 不存值：并发起跑时值还没到，只有 Promise 能去重；`.catch(() => undefined)` 回落 = 缺失/坏数据按「空源」处理，与 `readJsonIfExists` 缺失语义一致，recap 内层 per-source 容错照常。参数可缺省，旧调用方/单测签名兼容。

## 后果

- 「重启后第一次打开首页」从风暴窗口里的骨架长挂，变为：预热完成前 = 上次快照内容（秒出）→ 后台刷新静默替换；预热完成后 = 全新数据秒出。空闲窗口数字不变（161 ms），风暴窗口用户可感知等待归零（等待仍在，但发生在后台）。
- 快照是**纯兜底**：渲染层不标记「数据来自快照」，日期头恒当天、摘要/时间线等刷新到达即正确；快照旧几天也只影响刷新到达前的几十秒观感。文件是新数据契约：删除/损坏零后果（回落正常采集）。
- 预热不建 DOM、不弹通知、失败只留 console.warn（打开首页时的正常采集是天然兜底）；插件禁用/重载经卸载旗标（C13）与 `resetHomeState` 天然复位。
- `collectRecap` 三处 json 直读改走 shared 缺省链，行为等价；`RecapSharedIO` 单源在 recap/aggregate.ts（home → recap 既有合法依赖边，deps-direction 守卫不变）。
- 测试：新增 tests/home/prewarm-snapshot.test.ts（快照往返/坏数据回落/并发写串行/预热只填不改/shared 去重/home→river 动态 import 扫树守卫）。
