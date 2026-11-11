// @vitest-environment node
/**
 * 首页活动河预热 + 快照回归（ADR-0295）：
 * 启动风暴窗口里整条采集链实测 8s（空闲 0.16s），用户在窗口里打开首页 = 骨架挂满风暴。
 * 修复 = idle 预热（快照回读先行 + 全量采集随后）+ 每次成功采集回写快照。
 *
 * 本文件守护四件事：
 * 1. 快照往返：save→load 深等价；坏 JSON / 形状不合格 / 文件缺失一律 null（宁缺勿假）；
 * 2. 并发写串行：enqueueFileTask 同路径队列，连写两次后盘上是最后一份；
 * 3. 预热只填不改：面板未创建才落 H（用户先开首页则预热结果整体丢弃，零竞态写入）；
 * 4. 去重生效：collectRecap 带 shared 时不直读 memo.json（共享在途 Promise 单源）；
 *    home/index 对 river 只允许动态 import（ADR-0002 域边界，扫树守卫）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { storageFile } from '../../src/core/storage';
import { saveRiverSnapshot, loadRiverSnapshot } from '../../src/home/snapshot';
import { collectRecap } from '../../src/recap/aggregate';
import { H, resetHomeState } from '../../src/home/state';
import type { RiverData } from '../../src/home/shared';

const SNAP_PATH = storageFile('home-river.json');
const MEMO_PATH = storageFile('memo.json');

/** 最小合法 RiverData（渲染层宽校验只认 today.dateStr + days 形状） */
function fakeRiver(dateStr = '2099-01-01'): RiverData {
  const day = (ds: string) => ({ dateStr: ds, events: [], summary: { diary: 0, movies: 0, books: 0, memoDone: 0, pomodoros: 0, pomodoroMinutes: 0, memoCreated: 0 }, firstTs: null });
  return {
    today: day(dateStr),
    yesterday: day('2099-01-02'),
    days: [day(dateStr), day('2099-01-02')],
    week: [],
    streak: { diaryStreak: 0, diaryWrittenToday: false },
    counts: {},
  } as unknown as RiverData;
}

async function mockApp() {
  const { MockVault, mockAppWithVault } = await import('../mock-vault');
  const vault = new MockVault();
  return { vault, app: mockAppWithVault(vault) as never };
}

describe('ADR-0295 活动河快照', () => {
  beforeEach(() => resetHomeState());

  it('往返：save→load 深等价（today/days/counts 形状保真）', async () => {
    const { app, vault } = await mockApp();
    const river = fakeRiver();
    await saveRiverSnapshot(app, river);
    expect(vault.files.has(SNAP_PATH)).toBe(true);
    const back = await loadRiverSnapshot(app);
    expect(back).not.toBeNull();
    expect(back?.today.dateStr).toBe('2099-01-01');
    expect(back?.days.length).toBe(2);
    expect(back).toEqual(river);
  });

  it('坏 JSON → null（不抛错，宁缺勿假）', async () => {
    const { app, vault } = await mockApp();
    vault.files.set(SNAP_PATH, '{ 不是 json');
    expect(await loadRiverSnapshot(app)).toBeNull();
  });

  it('形状不合格（缺 days / days 不足 2 / today 缺 dateStr）→ null', async () => {
    const { app, vault } = await mockApp();
    vault.files.set(SNAP_PATH, JSON.stringify({ version: 1, river: { today: {}, days: [] } }));
    expect(await loadRiverSnapshot(app)).toBeNull();
    vault.files.set(SNAP_PATH, JSON.stringify({ version: 1, river: { today: { dateStr: '2099-01-01' }, days: [{ dateStr: '2099-01-01' }] } }));
    expect(await loadRiverSnapshot(app)).toBeNull();
    vault.files.set(SNAP_PATH, JSON.stringify({ version: 1, river: { days: [{ dateStr: 'a', events: [] }, { dateStr: 'b', events: [] }] } }));
    expect(await loadRiverSnapshot(app)).toBeNull();
  });

  it('文件缺失 → null', async () => {
    const { app } = await mockApp();
    expect(await loadRiverSnapshot(app)).toBeNull();
  });

  it('并发写串行：连写两份，盘上是最后一份（enqueueFileTask 同路径队列）', async () => {
    const { app, vault } = await mockApp();
    await Promise.all([
      saveRiverSnapshot(app, fakeRiver('2099-02-01')),
      saveRiverSnapshot(app, fakeRiver('2099-02-02')),
    ]);
    const back = await loadRiverSnapshot(app);
    expect(back?.today.dateStr).toBe('2099-02-02');
    expect(vault.modifiedPaths.filter((p) => p === SNAP_PATH).length).toBe(2);
  });

  it('预热只填不改（面板未创建才落 H）+ 成功采集回写快照', async () => {
    const { app } = await mockApp();
    const { prewarmHome } = await import('../../src/home');
    expect(H.river).toBeNull();
    await prewarmHome(app);
    // 空库预热：H.river 被填（快照缺失 → 全量采集兜底），H.order 落位，快照回写成功
    expect(H.river).not.toBeNull();
    expect(typeof H.river?.today.dateStr).toBe('string');
    expect(Array.isArray(H.order.desk)).toBe(true);
    expect((await loadRiverSnapshot(app))?.today.dateStr).toBe(H.river?.today.dateStr);

    // 面板在场（隐藏保留 DOM 的 H.currentOverlay 非空）：预热结果整体丢弃，H 不被覆盖
    const before = H.river;
    H.currentOverlay = {} as HTMLElement;
    await prewarmHome(app);
    expect(H.river).toBe(before);
    H.currentOverlay = null;
  });
});

describe('ADR-0295 采集去重（RecapSharedIO）', () => {
  it('collectRecap 带 shared 时不直读 memo.json（在途 Promise 单源）', async () => {
    const { MockVault, mockAppWithVault } = await import('../mock-vault');
    const vault = new MockVault();
    vault.files.set(MEMO_PATH, '[]');
    const app = mockAppWithVault(vault) as never;
    let directReads = 0;
    const realRead = vault.read.bind(vault);
    (vault as { read: unknown }).read = async (f: { path: string }) => {
      if (f?.path === MEMO_PATH) directReads++;
      return realRead(f);
    };
    const shared = { memoJson: Promise.resolve([]) };
    await collectRecap(app, Date.now(), shared);
    await collectRecap(app, Date.now(), shared);
    expect(directReads).toBe(0);
    // 无 shared 时照常直读（缺省路径不回归）
    await collectRecap(app, Date.now());
    expect(directReads).toBeGreaterThan(0);
  });

  it('home/index 对 river 只允许动态 import（ADR-0002 域边界，扫树守卫）', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/home/index.ts'), 'utf8');
    expect(src).not.toMatch(/from '\.\/river'/);
    expect(src).toMatch(/import\('\.\/river'\)/);
    expect(src).toMatch(/prewarmHome/);
  });
});
