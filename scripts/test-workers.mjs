/**
 * 测试 worker 数 / 重试次数决策 —— 独占吃满、并发折半并开重试。
 *
 * 为什么需要它：全量用例 586 文件里 ~91% 的耗时是**每个文件构建一次 jsdom 环境**
 * （node 环境 0.19s/文件，jsdom 1.5s/文件），这份开销不随用例多少变化，只能靠
 * 「减少文件数」或「让文件跑得更快」来摊薄；而 worker 数决定的是另一件事——
 * **把这份固定的总工时摊到几个核上**。实测（同一份代码，16 逻辑核）：
 *
 *   worker=8  → 158s      worker=12 → 123s      worker=16 → 109s
 *
 * 也就是说独占时吃满最快。但 agent 会话并发是这台机器的常态：两个会话各吃满 16
 * → 32 线程抢 16 逻辑核，两边都被拖到 3~4 倍（实测 430s+），且假红率飙升。
 *
 * 于是把「该开几个」从**手动记忆**改成**自动判断**：用 tmpdir 下的心跳锁文件数出
 * 当前有几个全量测试在跑，独占就吃满、N 个并发就各拿 1/N。显式传
 * `BZ_TEST_MAX_WORKERS` 仍然优先（CI / 复现特定并发时用）。
 *
 * 锁文件用 PID 命名 + 30s 心跳刷新 mtime：
 *  - 同一进程重复加载配置（watch 重载 / 被多个入口求值）→ 同文件名，天然幂等；
 *  - 进程被强杀（来不及跑 exit 清理）→ 心跳停更，120s 后自动判定为死会话剔除。
 *
 * 2026-11-30 补**内存维度**（另一条独立的瓶颈）：这台开发机 8 GB 内存 / 12 逻辑核，
 * 12 个 vmThreads worker 各装一份 jsdom，全量墙钟 547 s、CPU 却只有 34%——不是算力不够，
 * 是内存在换页；同一轮 13 条假红全是 20~26 s 超时与真实时钟断言（同一批用例单跑全绿）。
 * 所以 worker 数还要被可用内存约束：每 worker 记 320 MB、给系统留 1024 MB
 * （BZ_TEST_WORKER_MB / BZ_TEST_RESERVE_MB 可覆盖校准）；内存成为瓶颈时同时放宽
 * 用例/钩子超时并开重试——这三项是同一个信号，别拆开调。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK_DIR = path.join(os.tmpdir(), 'bz-test-runs');
/** 心跳间隔：够密以在崩溃后快速降级，够疏以免写盘成为噪声 */
const HEARTBEAT_MS = 30_000;
/** 超过这个时长没心跳即视为死会话（= 4 拍） */
const FRESH_MS = HEARTBEAT_MS * 4;
const MIN_WORKERS = 2;
/** 每个 worker 的内存账（vmThreads worker + 一份 jsdom 环境 + 被测模块）。
 *  320 MB 实测不够：配置求值时可用 4.87 GB 会算出 12 个 worker，跑起来仍换页
 *  （2026-11-30：12 worker 全量 547 s / CPU 34% / 13 条超时假红）。按 512 MB 记。 */
const PER_WORKER_MB = 512;
/** 留给系统 / Obsidian / vitest 主进程的内存 */
const RESERVE_MB = 1024;
/** 小内存机器（≤12 GB）硬上限：8 GB 机器上 12 个 jsdom worker 装不下，与当时可用内存多少无关 */
const SMALL_RAM_TOTAL_MB = 12 * 1024;
const SMALL_RAM_MAX_WORKERS = 8;

/** 本机快照（测试可传自造值；不传 machine 的旧调用只看核数，行为与 2026-11-30 前一致） */
export function probeMachine() {
  return {
    cores: os.availableParallelism(),
    freeMB: os.freemem() / (1024 * 1024),
    totalMB: os.totalmem() / (1024 * 1024),
  };
}

/** 清掉死会话的锁，返回仍存活的锁路径（**调用前应先 claim 自己**） */
function pruneStale(lockDir = LOCK_DIR, now = Date.now()) {
  let names;
  try {
    names = fs.readdirSync(lockDir);
  } catch {
    return [];
  }
  const live = [];
  for (const name of names) {
    const p = path.join(lockDir, name);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue;
    }
    if (now - st.mtimeMs > FRESH_MS) {
      try {
        fs.rmSync(p, { force: true });
      } catch {
        /* 另一个会话可能同时删，忽略 */
      }
      continue;
    }
    live.push(p);
  }
  return live;
}

let claimed = null;

/**
 * 登记当前测试会话（幂等）。返回释放函数。
 * 应在 vitest 配置求值时调用：worker 数必须在起线程前定下来。
 */
export function claimTestRun(pid = process.pid, lockDir = LOCK_DIR) {
  if (claimed) return claimed.release;
  try {
    fs.mkdirSync(lockDir, { recursive: true });
  } catch {
    /* 建不出来就退化为「不参与并发统计」，不影响测试本身 */
  }
  const file = path.join(lockDir, `${pid}.lock`);
  const touch = () => {
    try {
      fs.writeFileSync(file, String(pid));
    } catch {
      /* 忽略 */
    }
  };
  touch();
  const timer = setInterval(touch, HEARTBEAT_MS);
  // 心跳不该拖住进程退出
  if (typeof timer.unref === 'function') timer.unref();

  const release = () => {
    clearInterval(timer);
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* 忽略 */
    }
    claimed = null;
  };
  process.once('exit', release);
  claimed = { file, release };
  return release;
}

/** 当前存活的全量测试会话数（含自己，故恒 ≥ 1）。**调用前应先 claim 自己**。 */
export function resolveLiveRuns(lockDir = LOCK_DIR) {
  return Math.max(1, pruneStale(lockDir).length);
}

/**
 * 内存维度能撑开几个 worker（上限 = 核数）。
 * 不传 machine 时 freeMB = Infinity = 无内存约束（旧口径，供既有单测与「只想看核」的调用）。
 * 下限恒为 2：内存再紧也不能退到 1，否则全量墙钟翻倍、更容易超时。
 */
export function resolveMemoryWorkerCap(
  env = process.env,
  machine = { cores: os.availableParallelism(), freeMB: Infinity }
) {
  const budget = Number(env?.BZ_TEST_WORKER_MB);
  const reserve = Number(env?.BZ_TEST_RESERVE_MB);
  const per = Number.isFinite(budget) && budget > 0 ? budget : PER_WORKER_MB;
  const keep = Number.isFinite(reserve) && reserve >= 0 ? reserve : RESERVE_MB;
  const cores = Math.max(MIN_WORKERS, machine.cores ?? os.availableParallelism());
  const byMem = Math.floor(((machine.freeMB ?? Infinity) - keep) / per);
  const smallRamCap = Number.isFinite(machine.totalMB) && machine.totalMB < SMALL_RAM_TOTAL_MB
    ? SMALL_RAM_MAX_WORKERS
    : cores;
  return Math.max(MIN_WORKERS, Math.min(cores, smallRamCap, Number.isFinite(byMem) ? byMem : cores));
}

/**
 * 算出本次该开几个 worker。
 * 优先级：显式 env > 内存与并发会话两者取小 > 核数上限。
 */
export function resolveWorkerCount(env = process.env, lockDir = LOCK_DIR, machine) {
  const explicit = Number(env?.BZ_TEST_MAX_WORKERS);
  if (Number.isFinite(explicit) && explicit >= 1) return Math.floor(explicit);

  const cores = Math.max(MIN_WORKERS, machine?.cores ?? os.availableParallelism());
  const memCap = resolveMemoryWorkerCap(env, machine ?? { cores, freeMB: Infinity });
  return Math.max(MIN_WORKERS, Math.min(memCap, Math.floor(cores / resolveLiveRuns(lockDir))));
}

/**
 * 失败用例的重试次数 —— 与 worker 数同一个信号：**只按并发会话数决定**。
 *
 * 重试的唯一用途是吸收「多会话抢 CPU」造成的假红（失败集合漂移那种）。独占时 CPU 空闲，
 * 假红无从产生，重试就只剩代价：每条失败用例多等两轮，而单轮的成本是「用例里最深的
 * 那个 waitFor 超时」——全仓 1500+ 处 waitFor 默认 5s，于是**一条真失败要白等 15s 左右**，
 * 几十条同时红时整轮从几十秒变成十几分钟，且这段时间 CPU 是闲的（风扇不响）。
 *
 * 所以：独占且内存宽裕 → 0（失败立刻可见），有并发**或内存成为瓶颈** → 2（抖动照旧吸收）。
 * 显式 `BZ_TEST_RETRY=2` 仍然优先（CI / 复现抖动时用）。
 */
export function resolveRetryCount(env = process.env, lockDir = LOCK_DIR, memoryTight = false) {
  const explicit = Number(env?.BZ_TEST_RETRY);
  if (Number.isFinite(explicit) && explicit >= 0) return Math.floor(explicit);
  return memoryTight || resolveLiveRuns(lockDir) > 1 ? 2 : 0;
}

export const _internals = { LOCK_DIR, HEARTBEAT_MS, FRESH_MS, MIN_WORKERS, PER_WORKER_MB, RESERVE_MB, pruneStale };
