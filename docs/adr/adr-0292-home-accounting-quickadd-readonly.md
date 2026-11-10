# ADR-0292 · 记账接首页——QuickAdd 宏「消费记录」只读接入（bz 不做录入、不碰数据）

日期：2026-11-08 · 状态：已采纳（同日实现） · 关联：ADR-0132（计划卡外部插件范式）、ADR-0165（首页新域落位）、ADR-0004（bz 与 QuickAdd 解耦）、ADR-0283（日记每日任务）

## 背景

vault 里有一套日常在用的记账程序：QuickAdd 宏「日常时间记录 → 消费记录」（`CONFIG/SCRIPTS/记账/记账.js`，约 7000 行），主菜单记账/数据报告/现有资金/清除历史（含资金转账、延迟扣款、股票买卖），数据落 `CONFIG/SCRIPTS/记账/记账总账.json`，交互全是 suggester 问答流。用户要求把这套程序接进内容首页（参照计划卡 PlanFlow 的外部入口范式），首页能看到、能一键拉起全功能。

三条路：轻接入（只读展示 + 拉起宏）、录入迁 bz（bz 做录入 UI、宏退役）、全功能迁域（7000 行重写）。QuickAdd 宏仍在日常使用且功能完备，迁移只有成本没有新能力；而首页缺的只是「入口 + 看数」。

## 决策

1. **轻接入：bz 只读，QuickAdd 宏是功能与数据的唯一写者。** bz 不做录入 UI、不往 `记账总账.json` 写任何字节、不把数据搬进 bz 存储（读取走 `fileIfExists` + `readJsonIfExists` 裸路径，缺失不建文件——jsonFileStore 的自动建文件语义对外部数据是危险的）。要迁域必须另立 ADR。
2. **入口 = 磁贴 + 转发命令。** DOMAINS 新增 `accounting` 磁贴（声明在计划之后、设置之前，ADR-0165 落位），命令 `bz-home-accounting-run` **运行时按选择器名「消费记录」解析 QuickAdd 注册的 `quickadd:choice:*` 命令再转发**——choice 的 uuid 是机器本地的（重建宏就变），不写死进仓库；QuickAdd 未启用/宏缺失出通知不崩。
3. **两个时间口径分家，不混用。** `timestamp` = **记账动作日**（磁贴「今日 N 笔」、时间线一天一条聚合、日记自动打卡——补记历史也点亮，记了就是记了）；`date` = **消费发生日**（快照卡「今日消费/本月支出」——补记归它发生那天）。`cancelled` 记录任何口径都不计。
4. **金额默认打码。** 快照卡与时间线的记账金额默认 `¥**`，点快照卡揭示/收起（ui 层会话内状态，不落盘），两处同亮同暗；磁贴笔数不带金额（动作面无敏感数字）；卡片不放资产余额（现金流归宏的资金报告）。时间线记账一天聚合一条（批量补记不刷屏，复习「一轮并一条」同款取舍）。
5. **自动打卡挂首页刷新（ui 层），不挂采集层。** 今天总账有记录 → `autoCheckAccountingTask()` 把「今天记账了没？」写已答（true），当天弹问跳过；已答完成类（true，含「不需要记」）不覆盖、答过「待记」（false）后实际记了则覆盖为已记。副作用放 ui 层，river 采集保持只读契约；手动弹问路径（bz-diary-task-check）原样保留。

## 后果

- 首页四个只读挂点（磁贴/时间线/快照卡/自动打卡）全部依赖「QuickAdd 宏 + 记账总账.json 在场」；没接过记账的库整卡不出、磁贴回落副题，零残留。
- bz 与 QuickAdd 的关系从「已解耦」（ADR-0004）变为「功能解耦、入口单向依赖」：bz 只调命令与读文件，QuickAdd 卸载时磁贴点击出人话通知，不炸面板。
- 快照卡/磁贴/时间线的记账文案对 `记账.js` 的 schema 有最小依赖（`records[].timestamp/date/category/itemName/amount/totalPrice/cancelled`），字段缺省容忍；宏侧重构这些字段须同步 `src/home/accounting.ts`。
- 别的库（无此宏的用户）装了 bz 也只会看到磁贴点击失败提示，无其他影响——该功能事实上面向本机 vault。

## 补记（2026-11-09）：宏主菜单四项进首页右键

用户要求把宏主菜单四项（记账/数据报告/现有资金/清除历史数据）放进记账磁贴的右键/长按。QuickAdd 只注册一条命令、子菜单在脚本内部，直达契约 = **bz 设标记、脚本认标记**：bz 的四条转发命令（`bz-home-accounting-{record,report,assets,clear}`）执行前放 `globalThis.__BZ_ACCOUNTING_SUB__`（子功能名），宏主入口 `accountingMain` 头部钩子读到即跳过主菜单直进子功能、读完即清；**未打补丁的旧脚本无视标记回落主菜单**（优雅降级，bz 无需感知脚本版本），转发失败时 bz 撤回未读走的标记防劫持下一次主菜单。子功能名与宏主菜单同字（脚本按字认领）。「清除历史数据」菜单标 danger（宏内另有双重确认）。accounting 成为 DOMAIN_MENU **唯一不追加「设置」尾项**的域——它的设置面在宏里，bz 没有设置页。脚本侧改动仅 accountingMain 头部 8 行（vault 内 `CONFIG/SCRIPTS/记账/记账.js`，改前留底 `记账.js.bz-backup-v10.9`）。

## 补记二（2026-11-09）：撤销金额打码

决策 4 的「金额默认打码」实车一天即撤销：用户原话「打码了我自己都看不到了」——快照卡与时间线金额改**明文**，揭示态（ui 会话内状态）、`maskAmounts`、`FlowOpts.maskAccounting`、点卡切换整体退役；快照卡点击改回「拉起记账程序」（`data-home-go="accounting"`，与今日收集卡同款入口语义，磁贴与卡片同路）。口径分家与 cancelled 排除不变。

## 补记三（2026-11-10）：输入弹窗移动端限宽（实车三版，最终 = bz CSS 双保险 + 宏侧 DOM 补丁主通道）

用户报告：手机上记账的**输入框横向几乎顶出屏幕边**（截图实证：QuickAdd inputPrompt 全出血贴边，92vw 边距完全没出现）。排查结论：录入 UI 全在 QuickAdd 的 `inputPrompt` 弹窗（宏 98 处 UI 调用全是 `quickAddApi.inputPrompt`/`suggester`，自身零 CSS、零 Modal），QuickAdd 自带样式在 ≤540px 屏给输入框 `width/min-width/max-width` 全 100%——手机上就是贴满全宽的文本域，这是 QuickAdd 的默认设计，不是宏或 bz 引入的回归。suggester（71 处选择列表）走 Obsidian 原生 `FuzzySuggestModal`，移动端由核心适配，检查后不动。

**实车三版的教学**：

1. **bz CSS + `.is-phone` 设备类**：用户安卓机实测没生效——设备类是 Obsidian 按机型拍的，不可靠。
2. **bz CSS + 纯视口媒体查询**（`@media (max-width:540px)`，断点逐字对齐 QuickAdd 自己的分档；掐两刀：弹窗本体 `max-width:100vw`，输入框 `92vw` 居中，`min-width:0` 显式压回——`min-width` 会压过 `max-width`）：写法本身成立，仍在 master（桌面窄窗口生效、也兜「bz 装进手机」的世界），**但用户安卓机二次实测仍然全出血——bz 的 CSS 根本没到手机**。反推：bz 住在 `.obsidian/plugins/`，而用户的手机同步通道只证明覆盖 vault 内容目录（宏 `CONFIG/SCRIPTS/记账/记账.js` 与总账数据都在手机上跑），`.obsidian/` 是否同步未知——大概率不同步。
3. **宏侧 DOM 补丁（终版主通道，记账.js v10.10）**：`accountingMain` 入口给 `params.quickAddApi.inputPrompt` 包壳（`__bzNarrow` 标记防重复包壳）——调原生拿到 promise 后轮询等弹窗进 DOM（50ms×20 ≈ 1s），把文本域限到 `92vw` 居中、弹窗 `max-width:100vw`。选择器取 `.qaWideInputPrompt, .quickAddModal` 的**最后一个**（前者是 Prompt 子类、后者是 QuickAdd 全系弹窗基类，后者比前者耐版本 churn）；类名将来变了只是掐不到、静默回落全宽，功能不炸。**选宏做主通道的理由：宏是唯一被证明能到手机的通道**（用户在手机上记账跑的就是这份脚本），改一处入口 27 个调用点全覆盖；桌面宽窗口不受影响（92vw 比文本域自身 40rem 上限还宽 = 没限）。改前留底 `记账.js.bz-backup-v10.9b`。

**跨插件耦合口径**（bz CSS 侧）：依赖 QuickAdd 内部类名，改名即静默回落、功能不炸，注释写明依赖与版本。不动宏的bz原则不破——宏仍是唯一写者，这次是宏给自己开着的弹窗掐宽度，bz 侧零新依赖。「bz 不做录入 UI」不变：限宽是视觉兜底，不是录入面。
