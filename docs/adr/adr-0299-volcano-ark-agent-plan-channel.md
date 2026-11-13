# ADR-0299 · 火山方舟 Agent Plan 独立通道——套餐端点/密钥与按量通道并存

日期：2026-11-13 · 状态：已采纳（同日实现）· 关联：ADR-0179（AI 服务商注册表收敛与逐家思考方言）、ADR-0193（输出上限硬护栏）

## 背景

用户在火山方舟控制台订阅了 **Agent Plan**（`console.volcengine.com/ark/region:cn-beijing/subscription/agent-plan`），希望插件 AI 走这套套餐额度。官方文档（`docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview`、`agent-plan-personal-other-tools`）与本仓现状有三处硬碰：

1. **地址不同**。Agent Plan 的 OpenAI 兼容 Base URL 是 `https://ark.cn-beijing.volces.com/api/plan/v3`；插件现有 `volcano-ark` 通道走 `https://ark.cn-beijing.volces.com/api/v3`，那是按量付费地址——**往那里发套餐流量不扣套餐额度、照常按量计费**。
2. **Key 不同**。Agent Plan 的 API Key 是套餐专属，与平台普通 API Key 不通用：混用表现为 401（套餐地址发平台 Key）或「不扣套餐、额外计费」（按量地址发套餐 Key）。
3. **模型清单拉不到**。套餐端点 `/api/plan/v3/models` 返 404（模型发现只在管理面、需 AK/SK），设置面板「获取模型名」的通用 `/models` 路径对这条通道必败。

另有一条**条款风险**必须留档：官方概览原文「文本生成模型及向量化模型不可用于 API 调用」「在非 AI 工具中使用 Agent Plan 权益对应的 Base URL 和 API Key 有可能被识别为滥用/违规」→「会导致订阅停用或账号封禁」。bz 是 Obsidian 插件直连 API，不在官方列出的工具清单（Codex / Claude Code / OpenCode / OpenClaw / TraeCode / Cline / Cursor…）内。2026-11-13 用户拍板接受该风险、照接；本 ADR 记录原文与拍板，便于日后追溯，不构成合规背书。

## 决策

1. **新增独立通道，不改现有 `volcano-ark`**：注册表加 `volcano-ark-plan`（展示名「火山方舟 Agent Plan」，端点 `/api/plan/v3`），与按量通道 `volcano-ark`（`/api/v3`）并存。照 `zhipu` / `zhipu-plan` 先例——端点、密钥键（`volcanoArkPlanApiKey`）、模型覆盖、思考档位全部 per-provider 隔离，切通道互不污染。
2. **默认模型 `deepseek-v4.1-flash`**：套餐内最便宜的一档、`model-limits` 已收录官方最大输出（393216）；插件后台（自动摘要、打标）批量调用优先省额度。要更强模型在「模型名称」行按 provider 覆盖，不动注册表。
3. **静态模型清单**：`AIProviderDescriptor` 新增可选 `modelOptions`；`fetchProviderModels` 见到它就**直接返回、不发 `/models`、不要求先填密钥**。清单固化官方套餐文本模型 13 个 + `ark-code-latest` 别名，模型池变动时改注册表一行。
4. **思考档位按默认模型方言给全四档**（auto / 关 / 低 / 高 / 最高，DeepSeek 系 `thinking.type` + `reasoning_effort`）：套餐聚合豆包/DeepSeek/GLM/Kimi，参数方言本不相同，单通道只能照顾默认模型；档位值仍按 provider 存，换模型时报错由服务端返回，面板不预判。
5. **套餐额度不设输出硬护栏**：AFP 是套餐计量单位，不是 token 上限；`maxOutputCap` 留空，兜底档 8192，具体模型上限交给 `model-limits` 按模型名解析（同聚合通道口径）。

## 后果

- **按量通道原样保留**：`volcano-ark` 的端点、密钥、模型、思考表一字不动；已有 `volcanoArkApiKey` 的存量用户不受影响。两条通道在设置下拉里相邻，靠展示名区分。
- **密钥不由代码写入**：新键 `volcanoArkPlanApiKey` 缺省空串，用户在「设置 → AI 服务商 → 火山方舟 Agent Plan」密钥行自行粘贴套餐专属 Key；代码/仓库不落密钥。
- **换模型可能踩方言**：「关闭」档对 `glm-5.3*` 必被拒（GLM 强制思考），Kimi 是否认 `reasoning_effort` 未核；默认 `deepseek-v4.1-flash` 不受影响。真长期用别家模型时，再按模型名分方言（届时 `AIThinkingSpec` 需支持按模型选表）。
- **`/models` 请求省掉**：静态清单在 `fetchProviderModels` 最前短路，选中即回填；清单过期表现为「列表里有、服务端不认」，报错由请求链返回，不静默。
- **测试**：注册表八条通道 id 清单（`ai.test.ts` / `ai-models.test.ts` / `ai-cov.test.ts`）、密钥行 8 行（`settings-input-modes.test.ts`）、下拉标签（`settings-panel.test.ts`）、静态清单零请求且缺密钥可列（`ai-models.test.ts`）、套餐描述符端点/密钥键/思考四档（`ai.test.ts`）。
