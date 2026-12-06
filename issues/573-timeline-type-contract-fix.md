# 573: 挂账修复——时间线日记 frontmatter 读 `category` 应为 `type`

日期：2026-12-06
用户拍板：ADR-0307 后果节挂账，本轮顺手修
关联：ADR-0131（属性契约单源）· 与 569–572 无依赖
状态：已实现（2026-12-06，wt-diary-overview 门禁全绿）

## 背景

`src/home/timeline-collect.ts` 读日记 frontmatter 用了 `category` 键，ADR-0131 契约是 `type`（英文键单源，中文键按「属性不可信」走题目降级）——时间线的日记文案可能恒为「日记」。

## 设计

- 改读 `type`，走 `core/diary-format` 的解析口径，不手撕 YAML。

## 改动面

- `src/home/timeline-collect.ts` 一处；测试补例。

## 测试

- `type` 列表 / 单值时时间线文案正确；缺 `type` 回落「日记」。

## 不在本轮

- 时间线其他口径。
