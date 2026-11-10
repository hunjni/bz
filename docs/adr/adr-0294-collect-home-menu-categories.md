# ADR-0294 · 首页「日常收集」右键平铺分类直达——16 条汉字 id 命令动态注册，补齐 CONTEXT.md 既有承诺

日期：2026-11-10（同日拍板同日实现）· 状态：已采纳 · 关联：ADR-0292（记账四项右键直达同范式）、ADR-0004（命令裸注册）、issue 246（collect 域移植，原用户决策 9 汉字命令 id）

## 背景

首页「日常收集」卡的右键菜单是全表最短的：只有「收集内容」（统一捕获弹窗，内含分类下拉）+ 尾部「设置」直达两条。想记一笔到指定分类，得先开统一弹窗再选分类，或点卡进主面板再点分类卡——比其他域的右键直达多一步。collect 域 16 个内置分类（`DEFAULT_COLLECT_CATEGORIES`，⚙️ 可增删改）是天然的直达粒度；`collect/index.ts` 早已备好 `categoryCommandId()`（`bz-collect-<分类名>` 汉字 id，原用户决策 9）与 `openCategoryCapture()`，但 main.ts 从未注册——**CONTEXT.md「日常收集」条目写着「每分类一条直达命令」，代码里是死代码**，文档承诺与实现脱节。

约束：core/item-actions 菜单体系纯平铺，全库无子菜单先例；home 菜单静态表 DOMAIN_MENU 的形状守卫锁 `commandId ≍ ^bz-[a-z0-9-]+$`，汉字 id 进不了静态表。

## 决策

1. **平铺不子菜单**（2026-11-10 用户拍板）：菜单变成「收集内容 → N 条分类 → 设置」。分类数用户可在 ⚙️ 删减，实际往往少于内置 16；抄记账 ADR-0292「拍平直达项」先例，不给 21 个域共用的 core 浮层组件开子菜单能力。菜单项文案 = 分类名原文（内置名全带「收集」后缀，加「收集到」前缀反而复读），图标统一 `inbox`（与磁贴/ribbon 同源，一组同图标 = 同类动作 × N，用户拍板不逐条配图）。点分类项 = 关首页再弹该分类捕获输入（`openCategoryCapture`，光标直接进输入框），与「收集内容」同一 keepHome 口径。
2. **归属切分：映射归 collect，插入归 home**。`collect/index.ts` 出 `categoryMenuActions()`（实时读 `getCategories()` 映射成菜单项清单——哪些分类、什么命令 id、什么图标是 collect 的知识）；`home/ui.ts attachRowMenu` 只在 `d.id === 'collect'` 时把清单插在「收集内容」之后、「设置」（恒尾项）之前——插哪是 home 的知识。静态表 DOMAIN_MENU 保持两条不动，形状守卫不受汉字 id 冲击。菜单挂在每次渲染后，⚙️ 改完分类下次开首页即生效。
3. **命令真注册，动态循环进 main.ts**（对「命令表裸注册」惯例的显式例外，补齐 CONTEXT.md 承诺）：`bz-collect-<分类名>` 在 onload 按启动时分类清单循环 `addCommand`，与工具坞直达命令（`bz-dock-run-<工具id>`）同一款动态注册与同一代价口径——**启动后增删的分类，命令面板侧重启后生效**（Obsidian 命令表没有安全的运行时增删口子），首页菜单不受此限（每次渲染实时读）。id 进 `registeredCommandIds`，卸载统一摘除。命令名 `日常收集：<分类名>`（记账「记账：记一笔」同款式）。
4. **桌面菜单限高滚动兜底**：`.bz-item-menu` 加 `max-height: 70vh; overflow-y: auto`。平铺 18 项 ≈ 570px+，矮窗口会顶出视口底、尾部项点不到（positionMenu 只平移不缩）；70vh 对全库短菜单（≤6 项）从不触发 = 纯安全网。移动端长按抽屉 `.bz-item-sheet-body` 本就 70vh 内滚（长分类名近全宽行一行放下），零改动即完备，两端口径一致。

## 后果

- 首页右键一步直达任一分类的捕获输入，命令面板多 16 条可搜索的直达命令（搜分类名即得）；CONTEXT.md「每分类一条直达命令」从承诺变事实。
- smoke 命令 id 全清单（`EXPECTED_COMMAND_IDS`）补动态段：从 `DEFAULT_COLLECT_CATEGORIES × categoryCommandId` 展开（16 个汉字 id 手抄必漂移）；测试环境设置未注入 = 恒回落内置 16，清单确定性成立。工具坞的 `bz-dock-run-*` 因登记表测试环境恒空，不进清单。
- 用户自造分类（未预置）在菜单/命令两侧同名直达，捕获时按名落文件，行为与主面板分类卡一致。
- 测试：新增 tests/collect/category-menu.test.ts（纯映射 + 注入链路源码守卫：main.ts 循环、ui.ts 插入点、styles.css 限高）；entry-menu.test.ts 补 collect 静态底座两条的形状锁（分类项不进静态表的契约固化）。
