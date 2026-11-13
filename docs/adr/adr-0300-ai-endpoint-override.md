# ADR-0300 · AI 接口地址进设置面板——per-provider Base URL 覆盖

日期：2026-11-13 · 状态：已采纳（同日实现）· 关联：ADR-0299（火山方舟 Agent Plan 通道）、ADR-0179（注册表驱动与 per-provider 覆盖）

## 背景

接入地址原本是注册表硬编码的（`AIProviderDescriptor.endpoint`），设置面板只能改密钥、模型名、最大输出与思考档位。ADR-0299 接 Agent Plan 时暴露出问题：控制台/文档给的是 `https://ark.cn-beijing.volces.com/api/plan/v3`，但这类地址会随套餐档位、区域、网关代理变化，用户拿到的值与注册表不一致时，界面没有任何入口可改——只能改代码重发版。

## 决策

1. **新设置键 `aiEndpointOverrides: Record<providerId, string>`**：与模型/最大输出/思考档位同一套 per-provider 口径，键 = provider id，切服务商互不污染。
2. **解析单源 `providerEndpointOf(id, settings)`**（`core/ai.ts`）：覆盖值（去首尾空白）非空则用覆盖，否则回落注册表 `endpoint`；统一去掉尾部斜杠，因为请求链与模型列表都按 `${endpoint}/chat/completions`、`${endpoint}/models` 拼接。请求解析（`getAIProvider`）与「获取模型名」（`ai-models`）共用这一处，禁止第二份判定。
3. **面板一行「Base URL」**：放在 LLM 组「模型配置」首位（模型名称之前），`text` 行按当前 provider 读写覆盖 map。**输入框只回显覆盖值，未填就空着；不预填注册表默认地址**——2026-11-13 实测：把默认值预填进输入框，用户点进去粘新地址会变成「默认 + 新地址」两串拼接，请求必然失败。占位提示固定为「留空用默认地址」，默认值写在帮助文案的示例里（模型行同口径：候选值不占正文）。清空即回落默认。不做格式校验，写错由服务端直接拒绝。
4. **Ollama 特例**：注册表填的是 `/v1` 兼容面、模型列表挂在服务根，覆盖值同样按「去 `/v1` 再拼 `/api/tags`」处理，避免面板改了地址而模型列表还打 localhost 的缝。
5. **零迁移**：新键缺省 `{}`；旧数据无此键即走注册表默认，行为与升级前逐字一致。

## 后果

- 用户可把任意通道指向自建网关/代理/区域端点；改完保存即 `resetAIProviderCache`，下一次请求生效（设置保存路径原有失效逻辑，无需新增）。
- 覆盖的是**根地址**，不是完整请求 URL：填到 `/v3` 这一级，插件自己拼 `/chat/completions`；把完整 URL 粘进来会拼出双路径，由请求报错暴露（帮助文案已写明）。
- 地址是自由文本、无 SSRF 防护：这是用户在自己机器上配置自己的出口，与模型名/密钥同性质，不额外设限。
- 测试：请求地址取覆盖并去尾斜杠（`ai.test.ts`）；`/models` 与 Ollama `/api/tags` 同源取覆盖（`ai-models.test.ts`）；面板按 provider 读写/切回/清空回落（`settings-schema-ui.test.ts`）；文案 lint 纳入新行（标题 4 字、描述 12 字）。
