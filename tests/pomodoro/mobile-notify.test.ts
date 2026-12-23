// @vitest-environment node
/**
 * 番茄钟手机端系统通知桥测试（票 589）：探针核心——摸桥判别、权限流、预挂参数、
 * 收讫监听报误差；桥不存在 / not implemented 的 no-op 口径。
 */
import { describe, it, expect, vi } from 'vitest';
import {
  findLocalNotifyBridge, runNotifyProbeCore, describeMobileEnv, startBackgroundAliveProbe,
  startSilentKeepAlive, PROBE_NOTIFY_ID, PROBE_DELAY_MS,
  type LocalNotifyBridge,
} from '../../src/pomodoro/mobile-notify';

const NOW = 1_000_000_000_000;

function fakeBridge(over: any = {}) {
  const calls = {
    schedule: [] as any[],
    listeners: [] as Array<{ event: string; cb: (n: any) => void }>,
  };
  // vi.fn 的 MockInstance 与桥方法签名形似不合——fixture 内部放任 any，出口一次断言回接口
  const bridge: any = {
    checkPermissions: vi.fn(async () => ({ display: 'granted' })),
    requestPermissions: vi.fn(async () => ({ display: 'granted' })),
    schedule: vi.fn(async (opts: any) => {
      calls.schedule.push(opts);
      return {};
    }),
    addListener: vi.fn((event: string, cb: (n: any) => void) => {
      calls.listeners.push({ event, cb });
      return { remove: async () => {} };
    }),
    ...over,
  };
  return { bridge: bridge as LocalNotifyBridge, calls };
}
const io = () => ({ now: () => NOW, onEvent: vi.fn() });

describe('findLocalNotifyBridge（摸桥）', () => {
  it('无 window / 无 Capacitor / 无 LocalNotifications 键 → null', () => {
    expect(findLocalNotifyBridge(undefined)).toBeNull();
    expect(findLocalNotifyBridge({})).toBeNull();
    expect(findLocalNotifyBridge({ Capacitor: {} })).toBeNull();
  });

  it('Capacitor.Plugins.LocalNotifications 在 → 返回桥本体', () => {
    const ln = { schedule() {}, checkPermissions() {} };
    expect(findLocalNotifyBridge({ Capacitor: { Plugins: { LocalNotifications: ln } } })).toBe(ln);
  });
});

describe('describeMobileEnv（探针 v2：壳环境画像）', () => {
  it('空壳 → Capacitor/cordova 均 undefined，关键词全局记「(无)」', () => {
    const rows = describeMobileEnv({});
    const map = new Map(rows);
    expect(map.get('window.Capacitor')).toBe('undefined');
    expect(map.get('window.cordova')).toBe('undefined');
    expect(map.get('window 关键词全局')).toBe('(无)');
    expect(map.has('userAgent')).toBe(true);
  });

  it('有 Capacitor → 列出键与原生插件注册清单', () => {
    const rows = describeMobileEnv({
      Capacitor: { Plugins: { App: {}, Haptics: {} }, isNativePlatform: () => true, getVersion: () => '5.0.0' },
      navigator: { userAgent: 'Obsidian/1.9.0' },
    });
    const map = new Map(rows);
    expect(map.get('Capacitor.Plugins 注册清单')).toBe('App,Haptics');
    expect(map.get('isNativePlatform')).toBe('true');
    expect(map.get('getVersion')).toBe('5.0.0');
    expect(map.get('userAgent')).toBe('Obsidian/1.9.0');
  });

  it('关键词全局扫得到换名挂点（cordova 系）', () => {
    const rows = describeMobileEnv({ cordova: { exec() {} } });
    const map = new Map(rows);
    expect(map.get('window.cordova')).toBe('object');
    expect(map.get('window 关键词全局')).toContain('cordova');
  });
});

describe('runNotifyProbeCore（探针核心，票 589）', () => {
  it('权限已授 → 预挂 id 589 @ now+60s（allowWhileIdle）+ 两枚收讫监听，全步过', async () => {
    const { bridge, calls } = fakeBridge();
    const out = await runNotifyProbeCore(bridge, io());
    expect(out.steps.every((s) => s.ok)).toBe(true);
    expect(out.scheduledAt).toBe(NOW + PROBE_DELAY_MS);
    expect(calls.schedule).toHaveLength(1);
    const n = calls.schedule[0].notifications[0];
    expect(n.id).toBe(PROBE_NOTIFY_ID);
    expect(n.schedule.at.getTime()).toBe(NOW + PROBE_DELAY_MS);
    expect(n.schedule.allowWhileIdle).toBe(true);
    expect(calls.listeners.map((l) => l.event).sort()).toEqual([
      'localNotificationActionPerformed',
      'localNotificationReceived',
    ]);
    expect(typeof out.release).toBe('function');
  });

  it('权限 prompt → 先请求；请求后仍 denied → 不预挂、权限步失败', async () => {
    const { bridge, calls } = fakeBridge({
      checkPermissions: vi.fn(async () => ({ display: 'prompt' })),
      requestPermissions: vi.fn(async () => ({ display: 'denied' })),
    });
    const out = await runNotifyProbeCore(bridge, io());
    expect(out.scheduledAt).toBeUndefined();
    expect(bridge.schedule).not.toHaveBeenCalled();
    const perm = out.steps.find((s) => s.step === '权限')!;
    expect(perm.ok).toBe(false);
    expect(perm.detail).toContain('prompt → 请求后 denied');
  });

  it('schedule 抛 not implemented → 桥算摸到但不可用：无 scheduledAt、不挂监听、原文入 step', async () => {
    const { bridge, calls } = fakeBridge({
      schedule: vi.fn(async () => {
        throw new Error("'LocalNotifications' plugin is not implemented");
      }),
    });
    const out = await runNotifyProbeCore(bridge, io());
    expect(out.bridgeFound).toBe(true);
    expect(out.scheduledAt).toBeUndefined();
    expect(calls.listeners).toHaveLength(0);
    const sched = out.steps.find((s) => s.step === '预挂')!;
    expect(sched.ok).toBe(false);
    expect(sched.detail).toContain('not implemented');
  });

  it('checkPermissions 抛错 → 权限步失败原文记录，不往下走', async () => {
    const { bridge, calls } = fakeBridge({
      checkPermissions: vi.fn(async () => {
        throw new Error('bridge exploded');
      }),
    });
    const out = await runNotifyProbeCore(bridge, io());
    expect(out.steps[0]).toMatchObject({ step: '权限', ok: false });
    expect(out.steps[0].detail).toContain('bridge exploded');
    expect(calls.schedule).toHaveLength(0);
  });

  it('收讫监听：id 589 到达 → onEvent 报误差；别 id 忽略；release 解除句柄', async () => {
    const removed = vi.fn();
    const { bridge, calls } = fakeBridge({
      addListener: vi.fn(((event: string, cb: (n: any) => void) => {
        calls.listeners.push({ event, cb });
        return { remove: async () => removed() };
      }) as any),
    });
    const sink = vi.fn();
    let nowMs = NOW; // 可变时钟：探针跑时 NOW，事件触发时 +61.5s
    const out = await runNotifyProbeCore(bridge, { now: () => nowMs, onEvent: sink });
    const act = calls.listeners.find((l) => l.event === 'localNotificationActionPerformed')!.cb;
    nowMs = NOW + 61_500;
    act({ id: PROBE_NOTIFY_ID });
    act({ id: 999 });
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0][0]).toContain('误差 1.5s'); // 预定 +60s，实际 +61.5s
    await out.release();
    expect(removed).toHaveBeenCalledTimes(2); // received + actioned 各一
  });
});

describe('startBackgroundAliveProbe（后台存活测试，票 589 续）', () => {
  it('30s 到点触发一次 onFire；已触发后 cancel 是 no-op', () => {
    vi.useFakeTimers();
    const onFire = vi.fn();
    const cancel = startBackgroundAliveProbe({
      delayMs: 30_000,
      setTimer: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      onFire,
    });
    vi.advanceTimersByTime(30_000);
    expect(onFire).toHaveBeenCalledTimes(1);
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(onFire).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('未触发前 cancel → 不响', () => {
    vi.useFakeTimers();
    const onFire = vi.fn();
    const cancel = startBackgroundAliveProbe({
      delayMs: 30_000,
      setTimer: (fn, ms) => {
        const t = setTimeout(fn, ms);
        return () => clearTimeout(t);
      },
      onFire,
    });
    cancel();
    vi.advanceTimersByTime(60_000);
    expect(onFire).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('startSilentKeepAlive（静音续命，票 589 续）', () => {
  function fakeDeps() {
    const osc = {
      type: '',
      frequency: { value: 0 },
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    };
    const gain = { gain: { value: 1 }, connect: vi.fn() };
    return {
      osc,
      gain,
      deps: {
        createOscillator: () => osc,
        createGain: () => gain,
        destination: {},
      },
    };
  }

  it('挂近无声持续音：55Hz / 增益 0.0005，start 即播；停止句柄 → osc.stop', () => {
    const { osc, gain, deps } = fakeDeps();
    const stop = startSilentKeepAlive(deps)!;
    expect(osc.type).toBe('sine');
    expect(osc.frequency.value).toBe(55);
    expect(gain.gain.value).toBe(0.0005);
    expect(osc.start).toHaveBeenCalledTimes(1);
    expect(gain.connect).toHaveBeenCalledWith(deps.destination);
    stop();
    expect(osc.stop).toHaveBeenCalledTimes(1);
  });

  it('无 WebAudio 环境（构造即抛）→ 返回 null 静默降级', () => {
    const deps = {
      createOscillator: () => {
        throw new Error('no audio');
      },
      createGain: () => ({}),
      destination: {},
    };
    expect(startSilentKeepAlive(deps as any)).toBeNull();
  });
});
