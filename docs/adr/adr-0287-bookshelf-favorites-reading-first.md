# ADR-0287 · 书库好书珍藏 + 「在读优先」缺省排序——收藏与阅读状态正交、读完自动沉入常规区

日期：2026-11-08 · 状态：已采纳（同日实现） · 关联：ADR-0270（缺省数据根 storage/）、ADR-0013（weave 数据同源直改）、issue 223（借书卡纯只读拍板，本决策开两口）、issue 218（书脊墙三档排序）、issue 194（默认视图接线）

## 背景

书库的「在读 / 已读 / 未读」分类与筛选早已存在（状态是派生字段：md 书按 frontmatter `readingDate`/`completionDate`，EPUB 由 weave-data 驱动），但有两块缺口：① 用户想收藏好书——收藏不是阅读状态，一本珍藏的书读完仍是已读，现有四张状态标签装不下；② 排序三档（最近读完/时长最长/书名）里已读书按读完日期混排在最前，「正在读的几本书」永远沉在下面，用户要的是「在读的浮顶、读完自动沉底、剩下的自动重排」。

## 决策

1. **珍藏与阅读状态正交，不是第 4 个状态**：墙头标签行加第 5 张纸质标签「好书 · 珍藏」（计数、点选筛选、再点回全馆，与状态标签同构单选）；书脊左上角挂 lucide 星标角标（与右上「讫」印对角，已读+珍藏同脊不撞）；入口在借书卡（点书脊 → 借书卡 → 「珍藏」钮原位翻转标签）。阅读报告第一版不掺珍藏口径。珍藏语不做——借书卡 `bookReview`（书评引言）已是承载位。
2. **落盘 = bz 自有存储 `bookshelf.json`**（数据目录 `<存储路径>/bookshelf.json`，`Record<键, true>`）：md 书键 = 文件路径、EPUB 键 = `epubVaultPath`（与渲染层 `itemId` 同口径，契约对照测试锁死）。**不写 frontmatter**（EPUB 不是 md 没处写、两形态一套机制优先）、**不写 weave-data.json**（那是 Weave 的数据契约，fork-weave-src 043，越界写会被 Weave 侧升级踩掉）。读改写整体入 core per-path 串行队列；**读侧不建文件**（news.json「文件缺失不建」同口径——rebuildItems 被 home 时间线复用，那条链断言空库不落盘）；书改名/删除后键悬挂读侧容忍（墙上看不见即可，盘上不清理）。
3. **排序加第 4 档「在读优先」并升为新缺省**：在读组置顶（组内按最近阅读新→旧——EPUB 用精确时刻 `readingAt`，md 书只有起读日期），其余书按主日期新→旧；读完（状态翻转）即自动掉出置顶组插进常规区。`recent`（最近读完）语义不变、仍可显式选回。
4. **存量缺省一次性升级**（migrateAutoUpdateDefault 同款三层范式）：DEFAULT 缺省改 `reading-first`；老库 data.json 里躺着 DEFAULT 补出的 `'recent'`（及其别名 `date`/`author`）由 `migrateBookshelfReadingFirstSort` 在 onload 一次性改写并打哨兵 `bookshelfSortDefaultedOn`；此后用户显式选回 recent 不再被翻；`time`/`title` 尊重存量。`applyDefaultView` 未知值回落当前缺省档（与 side 非法值回落 `'all'` 同原则）。
5. **借书卡「纯只读」拍板（issue 223）开两个口子，仅此两个**：①「珍藏/取消珍藏」（bookshelf.json 翻转）；②「标记读完」只给**在读 md 书**——写 frontmatter `completionDate=今天` + `readingProgress=100`，内存先行同步翻已读（cinema「内存先行」同款），EPUB 永不显示（读完由 Weave 报 completedTime，手标越契约）。编辑/删除仍然禁止。

## 后果

- 借书卡不再是纯展示：UI 事件多两条写链（bookshelf.json 串行队列 / processFrontMatter），fail 分支有人话通知不静默。
- 书库与收藏本（favorites 域）语义彻底分家：CONTEXT.md 新词条「好书珍藏」，_Avoid_「收藏本」。
- `SortKey` 四档、设置面板「默认排序」多一项；SORT_LABEL 键序即 segmented 展示序（在读优先居首）。
- 存量用户首次启动多一次设置落盘（哨兵写入，同 autoUpdate 迁移先例）。
- EPUB 书改名（vault 内移动文件）会丢珍藏标记（键 = vaultPath）；md 书同理。可接受——v1 不做键迁移。
