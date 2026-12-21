/**
 * core/viewport 测试（架#5 测试缺口）：--bz-vvh 视口同步模块生命周期语义——
 * - bindMobileViewport 幂等：重复 bind 只挂一组 window 监听（spy 计数），返回同一解绑器；
 * - unbind 后 documentElement 无 --bz-vvh，且可重新 bind 恢复写入（卸载重启用语义）；
 * - syncMobileViewport：innerHeight < 120（MIN_VVH）异常帧不写变量，正常值写整数 px；
 * - jsdom 无 visualViewport：走 window resize 兜底分支不抛错。
 * jsdom 未实现 visualViewport：stub 置 undefined 固定走兜底（vv 侧挂载点为 no-op），
 * innerHeight 经 stubGlobal 注入（jsdom 原生只读）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Platform } from '../mock-obsidian-entry';
import { bindMobileViewport, unbindMobileViewport, syncMobileViewport, VVH_VAR } from '../../src/core/viewport';

/** 当前 :root 上的 --bz-vvh 值（未写为空串） */
const vvh = (): string => document.documentElement.style.getPropertyValue(VVH_VAR);

beforeEach(() => {
  vi.stubGlobal('visualViewport', undefined); // 固定「无 visualViewport」环境
  vi.stubGlobal('innerHeight', 800);
});

afterEach(() => {
  unbindMobileViewport(); // 模块单例 cleanup：用例末统一解绑防串扰
  document.documentElement.style.removeProperty(VVH_VAR);
  vi.unstubAllGlobals();
});

describe('bindMobileViewport 幂等', () => {
  it('重复 bind 只挂一组 window 监听，返回同一解绑器', () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const before = addSpy.mock.calls.length;

    const unbind1 = bindMobileViewport();
    const firstCount = addSpy.mock.calls.length - before;
    expect(firstCount).toBe(2); // window resize + orientationchange（vv 侧无 visualViewport → no-op）

    const unbind2 = bindMobileViewport();
    expect(unbind2).toBe(unbind1); // 幂等：同一解绑器，不叠加第二组监听
    expect(addSpy.mock.calls.length - before).toBe(firstCount);
  });

  it('unbind 后 documentElement 无 --bz-vvh，且可重新 bind 恢复写入', () => {
    vi.stubGlobal('innerHeight', 800);
    bindMobileViewport();
    expect(vvh()).toBe('800px');

    unbindMobileViewport();
    expect(vvh()).toBe(''); // 解绑即清变量

    vi.stubGlobal('innerHeight', 640);
    bindMobileViewport(); // 重 bind 可恢复（cleanup 复位后重新挂载）
    expect(vvh()).toBe('640px');
  });
});

describe('syncMobileViewport', () => {
  it('innerHeight < 120（MIN_VVH）不写变量（异常帧忽略）；正常值写整数 px', () => {
    document.documentElement.style.removeProperty(VVH_VAR);
    vi.stubGlobal('innerHeight', 100);
    syncMobileViewport();
    expect(vvh()).toBe(''); // 低于 MIN_VVH 的异常帧忽略

    vi.stubGlobal('innerHeight', 512.4);
    syncMobileViewport();
    expect(vvh()).toBe('512px'); // Math.round 整数 + px 单位（可被 calc 消费）
  });

  it('jsdom 无 visualViewport：window resize 兜底同步不抛错', () => {
    expect(window.visualViewport).toBeUndefined();
    bindMobileViewport();
    vi.stubGlobal('innerHeight', 640);
    expect(() => window.dispatchEvent(new Event('resize'))).not.toThrow();
    expect(vvh()).toBe('640px'); // 兜底监听生效
  });
});

/**
 * 退后台清粘焦点（2026-12-21 用户报障「切走 App 再回来，点输入框不弹键盘直到重启」）：
 * 切走时 Android 收键盘但 WebView 里 input 焦点残留，回来点「已持焦输入框」不派发 focus，
 * IME 不重新挂接。修法 = 退后台瞬间 blur 残留输入焦点（仅移动端、仅 input/textarea）。
 * jsdom 的 document.hidden 是原型 getter：用例内以可配置实例属性覆盖，用完 delete 还原。
 */
/** 覆盖 document.hidden 并派发 visibilitychange（模拟一次退后台 / 回前台） */
function setBackground(hidden: boolean): void {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('退后台清粘焦点（回前台 IME 不挂接的规避）', () => {

  afterEach(() => {
    Platform.isMobile = false; // 还原 mock（mobile.test 同款收尾）
    delete (document as unknown as { hidden?: boolean }).hidden; // 摘实例覆盖，还原原型 getter
  });

  it('移动端退后台 blur 残留输入焦点；回前台不清焦点', () => {
    Platform.isMobile = true;
    bindMobileViewport();
    const inp = document.createElement('input');
    document.body.appendChild(inp);
    inp.focus();
    expect(document.activeElement).toBe(inp);

    setBackground(true); // 退后台：残留焦点被清，回来后的首次点击必然是新手势 + 新 focus
    expect(document.activeElement).not.toBe(inp);

    const area = document.createElement('textarea');
    document.body.appendChild(area);
    area.focus();
    setBackground(false); // 回前台：不抢/不清任何焦点
    expect(document.activeElement).toBe(area);
    area.blur();
    inp.blur();
    area.remove();
    inp.remove();
  });

  it('桌面端退后台不清输入焦点（Alt-Tab 回来不丢焦点）', () => {
    Platform.isMobile = false;
    bindMobileViewport();
    const inp = document.createElement('input');
    document.body.appendChild(inp);
    inp.focus();
    setBackground(true);
    expect(document.activeElement).toBe(inp); // 桌面不动焦点
    inp.blur();
    inp.remove();
  });

  it('只碰 input/textarea：contenteditable（CM 编辑器形态）退后台不清焦点', () => {
    Platform.isMobile = true;
    bindMobileViewport();
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.appendChild(editable);
    editable.focus();
    setBackground(true);
    expect(document.activeElement).toBe(editable); // 编辑器焦点模型不归插件管
    editable.blur();
    editable.remove();
  });
});

/**
 * 回前台键盘助推（2026-12-21 用户报障第 3 段）：实测切 App 回来后点**另一个**输入框
 * （focus 正常派发）IME 仍不挂——WebView 输入连接在回前台时卡死。修法 = 回前台 15s
 * 窗口内 input/textarea 聚焦时托 Capacitor 桥调原生 Keyboard.show()，绕开卡死的挂接。
 */
describe('回前台键盘助推（Capacitor 原生 show）', () => {
  /** 装一个可断言的 Capacitor Keyboard 桥，返回 show 的 spy */
  function stubBridge(): ReturnType<typeof vi.fn> {
    const show = vi.fn(() => undefined);
    vi.stubGlobal('Capacitor', { Plugins: { Keyboard: { show } } });
    return show;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('移动端回前台窗口内 input 聚焦 → 调原生 show；窗口外/桌面/contenteditable 不调', () => {
    Platform.isMobile = true;
    bindMobileViewport();
    const show = stubBridge();

    setBackground(false); // 回前台：开启助推窗口（jsdom 起始 hidden 为 false 也要显式走一遍置时间戳）
    const inp = document.createElement('input');
    document.body.appendChild(inp);
    inp.focus();
    expect(show).toHaveBeenCalledTimes(1); // 窗口内助推

    setBackground(true);
    setBackground(false); // 再回前台：窗口重开
    inp.blur();
    inp.focus(); // jsdom 对已持焦元素也派发 focusin；这里显式 blur→focus 对齐真实手势序列
    expect(show).toHaveBeenCalledTimes(2); // 窗口重开后照常助推
    inp.blur();

    // 窗口外（回前台超过 RESUME_BOOST_MS）：不再助推
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const inp2 = document.createElement('input');
    document.body.appendChild(inp2);
    inp2.focus();
    expect(show).toHaveBeenCalledTimes(2); // 窗口外不叠加
    nowSpy.mockRestore();
    inp2.blur();

    // contenteditable 不助推
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.appendChild(editable);
    editable.focus();
    expect(show).toHaveBeenCalledTimes(2);
    editable.blur();

    // 桌面端完全不助推
    Platform.isMobile = false;
    const inp3 = document.createElement('input');
    document.body.appendChild(inp3);
    inp3.focus();
    expect(show).toHaveBeenCalledTimes(2);
    inp3.blur();
    [inp, inp2, inp3, editable].forEach((el) => el.remove());
  });

  it('无 Capacitor 桥（桌面浏览器形态）：聚焦不抛错（静默零影响）', () => {
    Platform.isMobile = true;
    bindMobileViewport();
    setBackground(false);
    const inp = document.createElement('input');
    document.body.appendChild(inp);
    expect(() => inp.focus()).not.toThrow(); // window.Capacitor 不存在 → 静默
    inp.blur();
    inp.remove();
  });
});
