# 567：预览弹窗认笔记自己的遮罩（cssclasses 透传）+ 图片/挂起健壮化

日期：2026-12-03 ｜ 分支：wt-review-preview-fix ｜ 来源：用户实测反馈四问（阅读模式/遮罩无效/图片不见/QuickAdd 遮罩）

## 背景

票 565/566 的预览弹窗实测后用户反馈：遮罩功能无效、看不到文档里的图片、想要「在打开的文件里自行使用遮罩」。排查真库（Minimal 主题 + snippets/1.css）定位：

- 用户遮罩 = 片段 `.mt-mask .internal-link { color: currentColor; pointer-events: none }`，靠笔记 frontmatter `cssclasses: mt-mask`（QuickAdd 模板写入）挂到阅读视图生效。
- `MarkdownRenderer.render` **不处理 cssclasses 属性**（那是视图层职责），弹窗容器没有 `.mt-mask` → 遮罩 CSS 永不命中。
- 图片不见 + 可能的 frontmatter 裸显：容器缺 Obsidian 阅读视图标准类（`markdown-preview-view markdown-rendered`），主题（Minimal）对 img 等的规则作用域不命中；且原实现渲染进**未挂载**容器、第 5 参传 `undefined` 组件——媒体嵌入兑现与渲染生命周期均不完整。
- encrypt 域早有先例：真机 `MarkdownRenderer.render` 偶发挂起，需超时兜底。

## 拍板（用户 2026-12-03 反馈即需求）

1. 弹窗仍是只读阅读态（MarkdownRenderer → 静态 HTML，不可能在其中编辑），维持不变。
2. 预览容器挂标准类 `markdown-preview-view markdown-rendered`（域皮内加 padding 归零覆盖，保持弹窗紧凑）。
3. **cssclasses/cssclass 透传**：frontmatter 声明的类原样挂上渲染容器——「文件里自己用遮罩」，QuickAdd 的代码不用搬（遮罩本体 = 片段 CSS + frontmatter，弹窗认了 cssclasses 即生效）。
4. 渲染健壮化对齐 encrypt 先例：先开弹窗（容器挂载）再渲染、传真实 Component、超时降级纯文本（超时/异常都把整容器换成纯文本兜底，防半渲染残骸）。

## Blocked by

None（can start immediately）。

**Status:** ready-for-agent

## 验收

- [ ] 预览容器带 `markdown-preview-view markdown-rendered` 标准类（主题图片规则、frontmatter 隐藏等按阅读视图口径命中）
- [ ] 笔记 frontmatter `cssclasses: mt-mask xxx`（字符串/数组形态）→ 弹窗容器带同名类，遮罩片段 CSS 命中；无 frontmatter 不挂多余类
- [ ] 弹窗先出现、正文后填入（渲染挂载态）；渲染异常/超时 → 纯文本兜底且无残骸
- [ ] 既有 565/566 预览用例全绿（弹窗出现/关闭/内容断言不回归）
- [ ] 门禁 test-affected --since master + tsc --noEmit

## 测试

- 新增 preview.test.ts：标准类断言、cssclasses 三形态透传、无 frontmatter 静默、渲染拒绝 → 纯文本兜底。
- 门禁：test-affected --since master + tsc --noEmit。
