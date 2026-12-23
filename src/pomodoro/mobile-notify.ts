/**
 * 番茄钟手机端系统通知桥（票 589 探针）：Obsidian 手机端是 Capacitor 壳，官方没给插件
 * 系统通知 API；社区实践里 window.Capacitor.Plugins.LocalNotifications 这条全局桥有时
 * 能从插件上下文摸到（未公开、不受支持、随版本碎）。预挂的本地通知注册给系统，到点由
 * 系统自己发（带系统通知音 + 横幅）——不依赖 Obsidian 活着，恰好补「切到别的 app 听不到
 * 到点音」的平台墙；通知音走系统「通知音量」，与媒体音量独立，剧声盖不住。
 *
 * 探针口径：摸桥 → 权限 → 预挂 60s 后通知（id 589）→ 挂收讫/点击监听（app 活着时回调
 * 报误差；冻结时无回调，靠人耳）。摸不到桥 / 桥调用报错 = 报「此路不通」，全程 no-op——
 * 完全渐进增强，桌面零行为。探通之后本文件长成正式模块（阶段开始预挂 / 前台自然完成
 * 撤挂，与「切回补响」消重），见 issues/589。
 */
import type { App } from 'obsidian';
import { notice } from '../core/notice';
import { enqueueFileTask } from '../core/storage';

/** Capacitor LocalNotifications 桥的形状（只用到的四件；loose——桥本体不受我们约束） */
export interface LocalNotifyBridge {
  checkPermissions(): Promise<{ display: string }>;
  requestPermissions(): Promise<{ display: string }>;
  schedule(opts: unknown): Promise<unknown>;
  addListener(eventName: string, cb: (n: unknown) => void): Promise<NotifyHandle> | NotifyHandle;
}
interface NotifyHandle {
  remove(): Promise<void> | void;
}

/** 探针通知的固定 id（= 票号，见 issues/589）与预定时长 */
export const PROBE_NOTIFY_ID = 589;
export const PROBE_DELAY_MS = 60_000;

/**
 * 摸桥：window.Capacitor.Plugins.LocalNotifications；Capacitor 全局不存在（桌面端/旧壳）
 * = null。桥「注册与否」不在这里判——Capacitor v3 的 Plugins 是代理，任何键取出来都是
 * 对象且方法 typeof 都是 function，判别只能靠调用报错（core 里原样记进 steps）。
 */
export function findLocalNotifyBridge(scope?: any): LocalNotifyBridge | null {
  const w = scope ?? (typeof window !== 'undefined' ? window : undefined);
  const ln = (w as any)?.Capacitor?.Plugins?.LocalNotifications;
  if (!ln || typeof ln !== 'object') return null;
  return ln as LocalNotifyBridge;
}

export interface ProbeStep {
  step: string;
  ok: boolean;
  detail: string;
}

export interface ProbeOutcome {
  /** Capacitor 全局上摸到了键（调用失败与否看 steps——「not implemented」也走这里） */
  bridgeFound: boolean;
  steps: ProbeStep[];
  /** 预挂成功时的预定时刻（ms）；没挂成 undefined */
  scheduledAt?: number;
  /** 解除收讫监听（探针 10 分钟后自解；插件重载自然释放） */
  release(): void;
}

export interface ProbeIo {
  now(): number;
  /** 收讫/点击监听命中时追加一行（胶水层拿去 Notice + 补进结果笔记） */
  onEvent(line: string): void;
}

function p2(n: number): string {
  return String(n).padStart(2, '0');
}
function hhmmss(ms: number): string {
  const d = new Date(ms);
  return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}
function fmtNow(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${hhmmss(ms)}`;
}
function errMsg(e: unknown): string {
  return String((e as Error)?.message ?? e);
}

export async function runNotifyProbeCore(ln: LocalNotifyBridge, io: ProbeIo): Promise<ProbeOutcome> {
  const steps: ProbeStep[] = [];
  const handles: Array<Promise<NotifyHandle> | NotifyHandle> = [];
  const release = () => {
    for (const h of handles) void Promise.resolve(h).then((x) => x.remove()).catch(() => {});
  };
  const outcome: ProbeOutcome = { bridgeFound: true, steps, release };
  const step = (name: string, ok: boolean, detail: string) => steps.push({ step: name, ok, detail });

  // ① 权限：Android 13+ 要运行时 POST_NOTIFICATIONS；iOS 要授权——不给权限挂了也弹不出
  let granted = false;
  try {
    const cur = await ln.checkPermissions();
    const display = cur?.display ?? 'unknown';
    granted = display === 'granted';
    if (granted) {
      step('权限', true, display);
    } else {
      const req = await ln.requestPermissions();
      const after = req?.display ?? 'unknown';
      granted = after === 'granted';
      step('权限', granted, `${display} → 请求后 ${after}`);
    }
  } catch (e) {
    step('权限', false, errMsg(e));
  }
  if (!granted) return outcome;

  // ② 预挂：60s 后，allowWhileIdle = 省电模式也尽量准点
  const at = io.now() + PROBE_DELAY_MS;
  try {
    await ln.schedule({
      notifications: [
        {
          id: PROBE_NOTIFY_ID,
          title: '番茄钟系统通知探针（票 589）',
          body: `预定 ${hhmmss(at)} 发出。听到/看到它 = 通道可用；回 Obsidian 对照误差`,
          schedule: { at: new Date(at), allowWhileIdle: true },
        },
      ],
    });
    outcome.scheduledAt = at;
    step('预挂', true, `id ${PROBE_NOTIFY_ID} @ ${hhmmss(at)}（60s 后）`);
  } catch (e) {
    // 多为 CapacitorException「plugin is not implemented」= 壳里没注册这个插件，此路不通
    step('预挂', false, errMsg(e));
    return outcome;
  }

  // ③ 收讫/点击监听：app 活着（前台或后台未冻结）时回调报误差；冻结时无回调，靠人耳
  const onFire = (label: string) => (n: unknown) => {
    if ((n as any)?.id !== PROBE_NOTIFY_ID) return;
    const delta = Math.round((io.now() - at) / 100) / 10;
    io.onEvent(`[${fmtNow(io.now())}] ${label}：票 589 通知到达（预定 ${hhmmss(at)}，误差 ${delta}s）`);
  };
  try {
    handles.push(ln.addListener('localNotificationReceived', onFire('收到')));
    handles.push(ln.addListener('localNotificationActionPerformed', onFire('点击')));
    step('收讫监听', true, 'received + actioned（10 分钟后自解）');
  } catch (e) {
    step('收讫监听', false, errMsg(e));
  }
  // 探针监听 10 分钟自解——正式模块接入后有「阶段开始预挂/完成撤挂」生命周期，不留永久钉子
  const t = setTimeout(release, 10 * 60_000);
  if (t && typeof t === 'object' && 'unref' in t) (t as { unref(): void }).unref();
  return outcome;
}

/**
 * 手机壳环境画像（探针 v2，票 589）：首探证实 window.Capacitor 全局不存在——这里把壳里
 * 到底有什么全量翻出来（Capacitor/cordova 系全局、注册过的原生插件清单、UA、页面协议），
 * 给「此路不通」下铁结论：是 Obsidian 壳根本没挂桥，还是换了挂点/换名。
 */
export function describeMobileEnv(scope?: any): Array<[string, string]> {
  const w: any = scope ?? (typeof window !== 'undefined' ? window : undefined);
  const rows: Array<[string, string]> = [];
  const t = (v: unknown): string => (v == null ? String(v) : typeof v);
  rows.push(['window.Capacitor', t(w?.Capacitor)]);
  if (w?.Capacitor) {
    const cap = w.Capacitor;
    rows.push(['Capacitor 键', Object.keys(cap).join(',') || '(空)']);
    rows.push(['Capacitor.Plugins 注册清单', cap.Plugins ? (Object.keys(cap.Plugins).join(',') || '(空对象)') : '(无 Plugins)']);
    rows.push(['isNativePlatform', typeof cap.isNativePlatform === 'function' ? String(!!cap.isNativePlatform()) : '(无此方法)']);
    rows.push(['getVersion', typeof cap.getVersion === 'function' ? String(cap.getVersion()) : '(无此方法)']);
  }
  rows.push(['window.cordova', t(w?.cordova)]);
  rows.push(['window.plugins', t(w?.plugins)]);
  rows.push(['location.href', t(w?.location?.href)]);
  rows.push(['userAgent', String(w?.navigator?.userAgent ?? '(无)')]);
  const hit = Object.getOwnPropertyNames(w ?? {}).filter((k) => /capacitor|cordova|notif|bridge|native/i.test(k));
  rows.push(['window 关键词全局', hit.join(',') || '(无)']);
  return rows;
}

/** 结果笔记（vault 根，随库同步回 PC——真机现象从这儿回传） */
const NOTE_PATH = 'bz-通知探针结果.md';

/** 探针命令胶水（bz-pomodoro-notify-probe，仅手机端注册）：Notice 汇报 + 结果落 vault 根笔记 */
export async function runNotifyProbe(app: App): Promise<void> {
  const lines: string[] = [`# 番茄钟系统通知探针（票 589）`, `- 运行：${fmtNow(Date.now())}`];
  // 写走 core/storage 契约（D3 直写守门）：同路径 FIFO 串行，探针连发两笔（事件行 + 结论）不互相覆盖
  const write = () =>
    void enqueueFileTask(NOTE_PATH, () => app.vault.adapter.write(NOTE_PATH, lines.join('\n'))).catch(() => {});
  const tell = (msg: string) => notice(msg);

  const ln = findLocalNotifyBridge();
  if (!ln) {
    lines.push('- Capacitor 全局：无 → LocalNotifications 键不在（桌面端属正常；手机端出现这条 = 壳没挂桥或挂点不同）');
    for (const [k, v] of describeMobileEnv()) lines.push(`- 环境·${k}：${v}`);
    write();
    tell('通知探针 v2：Capacitor 桥不存在，环境画像已记入 bz-通知探针结果.md（同步回 PC 定结论）');
    return;
  }
  lines.push('- Capacitor 全局：有，LocalNotifications 键在');

  const outcome = await runNotifyProbeCore(ln, {
    now: () => Date.now(),
    onEvent: (line) => {
      lines.push(`- ${line}`);
      write();
      tell(`通知探针：${line}`);
    },
  });
  for (const s of outcome.steps) lines.push(`- ${s.step}：${s.ok ? '过' : '败'}（${s.detail}）`);

  if (outcome.scheduledAt != null) {
    lines.push(
      '',
      '下一步：锁屏或切到别的 app，等约 1 分钟。通知响了（听到声音/看到横幅）就回 Obsidian，上面会补「收到/点击 + 误差」；没响或切回来才响，把现象记在这里告诉我。'
    );
    tell(`通知探针：已预挂 ${hhmmss(outcome.scheduledAt)} 发出（60 秒后）。锁屏等它响，回来看误差——详见 bz-通知探针结果.md`);
  } else {
    const bad = outcome.steps.filter((s) => !s.ok).map((s) => `${s.step}：${s.detail}`).join('；');
    lines.push('', `结论：桥在但不可用（${bad || '未知原因'}）。`);
    tell(`通知探针：此路不通——${bad || '未知原因'}（详见 bz-通知探针结果.md）`);
  }
  write();
}
