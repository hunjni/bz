// @vitest-environment node
/**
 * 首页入口顺序纯函数（shared.applyOrder / visibleDomains / reorderTo / reorderSynced）。
 *
 * 2026-09-17 用户点名：「设置面板和首页放到正确的位置，而不是最后」——新增域（游戏库）
 * 当时被排到「设置」后面（持久化顺序里没有它 → 旧口径一律丢到末尾）。现口径：**未列出的域
 * 插到它在 DOMAINS 里声明的前驱之后**。本文件是那条口径的回归守卫（含真实 vault 的现场快照）。
 *
 * 2026-11-08 增 reorderSynced（ADR-0293）：拖一次两端同步的落点纯函数——拖动端可见序列
 * 为主序列，另一端缺位域按原相对序追尾；hidden 清单零改动。
 */
import { describe, it, expect } from 'vitest';
import { applyOrder, reorderTo, reorderSynced, visibleDomains, DOMAINS, ALL_DOMAIN_IDS, type HomeDomain, type HomeOrder } from '../../src/home/shared';

const d = (id: string): HomeDomain => ({ id, commandId: `c-${id}`, name: id, sub: '', icon: 'x' });
const ids = (list: HomeDomain[]): string[] => list.map((x) => x.id);

describe('applyOrder：新域按声明位置落位（不落末尾）', () => {
  const domains = [d('a'), d('b'), d('c'), d('d')];

  it('空序 / null → DOMAINS 声明顺序', () => {
    expect(ids(applyOrder([], domains))).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(applyOrder(null, domains))).toEqual(['a', 'b', 'c', 'd']);
  });

  it('已列出的域严格按持久化顺序（用户自己排的次序零改动）', () => {
    expect(ids(applyOrder(['d', 'b', 'a', 'c'], domains))).toEqual(['d', 'b', 'a', 'c']);
  });

  it('新域（声明在 b 之后）插到 b 之后，而不是末尾', () => {
    expect(ids(applyOrder(['d', 'b', 'a'], domains))).toEqual(['d', 'b', 'c', 'a']);
  });

  it('多个新域按声明序链式落位（前驱允许是刚插入的新域）', () => {
    expect(ids(applyOrder(['a'], [d('a'), d('b'), d('c')]))).toEqual(['a', 'b', 'c']);
    // c 与 d 都缺：c 认 b 作锚、d 认 c 作锚 → 顺序不乱
    expect(ids(applyOrder(['e', 'a'], [d('a'), d('b'), d('c'), d('d'), d('e')]))).toEqual(['e', 'a', 'b', 'c', 'd']);
  });

  it('新域声明在首位（前面没有前驱）→ 落最前', () => {
    expect(ids(applyOrder(['b', 'c'], [d('z'), d('b'), d('c')]))).toEqual(['z', 'b', 'c']);
  });

  it('已退役 / 未知 id 被忽略，不占位', () => {
    expect(ids(applyOrder(['old', 'b', 'a'], [d('a'), d('b')]))).toEqual(['b', 'a']);
  });
});

describe('真实域清单 + 真实 vault 顺序快照（2026-09-17 报的现场）', () => {
  // E:\Obsidian\叫我包仔\CONFIG\STORAGE\home.json 的 desk（游戏库建域前落盘，14 项无 gameshelf）
  const DESK = [
    'diary', 'memo', 'cinema', 'bookshelf', 'review', 'clipping', 'favorites',
    'belongings', 'knowledge', 'secondbrain', 'pomodoro', 'encrypt', 'vault', 'settings',
  ];

  it('游戏库落在书库之后（不是末尾），末尾仍是设置', () => {
    const list = ids(applyOrder(DESK));
    expect(list.indexOf('gameshelf')).toBe(list.indexOf('bookshelf') + 1);
    expect(list[list.length - 1]).toBe('settings');
    expect(list).toHaveLength(DOMAINS.length);
  });

  it('已列出域的先后完全保持（用户的桌面/移动顺序不被新域挤动）', () => {
    expect(ids(applyOrder(DESK)).filter((id) => DESK.includes(id))).toEqual(DESK);
  });
});

describe('visibleDomains / reorderTo 与新域插位共存', () => {
  it('隐藏游戏库 → 不出现在可见序列里；已列出域仍按给的先后', () => {
    const list = ids(visibleDomains(['diary', 'cinema', 'bookshelf', 'settings'], ['gameshelf']));
    expect(list).not.toContain('gameshelf');
    expect(list).toHaveLength(DOMAINS.length - 1);
    expect(list.filter((id) => ['diary', 'cinema', 'bookshelf', 'settings'].includes(id)))
      .toEqual(['diary', 'cinema', 'bookshelf', 'settings']);
  });

  it('reorderTo 归一化成完整顺序（拖一次落盘含新域，D 口径）', () => {
    const all = reorderTo([], 'diary', 3);
    expect(all).toHaveLength(DOMAINS.length);
    expect(all).toContain('gameshelf');
    expect(all.indexOf('diary')).toBe(3);
  });
});

describe('reorderSynced：拖一次两端同步（ADR-0293）', () => {
  // 封闭夹具：三域全集且每份顺序都全列——不掺 applyOrder 的「未列出域锚位」，
  // 那条口径已有上面 applyOrder 组用例守着，这里只看同步落点本身
  const domains = [d('a'), d('b'), d('c')];
  const mk = (desk: string[], mob: string[], hiddenDesk: string[] = [], hiddenMob: string[] = []): HomeOrder =>
    ({ version: 3, desk, mob, hiddenDesk, hiddenMob });

  it('两端原本不同序：桌面拖动 → 两端可见序列同化为拖动端落点', () => {
    const pair = reorderSynced(mk(['a', 'b', 'c'], ['c', 'b', 'a']), 'desk', 'a', 2, domains);
    expect(pair.desk).toEqual(['b', 'c', 'a']);
    expect(pair.mob).toEqual(['b', 'c', 'a']);
  });

  it('scope=mob 拖动：desk 成为跟随端（连拖动端独有的次序也一并带过去）', () => {
    const pair = reorderSynced(mk(['a', 'b', 'c'], ['c', 'a', 'b']), 'mob', 'a', 0, domains);
    expect(pair.mob).toEqual(['a', 'c', 'b']);
    expect(pair.desk).toEqual(['a', 'c', 'b']);
  });

  it('拖动端隐藏的域：本端追尾（reorderTo 同款）；另一端缺位域按原相对序追尾', () => {
    // 桌面可见 [a,b]（c 隐藏），a→1 → 主序列 [b,a]；c 桌面隐藏按原序追尾
    const pair = reorderSynced(mk(['a', 'b'], ['a', 'c', 'b'], ['c'], []), 'desk', 'a', 1, domains);
    expect(pair.desk).toEqual(['b', 'a', 'c']);
    // 移动端 c 不在主序列 → 保持移动端原相对位追尾（c 原在 b 前 → 仍在 b 前）
    expect(pair.mob).toEqual(['b', 'a', 'c']);
  });

  it('单端隐藏也能对齐：拖动端隐藏、另一端可见的域在另一端不丢相对序', () => {
    const pair = reorderSynced(mk(['a', 'b', 'c'], ['a', 'b', 'c'], ['c'], []), 'desk', 'a', 1, domains);
    expect(pair.desk).toEqual(['b', 'a', 'c']); // c 桌面隐藏，追尾
    expect(pair.mob).toEqual(['b', 'a', 'c']); // c 移动端可见：不在主序列 → 原相对序追尾
  });

  it('未知 id 被丢弃、未列出域按声明位补齐（reorderTo 归一化同款），两端仍成对', () => {
    const pair = reorderSynced(mk(['zz', 'a', 'b'], ['a', 'zz', 'b']), 'desk', 'a', 1, domains);
    // zz 丢弃 → a 实为第 0 位，拖到 1；c 未列出 → 锚在 b 后
    expect(pair.desk).toEqual(['b', 'a', 'c']);
    expect(pair.mob).toEqual(['b', 'a', 'c']);
  });

  it('越界 toIndex：安全归一不抛错（reorderTo 兜底同款），两端仍成对', () => {
    const pair = reorderSynced(mk(['a', 'b', 'c'], ['a', 'b', 'c']), 'desk', 'a', 99, domains);
    expect(pair.desk).toEqual(['a', 'b', 'c']);
    expect(pair.mob).toEqual(['a', 'b', 'c']);
  });

  it('空序端：拖另一端时按 DOMAINS 默认序归一（拖一次落盘完整序列，两端成对）', () => {
    const pair = reorderSynced(mk([], ['b', 'a'], [], []), 'mob', 'a', 0, domains);
    expect(pair.mob).toEqual(['a', 'b', 'c']);
    expect(pair.desk).toEqual(['a', 'b', 'c']);
  });
});

/**
 * 退役守卫：recap（今日回顾）先退独立面板（ADR-0157）、后退自家域身份，
 * 它的能力留在纯函数库给 home 消费（聚合走 collectRecap，「生成今日总结」入口 2026-09-17 摘除）。
 * 别让某个域 id 悄悄回到首页入口清单里。
 */
describe('recap 不是首页域（ADR-0157 退役后）', () => {
  it('recap 不在 DOMAINS / ALL_DOMAIN_IDS 里', () => {
    expect(DOMAINS.some((d) => d.id === 'recap')).toBe(false);
    expect(ALL_DOMAIN_IDS).not.toContain('recap');
  });
});
