// @vitest-environment node
/**
 * ADR-0285 日记隐私门核心测试：addObservation 新旧签名在路由解析前拦截 diary 来源——
 * 不落行为/记忆任何流、不触生命线钩子；仅显式 diaryPrivacyGuard=false 才放行（缺省宁紧勿松）。
 * 语义自 bz ADR-0106 移植（bz 侧代码注释旧编号 ADR-0100 系旧账）。ADR-0069 exempt 对照见
 * adr0069-core.test.ts（本文件复用其 make() 范式与 mock 面）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { getEmbedding } from '../../src/secondbrain/ollama';
import { MemorySystem } from '../../src/smartcat/memory';
import { defaultSmartCatData } from '../../src/smartcat/data';
import { setAISettingsProvider, resetAIProviderCache } from '../../src/core/ai';
import type { SmartCatData } from '../../src/smartcat/types';

// mock settings-provider（隐私门键 + 行为流滚动窗口配置；测试可改值）
const mockSettings: Record<string, any> = {
  storagePath: 'CONFIG/STORAGE',
  behaviorMaxDays: 30,
  behaviorMaxCount: 2000,
  // diaryPrivacyGuard 缺省不设 = 未定义 → 闸门按「开启」处理（宁紧勿松）
};
vi.mock('../../src/core/settings-provider', () => ({
  tryGetSettings: () => mockSettings,
}));

// mock 向量模块（不碰网络）
vi.mock('../../src/secondbrain/ollama', () => ({
  getEmbedding: vi.fn(),
  checkRemoteOllama: vi.fn(async () => true),
  SEARCH_TIMEOUT_MS: 10000,
}));

let data: SmartCatData;

function make(): MemorySystem {
  data = defaultSmartCatData();
  const saver = vi.fn(async (d: SmartCatData) => { data = d; });
  resetAIProviderCache();
  setAISettingsProvider(() => ({ aiProvider: 'deepseek', deepseekApiKey: '' }));
  const m = new MemorySystem({ vault: { adapter: {} } } as never, () => data, saver);
  (m as any).ollamaAvailable = false;
  return m;
}

beforeEach(() => {
  (globalThis as any).fetch = undefined;
  vi.mocked(getEmbedding).mockReset();
  mockSettings.diaryPrivacyGuard = undefined;
});

describe('ADR-0285 日记隐私门：addObservation 的 diary 来源拦截', () => {
  it('缺省（键未设）：新签名 diary 源整条豁免——返回 null、零落流、生命线钩子不触', async () => {
    const m = make();
    let hooked = 0;
    m.onObservation = () => { hooked++; };
    m.onPresence = () => { hooked++; };
    const r = await m.addObservation('diary', { structured: { entityType: 'note', action: 'created', name: '晨间闪念' } });
    expect(r).toBeNull();
    expect(data.memory.behaviorStream.length).toBe(0);
    expect(data.memory.memoryStream.length).toBe(0);
    expect(hooked).toBe(0);
  });

  it('显式 diaryPrivacyGuard=false：放行，diary 源照常落行为流（diary:created → behavior）', async () => {
    mockSettings.diaryPrivacyGuard = false;
    const m = make();
    const r = await m.addObservation('diary', { structured: { entityType: 'note', action: 'created', name: '晨间闪念' } });
    expect(r).not.toBeNull();
    expect(data.memory.behaviorStream.length).toBe(1);
  });

  it('旧签名一体适用：diary 源同样拦截，显式 false 才落流', async () => {
    const m = make();
    const r1 = await m.addObservation('写日记《晨间闪念》', { source: 'diary' });
    expect(r1).toBeNull();
    expect(data.memory.behaviorStream.length).toBe(0);
    expect(data.memory.memoryStream.length).toBe(0);

    mockSettings.diaryPrivacyGuard = false;
    const r2 = await m.addObservation('写日记《晨间闪念》', { source: 'diary' });
    expect(r2).not.toBeNull();
    expect(data.memory.memoryStream.length).toBe(1); // legacy 固定进记忆流（ADR-0069 R 系口径）
  });

  it('非 diary 来源不受闸门影响（对照：memo 照常落行为流）', async () => {
    const m = make();
    const r = await m.addObservation('memo', { structured: { entityType: 'task', action: 'completed', name: '买菜' } });
    expect(r).not.toBeNull();
    expect(data.memory.behaviorStream.length).toBe(1);
  });
});
