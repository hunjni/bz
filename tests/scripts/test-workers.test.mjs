// @vitest-environment node
/**
 * scripts/test-workers.mjs —— worker 数自适应回归测试。
 *
 * 这块逻辑决定「全量测试开几路 / 失败重试几次」，错判的代价不是红而是**静默变慢**：
 * 独占时误判成并发就白丢 31% 墙钟，并发时误判成独占就两边互拖到 3~4 倍；
 * 重试则只管失败场景——多试一轮就多等一整个 waitFor 预算（一条真失败 2 轮 ≈ 多花 5~10s），
 * 几十条同时红能把一轮从 40s 拖到十几分钟，且全程 CPU 闲着。所以把三条判据（显式覆盖优先、
 * 独占吃满、并发均分）与两条安全线（心跳锁幂等、死会话剔除）都钉死，重试数单独钉一组。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { _internals, claimTestRun, resolveMemoryWorkerCap, resolveRetryCount, resolveWorkerCount } from '../../scripts/test-workers.mjs';

const MAX = Math.max(_internals.MIN_WORKERS, os.availableParallelism());

const dirs = [];
function tmpLockDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bz-test-workers-'));
  dirs.push(d);
  return d;
}
/** 造一个「新鲜」的锁文件（mtime = 现在） */
function seedLock(dir, name) {
  fs.writeFileSync(path.join(dir, name), '1');
}

let release = null;
afterEach(() => {
  release?.();
  release = null;
  while (dirs.length) fs.rmSync(dirs.pop(), { recursive: true, force: true });
});

describe('resolveWorkerCount', () => {
  it('显式 BZ_TEST_MAX_WORKERS 优先，且向下取整', () => {
    const dir = tmpLockDir();
    seedLock(dir, 'a.lock');
    seedLock(dir, 'b.lock');
    expect(resolveWorkerCount({ BZ_TEST_MAX_WORKERS: '3' }, dir)).toBe(3);
    expect(resolveWorkerCount({ BZ_TEST_MAX_WORKERS: '7.9' }, dir)).toBe(7);
  });

  it('非法 / 非正值回落到自动判断', () => {
    const dir = tmpLockDir();
    expect(resolveWorkerCount({ BZ_TEST_MAX_WORKERS: 'abc' }, dir)).toBe(MAX);
    expect(resolveWorkerCount({ BZ_TEST_MAX_WORKERS: '0' }, dir)).toBe(MAX);
    expect(resolveWorkerCount({}, dir)).toBe(MAX);
  });

  it('独占（无其它存活会话）时吃满', () => {
    expect(resolveWorkerCount({}, tmpLockDir())).toBe(MAX);
  });

  it('两个并发会话各拿一半', () => {
    const dir = tmpLockDir();
    seedLock(dir, '1.lock');
    seedLock(dir, '2.lock');
    expect(resolveWorkerCount({}, dir)).toBe(Math.floor(MAX / 2));
  });

  it('会话数超过并行度时不低于下限 2', () => {
    const dir = tmpLockDir();
    for (let i = 0; i < MAX * 4; i++) seedLock(dir, `${i}.lock`);
    expect(resolveWorkerCount({}, dir)).toBe(_internals.MIN_WORKERS);
  });

  it('过期锁（进程被强杀、心跳已停）被剔除，不计入并发数', () => {
    const dir = tmpLockDir();
    const dead = path.join(dir, 'dead.lock');
    fs.writeFileSync(dead, '1');
    const old = new Date(Date.now() - _internals.FRESH_MS - 60_000);
    fs.utimesSync(dead, old, old);

    expect(resolveWorkerCount({}, dir)).toBe(MAX);
    expect(fs.existsSync(dead)).toBe(false); // 顺手清理
  });

  it('锁目录不存在时不抛错，按独占处理', () => {
    expect(resolveWorkerCount({}, path.join(os.tmpdir(), 'bz-test-workers-not-exist-xyz'))).toBe(MAX);
  });
});

describe('resolveRetryCount', () => {
  it('独占不重试（失败立刻可见，不为「不可能发生的假红」白等两轮）', () => {
    expect(resolveRetryCount({}, tmpLockDir())).toBe(0);
  });

  it('两个并发会话各开 2 次重试（抢 CPU 抖动照旧吸收）', () => {
    const dir = tmpLockDir();
    seedLock(dir, '1.lock');
    seedLock(dir, '2.lock');
    expect(resolveRetryCount({}, dir)).toBe(2);
  });

  it('显式 BZ_TEST_RETRY 优先（CI / 复现抖动时用），0 也算显式值', () => {
    const dir = tmpLockDir();
    seedLock(dir, '1.lock');
    seedLock(dir, '2.lock');
    expect(resolveRetryCount({ BZ_TEST_RETRY: '0' }, dir)).toBe(0);
    expect(resolveRetryCount({ BZ_TEST_RETRY: '3' }, dir)).toBe(3);
  });

  it('非法 / 负值回落到自动判断', () => {
    expect(resolveRetryCount({ BZ_TEST_RETRY: 'abc' }, tmpLockDir())).toBe(0);
    expect(resolveRetryCount({ BZ_TEST_RETRY: '-1' }, tmpLockDir())).toBe(0);
  });
});

describe('内存预算（2026-11-30 8 GB / 12 核机器实测：12 worker 全量 547 s、CPU 34%、13 条假红）', () => {
  const machine = (cores, freeMB, totalMB = 16600) => ({ cores, freeMB, totalMB });

  it('可用 3.4 GB / 12 核 / 8 GB 总内存 → 4（内存是瓶颈，不是核数）', () => {
    expect(resolveMemoryWorkerCap({}, machine(12, 3485, 8108))).toBe(4);
  });

  it('可用 4.87 GB（配置求值时的实况）→ 7（320 MB 的旧账会算出 12，跑起来仍换页）', () => {
    expect(resolveMemoryWorkerCap({}, machine(12, 4870, 8108))).toBe(7);
  });

  it('小内存机器硬上限 8：可用内存再多也不开第 9 个', () => {
    expect(resolveMemoryWorkerCap({}, machine(12, 7000, 8108))).toBe(8);
  });

  it('大内存机器不受小内存上限影响（16 GB / 16 核 → 内存账 14）', () => {
    expect(resolveMemoryWorkerCap({}, machine(16, 8 * 1024, 16600))).toBe(14);
  });

  it('可用内存极低 → 也保底 2，不退到 1', () => {
    expect(resolveMemoryWorkerCap({}, machine(12, 800, 8108))).toBe(_internals.MIN_WORKERS);
  });

  it('BZ_TEST_WORKER_MB / BZ_TEST_RESERVE_MB 可覆盖（换机器校准用）', () => {
    expect(resolveMemoryWorkerCap({ BZ_TEST_WORKER_MB: '512', BZ_TEST_RESERVE_MB: '512' }, machine(12, 3485, 8108))).toBe(5);
  });

  it('resolveWorkerCount 传 machine 时受内存约束；两个并发会话再按核折半', () => {
    expect(resolveWorkerCount({}, tmpLockDir(), machine(12, 3485, 8108))).toBe(4);
    const dir = tmpLockDir();
    seedLock(dir, '1.lock');
    seedLock(dir, '2.lock');
    expect(resolveWorkerCount({}, dir, machine(12, 3485, 8108))).toBe(4);
  });

  it('不传 machine = 旧口径只看核（既有调用行为不变）', () => {
    expect(resolveWorkerCount({}, tmpLockDir())).toBe(MAX);
  });
});

describe('resolveRetryCount 内存维度', () => {
  it('内存紧：独占也按有竞争开 2 次重试', () => {
    expect(resolveRetryCount({}, tmpLockDir(), true)).toBe(2);
  });

  it('显式 BZ_TEST_RETRY 仍优先于内存信号', () => {
    expect(resolveRetryCount({ BZ_TEST_RETRY: '0' }, tmpLockDir(), true)).toBe(0);
  });
});

describe('接线（读源码文本断言：内存维度真的接进配置）', () => {
  it('vitest.config.ts 用机器快照算 worker，并放出用例/钩子超时与重试', () => {
    const cfg = fs.readFileSync(path.join(process.cwd(), 'vitest.config.ts'), 'utf8');
    expect(cfg).toMatch(/probeMachine\(\)/);
    expect(cfg).toMatch(/resolveMemoryWorkerCap\(process\.env, machine\)/);
    expect(cfg).toMatch(/hookTimeout: timeoutMs/);
    expect(cfg).toMatch(/memoryTight \? 30000 : 20000/);
    expect(cfg).toMatch(/resolveRetryCount\(process\.env, undefined, memoryTight\)/);
    expect(cfg).toMatch(/BZ_TEST_DRAIN_MS \|\|= String\(contend \? 150 : 60\)/);
  });
});

describe('claimTestRun', () => {
  it('登记即写锁，释放即删锁', () => {
    const dir = tmpLockDir();
    release = claimTestRun(424242, dir);
    const file = path.join(dir, '424242.lock');
    expect(fs.existsSync(file)).toBe(true);
    release();
    release = null;
    expect(fs.existsSync(file)).toBe(false);
  });

  it('同一进程重复登记幂等（watch 重载配置不会把自己算成两个会话）', () => {
    const dir = tmpLockDir();
    release = claimTestRun(424243, dir);
    const again = claimTestRun(424243, dir);
    expect(again).toBe(release);
    expect(fs.readdirSync(dir).filter((f) => f.endsWith('.lock'))).toHaveLength(1);
  });

  it('登记后 resolveWorkerCount 把自己算作 1 个会话（不会算出 0 → 下限兜底）', () => {
    const dir = tmpLockDir();
    release = claimTestRun(424244, dir);
    expect(resolveWorkerCount({}, dir)).toBe(MAX);
  });
});
