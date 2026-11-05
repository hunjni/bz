# 564：番茄钟融合批——护眼模式 + 完整休眠（bz 线票 323 移植）

日期：2026-11-06 ｜ 分支：wt-pomodoro-fusion ｜ worktree：wt-pomodoro-fusion ｜ 来源：bzg-vs-bz-diff 融合线（.scratch/bzg-vs-bz-diff/pomodoro-port-detail.md）

## 背景

BZG 与 bz（hualala fork「包仔」v2.0.0）番茄钟域同宗：config/data/stats/sound 四文件逐字相同，motion 仅注释差。bz 侧唯一功能增量 = 票 323 一批（护眼模式 + 完整休眠）；BZG 在分叉后又演进了四件 bz 没有的（遮罩 bindMaskDismiss、翻牌机缓存修复、首页卡计数与菜单定稿、help 文案），全部保留不回搬。数据形状零差异，存量 pomodoro.json 直接续用。

## 拍板（用户 2026-11-05 确认）

1. 护眼模式 + 完整休眠整体搬入，一票 worktree 走完。
2. 命令 id 沿用 bz：`bz-pomodoro-eye-toggle` / `bz-pomodoro-close`。
3. 护眼用眼轮计入专注统计（bz 现行语义：用眼自然走完记 history，duration=用眼分钟；进「累计 N 轮」/近 7 天/小橘 focus-done 观察）。
4. 门禁：test-affected --since master + tsc --noEmit。

## 移植内容

**护眼模式**（状态机 + 面板 + 设置三键）：
- state.ts：`Durations.shortBreakSec`（秒级短休，运行时注入不落盘）+ `PomodoroOptions.eyeMode`；护眼循环无长休、恒自动流转、循环计数冻结（两套账）。
- ui.ts：`durations()` 护眼接管（workMin=用眼分钟、shortBreakSec=远眺秒钳 5-120）；文案「远眺/护眼」；循环内 toast 静默、到点单提示音（无倒数滴答、无收工钟叠音）；圆点行整行隐藏；模式分段钮（选护眼即开跑，切回番茄即停）；`setEyeMode`（设置键唯一真源、切关收敛进行中会话、forceFocus 守卫）。
- 设置面板：护眼模式开关（恒显）+ 用眼分钟数/休息秒数两行（visibleWhen 门控，护眼关时隐藏）。

**完整休眠**：
- `shutdownPomodoro` = unloadPomodoro + unmountPomodoroStatusBar（运行中会话作废不记史，偏好与数据不动，再开满血复活）。
- 面板第四钮「关闭」，armedBtn 扩 `'close'` 按钮内二次确认；遮罩/ESC 仍只是收面板后台继续。
- statusbar.ts 宿主缓存 + `remountPomodoroStatusBar`（幂等，仅显式开面板重挂）。

## 冲突裁决（移植时保 BZG）

- 遮罩关闭维持 `bindMaskDismiss` core 单源（bz 是裸 `e.target === mask`，不回退）。
- 翻牌机 `timeReels` 缓存修复两处原样保留（bz 侧仍带 2026-10-30 报障 bug）。
- 设置行 help 长文案、倒数滴答/音量 desc 不回退 bz 短文案。
- 首页卡「累计 N 轮」计数与菜单「暂停专注」定稿保留（bz 回落副题、「停止专注」与重置语义相撞）。
- 皮肤体系保留 BZG（首套内置 + 九套远端）；护眼 UI 消费 `--pz-*` token 天然随皮。

## 测试

- 移植 bz `eye-mode.test.ts`（15 用例）原样通过；state.test.ts 追加护眼状态机块（秒级远眺/无长休/计数冻结/forceFocus 正交）；statusbar.test.ts 补 remount 幂等用例；settings.test.ts 可见项 14→17（DOM 全集口径）、行为组徽标 7→8。
- CONTEXT.md：番茄钟词条补双模式与完整休眠；新增「护眼模式」「完整休眠」两词条。
- 无 ADR：功能移植、可逆、无新权衡。
