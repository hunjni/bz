# ADR-0291 · 书库豆瓣补全——书籍出版信息/评分/ISBN 一键抓取（影院抓取基建的书籍同源兄弟）

日期：2026-11-08 · 状态：已采纳（同日实现） · 关联：ADR-0129/0177/0178（影院豆瓣抓取链与写回口径）、ADR-0287/0289（bookshelf.json 标记文件）、ADR-0290（书库生命周期）

## 背景

书库的书目信息靠手填（author/category），出版社/出版时间/译者/ISBN/豆瓣评分/封面全空白。影院域在 ADR-0129/0177/0178 已把整套豆瓣抓取搬进插件（三路检索链、串行队列防风控、Cookie/UA、移动端可用、「缺失才填」写回）——书籍走同一个 rexxar subject 接口，书籍条目自带 出版社/出版年/译者/页数/定价 扁平字段 + 评分，比影视还全（不需要 ApiZero 付费接口）。

**接口契约实测（2026-11-08，本机网络）**：
- `book.douban.com/j/subject_suggest?q=<书名>` → `[{title, id(=sid), author_name, year, pic, type:"b"}]`（书条目 type='b'，混条目需滤；**ISBN 反查恒 []——已废**）
- `m.douban.com/rexxar/api/v2/subject/<sid>`（Referer book.douban.com/subject/<sid>/）→ **扁平键**（非 attrs 包裹）：`author[]/translator[]/press[]/pubdate[]/pages[]/price[]/rating{count,value}/cover_url/url`；**ISBN 不在其中**
- `…/subject/<sid>/tags` → `{tags:[…]}`（tags[0] 常是书名本身「小王子」）
- ISBN 唯一来源 = 详情页 HTML（97[89]\\d{10} 正则）——影院当年因风控退役过 HTML 详情页，书籍侧无 JSON 替代，做**尽力而为第三腿**

## 决策

1. **触发面**：单本手动（借书卡「豆瓣补全」钮 + 书脊菜单同名项，md/EPUB 全状态可点——缺失才填可重复补）+ 命令 `bz-bookshelf-douban-fill` 批量补全（全库扫缺豆瓣链接的书，串行 4s 间隔、被拦退避 45s——影院批量口径同值；同名多版本不弹窗计 skipped 交单本手动；面板开着先拒绝）。
2. **检索两路**：书名（尾贴 ISBN 自动剥）走 book suggest → m.douban rexxar search（target_type='book' 滤条）——与影院三路链同构但 host/滤条相反，**链体不直接复用**；复用的是 `doubanHeaders`（Cookie/UA 构造单点，同一 `cinemaDoubanCookie` 设置键——一个豆瓣帐号一份配置）与「缺失才填」口径。**唯一命中自动采用，多候选弹确认弹窗**（列书名/作者/年份/缩略封面点选）。
3. **字段与落点**：
   - md 书 → frontmatter 中文键（影院豆瓣键同风格）：`作者/出版社/出版时间/译者/isbn/页数/定价/豆瓣评分/评分人数/豆瓣链接`（**缺失才填**，豆瓣链接 string 形态恒写修正脏值）+ `category` 缺失才用豆瓣标签回填（首个非书名/作者 tag）+ **封面** downloadBinary 写 `CONFIG/BOOK/<书名>/douban-cover.jpg`（cover 键缺失才填）
   - EPUB 书 → `bookshelf.json` BsMark.douban 包（逐字段缺失才填、url 恒写）——不是 md 没处写 frontmatter，rebuildItems 覆盖并入后借书卡台账消费
   - md 写回复用影院 `updateFrontmatterFields`（行级缺失才填已测，vault.process 原子读改写）
4. **借书卡台账加豆瓣行**：出版社/出版时间/译者/ISBN/豆瓣评分（含人数）——有值才渲染。

## 后果

- 书籍字段解析各归各域（bookshelf/douban-fetcher.ts 新文件），影院 fetcher 仅导出 doubanHeaders/FmFieldSpec/updateFrontmatterFields 三个复用件（零行为变化，影院 453 测试全绿）。
- ISBN 命中率受详情页 HTML 风控影响（尽力而为）——缺 ISBN 不影响其余字段落袋；ISBN 反查检索不可用（接口已废），检索键只认书名。
- 豆瓣 Cookie 复用影院设置键——用户在影院配过 Cookie 即直接生效于书库；没配也能用（未登录态过率略低）。
- 批量补全只扫「缺豆瓣链接」的书（doubanUrl 判据）；已补全的书不重抓，想刷新单本手动（缺失才填，手工值永不覆盖）。
- CONTEXT.md 新词条「豆瓣补全」；「书库 EPUB 条目」补 BsMark.douban 落点。
- **失败语义修订（2026-11-08 首日实测踩坑）**：requestUrl 加 `throw:false`——HTTP 4xx/5xx（403/418 风控）返回 null 归 **blocked**（风控话术 + Cookie 建议），真网络异常（DNS/socket 抛错）归 **network**（检查网络话术）；此前 403 被抛错吞成 null 统一报「网络不通」，误导排查。**不发自定义 User-Agent**——豆瓣实测不挑 UA（curl 无 UA 也 200），requestUrl 受限头处理是纯故障面。
- **可见性与分类通道修订（2026-11-09 修订 3）**：补全成功后**内存条目同步**（镜像缺失才填）+ **自动重开借书卡**展示新台账 + 通知带落袋摘要（评分/出版社/出版时间/分类）——不再「显示成功但不知道写了啥」。**EPUB 分类回填补通**：BsMark.douban.category 通道此前缺失（EPUB 分类来自 weave subjects，回填无落点），补上后 rebuildItems 在条目无分类时并入；**readBookMarks 过滤条件修正**——纯豆瓣标记（无 fav/abandoned）此前被整条滤掉，EPUB 豆瓣字段永远进不了内存（用户实测「还是未分类」的根因之一）。
- **检索兜底路换搜索页（2026-11-09 修订 4）**：诊断轨迹（bookshelf-debug.json 环形缓冲）实测用户链路——suggest 200 空数组后 rexxar search 恒 403（任何 Referer，**对书已废**；subject 详情/tags 接口仍活）。兜底路从 rexxar search 换成 **www.douban.com/search?q=…&cat=1001 结果页 HTML**（服务端滤书，块内 sid/标题/作者/译者/出版社/年份/评分/封面一应俱全，比 suggest 还全）；登录墙（accounts 跳转且无结果块）归 blocked。解析器 parseBookSearchPage 纯函数 + 实测块结构夹具锁定。
- **检索链三段化（2026-11-09 修订 5）**：诊断轨迹证明 www 搜索页走 Node https 恒 403（TLS 指纹级拦截——curl 同头 200，仅网页端点严格，JSON 端点宽松），www 搜索页撤。检索链 = **suggest(全名) → suggest(主书名变体，剥副标题/版次) → 2s 重试 → book.douban.com/subject_search 内嵌 __DATA__ 兜底**（同 host 宽松池；「搜索访问太频繁」限流信号归 blocked 给限流话术）。修订 4 的 www 搜索页路存活期不足半小时即被实测否掉。
- **桌面端 Node 直连优先（2026-11-09 修订 3）**：用户配了 Cookie 仍被风控——怀疑 requestUrl（Electron 会话）不原样发自定义 Cookie 头（会话 Cookie 罐接管/剥离），登录态到不了豆瓣。桌面端改为 **Node https 直连优先**（请求头逐字发出，与 curl 等价实测 200），requestUrl 降为移动端与 Node 异常时的兜底；封面下载同优先级。
- **Node 直连兜底（2026-11-08 修订 2）**：requestUrl 在个别机器上对豆瓣域名整条抛错（用户实测：curl 全通、插件恒「网络不通」——Electron 网络栈/代理/证书组合故障，无法远程复现）。桌面端（window.require 可用）httpGet 在 requestUrl 抛错时用 Node `https` 模块直连重试一次（gzip 关、手动跟一跳 3xx、20s 超时）——HTTP 有响应走状态判定（4xx 归 blocked），直连也连不上才保留原异常（network）；移动端无 Node 保持 requestUrl 单通道。封面二进制下载不接兜底（失败静默跳过，nice-to-have）。
