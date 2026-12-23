/**
 * 番茄钟提示音（ticket 29 修订 2026-08-1x）：阶段开始/暂停提示声，零外部依赖。
 * 专注开始 = 高音 880Hz 一声；短休开始 = 中音 523Hz 一声；长休开始 = 低音 392Hz 一声；暂停 = 中低音 440Hz 一声。
 * 听声即知状态（自动循环下无需打开弹窗）。无 AudioContext（非浏览器）静默降级。
 * 移动端「开始」按钮即用户手势，满足 iOS 音频约束。音量峰值 0.8（2026-08-1x 翻倍：默认太小）。
 *
 * 2026-09-23 特效批新增三味（用户拍板采纳 10/11/12）：
 *  - ceremony   收工钟声：基频 + 三泛音（1.5 / 2 / 2.76 倍）分层衰减，把「一声 beep」换成「一记钟」；
 *  - tick       倒数滴答：最后十秒每秒一记极轻短音（由 ui.render 驱动，随提示音总开关）；
 *  - transition 阶段过渡：低频下扫铺底，与落定音同响——原来的单音起落不再「生硬」。
 * 三者共用 spec 结构（可选 partials / sweepTo / type），老四味行为逐字不变。
 *
 * 2026-12-23 音量 0-500 与护眼警报（用户拍板）：
 *  - 音量口径重写：峰值 = 0.8×百分比，125%（峰值 1.0）即纯净放大上限——软件过不了系统
 *    总音量这道闸，「5 倍系统音」物理上不存在；125% 以上进 WaveShaper 软削波（tanh 曲线，
 *    drive 随音量加深到 500% 打满），谐波失真换感知响度——像电吉他开失真：响、但带毛边。
 *    要盖住剧集声时的取舍就是它。倒数十秒的 tick 在 ui 层恒钳回 ≤100（每秒一记，放大是吵不是提醒）。
 *  - eye-alarm 护眼警报：988/659Hz 高低双音交替三轮（约 2.9 秒）——用眼段走完时的专用
 *    穿透音，替换旧「一记轻相位音」（后者在放剧/戴耳机场景盖不住，见 ui.ts 护眼分支）。
 */
export type SoundKind =
  | 'focus-start'
  | 'short-break-start'
  | 'long-break-start'
  | 'pause'
  | 'ceremony'
  | 'tick'
  | 'transition'
  | 'eye-alarm';

/** 泛音：相对基频的倍率、增益、衰减时长系数（高泛音衰减快＝钟的金属感来源） */
interface Partial {
  ratio: number;
  gain: number;
  decay: number;
}

/** 警报序列里的一记：相对起点时刻（秒）与频率 */
interface AlarmNote {
  at: number;
  freq: number;
}

interface SoundSpec {
  freq: number;
  dur: number;
  type?: OscillatorType;
  /** 频率下扫终点（过渡音的低频包络） */
  sweepTo?: number;
  /** 泛音表；缺省 = 单音（老四味口径） */
  partials?: ReadonlyArray<Partial>;
  /** 音符序列（护眼警报）：给出时按序排灯稳态短音，忽略 freq/partials 的单音口径 */
  notes?: ReadonlyArray<AlarmNote>;
}

// 护眼警报的六记：B5(988)/E5(659) 五度双音「叮-咚」交替三轮——双音辨识度比单音连响高，
// 又在人声密集频段之上，放剧时也穿透（0.36s 一记、隔 0.14s，三轮约 2.9s，短了穿透不够长了烦人）
const ALARM_NOTE_SEC = 0.36;
const ALARM_GAP_SEC = 0.14;
const EYE_ALARM_NOTES: ReadonlyArray<AlarmNote> = Array.from({ length: 6 }, (_, i) => ({
  at: i * (ALARM_NOTE_SEC + ALARM_GAP_SEC),
  freq: i % 2 === 0 ? 988 : 659,
}));

const SOUND_CONFIG: Record<SoundKind, SoundSpec> = {
  'focus-start': { freq: 880, dur: 0.25 },
  'short-break-start': { freq: 523, dur: 0.3 },
  'long-break-start': { freq: 392, dur: 0.45 },
  pause: { freq: 440, dur: 0.2 },
  // 钟：D5 基频 + 五度 / 八度 / 十二度泛音，逐层变轻变短——衰减尾巴是「钟」与「beep」的分界
  ceremony: {
    freq: 587.33,
    dur: 1.35,
    partials: [
      { ratio: 1, gain: 1, decay: 1 },
      { ratio: 1.5, gain: 0.42, decay: 0.72 },
      { ratio: 2, gain: 0.22, decay: 0.5 },
      { ratio: 2.76, gain: 0.12, decay: 0.34 },
    ],
  },
  // 滴答：短促、窄、不抢戏（音量由 tick 自身的 dur 与三角波决定，不另设衰减）
  tick: { freq: 1900, dur: 0.055, type: 'triangle' },
  // 过渡：210 → 120Hz 下扫，像一口气沉下去
  transition: { freq: 210, dur: 0.5, sweepTo: 120 },
  // 护眼警报：双音交替六记，dur = 尾记收音时刻（5×0.5 + 0.36）
  'eye-alarm': {
    freq: EYE_ALARM_NOTES[0].freq,
    dur: (EYE_ALARM_NOTES.length - 1) * (ALARM_NOTE_SEC + ALARM_GAP_SEC) + ALARM_NOTE_SEC,
    notes: EYE_ALARM_NOTES,
  },
};

/** 软削波曲线 tanh(k·x)/tanh(k)：k 随 drive 加深——小信号一并拉高（更响），大信号贴边（谐波「毛边」）。
 *  各路增益汇进 shaper、shaper 出 destination——返回前接好末端。 */
function makeShaper(ctx: any, drive: number): any {
  const shaper = ctx.createWaveShaper();
  const k = 1 + drive * 8;
  const norm = Math.tanh(k);
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) curve[i] = Math.tanh(k * ((i / (n - 1)) * 2 - 1)) / norm;
  shaper.curve = curve;
  shaper.oversample = '2x';
  shaper.connect(ctx.destination);
  return shaper;
}

/** 警报一记：稳态包络（0.02s 起音 → 保持 → 末 0.08s 放掉）——警报要「站得住」的音，不是衰减的钟 */
function scheduleAlarmNote(ctx: any, out: any, note: AlarmNote, peak: number, base: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.value = note.freq;
  const t0 = base + note.at;
  const amp = Math.max(0.001, peak);
  gain.gain.setValueAtTime(0.001, t0);
  gain.gain.exponentialRampToValueAtTime(amp, t0 + 0.02);
  gain.gain.setValueAtTime(amp, t0 + ALARM_NOTE_SEC - 0.08);
  gain.gain.exponentialRampToValueAtTime(0.001, t0 + ALARM_NOTE_SEC);
  osc.connect(gain);
  gain.connect(out);
  osc.start(t0);
  osc.stop(t0 + ALARM_NOTE_SEC + 0.02);
}

export function playSound(kind: SoundKind, volume = 100): void {
  const w = (typeof window !== 'undefined' ? window : globalThis) as any;
  const AC = w.AudioContext || w.webkitAudioContext;
  if (!AC) return;
  // 真静音：volume <= 0 直接不播（不建上下文、不振荡器）
  if (volume <= 0) return;
  try {
    const cfg = SOUND_CONFIG[kind];
    const ctx = new AC();
    // 浏览器自动播放策略兜底：上下文被挂起（如后台 tick 完成的非手势路径）先 resume 再播
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') void ctx.resume();
    // 音量 0-500（默认 100＝原满格）：钳制 1-500；峰值 0.8×百分比，125% 起过纯净上限，
    // 超出部分走软削波换响度（口径见文件头 2026-12-23 段）；环境不给 createWaveShaper 退直连
    const v = Math.max(1, Math.min(500, volume));
    const peak = 0.8 * (v / 100);
    const drive = Math.max(0, Math.min(1, (v - 125) / 375));
    const out =
      drive > 0 && typeof ctx.createWaveShaper === 'function' ? makeShaper(ctx, drive) : ctx.destination;
    const t = ctx.currentTime;
    let tail = cfg.dur;
    if (cfg.notes) {
      for (const note of cfg.notes) scheduleAlarmNote(ctx, out, note, peak, t);
    } else {
      const partials = cfg.partials ?? [{ ratio: 1, gain: 1, decay: 1 }];
      for (const pt of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = cfg.type ?? 'sine';
        const base = cfg.freq * pt.ratio;
        osc.frequency.value = base;
        if (cfg.sweepTo) osc.frequency.exponentialRampToValueAtTime(cfg.sweepTo * pt.ratio, t + cfg.dur * 0.9);
        const dur = cfg.dur * pt.decay;
        const amp = Math.max(0.001, peak * pt.gain);
        gain.gain.setValueAtTime(0.001, t);
        gain.gain.exponentialRampToValueAtTime(amp, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(gain);
        gain.connect(out);
        osc.start(t);
        osc.stop(t + dur + 0.02);
        if (dur > tail) tail = dur;
      }
    }
    // 播完关闭上下文释放资源
    const ctxRef = ctx;
    setTimeout(() => {
      void ctxRef.close();
    }, tail * 1000 + 300);
  } catch (e) {
    /* 音频不可用时静默 */
  }
}
