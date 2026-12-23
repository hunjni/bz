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

**结论：手机后台到点提醒在 Obsidian 插件体系内无通道（系统通知级），除非官方壳未来注册通知类插件。** 探针命令（`bz-pomodoro-notify-probe`，仅手机端）保留作能力探针。

## 真机宽限窗口实量（2026-12-23 晚，用户阶梯实测）

用护眼双音警报阶梯实测（改用眼分钟数 → 开护眼 → 立刻切走 → 到点听）：

- **1 / 2 / 5 分钟档：响**——切走后 Android 缓刑期内 JS 活着，`setTimeout` + WebAudio 照常工作；
- **10 / 20 分钟档：不响**——缓存冻结器冻住进程，切回才解冻补响（用户口述「切回才弹提示音、时间才继续走」）；
- 边界 = **5–10 分钟之间**（机型 Android 16 实测值，随电池优化策略浮动）。

**机制**：冻结器是 OS 资源回收策略，任何 JS（QuickAdd 宏 / 插件一律平等）拦不住也感知不到；旧 QuickAdd 脚本「25 分钟能响」的记忆最可能是当年 Obsidian 有电池豁免/多任务锁定（可重设：应用电池策略改不限制 + 多任务锁定卡片），缓刑即可覆盖全时长。**残余可用面：≤5 分钟的短提醒在切走后可靠响。**

## 终局（2026-12-23 深夜）：静音续命也失败，本票彻底归档

- 用户手机电池策略已是「完全允许」，冻结器照冻——Android 12+ 的缓存冻结独立于电池优化；
- 静音续命（近无声 55Hz 持续音占「正在播放」通道，音乐类后台保活原理）在 10 分钟档真机实测**没响**——冻结器不认 WebView 的 WebAudio 播放状态，此路也不通；
- 三轮探针（系统通知桥 → 壳环境画像 → 存活/静音续命）证据链闭合：**手机后台 20 分钟量级的到点提醒，在 Obsidian 插件体系内无任何通道。**

**定稿分工**：电脑端 = bz 番茄钟全量（音量 0-500% + 双音警报，ADR 级体验）；手机端 ≤5 分钟短档 = bz 切走也能响（宽限窗口内）；手机 20-25 分钟档 = 系统时钟计时器（任何 app 上都响），bz 负责计时/记录/切回补响。

## 残余价值（未做，另行拍板）

- 切回补响已有（墙上时钟锚点，时间不丢）；
- 「时间自动往前走」的体感 = 回前台按真实时间回算超时/轮次并明示（护眼模式显示「已超时 X 分钟」），与「不补算」（票 62）的历史口径需先对齐再动。
