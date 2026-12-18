// @vitest-environment node
import { makeApp } from '../helpers/app';
/**
 * 书架墙（bookshelf）数据层测试：md 解析/状态派生/EPUB 聚合/排序/统计/目录回落
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MockVault, mockAppWithVault, parseFrontmatter } from '../mock-vault';
import { resetObsidianMocks } from '../mock-obsidian-entry';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { M, resetBookshelfState } from '../../src/bookshelf/state';
import {
  scanMarkdownBooks, loadEpubItems, resolveFolderPath, resolveBookTag, formatReadingTime,
  rebuildItems, isBookshelfPath, bookKey, toggleBookFavorite, markBookDone, setBookAbandoned, startBookReading, setBookCategory, saveBookReview, saveBookRating,
  loadReviewedEpubBooks,
} from '../../src/bookshelf/data';
import { localDayKey } from '../../src/core/utils';
// 深审 arch A1：data.ts 不再依赖渲染纯层（读 M 的状态包装迁 ui.ts）——
// 数据层测试改断言纯管道形态（显式入参，语义等价）
import {
  sortItems, kwFilter, currentSideItems, catFilterItems, getDisplayItems, itemId, spineHTML, ctxMenuHtml, detailBodyHtml,
  wallEmptyHTML,
} from '../../src/bookshelf/render';


function seedVault(): { vault: MockVault; app: ReturnType<typeof mockAppWithVault> } {
  const vault = new MockVault();
  vault.files.set('书库/认知觉醒.md', `---
tags: [book]
author: 周岭
category: 成长
readingDate: 2026-08-01
readingProgress: 60
readingTimeFormat: 3小时20分
highlights: 12
thinks: 3
bookReview: 值得反复读
---`);
  vault.files.set('书库/小说/围城.md', `---
tags: book
author: 钱钟书
readingDate: 2026-07-01
completionDate: 2026-08-15
readingProgress: 100
---`);
  vault.files.set('书库/未分类/算法导论.md', `---
tags: [book]
author: CLRS
---`);
  // 目录下非 book 标签的书：不出现
  vault.files.set('书库/别处.md', '---\ntags: [literature]\n---');
  const app = makeApp(vault);
  return { vault, app };
}

describe('bookshelf 数据层', () => {
  beforeEach(() => {
    resetObsidianMocks();
    resetBookshelfState();
    // 目录缺省已留空（ADR-0274）：未配置就不扫任何东西，本文件验的是「已配好书库」的解析行为
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库' }) as any);
  });
  afterEach(() => {
    setSettingsProvider(null as any);
  });

  it('解析 md 书目：字段/cover 前缀/status 三态/子文件夹', () => {
    const { app } = seedVault();
    const items = scanMarkdownBooks(app);
    expect(items.length).toBe(3);
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['认知觉醒'].author).toBe('周岭');
    expect(byTitle['认知觉醒'].category).toBe('成长');
    expect(byTitle['认知觉醒'].readingTimeFormat).toBe('3小时20分');
    expect(byTitle['认知觉醒'].highlights).toBe(12);
    expect(byTitle['认知觉醒'].status).toBe('在读');
    expect(byTitle['围城'].status).toBe('已读');
    expect(byTitle['算法导论'].status).toBe('未读');
    expect(byTitle['围城'].progress).toBe(100);
    expect(byTitle['认知觉醒'].isEpub).toBe(false);
  });

  it('issue 226 书脊起伏：md 书时长——readingTime 毫秒直读；readingTimeFormat 中英双格式兜底', () => {
    const vault = new MockVault();
    vault.files.set('书库/毫秒直读.md', '---\ntags: [book]\nreadingTime: 42113009\nreadingTimeFormat: 11h41m53s\n---');
    vault.files.set('书库/英文格式.md', '---\ntags: [book]\nreadingTimeFormat: 11h41m53s\n---');
    vault.files.set('书库/中文格式.md', '---\ntags: [book]\nreadingTimeFormat: 3小时20分\n---');
    vault.files.set('书库/无时长.md', '---\ntags: [book]\n---');
    const byTitle = Object.fromEntries(scanMarkdownBooks(makeApp(vault)).map((i) => [i.title, i]));
    expect(byTitle['毫秒直读'].readingTimeMs).toBe(42113009);
    expect(byTitle['英文格式'].readingTimeMs).toBe(11 * 3600000 + 41 * 60000 + 53000);
    expect(byTitle['中文格式'].readingTimeMs).toBe(3 * 3600000 + 20 * 60000);
    expect(byTitle['无时长'].readingTimeMs).toBe(0);
  });

  it('cover 无斜杠 → 拼 CONFIG/BOOK/书名/', () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\ncover: cover.jpg\n---');
    const app = makeApp(vault);
    const [it] = scanMarkdownBooks(app);
    expect(it?.cover).toBe('CONFIG/BOOK/A/cover.jpg');
  });

  it('cover 已是路径 → 原样', () => {
    const vault = new MockVault();
    vault.files.set('书库/B.md', '---\ntags: [book]\ncover: CONFIG/BOOK/x/1.jpg\n---');
    const app = makeApp(vault);
    const [it] = scanMarkdownBooks(app);
    expect(it?.cover).toBe('CONFIG/BOOK/x/1.jpg');
  });

  it('目录解析：两口都空 = 未配置；旧键一次性迁进新键；新键优先', () => {
    // 未配置 = 空串（不再回落字面量「书库」，ADR-0274）
    setSettingsProvider(() => ({}) as any);
    expect(resolveFolderPath()).toBe('');

    // 旧键有值：读出来并**就地写进新键**（否则老用户会被当成没配置，明明他早有书架）
    const store: Record<string, unknown> = { libraryFolderPath: '旧书库' };
    setSettingsProvider(() => store as any);
    expect(resolveFolderPath()).toBe('旧书库');
    expect(store.bookshelfFolderPath).toBe('旧书库');

    setSettingsProvider(() => ({ bookshelfFolderPath: '我的书', libraryFolderPath: '旧书库' } as any));
    expect(resolveFolderPath()).toBe('我的书');
  });

  it('bookTag 旧键存量值运行时回落（library 域退役删键，零感知迁移）', () => {
    // 键已从 BzSettings 接口删除，但用户 data.json 可能仍存旧值——运行时读存量值
    expect(resolveBookTag()).toBe('book');
    setSettingsProvider(() => ({ bookTag: '读书' } as any));
    expect(resolveBookTag()).toBe('读书');
    setSettingsProvider(() => ({ bookTag: '   ' } as any));
    expect(resolveBookTag()).toBe('book'); // 空白脏值回落缺省
  });

  it('旧 bookTag 存量值仍驱动书目筛选（自定义标签的书可识别）', () => {
    const vault = new MockVault();
    vault.files.set('书库/三体.md', '---\ntags: [读书]\nauthor: 刘慈欣\n---');
    vault.files.set('书库/不匹配.md', '---\ntags: [novel]\n---');
    // 目录缺省已留空（ADR-0274）：覆盖 provider 时把书库目录一起带上，否则一条都扫不到
    setSettingsProvider(() => ({ bookshelfFolderPath: '书库', bookTag: '读书' }) as any);
    const items = scanMarkdownBooks(makeApp(vault));
    expect(items.length).toBe(1);
    expect(items[0].title).toBe('三体');
  });

  it('EPUB 聚合条目：从 weave-data.json 构建（ADR-0013 口径）', async () => {
    const vault = new MockVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        a: {
          meta: { title: '百年孤独', author: '马尔克斯' },
          file: { vaultPath: 'books/百年孤独.epub', sourceId: 's1' },
          reading: { position: { percent: 0.62 }, stats: { lastReadTime: 1725000000000, completedTime: 0, totalReadTime: 10800000 } },
          notes: { highlights: [{ id: 'h1', text: 'xx' }], excerpts: [{ id: 'e1' }] },
        },
        b: {
          meta: { title: '没有路径的书' },
          file: {},
        },
      },
    }));
    const app = makeApp(vault);
    const items = await loadEpubItems(app);
    expect(items.length).toBe(1);
    const it = items[0];
    expect(it.title).toBe('百年孤独');
    expect(it.isEpub).toBe(true);
    expect(it.status).toBe('在读');
    expect(it.progress).toBe(62);
    expect(it.readingTimeFormat).toBe('3小时');
    expect(it.highlights).toBe(1);
    expect(it.thinks).toBe(1);
    expect(it.epubVaultPath).toBe('books/百年孤独.epub');
  });

  it('formatReadingTime：毫秒 → 中文时长', () => {
    expect(formatReadingTime(0)).toBeNull();
    expect(formatReadingTime(45 * 60000)).toBe('45分');
    expect(formatReadingTime(3 * 3600000 + 20 * 60000)).toBe('3小时20分');
  });

  it('排序：date 主日期倒序/无日期排后；title/author/progress', () => {
    const { app } = seedVault();
    const items = scanMarkdownBooks(app);
    const byDate = sortItems(items, 'date');
    expect(byDate[0].title).toBe('围城'); // completionDate 2026-08-15 最新
    expect(byDate[2].title).toBe('算法导论'); // 无日期排最后
    const byTitle = sortItems(items, 'title').map((i) => i.title);
    expect(byTitle).toEqual(['算法导论', '围城', '认知觉醒'].sort((a, b) => a.localeCompare(b, 'zh')));
    const byProg = sortItems(items, 'progress');
    expect(byProg[0].title).toBe('围城');
    expect(byProg[2].title).toBe('算法导论');
  });

  it('kwFilter：书名/作者/分类命中', () => {
    const { app } = seedVault();
    const items = scanMarkdownBooks(app);
    expect(kwFilter(items, '钱钟书').length).toBe(1);
    expect(kwFilter(items, '成长').length).toBe(1);
    expect(kwFilter(items, '觉醒').length).toBe(1);
    expect(kwFilter(items, '不存在').length).toBe(0);
  });

  it('B6：EPUB progress 归一按 Weave 契约单口径（0-1 小数；1.0=100；>1 旧口径直取钳 100）', async () => {
    const vault = new MockVault();
    const mk = (id: string, title: string, percent: number) => [id, {
      meta: { title },
      file: { vaultPath: `books/${title}.epub` },
      reading: { position: { percent } },
    }] as const;
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: Object.fromEntries([
        mk('a', '半程', 0.5),
        mk('b', '读完', 1.0),
        mk('c', '旧口径', 45),
        mk('d', '越界', 150),
        mk('e', '零', 0),
      ]),
    }));
    const app = makeApp(vault);
    const items = await loadEpubItems(app);
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['半程'].progress).toBe(50);
    expect(byTitle['读完'].progress).toBe(100);
    expect(byTitle['读完'].status).toBe('在读'); // percent 有值 → 在读（completionTime 缺失）
    expect(byTitle['旧口径'].progress).toBe(45);
    expect(byTitle['越界'].progress).toBe(100);
    expect(byTitle['零'].progress).toBe(0);
    expect(byTitle['零'].status).toBe('未读');
  });

  it('B11：EPUB 无分类置 null，搜「未分类」不误命中 EPUB', async () => {
    const vault = new MockVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { a: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' } } },
    }));
    const app = makeApp(vault);
    const items = await loadEpubItems(app);
    expect(items[0].category).toBeNull();
    expect(kwFilter(items, '未分类').length).toBe(0);
  });

  it('issue 221：EPUB 分类接 meta.subjects[0]；subjects 空数组/非字符串/空白值回落 null', async () => {
    const vault = new MockVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        ok: { meta: { title: '红楼梦', subjects: ['中国古典文学', '清代小说'] }, file: { vaultPath: 'books/hlm.epub' } },
        empty: { meta: { title: '空数组', subjects: [] }, file: { vaultPath: 'books/empty.epub' } },
        bad: { meta: { title: '非字符串', subjects: [42, null] }, file: { vaultPath: 'books/bad.epub' } },
        blank: { meta: { title: '空白值', subjects: ['   '] }, file: { vaultPath: 'books/blank.epub' } },
        nofield: { meta: { title: '无字段' }, file: { vaultPath: 'books/nofield.epub' } },
      },
    }));
    const app = makeApp(vault);
    const items = await loadEpubItems(app);
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['红楼梦'].category).toBe('中国古典文学');
    expect(byTitle['空数组'].category).toBeNull();
    expect(byTitle['非字符串'].category).toBeNull();
    expect(byTitle['空白值'].category).toBeNull();
    expect(byTitle['无字段'].category).toBeNull();
  });

  it('audit H：EPUB 日期本地时区切片（UTC+8 早 8 点前读完不再归前一天）', async () => {
    const vault = new MockVault();
    const ts = new Date(2024, 11, 24, 7, 30).getTime(); // UTC+8 下对应 2024-12-23T23:30Z
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { a: { meta: { title: '时区书' }, file: { vaultPath: 'books/tz.epub' }, reading: { position: { percent: 0.5 }, stats: { lastReadTime: ts } } } },
    }));
    const app = makeApp(vault);
    const [it] = await loadEpubItems(app);
    const d = new Date(ts);
    const p = (n: number) => String(n).padStart(2, '0');
    expect(it.readingDate).toBe(`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`);
    expect(it.readingDate).toBe('2024-12-24'); // 本地日期（旧 UTC 切片会给 2024-12-23）
  });

  it('B10：书库目录对象存在走 TFolder 直取；目录缺失回落全量过滤（含目录自身单文件）', () => {
    const { vault, app } = seedVault();
    // 目录对象路径：嵌套子目录（书库/小说/围城.md）也被递归收进
    const items = scanMarkdownBooks(app);
    expect(items.map((i) => i.title)).toContain('围城');
    // 回落路径：书库目录不存在，书库.md 单文件本身是书
    const vault2 = new MockVault();
    vault2.files.set('书库.md', '---\ntags: [book]\nauthor: 单文件\n---');
    vault2.files.set('别处/别的.md', '---\ntags: [book]\n---');
    const items2 = scanMarkdownBooks(makeApp(vault2));
    expect(items2.length).toBe(1);
    expect(items2[0].title).toBe('书库');
  });

  it('currentSideItems：在读/未读/已读/全部', () => {
    const { app } = seedVault();
    const items = scanMarkdownBooks(app);
    expect(currentSideItems(items, 'all').length).toBe(3);
    expect(currentSideItems(items, 'reading').length).toBe(1);
    expect(currentSideItems(items, 'unread').length).toBe(1);
    expect(currentSideItems(items, 'done').length).toBe(1);
  });

  it('currentSideItems fav（ADR-0287）：珍藏筛与状态并列单选——状态各异的珍藏书一并收进', () => {
    const { app } = seedVault();
    const items = scanMarkdownBooks(app);
    const flagged = items.map((i) => ({ ...i, favorite: i.title === '认知觉醒' || i.title === '围城' }));
    expect(currentSideItems(flagged, 'fav').map((i) => i.title).sort()).toEqual(['围城', '认知觉醒']);
    expect(currentSideItems(flagged, 'reading').map((i) => i.title)).toEqual(['认知觉醒']); // 状态筛不受珍藏影响
  });

  it('在读优先排序（ADR-0287）：在读组置顶（组内近读新→旧，EPUB 精确时刻 md 起读日），其余主日期倒序——读完自动沉入常规区', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-08-01\n---');
    vault.files.set('书库/围城.md', '---\ntags: [book]\nreadingDate: 2026-07-01\ncompletionDate: 2026-08-15\n---');
    vault.files.set('书库/算法导论.md', '---\ntags: [book]\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: '近读EPUB' }, file: { vaultPath: 'books/e.epub' }, reading: { position: { percent: 0.4 }, stats: { lastReadTime: new Date(2026, 8, 10, 12, 0, 0).getTime() } } } },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    expect(sortItems(items, 'reading-first').map((i) => i.title))
      .toEqual(['近读EPUB', '认知觉醒', '围城', '算法导论']);
    // 核心语义：读完 = 状态翻转 → 下一次排序自动掉出置顶组，按主日期插进常规区
    const ren = items.find((i) => i.title === '认知觉醒')!;
    ren.status = '已读';
    expect(sortItems(items, 'reading-first').map((i) => i.title))
      .toEqual(['近读EPUB', '围城', '认知觉醒', '算法导论']);
  });

  it('bookKey 与渲染层 itemId 契约对照（md=文件路径 / EPUB=epubVaultPath，两侧恒等）', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: 'E书' }, file: { vaultPath: 'books/e.epub' } } },
    }));
    const items = await rebuildItems(makeApp(vault));
    expect(items.length).toBe(2);
    for (const it of items) expect(bookKey(it)).toBe(itemId(it));
  });

  it('好书珍藏（ADR-0287）：toggleBookFavorite 翻转落盘（带理由）+ rebuildItems 并入 favorite 字段（md/EPUB 同一机制）', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-08-01\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    let items = await rebuildItems(app);
    expect(items.every((i) => !i.favorite)).toBe(true);
    // 翻转两本（md 键 = 文件路径；EPUB 键 = epubVaultPath），珍藏理由随正面动作落盘
    expect((await toggleBookFavorite(app, '书库/认知觉醒.md', '值得反复读')).favorite).toBe(true);
    expect((await toggleBookFavorite(app, 'books/x.epub', '提高认知')).favorite).toBe(true);
    items = await rebuildItems(app);
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['认知觉醒'].favorite).toBe(true);
    expect(byTitle['认知觉醒'].favReason).toBe('值得反复读');
    expect(byTitle['百年孤独'].favorite).toBe(true);
    // 珍藏筛收两本（状态各异同一只筛）
    expect(currentSideItems(items, 'fav').length).toBe(2);
    // 再翻一次 = 取消珍藏（理由一并清）
    const off = await toggleBookFavorite(app, '书库/认知觉醒.md');
    expect(off.favorite).toBe(false);
    items = await rebuildItems(app);
    const gone = items.find((i) => i.title === '认知觉醒')!;
    expect(gone.favorite).toBe(false);
    expect(gone.favReason).toBeNull();
    expect(currentSideItems(items, 'fav').map((i) => i.title)).toEqual(['百年孤独']);
    // 落盘文件确有记录（数据目录 bookshelf.json；未配 storagePath 时落缺省数据根；对象形态）
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['books/x.epub']).toEqual({ fav: true, favReason: '提高认知' });
    expect(raw['书库/认知觉醒.md']).toBeUndefined();
  });

  it('中途弃读（ADR-0289）：setBookAbandoned 落盘 + rebuildItems 状态覆盖为弃读（md/EPUB 同一机制）；弃读+珍藏可并存', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-08-01\nreadingProgress: 60\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    // md 在读 → 弃读（带理由）
    await setBookAbandoned(app, '书库/认知觉醒.md', true, '案例太水读不下去');
    // EPUB 在读 → 弃读 + 珍藏并存（正交标记，各自理由）
    await setBookAbandoned(app, 'books/x.epub', true, '翻译太差');
    await toggleBookFavorite(app, 'books/x.epub', '前两章有价值');
    const items = await rebuildItems(app);
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['认知觉醒'].status).toBe('弃读');
    expect(byTitle['认知觉醒'].abandonedReason).toBe('案例太水读不下去');
    expect(byTitle['认知觉醒'].abandonedDate).toBeTruthy();
    expect(byTitle['百年孤独'].status).toBe('弃读');
    expect(byTitle['百年孤独'].favorite).toBe(true);
    expect(byTitle['百年孤独'].favReason).toBe('前两章有价值');
    // 弃读筛
    expect(currentSideItems(items, 'abandoned').length).toBe(2);
    // 改回在读 = 弃读整段撤掉（理由不留档），状态按原口径还原
    await setBookAbandoned(app, '书库/认知觉醒.md', false);
    const items2 = await rebuildItems(app);
    const back = items2.find((i) => i.title === '认知觉醒')!;
    expect(back.status).toBe('在读');
    expect(back.abandonedDate).toBeNull();
    expect(back.abandonedReason).toBeNull();
    // 落盘形态：弃读+珍藏同条目共存于一个 BsMark 对象
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['books/x.epub']).toMatchObject({ abandoned: true, fav: true, favReason: '前两章有价值' });
    expect(raw['书库/认知觉醒.md']).toBeUndefined();
  });

  it('bookshelf.json 旧布尔格式读侧兼容（ADR-0289 条目升级零迁移）：true 归一为 {fav:true}', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\nreadingDate: 2026-08-01\n---');
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({ '书库/A.md': true }));
    const items = await rebuildItems(makeApp(vault));
    expect(items[0].favorite).toBe(true);
    expect(items[0].favReason).toBeNull();
  });

  it('手动调整分类（ADR-0292）：md 写 frontmatter、EPUB 落 userCategory；EPUB userCategory 覆盖 weave subjects 与豆瓣回填', async () => {
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\ncategory: 历史\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: '百年孤独', subjects: ['外国小说'] }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    const md = items.find((i) => i.title === 'A')!;
    const epub = items.find((i) => i.title === '百年孤独')!;
    // md：写 frontmatter（用户显式动作直接覆盖）+ 内存同步
    expect(await setBookCategory(app, md, '心理学')).toBe(true);
    expect(md.category).toBe('心理学');
    expect(parseFrontmatter(vault.files.get('书库/A.md')!)!.category).toBe('心理学');
    // EPUB：落 BsMark.userCategory（weave subjects 让位）
    expect(await setBookCategory(app, epub, '魔幻现实')).toBe(true);
    expect(epub.category).toBe('魔幻现实');
    const raw = JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!);
    expect(raw['books/x.epub'].userCategory).toBe('魔幻现实');
    // rebuild 后覆盖语义仍在：weave subjects（外国小说）与豆瓣回填都让位 userCategory
    const items2 = await rebuildItems(app);
    expect(items2.find((i) => i.title === '百年孤独')!.category).toBe('魔幻现实');
    // 空值不受理
    expect(await setBookCategory(app, md, '  ')).toBe(false);
    expect(md.category).toBe('心理学');
  });

  it('空态点名筛选组合（ADR-0293 空态批）：筛选激活时点名交集 + 复位钮；无筛选/搜索态不点名', () => {
    // 状态 × 分类双筛（用户实测踩坑组合）
    const both = wallEmptyHTML(26, '', '书库', 'book', { side: 'fav', catFilter: '历史' });
    expect(both).toContain('状态「好书 · 珍藏」');
    expect(both).toContain('分类「历史」');
    expect(both).toContain('交集为空');
    expect(both).toContain('data-bs-reset-filter');
    expect(both).toContain('回到全馆 26 册');
    // 仅状态筛
    const sideOnly = wallEmptyHTML(26, '', '书库', 'book', { side: 'reading', catFilter: 'all' });
    expect(sideOnly).toContain('状态「在读 · 抽出」');
    expect(sideOnly).not.toContain('分类「');
    // 无筛选（真库空/标签问题态）不点名、无复位钮
    const none = wallEmptyHTML(26, '', '书库', 'book', { side: 'all', catFilter: 'all' });
    expect(none).not.toContain('data-bs-reset-filter');
    expect(none).not.toContain('交集为空');
    // 搜索态不点名（搜索自己的文案）
    const search = wallEmptyHTML(26, '关键词', '书库', 'book', { side: 'fav', catFilter: '历史' });
    expect(search).not.toContain('data-bs-reset-filter');
    expect(search).toContain('没有找到相关的书');
  });

  it('EPUB 分类回填（ADR-0291 补）：rebuildItems 从 BsMark.douban.category 并入——weave 无分类才用', async () => {
    const vault = new MockVault();
    // weave subjects 无分类（category null）+ mark.douban.category 有值 → 回填
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        a: { meta: { title: '无分类书' }, file: { vaultPath: 'books/a.epub' }, reading: { position: { percent: 0.5 } } },
        b: { meta: { title: '有分类书', subjects: ['科幻'] }, file: { vaultPath: 'books/b.epub' }, reading: { position: { percent: 0.5 } } },
      },
    }));
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({
      'books/a.epub': { douban: { url: 'https://book.douban.com/subject/1/', score: '9.1', press: '社X', category: '外国文学' } },
      'books/b.epub': { douban: { url: 'https://book.douban.com/subject/2/', category: '魔幻' } },
    }));
    const items = await rebuildItems(makeApp(vault));
    const byTitle = Object.fromEntries(items.map((i) => [i.title, i]));
    expect(byTitle['无分类书'].category).toBe('外国文学'); // weave 缺分类 → 豆瓣 tag 回填
    expect(byTitle['无分类书'].doubanScore).toBe('9.1');
    expect(byTitle['无分类书'].publisher).toBe('社X');
    expect(byTitle['有分类书'].category).toBe('科幻'); // weave 已有分类不动
    expect(byTitle['有分类书'].doubanScore).toBeNull();
  });

  it('markBookDone（ADR-0287）：md 在读书写 completionDate + progress=100 进 frontmatter，内存同步翻已读；EPUB 不受理', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-08-01\nreadingProgress: 60\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: '百年孤独' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    const md = items.find((i) => i.title === '认知觉醒')!;
    expect(await markBookDone(app, md)).toBe(true);
    expect(md.status).toBe('已读');
    expect(md.progress).toBe(100);
    expect(md.completionDate).toBe(localDayKey(Date.now()));
    // frontmatter 确已落盘（mock processFrontMatter 直写 vault.files）
    const fm = parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!;
    expect(fm.completionDate).toBe(md.completionDate);
    expect(fm.readingProgress).toBe(100);
    // EPUB 读完由 Weave 报 completedTime，手标不受理
    const epub = items.find((i) => i.title === '百年孤独')!;
    expect(await markBookDone(app, epub)).toBe(false);
    expect(epub.status).toBe('在读');
  });

  it('saveBookReview（借书卡「写书评」，2026-12-06）：md 直写 frontmatter；EPUB 2026-12-18 起落 bookshelf.json 标记（重扫不丢）；空串=撤评', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nbookReview: 旧评\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: 'EPUB书' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 } } } },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    // md：frontmatter 直写 + 内存同步
    const md = items.find((i) => i.title === '认知觉醒')!;
    expect(await saveBookReview(app, md, '新评')).toBe(true);
    expect(md.bookReview).toBe('新评');
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!.bookReview).toBe('新评');
    // EPUB（2026-12-18 口径反转）：BsMark.review 落标记表（键 = epubVaultPath）+ 内存同步
    const epub = items.find((i) => i.isEpub)!;
    expect(await saveBookReview(app, epub, 'EPUB 也有评')).toBe(true);
    expect(epub.bookReview).toBe('EPUB 也有评');
    expect(JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!)['books/x.epub'].review).toBe('EPUB 也有评');
    // rebuild 并回：weave 重扫不丢 EPUB 书评（不并入的话任何重扫都把内存顶回 null）
    const again = await rebuildItems(app);
    expect(again.find((i) => i.isEpub)!.bookReview).toBe('EPUB 也有评');
    // 空串 = 撤评：md 键整段删 + 内存归 null；EPUB 删字段、mark 空了整键删
    expect(await saveBookReview(app, md, '')).toBe(true);
    expect(md.bookReview).toBe(null);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!.bookReview).toBeUndefined();
    expect(await saveBookReview(app, epub, '')).toBe(true);
    expect(epub.bookReview).toBe(null);
    expect(JSON.parse(vault.files.get('.obsidian/plugins/bz/storage/bookshelf.json')!)['books/x.epub']).toBeUndefined();
  });

  it('标记保留谓词（2026-12-18 收紧）：只有 douban/userCategory/review 的键不再被珍藏/弃读翻转整键删（旧谓词只看 fav/abandoned 会静默丢豆瓣）', async () => {
    const vault = new MockVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: 'EPUB书' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 0.5 }, stats: { completedTime: 1760000000000 } } } },
    }));
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({
      'books/x.epub': { douban: { score: '8.1' }, userCategory: '历史' },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    const path = '.obsidian/plugins/bz/storage/bookshelf.json';
    // 珍藏开→关：豆瓣/手选分类存活（旧版此处整键删）
    await toggleBookFavorite(app, 'books/x.epub', '理由');
    await toggleBookFavorite(app, 'books/x.epub');
    let mark = JSON.parse(vault.files.get(path)!)[ 'books/x.epub'];
    expect(mark.douban.score).toBe('8.1');
    expect(mark.userCategory).toBe('历史');
    expect(mark.fav).toBeUndefined();
    // 弃读设→撤：同样存活
    await setBookAbandoned(app, 'books/x.epub', true, '太水');
    await setBookAbandoned(app, 'books/x.epub', false);
    mark = JSON.parse(vault.files.get(path)!)[ 'books/x.epub'];
    expect(mark.douban.score).toBe('8.1');
    // 书评写→撤：撤后 review 没了但 douban 还在，键保留；全部字段清空才整键删
    const epub = items.find((i) => i.isEpub)!;
    expect(await saveBookReview(app, epub, '好')).toBe(true);
    expect(JSON.parse(vault.files.get(path)!)[ 'books/x.epub'].review).toBe('好');
    expect(await saveBookReview(app, epub, '')).toBe(true);
    mark = JSON.parse(vault.files.get(path)!)[ 'books/x.epub'];
    expect(mark?.review).toBeUndefined();
    expect(mark?.douban.score).toBe('8.1');
    // 评分（ADR-0315）同样受保留谓词保护：写分→珍藏开→关，rating 存活
    expect(await saveBookRating(app, epub, 7)).toBe(true);
    await toggleBookFavorite(app, 'books/x.epub', '理由');
    await toggleBookFavorite(app, 'books/x.epub');
    mark = JSON.parse(vault.files.get(path)!)[ 'books/x.epub'];
    expect(mark?.rating).toBe(7);
    expect(mark?.douban.score).toBe('8.1');
  });

  it('saveBookRating（ADR-0315 打分）：仅已读收分——md 写 frontmatter「评分」、EPUB 落 BsMark.rating（重扫不丢）；撤分删键；非法分值/非已读 false', async () => {
    const vault = new MockVault();
    vault.files.set('书库/认知觉醒.md', '---\ntags: [book]\nreadingDate: 2026-11-01\ncompletionDate: 2026-12-01\n---');
    vault.files.set('书库/没读完.md', '---\ntags: [book]\nreadingDate: 2026-12-01\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: 'EPUB书' }, file: { vaultPath: 'books/x.epub' }, reading: { position: { percent: 1 }, stats: { completedTime: 1760000000000 } } } },
    }));
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    const md = items.find((i) => i.title === '认知觉醒')!;
    const epub = items.find((i) => i.isEpub)!;
    const fresh = items.find((i) => i.title === '没读完')!;
    expect(md.status).toBe('已读');
    expect(epub.status).toBe('已读');
    const path = '.obsidian/plugins/bz/storage/bookshelf.json';
    // md：frontmatter 中文键「评分」+ 内存同步
    expect(await saveBookRating(app, md, 8)).toBe(true);
    expect(md.myScore).toBe(8);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!['评分']).toBe(8);
    // md 撤分：键整段删 + 内存归 null
    expect(await saveBookRating(app, md, null)).toBe(true);
    expect(md.myScore).toBe(null);
    expect(parseFrontmatter(vault.files.get('书库/认知觉醒.md')!)!['评分']).toBeUndefined();
    // EPUB：BsMark.rating + 内存同步；rebuild 重扫并回不丢
    expect(await saveBookRating(app, epub, 9)).toBe(true);
    expect(epub.myScore).toBe(9);
    expect(JSON.parse(vault.files.get(path)!)['books/x.epub'].rating).toBe(9);
    expect((await rebuildItems(app)).find((i) => i.isEpub)!.myScore).toBe(9);
    // 非法分值不收：0 / 11 / 小数（现状 9 分不受扰动）
    expect(await saveBookRating(app, epub, 0)).toBe(false);
    expect(await saveBookRating(app, epub, 11)).toBe(false);
    expect(await saveBookRating(app, epub, 7.5)).toBe(false);
    expect(epub.myScore).toBe(9);
    // EPUB 撤分：字段删、mark 空了整键删
    expect(await saveBookRating(app, epub, null)).toBe(true);
    expect(JSON.parse(vault.files.get(path)!)['books/x.epub']).toBeUndefined();
    // 非已读（在读/未读）一律 false（EPUB 带 completedTime 恒已读，撤分后仍可再打）
    expect(await saveBookRating(app, fresh, 5)).toBe(false);
    expect(await saveBookRating(app, epub, 5)).toBe(true);
    expect(epub.myScore).toBe(5);
  });

  it('loadReviewedEpubBooks（issue 587 书页数据口）：标记表并回后只回有评书；纯读取不动 M.items', async () => {
    const vault = new MockVault();
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: {
        e1: { meta: { title: '有评书' }, file: { vaultPath: 'books/a.epub' }, reading: { position: { percent: 1 }, stats: { completedTime: 1760000000000 } } },
        e2: { meta: { title: '无评书' }, file: { vaultPath: 'books/b.epub' }, reading: { position: { percent: 0.5 } } },
      },
    }));
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({
      'books/a.epub': { review: 'EPUB 上墙评', rating: 8 },
    }));
    const app = makeApp(vault);
    const before = M.items.length;
    const reviewed = await loadReviewedEpubBooks(app);
    expect(reviewed.map((i) => i.title)).toEqual(['有评书']);
    expect(reviewed[0].bookReview).toBe('EPUB 上墙评');
    expect(reviewed[0].myScore).toBe(8); // ADR-0315：评分随口带出（书票/全文纸显示）
    expect(reviewed[0].completionDate).toBeTruthy();
    expect(reviewed[0].isEpub).toBe(true);
    // 纯读取：不触发 rebuild，M.items 不被这一手替换
    expect(M.items.length).toBe(before);
    // 撤评后即从名单消失
    vault.files.set('.obsidian/plugins/bz/storage/bookshelf.json', JSON.stringify({}));
    expect((await loadReviewedEpubBooks(app)).map((i) => i.title)).toEqual([]);
  });

  it('开始阅读（ADR-0290）：md 未读书补写 readingDate=今天并翻在读；已有日期的不动（EPUB 靠 Weave 派生无需写）', async () => {
    const vault = new MockVault();
    vault.files.set('书库/新书.md', '---\ntags: [book]\n---');
    vault.files.set('书库/已有起读.md', '---\ntags: [book]\nreadingDate: 2026-08-01\n---');
    const app = makeApp(vault);
    const items = await rebuildItems(app);
    const fresh = items.find((i) => i.title === '新书')!;
    expect(fresh.status).toBe('未读');
    await startBookReading(app, fresh);
    expect(fresh.status).toBe('在读');
    expect(fresh.readingDate).toBe(localDayKey(Date.now()));
    const fm = parseFrontmatter(vault.files.get('书库/新书.md')!)!;
    expect(fm.readingDate).toBe(localDayKey(Date.now()));
    // 已有起读日期的书：不重写（幂等，镜像 EPUB「进度在派生」的免写语义）
    const started = items.find((i) => i.title === '已有起读')!;
    const before = started.readingDate;
    await startBookReading(app, started);
    expect(started.readingDate).toBe(before);
    const fm2 = parseFrontmatter(vault.files.get('书库/已有起读.md')!)!;
    expect(fm2.readingDate).toBe('2026-08-01');
  });

  it('珍藏书脊挂星标（ADR-0287）：favorite 条目出 .bz-bs-spine-fav（左上角，与右上「讫」印对角）；未珍藏不出', () => {
    const mkItem = (over: Record<string, unknown> = {}) => ({
      file: null, title: '测试书', author: '佚名', category: null, cover: null, bookReview: null,
      readingDate: null, completionDate: null, progress: 0, readingTimeFormat: null, readingTimeMs: 0,
      highlights: 0, thinks: 0, wordCount: 0, pages: 0, favorite: false, status: '未读', isEpub: false, epubVaultPath: null,
      ...over,
    });
    const scale = { maxHrs: 1, maxWc: 1 } as any;
    expect(spineHTML(mkItem({ favorite: true }) as any, scale)).toContain('bz-bs-spine-fav');
    expect(spineHTML(mkItem() as any, scale)).not.toContain('bz-bs-spine-fav');
  });

  it('进度优先排序（ADR-0288/0289）：已读/弃读永远垫底，其余进度从大到小——快看完的书浮前、未读自然沉底', () => {
    const { app } = seedVault(); // 认知觉醒 在读 60%、围城 已读 100%、算法导论 未读 0%
    const items = scanMarkdownBooks(app);
    expect(sortItems(items, 'progress-first').map((i) => i.title)).toEqual(['认知觉醒', '算法导论', '围城']);
    // 在读书读完（progress 翻 100 + 状态已读）→ 自动落进垫底区，队列让位给剩余进度
    const ren = items.find((i) => i.title === '认知觉醒')!;
    ren.status = '已读';
    ren.progress = 100;
    expect(sortItems(items, 'progress-first').map((i) => i.title)).toEqual(['算法导论', '围城', '认知觉醒']);
    // 弃读的书（九成进度也不回队列）→ 同样垫底
    ren.status = '弃读';
    expect(sortItems(items, 'progress-first').map((i) => i.title)).toEqual(['算法导论', '围城', '认知觉醒']);
  });

  it('书脊菜单 markup（ADR-0288/0289）：在读 md 各项齐（含中途弃读/写书评）；EPUB 在读可弃读不可标读完（书评 2026-12-18 起人人都有）；弃读书变「改回在读」；珍藏文案随终态', () => {
    const mkItem = (over: Record<string, unknown> = {}) => ({
      file: { path: '书库/x.md' }, title: '测试书', author: '佚名', category: null, cover: null, bookReview: null,
      readingDate: null, completionDate: null, progress: 0, readingTimeFormat: null, readingTimeMs: 0,
      highlights: 0, thinks: 0, wordCount: 0, pages: 0, favorite: false, status: '未读',
      favReason: null, abandonedDate: null, abandonedReason: null, isEpub: false, epubVaultPath: null,
      ...over,
    });
    // 在读 md 书：标记读完 + 中途弃读 + 珍藏 + 打开原书
    const reading = ctxMenuHtml(mkItem({ status: '在读' }) as any);
    expect(reading).toContain('data-bs-ctx="done"');
    expect(reading).toContain('data-bs-ctx="abandon"');
    expect(reading).toContain('中途弃读');
    expect(reading).toContain('data-bs-ctx="fav"');
    expect(reading).toContain('data-bs-ctx="category"');
    expect(reading).toContain('调整分类');
    expect(reading).toContain('data-bs-ctx="open"');
    expect(reading).toContain('>珍藏<');
    // EPUB 在读：不给「标记读完」（读完由 Weave 报 completedTime）但**给中途弃读**（bz 侧标记不越契约）
    const epub = ctxMenuHtml(mkItem({ status: '在读', isEpub: true, epubVaultPath: 'books/x.epub', file: null }) as any);
    expect(epub).not.toContain('data-bs-ctx="done"');
    expect(epub).toContain('data-bs-ctx="abandon"');
    expect(epub).toContain('data-bs-ctx="open"');
    // 已读/未读：不给「标记读完」也不给弃读（没读谈不上中途弃）
    const doneMenu = ctxMenuHtml(mkItem({ status: '已读' }) as any);
    expect(doneMenu).not.toContain('data-bs-ctx="done"');
    expect(doneMenu).not.toContain('data-bs-ctx="abandon"');
    // 未读书：打开项改名「开始阅读」（ADR-0290）；已读仍叫「打开原书」
    expect(ctxMenuHtml(mkItem({ status: '未读' }) as any)).toContain('开始阅读');
    expect(ctxMenuHtml(mkItem({ status: '未读' }) as any)).not.toContain('打开原书');
    expect(doneMenu).toContain('打开原书');
    // 弃读书：菜单变「改回在读」撤销，不再出弃读项
    const abandonedMenu = ctxMenuHtml(mkItem({ status: '弃读', abandonedDate: '2026-11-08' }) as any);
    expect(abandonedMenu).not.toContain('data-bs-ctx="abandon"');
    expect(abandonedMenu).toContain('data-bs-ctx="unabandon"');
    expect(abandonedMenu).toContain('改回在读');
    // 珍藏态：文案翻「取消珍藏」
    expect(ctxMenuHtml(mkItem({ favorite: true }) as any)).toContain('>取消珍藏<');
    // 写书评（2026-12-18 起人人都有）：md 落 frontmatter、EPUB 落标记表，文案随有无书评翻转
    expect(reading).toContain('data-bs-ctx="review"');
    expect(reading).toContain('写书评');
    expect(ctxMenuHtml(mkItem({ status: '在读', bookReview: '值得反复读' }) as any)).toContain('改书评');
    expect(epub).toContain('data-bs-ctx="review"');
    expect(epub).toContain('写书评');
    // 打分（ADR-0315）：只给已读书——在读不给，已读给（文案随有无分翻转）
    expect(reading).not.toContain('data-bs-ctx="score"');
    expect(doneMenu).toContain('data-bs-ctx="score"');
    expect(doneMenu).toContain('打分');
    expect(ctxMenuHtml(mkItem({ status: '已读', myScore: 8 }) as any)).toContain('改评分');
    // 借书卡：已读出「我的评分」台账行（与豆瓣评分并列）+ 打分钮；在读两者皆无
    expect(detailBodyHtml(mkItem({ status: '已读' }) as any, null)).toContain('我的评分');
    expect(detailBodyHtml(mkItem({ status: '已读', myScore: 8 }) as any, null)).toContain('★ 8 / 10');
    expect(detailBodyHtml(mkItem({ status: '已读' }) as any, null)).toContain('data-bs-d-score');
    expect(detailBodyHtml(mkItem({ status: '在读' }) as any, null)).not.toContain('我的评分');
    expect(detailBodyHtml(mkItem({ status: '在读' }) as any, null)).not.toContain('data-bs-d-score');
    // 借书卡状态行跳书钮：在读=继续、未读=开始阅读（ADR-0290）
    expect(detailBodyHtml(mkItem({ status: '在读' }) as any, null)).toContain('data-bs-d-continue');
    expect(detailBodyHtml(mkItem({ status: '未读' }) as any, null)).toContain('开始阅读');
    expect(detailBodyHtml(mkItem({ status: '已读' }) as any, null)).not.toContain('data-bs-d-continue');
  });

  it('catFilterItems + getDisplayItems：分类与状态正交叠加', () => {
    const { app } = seedVault();
    M.items = [...scanMarkdownBooks(app)];
    // 深审 arch A1：改走纯管道形态（显式入参 = M 当前视图快照）
    const view = () => ({ side: M.side, catFilter: M.catFilter, q: M.searchKeyword, sortMode: M.sortMode });
    // 只分类
    expect(catFilterItems(M.items, '成长').map((i) => i.title)).toEqual(['认知觉醒']);
    expect(catFilterItems(M.items, '未分类').length).toBe(2);
    expect(catFilterItems(M.items, 'all').length).toBe(3);
    // 状态 × 分类正交：已读 ∩ 成长 = 空
    M.side = 'done';
    M.catFilter = '成长';
    expect(getDisplayItems(M.items, view()).length).toBe(0);
    M.catFilter = 'all';
    expect(getDisplayItems(M.items, view()).map((i) => i.title)).toEqual(['围城']);
    M.side = 'all';
    M.catFilter = '未分类';
    expect(getDisplayItems(M.items, view()).length).toBe(2);
  });

    it('audit I：rebuildItems 并发交错——旧重建晚到不回写覆盖新数据（序号守卫）', async () => {
    // 场景：重建 1 的 EPUB 读取在途时新增书目并触发重建 2；重建 2 先完成，重建 1 的
    // 陈旧 md 快照（无 B 书）后到——旧实现会把 B 书从 M.items 挤掉
    const vault = new MockVault();
    vault.files.set('书库/A.md', '---\ntags: [book]\n---');
    vault.files.set('CONFIG/STORAGE/weave-data.json', JSON.stringify({
      books: { e: { meta: { title: 'E书' }, file: { vaultPath: 'books/e.epub' } } },
    }));
    const app = makeApp(vault);
    const weaveJson = vault.files.get('CONFIG/STORAGE/weave-data.json')!;
    let calls = 0;
    let release!: (v: string) => void;
    (vault.adapter as any).read = (path: string) => {
      calls++;
      if (calls === 1) return new Promise<string>((r) => { release = r; });
      return Promise.resolve(weaveJson);
    };
    const p1 = rebuildItems(app); // 旧重建：扫描只有 A，EPUB 读取挂起
    vault.files.set('书库/B.md', '---\ntags: [book]\n---');
    const p2 = rebuildItems(app); // 新重建：扫描 A+B，先完成
    await p2;
    release(weaveJson);
    await p1;
    expect(M.items.map((i) => i.title).sort()).toEqual(['A', 'B', 'E书']);
  });

  it('深审 RR-A1/RR-F7：收录谓词单源 isBookshelfPath——目录前缀/目录本身单文件/库外三形态', () => {
    const folder = resolveFolderPath(); // 缺省回落「书库」
    expect(folder).toBe('书库');
    // 目录前缀
    expect(isBookshelfPath('书库/A.md', folder)).toBe(true);
    expect(isBookshelfPath('书库/子/嵌套.md', folder)).toBe(true);
    // 目录本身是单个 md 笔记（RR-F7：旧刷新通道漏此形态）
    expect(isBookshelfPath('书库.md', folder)).toBe(true);
    // 库外（含同名前缀目录陷阱）
    expect(isBookshelfPath('Inbox/笔记.md', folder)).toBe(false);
    expect(isBookshelfPath('书库别馆/A.md', folder)).toBe(false);
  });
});
