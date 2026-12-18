# 587: EPUB 书评上书页——藏书票/回忆墙数据口开给 EPUB

日期：2026-12-18
用户拍板：EPUB 书评先落 bookshelf.json 标记（ADR-0308 补记，书库域内闭环，当日已交付）；「上书页」留本票
关联：ADR-0308（含 2026-12-18 两则补记）· 依赖无
状态：已实现（2026-12-18 当日，wt-bs-epub-wall 门禁绿）

## 背景

EPUB 书评自 2026-12-18 起可写（`BsMark.review`，借书卡引文区即写即见），但日记域藏书票/回忆墙/书评全文纸的数据源是 `mdFilesUnder` + `parseBookFile` 直扫书库目录 md frontmatter，不读书库内存条目——EPUB 书评写得了、上不了书页（md 书评不受影响）。

## 落地（方向二：书库导 API，日记消费）

- 书库域 `loadReviewedEpubBooks`：loadEpubItems + 标记表并回 bookReview 的轻量**纯读取**组合（不动 `M.items`），合并口径单源在书库域；
- 日记域 `loadOtherEntries` 加第五路 EPUB 源，`parseEpubReviewItem` 塑形与 md 书目同构（日期 = completionDate 优先回落 readingDate、id 锚 epubVaultPath、封面拼 content 供 extractMedia）；
- 藏书票/回忆墙/书评全文纸零新增接线——全文纸走 byEid 内存映射自动可达；EPUB 书票按完成日归页（同 md）。

## 顺手项（不影响本票主线）

- smartcat `context-source.ts` 的 bookReview 正则扫描同样只认 md 文本，EPUB 不覆盖（影响极小）。

## 不在本轮

- md 书评与 EPUB 书评的合并展示排序细则、书评纸（全文纸）的 EPUB 专属形态——现状与 md 同构已够用。
