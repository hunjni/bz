# ADR-0285 · 日记隐私门——日记内容零上云的硬开关（自 bz ADR-0106 移植）

日期：2026-11-06 · 状态：已采纳（同日实现）

## 背景

设置层 bz↔BZG 融合（`.scratch/bzg-vs-bz-diff/settings-fusion-plan.md`，按复习域 v2 裁决标准逐项择优落 BZG）盘点发现：bz 有根设置键 `diaryPrivacyGuard`（其仓 ADR-0106；bz 代码注释里的「ADR-0100」是旧编号），BZG 全缺——两条日记→云端路径裸奔：

1. **recap 今日回顾「生成总结」**（`src/recap/summarize.ts`）：AI 提示词的 `buildRecapDigest` 携带日记数字段与日记时间轴痕迹（手动触发）。
2. **smartcat 小橘记忆**（`src/smartcat/memory.ts`）：diary 源观察照常落行为流（`diary:created` 等 `stream: 'behavior'`），此后日小结沉淀、反思素材、对话注入都可能携带日记衍生内容；ADR-0069 的 `exempt` 只覆盖 🔐 加密条目与密码/加密域，普通日记不豁免。

其余 AI 通道（剪藏摘要/影院/书库报告/第二大脑）不碰日记；第二大脑嵌入默认本机 Ollama，不在本裁决范围。

## 决策

移植 bz ADR-0106 语义，新增根设置键 **`diaryPrivacyGuard: boolean`（缺省 `true`，仅显式 `false` 才关闭——宁紧勿松）**，设置页露出：日记本页新增「隐私」组一行。开启时：

1. **recap AI 输入剔除日记**（`summarize.ts`）：`numbersSegments` / `buildRecapDigest` 增 `opts.excludeDiary`，`generateRecapContent` 按隐私门传入——AI 提示词不含日记数字与日记时间轴；写回本地日记的数字行/模板不受影响（本地写盘非上传）。
2. **smartcat 整条豁免**（`memory.ts`）：`addObservation` 新旧签名在路由解析前拦截 `source === 'diary'` 直接返回 null——行为流、记忆流、打分、反思素材、对话注入全部不可达（与 ADR-0069 exempt 同口径且先于路由发生）。
3. **不动冻结面**：日记数据格式、smartcat 数据格式、路由表、其它 AI 通道零改动；🔐 加密条目豁免与隐私门开关无关，恒生效。

## 后果

- 隐私门开启时小橘「懂你」对日记降维：日记条目完全不落流，生命线情绪共振不再感知日记——这是「日记零上云」的直接代价；显式关闭即恢复原行为。
- 行为/记忆流存量中的历史日记条目不追溯清洗（只断新增）；彻底清除走数据体检既有工具另行处理。
- 隔离是结构性的（来源拦截 + 输入剔除）而非文本过滤；**新增 AI 消费点若涉日记必须走同两条闸口**，代码评审按本 ADR 把关。
