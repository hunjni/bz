// @vitest-environment node
/**
 * 书库豆瓣抓取测试（ADR-0291）：解析纯函数 / 检索两路链 / 详情扁平键解析 / 分类回填 /
 * ISBN 第三腿 / 写回「缺失才填」（md frontmatter + EPUB BsMark）/ 单本编排。
 * 夹具取自 2026-11-08 实测真实响应形状（小王子 subject 1084336）。
 */
import { describe, it, expect } from 'vitest';
import { MockVault, mockAppWithVault, parseFrontmatter } from '../mock-vault';
import { makeApp } from '../helpers/app';
import {
  parseBookSuggest, parseBookSearchPage, parseIsbnFromHtml, pickCategoryTag, cleanBookQuery,
  queryBookCandidates, fetchBookSubject, fillBookDouban, applyDoubanFieldsMark,
  type DoubanBookDeps,
} from '../../src/bookshelf/douban-fetcher';

/** 实测 suggest 响应形状（小王子，UTF-8） */
const SUGGEST_JSON = JSON.stringify([
  { title: '小王子', url: 'https://book.douban.com/subject/1084336/', pic: 'https://img3.doubanio.com/view/subject/s/public/s1237549.jpg', author_name: '[法] 安东尼·德·圣-埃克苏佩里', year: '2003', type: 'b', id: '1084336' },
  { title: '电影小王子', url: 'https://movie.douban.com/subject/25774504/', pic: '', author_name: '', year: '2015', type: 'movie', id: '25774504' },
  { title: '小王子', url: 'https://music.douban.com/subject/1401863/', pic: '', author_name: '', year: '', type: 'music', id: '1401863' },
]);

/** 实测 www.douban.com/search 结果页首个结果块结构（2026-11-09 小王子；块间以 <div class="result"> 分隔） */
const SEARCH_PAGE_BLOCK = [
  '<div class="result">',
  '  <div class="pic">',
  '    <a class="nbg" href="https://www.douban.com/link2/?url=https%3A%2F%2Fbook.douban.com%2Fsubject%2F1084336%2F&amp;query=x&amp;cat_id=1001" target="_blank" title="小王子" ><img src="https://img3.doubanio.com/view/subject/s/public/s1237549.jpg"></a>',
  '  </div>',
  '  <div class="content">',
  '    <div class="title">',
  '      <h3>',
  '        <span>[书籍]</span>&nbsp;<a href="https://www.douban.com/link2/?url=x" target="_blank" >小王子 </a>',
  '      </h3>',
  '      <div class="rating-info">',
  '        <span class="rating_nums">9.1</span>',
  '        <span>(805042人评价)</span>',
  '        <span class="subject-cast">[法] 安东尼·德·圣-埃克苏佩里 / 马振骋 / 人民文学出版社 / 2003</span>',
  '      </div>',
  '    </div>',
  '  </div>',
].join('\n');

/** 实测 rexxar 书籍详情扁平键（小王子 1084336 关键字段子集） */
const BOOK_SUBJECT_JSON = JSON.stringify({
  title: '小王子',
  author: ['[法] 安东尼·德·圣-埃克苏佩里'],
  translator: ['马振骋'],
  press: ['人民文学出版社'],
  pubdate: ['2003-8'],
  pages: ['97'],
  price: ['22.00元'],
  rating: { count: 805035, value: 9.1, star_count: 4.5 },
  cover_url: 'https://img3.doubanio.com/view/subject/l/public/s1237549.jpg',
  url: 'https://book.douban.com/subject/1084336/',
  tags: [],
  subtype: 'book',
});

const TAGS_JSON = JSON.stringify({ tags: ['小王子', '童话', '经典', '圣埃克苏佩里', '外国文学'] });
const ISBN_HTML = '<div id="info">出版社: 人民文学出版社<br/>ISBN: 9787020042494<br/>装帧</div>';

function mkDeps(over: Partial<DoubanBookDeps> & { routes?: Record<string, string> } = {}): DoubanBookDeps {
  const routes = over.routes ?? {};
  return {
    httpGet: async (url) => routes[url] ?? routes['*'] ?? null,
    downloadBinary: async () => null,
    writeBinary: async () => {},
    mkdir: async () => {},
    doubanCookie: over.doubanCookie,
  };
}

describe('豆瓣书籍解析纯函数（ADR-0291）', () => {
  it('parseBookSuggest：只留 type=b 书条目（影视/音乐滤掉），sid=id 直取', () => {
    const r = parseBookSuggest(SUGGEST_JSON);
    expect(r.length).toBe(1);
    expect(r[0].sid).toBe('1084336');
    expect(r[0].title).toBe('小王子');
    expect(r[0].author).toContain('圣-埃克苏佩里');
    expect(r[0].year).toBe('2003');
    expect(parseBookSuggest('not json')).toEqual([]);
    expect(parseBookSuggest('[]')).toEqual([]);
  });

  it('parseBookSearchPage：每块一个候选（sid=moreurl 数字 / h3 首锚标题 / cast 行拆作者与年份）', () => {
    const html = `<html><body>${SEARCH_PAGE_BLOCK}${SEARCH_PAGE_BLOCK.replace('1084336', '20443559')}</body></html>`;
    const r = parseBookSearchPage(html);
    expect(r.length).toBe(2);
    expect(r[0].sid).toBe('1084336');
    expect(r[0].title).toBe('小王子');
    expect(r[0].author).toBe('[法] 安东尼·德·圣-埃克苏佩里');
    expect(r[0].year).toBe('2003');
    expect(r[0].pic).toContain('doubanio.com');
    expect(r[1].sid).toBe('20443559');
    // 无 sid 的块（导航等杂项）跳过；实体解码
    const withEntities = '<div class="result"><a onclick="moreurl(this,{sid: 777})" title="t"></a><h3><a>A &amp; B&#39;s</a></h3></div>';
    const e = parseBookSearchPage(withEntities);
    expect(e[0].sid).toBe('777');
    expect(e[0].title).toBe("A & B's");
    expect(parseBookSearchPage('<html>登录墙无结果块</html>')).toEqual([]);
  });

  it('parseIsbnFromHtml：详情页 HTML 首个 ISBN13', () => {
    expect(parseIsbnFromHtml(ISBN_HTML)).toBe('9787020042494');
    expect(parseIsbnFromHtml('登录墙 HTML 没有 ISBN')).toBe('');
    expect(parseIsbnFromHtml('978702004249 是 12 位不匹配')).toBe('');
  });

  it('pickCategoryTag：跳过书名本身与作者名片段，取首个真分类 tag', () => {
    expect(pickCategoryTag(['小王子', '童话', '经典', '圣埃克苏佩里', '外国文学'], '小王子', '[法] 安东尼·德·圣-埃克苏佩里')).toBe('童话');
    expect(pickCategoryTag([], 'x', '')).toBe('');
    expect(pickCategoryTag(['小王子'], '小王子', '')).toBe('');
  });

  it('cleanBookQuery：剥掉书名尾误贴的 ISBN（反查接口已废，尾缀只会搜不到）', () => {
    expect(cleanBookQuery('活着 9787506365437')).toBe('活着');
    expect(cleanBookQuery('小王子 ISBN:9787020042494')).toBe('小王子');
    expect(cleanBookQuery('普通书名')).toBe('普通书名');
  });
});

describe('检索两路链（ADR-0291：suggest → www 搜索页）', () => {
  it('suggest 命中即用；登录墙 JSON 归 blocked；200+空数组交下一路搜索页', async () => {
    const hit = await queryBookCandidates('小王子', mkDeps({ routes: { 'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': SUGGEST_JSON } }));
    expect(hit.kind).toBe('hit');
    expect(hit.candidates[0].sid).toBe('1084336');
    // 软拒绝：suggest 返回空数组 → 交 www 搜索页（第三路，rexxar search 对书 403 已废）
    const fallback = await queryBookCandidates('小王子', mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': '[]',
      'https://www.douban.com/search?q=%E5%B0%8F%E7%8E%8B%E5%AD%90&cat=1001': `<html><body>${SEARCH_PAGE_BLOCK}</body></html>`,
    } }));
    expect(fallback.kind).toBe('hit');
    expect(fallback.candidates[0].sid).toBe('1084336');
    // 登录墙 JSON（suggest 带 code）→ blocked
    const blocked = await queryBookCandidates('小王子', mkDeps({ routes: { '*': '{"code":99}' } }));
    expect(blocked.kind).toBe('blocked');
    // 两路全空无拦 → notfound
    const none = await queryBookCandidates('不存在的书', mkDeps({ routes: { '*': '[]' } }));
    expect(none.kind).toBe('notfound');
  });

  it('搜索页登录墙（accounts 跳转且无结果块）归 blocked', async () => {
    const r = await queryBookCandidates('小王子', mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=%E5%B0%8F%E7%8E%8B%E5%AD%90': '[]',
      'https://www.douban.com/search?q=%E5%B0%8F%E7%8E%8B%E5%AD%90&cat=1001': '<html><script>window.location="https://accounts.douban.com/passport/login"</script></html>',
    } }));
    expect(r.kind).toBe('blocked');
  });

  it('检索键剥 ISBN 尾缀后请求（URL 内已编码）', async () => {
    let asked = '';
    const deps = mkDeps();
    deps.httpGet = async (url) => { asked = url; return SUGGEST_JSON; };
    await queryBookCandidates('活着 9787506365437', deps);
    expect(decodeURIComponent(asked)).toContain('q=活着');
    expect(asked).not.toContain('9787506365437');
  });
});

describe('详情解析（扁平键 + tags + ISBN 第三腿）', () => {
  it('fetchBookSubject：扁平键取字段 + rating 拆分 + 分类 tag + HTML ISBN', async () => {
    const deps = mkDeps({ routes: {
      'https://m.douban.com/rexxar/api/v2/subject/1084336': BOOK_SUBJECT_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/1084336/tags': TAGS_JSON,
      'https://book.douban.com/subject/1084336/': ISBN_HTML,
    } });
    const info = await fetchBookSubject('1084336', '小王子', deps);
    expect(info?.author).toBe('[法] 安东尼·德·圣-埃克苏佩里');
    expect(info?.translator).toBe('马振骋');
    expect(info?.press).toBe('人民文学出版社');
    expect(info?.pubDate).toBe('2003-8');
    expect(info?.pages).toBe('97');
    expect(info?.score).toBe('9.1');
    expect(info?.scoreCount).toBe('805035');
    expect(info?.category).toBe('童话');
    expect(info?.isbn).toBe('9787020042494');
    expect(info?.url).toContain('book.douban.com/subject/1084336');
    // 被风控（登录墙）→ null
    const blocked = await fetchBookSubject('1', 'x', mkDeps({ routes: { '*': '<html>墙</html>' } }));
    expect(blocked).toBeNull();
  });
});

describe('写回「缺失才填」（C8/C9 口径）', () => {
  it('md：processFrontmatter 缺失键才写、豆瓣链接恒更新；已有手工值不动', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\nauthor: 手填作者\ncategory: 历史\n豆瓣评分: 8.8\n---');
    const app = makeApp(vault);
    const file = { path: '书库/A.md' };
    const { applyDoubanFieldsMd } = await import('../../src/bookshelf/douban-fetcher');
    await applyDoubanFieldsMd(app, file, {
      sid: '1', title: 'A', author: '豆瓣作者', translator: '某某', press: '出版社X', pubDate: '2003-8',
      pages: '97', price: '22.00元', score: '9.1', scoreCount: '805035', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '外国文学', isbn: '9787020042494',
    }, true);
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(fm.author).toBe('手填作者'); // 已有手工值不覆盖
    expect(fm.category).toBe('历史'); // 分类已有不动
    expect(String(fm['豆瓣评分'])).toBe('8.8'); // 已有不动（数值串经 YAML 还原为数字，读侧 String 归一）
    expect(fm['出版社']).toBe('出版社X'); // 缺失才填
    expect(fm['出版时间']).toBe('2003-8');
    expect(fm['译者']).toBe('某某');
    expect(String(fm.isbn)).toBe('9787020042494'); // 纯数字 ISBN 经 YAML 还原为数字，读侧 String 归一
    expect(String(fm['评分人数'])).toBe('805035');
    expect(fm['豆瓣链接']).toBe('https://book.douban.com/subject/1/'); // 恒写（修正脏值）
  });

  it('EPUB：BsMark.douban 逐字段缺失才填、url 恒写；与 fav/abandoned 并存不互踩', async () => {
    const vault = new MockVault();
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({
      'books/x.epub': { fav: true, favReason: '好', abandoned: true },
    }));
    const app = mockAppWithVault(vault);
    await applyDoubanFieldsMark(app, 'books/x.epub', {
      sid: '1', title: 'X', author: '', translator: '译', press: '社', pubDate: '2020-1',
      pages: '', price: '', score: '8.5', scoreCount: '12345', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '', isbn: '9787000000002',
    });
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    const mark = raw['books/x.epub'];
    expect(mark.fav).toBe(true);
    expect(mark.favReason).toBe('好');
    expect(mark.abandoned).toBe(true);
    expect(mark.douban).toMatchObject({ press: '社', pubDate: '2020-1', translator: '译', score: '8.5', scoreCount: '12345', url: 'https://book.douban.com/subject/1/' });
    expect(mark.douban.pages).toBeUndefined(); // 空值不写
  });

  it('EPUB 分类回填（ADR-0291 补）：现有分类（weave subjects）缺失才写、有则不动', async () => {
    const vault = new MockVault();
    const app = mockAppWithVault(vault);
    // 无分类：回填进 mark.douban.category
    await applyDoubanFieldsMark(app, 'books/a.epub', {
      sid: '1', title: 'A', author: '', translator: '', press: '', pubDate: '',
      pages: '', price: '', score: '8', scoreCount: '1', url: 'https://book.douban.com/subject/1/',
      coverUrl: '', category: '外国文学', isbn: '',
    }, null);
    // 已有分类（weave subjects 给了）：不回填
    await applyDoubanFieldsMark(app, 'books/b.epub', {
      sid: '2', title: 'B', author: '', translator: '', press: '', pubDate: '',
      pages: '', price: '', score: '7', scoreCount: '2', url: 'https://book.douban.com/subject/2/',
      coverUrl: '', category: '科幻', isbn: '',
    }, '推理');
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['books/a.epub'].douban.category).toBe('外国文学');
    expect(raw['books/b.epub'].douban.category).toBeUndefined();
  });
});

describe('单本编排（fillBookDouban）', () => {
  const INFO_JSON = BOOK_SUBJECT_JSON;

  it('多候选 → ambiguous 交 UI 确认（带候选表）；唯一命中自动采用', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const multi = mkDeps({ routes: { 'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([
      { title: 'A', type: 'b', id: '1', author_name: '甲', year: '2001', pic: '' },
      { title: 'A', type: 'b', id: '2', author_name: '乙', year: '2009', pic: '' },
    ]) } });
    const r1 = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, multi);
    expect(r1.ok).toBe(false);
    if (!r1.ok && r1.reason === 'ambiguous') expect(r1.candidates.length).toBe(2);
    const single = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '1', author_name: '甲', year: '2001', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/1': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/1/tags': TAGS_JSON,
      'https://book.douban.com/subject/1/': ISBN_HTML,
    } });
    const r2 = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, single);
    expect(r2.ok).toBe(true);
    // 唯一命中已把豆瓣字段写进 frontmatter
    const fm = parseFrontmatter(vault.files.get('书库/A.md')!)!;
    expect(String(fm['豆瓣评分'])).toBe('9.1');
  });

  it('sid 直取（候选确认后）跳过检索直接抓详情', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const deps = mkDeps({ routes: {
      'https://m.douban.com/rexxar/api/v2/subject/42': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/42/tags': '[]',
      'https://book.douban.com/subject/42/': ISBN_HTML,
    } });
    const r = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, deps, '42');
    expect(r.ok).toBe(true);
  });

  it('失败语义分家（ADR-0291 修订）：HTTP 4xx/登录墙 = blocked（风控话术），真网络异常 = network', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    // suggest 命中 + 详情 403（httpGet 返回 null = HTTP 错误状态，throw:false 语义）→ blocked
    const blockedDeps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '1', author_name: '', year: '', pic: '' }]),
      '*': '',
    } });
    const rBlocked = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, blockedDeps);
    expect(rBlocked).toMatchObject({ ok: false, reason: 'blocked' });
    // 真网络异常（httpGet 上抛 DNS 错）→ network
    const netDeps = mkDeps();
    netDeps.httpGet = async () => {
      throw new Error('getaddrinfo ENOTFOUND m.douban.com');
    };
    const rNet = await fillBookDouban(app, { title: 'A', isEpub: false, file: { path: '书库/A.md' } }, netDeps);
    expect(rNet).toMatchObject({ ok: false, reason: 'network' });
  });

  it('批量补全（fillShelfDouban）：只扫缺豆瓣链接的书；单目标无间隔等待即完成', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    const app = makeApp(vault);
    const deps = mkDeps({ routes: {
      'https://book.douban.com/j/subject_suggest?q=A': JSON.stringify([{ title: 'A', type: 'b', id: '7', author_name: '', year: '', pic: '' }]),
      'https://m.douban.com/rexxar/api/v2/subject/7': INFO_JSON,
      'https://m.douban.com/rexxar/api/v2/subject/7/tags': '[]',
      'https://book.douban.com/subject/7/': ISBN_HTML,
    } });
    const { fillShelfDouban } = await import('../../src/bookshelf/douban-fetcher');
    const r = await fillShelfDouban(app, [
      { title: 'A', isEpub: false, file: { path: '书库/A.md' } },
      { title: '已有豆瓣', isEpub: false, file: { path: '书库/B.md' }, doubanUrl: 'https://book.douban.com/subject/9/' },
    ], deps);
    expect(r.filled).toBe(1);
    expect(r.notfound + r.blocked + r.ambiguous).toBe(0);
    expect(parseFrontmatter(vault.files.get('书库/A.md')!)!['豆瓣链接']).toBeTruthy();
    expect(vault.files.get('书库/B.md')).toBeUndefined(); // 已有豆瓣链接的书没被碰
  });
});
