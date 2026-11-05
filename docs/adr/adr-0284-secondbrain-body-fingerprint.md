# ADR-0284 · 第二大脑正文指纹增量（自 bz fork 吸收 ticket 173/ADR-0078，与 _model 合流为 v10）

日期：2026-11-06 · 状态：已采纳（同日实现）

## 背景

1. 本仓增量索引（ticket 108）以待处理 = 「meta 无该路径条目 ∨ entry.mtime ≠ 文件 mtime」判定，meta 键是文件路径。两类用户可感知的浪费：**在索引范围内挪动文件夹** = 新路径无条目 + 旧路径成孤儿 → 整篇重嵌（调 Ollama）；**只改 YAML**（frontmatter 自 ticket 110 起不进 embedding 文本）= mtime 变 → 整篇重嵌。
2. bz fork（v2.0.0，2026-09 冻结线）为此做过 ticket 173（其 ADR-0078）：正文指纹三层判定 + 挪动孤儿池，meta 升 v10，迁移零成本。两仓 secondbrain 本体 27 文件 21 个逐字节相同，该件是 bz 侧仅存的两件真增强之一（2026-11-06 融合裁决，见 `.scratch/bzg-vs-bz-diff/secondbrain-port-detail.md`）。
3. 本仓 meta 自 issue 422/ADR-0182 起另有 `_model` 字段（换 Embedding 模型整库重嵌，防维度混存写坏 .vec），与 bz 的 v10 语义无重叠——合流是唯一设计点。

## 决策

1. **正文指纹**：`NoteEntry.hash` = 已存 chunks 文本拼接的 FNV-1a（`chunk.ts` 导出 `hashChunks`）。指纹口径 = 切块管线输出（frontmatter 已剥、标题已并入首块），与向量输入严格一致——指纹说没变，向量就真没变。
2. **三层判定**（doRefresh，自愈态 `indexIncomplete` 除外——必须整库重嵌）：mtime 未变 → 跳过（不算指纹，增量路径零新增开销）；mtime 变 → 算新指纹与旧条目比对，一致 → 仅刷新 mtime 登记不重嵌；不一致 → 重嵌。改名必重嵌（标题在首块、指纹变）——指纹与向量输入不脱节，不埋例外。
3. **挪动 = 孤儿池迁移**：删除条目先按指纹入池（单轮 refresh 内存活，未命中照常清理）；新路径文件分块后指纹命中 → 继承旧 chunks 与向量（按旧路径源偏移拷贝）、迁移登记键，全程不调嵌入；重复文本孤儿任取其一（向量相同结果等价）。
4. **版本合流：`VECTOR_STORE_VERSION` 9 → 10 = hash + `_model` 并存**。v9 存量 load 时从已存 chunks 现算指纹就地升级落盘（不读文件、不清库、不重嵌，.vec 直接复用）；v10 直接采用后照旧走模型比对。**模型门先于指纹迁移**：模型不一致时迁移纯属浪费（结果都要整库重嵌），故 v9/v10 统一先过 ADR-0182 的换模型清库门。
5. **缺指纹条目安全兜底**：Syncthing 冲突自愈（ticket 152）按 JSON 段级 union 合并，v9/v10 混合对端可能产出缺 `hash` 的条目——判定处 `entry.hash !== undefined` 守门（缺指纹 = 照旧重嵌一次并落上指纹），孤儿池 `entry.hash ?? 现算` 兜底。永不因缺指纹而跳过该嵌的。
6. **`_model` 与指纹正交**：换模型路径先清库再全量重嵌（指纹随 notes 清空），无交叉 case。

## Considered and rejected

- 把标题排除在指纹外以让改名也不重嵌——指纹会与向量输入脱节（hash 说没变、向量其实变了），bz 线同款拒绝。
- v9→v10 升级清库全量重嵌（早期版本升级惯例）——指纹可从已存 chunks 现算，迁移零成本，清库纯属浪费。
- 按 chunk 粒度记断点指纹——本地单 vault 规模不划算（bz 线同款拒绝）。

## 后果

- 正面：改 YAML / 白名单内挪动不再触发 Ollama 重嵌（用户票 173 的原始痛点）；存量 v9 库升级零成本一次写盘；`saveStore` 顺带把已验证一致的 `_model` 显式记上。
- 代价：meta 体积每条 +8 字符左右；挪动继承只在单轮 refresh 内存活（删与建跨轮则照旧重嵌）——维持整篇粒度，不做 chunk 级断点。
- 测试：`tests/secondbrain/vector-store.test.ts` 移植 bz 指纹五例（v9→v10 迁移 / 挪动继承 / YAML-only 跳过 / 正文编辑重嵌 / 重复孤儿），既有 version 断言 9→10、[3] 部分失败例补 hash 形状。
- 关联：bz ADR-0078（源出线，bz 仓只读）；ADR-0182（_model，本 ADR 与其合流为 v10）；ADR-0185（检索层，不受影响）；ticket 152（Syncthing 自愈，缺指纹条目走安全兜底）。
