# 589: 番茄钟手机端到点系统通知——Capacitor 本地通知桥探路

日期：2026-12-23
用户拍板：要补（2026-12-23——手机后台到点要「不切回 Obsidian 也听得到」）
关联：无 ADR · 依赖无
状态：**探明死路（2026-12-23），归档挂起**

## 背景

手机上 Obsidian 退后台，系统冻结 WebView JS——到点那一刻插件任何代码都不执行，Web Audio 响不了；Obsidian 官方没给插件系统通知 API（论坛长期议题，Android 各厂商还爱杀后台）。用户场景：看小说/视频 app，20 分钟到点要能听到提示。桌面端不缺这一块（进程活着定时器照跑，音量+双音警报已落，见 feat/pomo-sound-boost）。

## 路线（已探明）

预挂系统本地通知：阶段开始时把「endTime 时刻」的通知注册给系统，到点由**系统**发（带系统通知音 + 横幅），不依赖 Obsidian 活着。通知音走系统「通知音量」，与媒体音量独立，剧声盖不住。通道 = `window.Capacitor.Plugins.LocalNotifications` 全局桥（未公开、不受支持、随版本碎）。

## 第一步：探针（本次落地）

命令 `bz-pomodoro-notify-probe`（**仅手机端注册**，COMMANDS 表新增 mobileOnly 口径）：摸桥 → 权限 → 预挂 60s 后通知（id 589，allowWhileIdle）→ 挂收讫/点击监听（app 活着时报误差，10 分钟自解）；过程与结论写 vault 根 `bz-通知探针结果.md` 随库同步回 PC。实现 `src/pomodoro/mobile-notify.ts`（core 纯层可测：tests/pomodoro/mobile-notify.test.ts）。

## 探针结论（2026-12-23，真机 Android 16 / Obsidian 手机版，两轮探针 + 壳环境画像）

- `window.Capacitor` **存在**（`isNativePlatform=true`，Android WebView，Chrome/138 内核），但壳注册的原生插件**仅 15 个**：App, KeepAwake, Device, Keyboard, ActionSheet, StatusBar, RateApp, SplashScreen, Clipboard, Haptics, CapacitorCookies, WebView, Filesystem, CapacitorHttp, Browser。
- **无任何通知类插件**（LocalNotifications 缺席）；`window.cordova` 兼容对象在但 `window.plugins=undefined`（零 cordova 插件）。
- 清单里最接近的 KeepAwake / Haptics 都只能在 JS 活着时干活——后台冻结期无代码执行，救不了「到点那一刻」。
- 通知通道必须 Obsidian 官方把原生模块编译进壳，插件侧无法自带（Capacitor `registerPlugin` 只是 JS 代理，原生侧没实现就是 not implemented）。

**结论：手机后台到点提醒在 Obsidian 插件体系内无通道，除非官方壳未来注册通知类插件。** 探针命令（`bz-pomodoro-notify-probe`，仅手机端）保留作能力探针。

## 残余价值（未做，另行拍板）

- 切回补响已有（墙上时钟锚点，时间不丢）；
- 「时间自动往前走」的体感 = 回前台按真实时间回算超时/轮次并明示（护眼模式显示「已超时 X 分钟」），与「不补算」（票 62）的历史口径需先对齐再动。
