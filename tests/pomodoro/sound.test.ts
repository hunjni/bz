// @vitest-environment node
/**
 * 番茄钟提示音测试（ticket 29 修订 2026-08-10）：阶段开始提示声——
 * 专注开始 880Hz 一声 / 短休开始 523Hz 一声 / 长休开始 392Hz 一声（听声即知状态，无需打开弹窗）。
 * AudioContext mock 断言调用（无 AudioContext 环境静默降级）。
 * 2026-12-23：音量 0-500（125% 纯净上限，>125% WaveShaper 软削波换响度）+ eye-alarm 双音警报。
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { playSound } from '../../src/pomodoro/sound';

class FakeOscillator {
  type = '';
  frequency = { value: 0, exponentialRampToValueAtTime: vi.fn() };
  connect = vi.fn();
  start = vi.fn();
  stop = vi.fn();
}
class FakeGain {
  gain = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
  connect = vi.fn();
}
class FakeShaper {
  curve: Float32Array | null = null;
  oversample = '';
  connect = vi.fn();
}
class FakeAudioContext {
  currentTime = 0;
  destination = {};
  createOscillator = vi.fn(() => new FakeOscillator());
  createGain = vi.fn(() => new FakeGain());
  createWaveShaper = vi.fn(() => new FakeShaper());
  close = vi.fn(() => Promise.resolve());
}

function mockAudio(withShaper = true): FakeAudioContext {
  const ctx = new FakeAudioContext();
  const fields: Record<string, unknown> = {
    currentTime: 0,
    destination: ctx.destination,
    createOscillator: ctx.createOscillator,
    createGain: ctx.createGain,
    close: ctx.close,
  };
  if (withShaper) fields.createWaveShaper = ctx.createWaveShaper;
  (globalThis as any).AudioContext = class {
    currentTime = fields.currentTime;
    destination = fields.destination;
    createOscillator = fields.createOscillator;
    createGain = fields.createGain;
    createWaveShaper = fields.createWaveShaper;
    close = fields.close;
  };
  return ctx;
}

/** 首个 gain 的起音峰值（attack ramp 首参；增益语义见 sound.ts 2026-12-23 段） */
function attackAmp(ctx: FakeAudioContext, i = 0): number {
  return (ctx.createGain.mock.results[i].value as FakeGain).gain.exponentialRampToValueAtTime.mock.calls[0][0] as number;
}

/** 挂起态上下文 mock：state='suspended' + resume 间谍（自动播放策略场景） */
function mockSuspendedAudio(): FakeAudioContext {
  const ctx: any = new FakeAudioContext();
  ctx.state = 'suspended';
  ctx.resume = vi.fn(() => Promise.resolve());
  (globalThis as any).AudioContext = class {
    currentTime = 0;
    destination = {};
    createOscillator = ctx.createOscillator;
    createGain = ctx.createGain;
    close = ctx.close;
    state = 'suspended';
    resume = ctx.resume;
  };
  return ctx;
}

afterEach(() => {
  delete (globalThis as any).AudioContext;
  delete (globalThis as any).webkitAudioContext;
});

describe('playSound（阶段开始提示声，各一声）', () => {
  it('专注开始：高音 880Hz 一声', () => {
    const ctx = mockAudio();
    playSound('focus-start');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator.mock.results[0].value.frequency.value).toBe(880);
  });

  it('短休开始：中音 523Hz 一声', () => {
    const ctx = mockAudio();
    playSound('short-break-start');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator.mock.results[0].value.frequency.value).toBe(523);
  });

  it('长休开始：低音 392Hz 一声', () => {
    const ctx = mockAudio();
    playSound('long-break-start');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator.mock.results[0].value.frequency.value).toBe(392);
  });

  it('暂停：中低音 440Hz 一声', () => {
    const ctx = mockAudio();
    playSound('pause');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator.mock.results[0].value.frequency.value).toBe(440);
  });

  it('无 AudioContext（非浏览器环境）静默不抛', () => {
    expect(() => playSound('focus-start')).not.toThrow();
    expect(() => playSound('short-break-start')).not.toThrow();
    expect(() => playSound('long-break-start')).not.toThrow();
    expect(() => playSound('pause')).not.toThrow();
    expect(() => playSound('ceremony')).not.toThrow();
    expect(() => playSound('tick')).not.toThrow();
    expect(() => playSound('transition')).not.toThrow();
    expect(() => playSound('eye-alarm')).not.toThrow();
  });

  it('收工钟声：基频 + 三泛音各一枚振荡器，泛音逐层变轻', () => {
    const ctx = mockAudio();
    playSound('ceremony');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(4);
    const freqs = ctx.createOscillator.mock.results.map((r) => r.value.frequency.value);
    expect(freqs[0]).toBeCloseTo(587.33, 2); // D5 基频
    expect(freqs[1]).toBeCloseTo(587.33 * 1.5, 2); // 五度
    const peakOf = (i: number) => (ctx.createGain.mock.results[i].value as FakeGain).gain.exponentialRampToValueAtTime.mock.calls[0][0];
    expect(peakOf(0)).toBeGreaterThan(peakOf(1));
    expect(peakOf(1)).toBeGreaterThan(peakOf(3));
  });

  it('倒数滴答：1900Hz 三角波一声（短促不抢戏）', () => {
    const ctx = mockAudio();
    playSound('tick');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator.mock.results[0].value.frequency.value).toBe(1900);
    expect(ctx.createOscillator.mock.results[0].value.type).toBe('triangle');
  });

  it('阶段过渡：低频下扫 210 → 120Hz', () => {
    const ctx = mockAudio();
    playSound('transition');
    const freq = (ctx.createOscillator.mock.results[0].value as any).frequency;
    expect(freq.value).toBe(210);
    expect(freq.exponentialRampToValueAtTime).toHaveBeenCalledWith(120, expect.any(Number));
  });

  it('音量参数：50 → 峰值 0.4（0.8×50%，翻倍后）', () => {
    const ctx = mockAudio();
    playSound('focus-start', 50);
    const gain = ctx.createGain.mock.results[0].value as FakeGain;
    expect(gain.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(0.4, 0.02);
  });

  it('音量缺省 → 峰值 0.8（默认最大，2026-08-1x 翻倍）', () => {
    const ctx = mockAudio();
    playSound('short-break-start');
    const gain = ctx.createGain.mock.results[0].value as FakeGain;
    expect(gain.gain.exponentialRampToValueAtTime).toHaveBeenCalledWith(0.8, 0.02);
  });

  it('音量 125 → 峰值 1.0 纯净直连：不建 WaveShaper（125% 是纯净放大上限）', () => {
    const ctx = mockAudio();
    playSound('focus-start', 125);
    expect(attackAmp(ctx)).toBeCloseTo(1.0);
    const gain = ctx.createGain.mock.results[0].value as FakeGain;
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
    expect(ctx.createWaveShaper).not.toHaveBeenCalled();
  });

  it('音量 130 → 进失真区：峰值 1.04，WaveShaper 串在 gain 与 destination 之间', () => {
    const ctx = mockAudio();
    playSound('focus-start', 130);
    expect(attackAmp(ctx)).toBeCloseTo(1.04);
    const shaper = ctx.createWaveShaper.mock.results[0].value as FakeShaper;
    expect(ctx.createWaveShaper).toHaveBeenCalledTimes(1);
    const gain = ctx.createGain.mock.results[0].value as FakeGain;
    expect(gain.connect).toHaveBeenCalledWith(shaper);
    expect(shaper.connect).toHaveBeenCalledWith(ctx.destination);
    const curve = shaper.curve!;
    expect(curve.length).toBe(1024);
    expect(curve[0]).toBeCloseTo(-1);
    expect(curve[curve.length - 1]).toBeCloseTo(1);
  });

  it('音量越深曲线越陡（drive 单调）：500% 的曲线中段高于 250%', () => {
    const ctx = mockAudio();
    playSound('focus-start', 250);
    playSound('focus-start', 500);
    const c250 = (ctx.createWaveShaper.mock.results[0].value as FakeShaper).curve!;
    const c500 = (ctx.createWaveShaper.mock.results[1].value as FakeShaper).curve!;
    expect(c500[768]).toBeGreaterThan(c250[768]);
  });

  it('音量越界钳制：600 → 钳回 500（峰值 4.0，失真打满）', () => {
    const ctx = mockAudio();
    playSound('focus-start', 600);
    expect(attackAmp(ctx)).toBeCloseTo(4.0);
  });

  it('音量 >125 但环境无 createWaveShaper → 退直连 destination 不抛（老内核口径）', () => {
    const ctx = mockAudio(false);
    expect(() => playSound('focus-start', 130)).not.toThrow();
    expect(attackAmp(ctx)).toBeCloseTo(1.04);
    const gain = ctx.createGain.mock.results[0].value as FakeGain;
    expect(gain.connect).toHaveBeenCalledWith(ctx.destination);
  });

  it('护眼警报：六记 988/659 高低交替三轮，稳态包络（起音保持到尾再放掉）', () => {
    const ctx = mockAudio();
    playSound('eye-alarm');
    expect(ctx.createOscillator).toHaveBeenCalledTimes(6);
    const freqs = ctx.createOscillator.mock.results.map((r) => (r.value as FakeOscillator).frequency.value);
    expect(freqs).toEqual([988, 659, 988, 659, 988, 659]);
    const g = ctx.createGain.mock.results[0].value as FakeGain;
    const sets = g.gain.setValueAtTime.mock.calls;
    const ramps = g.gain.exponentialRampToValueAtTime.mock.calls;
    expect(ramps[0][0]).toBeCloseTo(0.8); // 默认音量 100 → 峰值 0.8
    expect(ramps[0][1]).toBeCloseTo(0.02); // 起音 0.02s
    expect(sets[1][0]).toBeCloseTo(0.8); // 保持 amp
    expect(sets[1][1]).toBeCloseTo(0.28); // 0.36 - 0.08
    expect(ramps[1][0]).toBeCloseTo(0.001);
    expect(ramps[1][1]).toBeCloseTo(0.36); // 音尾放掉
  });

  it('护眼警报时序：六记间隔 0.5s（0.36 音长 + 0.14 间隙），尾记 2.88s 收', () => {
    const ctx = mockAudio();
    playSound('eye-alarm');
    const starts = ctx.createOscillator.mock.results.map((r) => (r.value as FakeOscillator).start.mock.calls[0][0]);
    expect(starts).toEqual([0, 0.5, 1, 1.5, 2, 2.5]);
    const stops = ctx.createOscillator.mock.results.map((r) => (r.value as FakeOscillator).stop.mock.calls[0][0]);
    expect(stops[5]).toBeCloseTo(2.88);
  });

  it('音量 <=0 真静音：不建振荡器直接短路（P2，原近静音峰值行为废弃）', () => {
    const ctx = mockAudio();
    playSound('focus-start', 0);
    playSound('pause', -5);
    expect(ctx.createOscillator).not.toHaveBeenCalled();
    expect(ctx.createGain).not.toHaveBeenCalled();
  });

  it('ctx.state=suspended → 播放前先 resume（P2 自动播放策略兜底）', () => {
    const ctx = mockSuspendedAudio();
    playSound('focus-start');
    expect((ctx as any).resume).toHaveBeenCalledTimes(1);
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1); // resume 后正常出声
  });

  it('ctx 未挂起（无 state 字段）→ 不调用 resume，正常播放', () => {
    const ctx = mockAudio();
    playSound('short-break-start');
    expect((ctx as any).resume).toBeUndefined();
    expect(ctx.createOscillator).toHaveBeenCalledTimes(1);
  });
});
