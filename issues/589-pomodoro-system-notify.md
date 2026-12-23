# 589: 番茄钟手机端到点系统通知——Capacitor 本地通知桥探路

日期：2026-12-23
用户拍板：要补（2026-12-23——手机后台到点要「不切回 Obsidian 也听得到」）
关联：无 ADR（探通接入时再立）· 依赖无
状态：探针进行中

## 背景

手机上 Obsidian 退后台，系统冻结 WebView JS——到点那一刻插件任何代码都不执行，Web Audio 响不了；Obsidian 官方没给插件系统通知 API（论坛长期议题，Android 各厂商还爱杀后台）。用户场景：看小说/视频 app，20 分钟到点要能听到提示。桌面端不缺这一块（进程活着定时器照跑，音量+双音警报已落，见 feat/pomo-sound-boost）。

## 路线（已探明）

预挂系统本地通知：阶段开始时把「endTime 时刻」的通知注册给系统，到点由**系统**发（带系统通知音 + 横幅），不依赖 Obsidian 活着。通知音走系统「通知音量」，与媒体音量独立，剧声盖不住。通道 = `window.Capacitor.Plugins.LocalNotifications` 全局桥（未公开、不受支持、随版本碎）。

## 第一步：探针（本次落地）

命令 `bz-pomodoro-notify-probe`（**仅手机端注册**，COMMANDS 表新增 mobileOnly 口径）：摸桥 → 权限 → 预挂 60s 后通知（id 589，allowWhileIdle）→ 挂收讫/点击监听（app 活着时报误差，10 分钟自解）；过程与结论写 vault 根 `bz-通知探针结果.md` 随库同步回 PC。实现 `src/pomodoro/mobile-notify.ts`（core 纯层可测：tests/pomodoro/mobile-notify.test.ts）。

## 探通之后（另行开工，先对齐再写）

- `mobile-notify.ts` 长成正式模块：阶段开始预挂「endTime 时刻」通知 / 回前台、暂停、停止、完成时撤挂重挂；
- 与「切回补响」消重：前台自然完成先撤挂再响；
- 真机行为核对：锁屏、厂商杀后台、准点度（allowWhileIdle 的实际误差）；
- 风险备忘：未公开 API，Obsidian 升级可能碎——碎 = 摸桥失败回落现状（切回补响），不炸域；iOS 行为另测。
