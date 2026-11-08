# ADR-0293 · 书库手动调整分类——已有分类点选 + 自定义输入，用户手选永远优先

日期：2026-11-09 · 状态：已采纳（同日实现） · 关联：ADR-0291（豆瓣分类回填）、ADR-0098/0099（分类单层契约）、ADR-0287/0289（借书卡/书脊菜单交互范式）

## 背景

书库分类（题材）此前只有派生来源：md 书 frontmatter `category`、EPUB weave subjects[0]、豆瓣 tags 回填——用户想手动归置一本书（比如把一本「未分类」挪进已有类、或纠正豆瓣回错的类）没有入口。

## 决策

1. **入口 = 书脊右键/长按菜单「调整分类」**（借书卡操作行暂不加——行内已有四钮，后续需要再说）。
2. **对话框穿本域皮**（`bz-bs-cat-popup` + 书架墙肤类）：已有分类作**点选块**（按册数降序、排除「未分类」——那是无分类的展示态不是分类），**自定义输入优先**（输入非空时忽略块选）；确认钮文案随选择变化（保存为「X」/ 归入「X」）；空值置灰。
3. **落点按形态分家，与既有数据源真相一致**：md 书写 frontmatter `category`（用户显式动作**直接覆盖**——非缺失才填）；EPUB 书落 `bookshelf.json` BsMark.userCategory（不是 md 没处写 frontmatter）。
4. **覆盖语义**：rebuildItems 对 EPUB 先行应用 `userCategory`——weave subjects 与豆瓣 tags 回填都让位（用户手选 > weave > 豆瓣）；md 书 frontmatter 即数据源真相，不走标记覆盖。
5. **读写收口**：`setBookCategory` 单函数双形态；`readBookMarks` 过滤条件补 `userCategory`（否则纯手动分类标记会被整条滤掉——豆瓣批同款坑，此处吸取教训直接覆盖）。

## 后果

- 书脊菜单五项起步（在读时更多）；分类分区与墙头标签行册数随调整实时重排（内存同步 + renderAll）。
- EPUB 的 userCategory 一旦设置，豆瓣/Weave 的自动分类永远让位——想回到自动派生只能清 bookshelf.json 里的键（暂无 UI，属边缘操作）。
- CONTEXT.md「分类 (Category)」词条补手动调整口径。
