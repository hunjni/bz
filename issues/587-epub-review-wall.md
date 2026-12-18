# 587: EPUB 书评上书页——藏书票/回忆墙数据口开给 EPUB

日期：2026-12-18
用户拍板：EPUB 书评先落 bookshelf.json 标记（ADR-0308 补记，书库域内闭环，当日已交付）；「上书页」留本票
关联：ADR-0308（含 2026-12-18 补记）· 依赖无
状态：挂账（未开工）

## 背景

EPUB 书评自 2026-12-18 起可写（`BsMark.review`，借书卡引文区即写即见），但日记域藏书票/回忆墙/书评全文纸的数据源是 `mdFilesUnder` + `parseBookFile` 直扫书库目录 md frontmatter，不读书库内存条目——EPUB 书评写得了、上不了书页（md 书评不受影响）。

## 方向（未细设，开工时再拍）

- 日记域 `loadSpecialEntries` 开 EPUB 数据口：把有评 EPUB 书（`mark.review` 非空）并进书页数据，与 md 书目同走 `exlibrisHTML`（封面走 weave cover 源）；
- 或书库域导出「有评书目」统一列表供日记消费——避免日记直读 bookshelf.json（跨域落盘耦合，data.ts 键口径是 bookshelf 域内部事实）。

## 顺手项（不影响本票主线）

- smartcat `context-source.ts` 的 bookReview 正则扫描同样只认 md 文本，EPUB 不覆盖（影响极小）。

## 不在本轮

- md 书评与 EPUB 书评的合并展示排序、书评纸（全文纸）的 EPUB 形态——随主线一起设计。
