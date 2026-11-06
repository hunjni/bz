/**
 * QuickAdd 密码本融合·纯函数层（2026-11-07）：
 * 1) 账号生成器：7 档类型池正确性、长度钳位、未知类型回落、会话记忆；
 * 2) 导入映射：十字段映射、id/createdAt 口径、自定义字段脏数据归一；
 * 3) 三元去重键。
 */
// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import {
  ACCOUNT_GEN_TYPES,
  ACCOUNT_GEN_MIN_LEN,
  ACCOUNT_GEN_MAX_LEN,
  ACCOUNT_GEN_DEFAULT_LEN,
  clampAccountGenLength,
  generateAccountString,
  getLastAccountGen,
  setLastAccountGen,
} from '../../src/password-vault/gen';
import {
  mapQuickAddEntry,
  quickAddDedupeKey,
} from '../../src/password-vault/import';
import { normalizeCustomFields } from '../../src/password-vault/data';

describe('账号生成器（gen.ts）', () => {
  it('类型档位：7 档与 QuickAdd usernameTypes 值域一致', () => {
    expect([...ACCOUNT_GEN_TYPES]).toEqual([
      '数字', '字母', '汉字', '数字+字母', '数字+汉字', '字母+汉字', '数字+字母+汉字',
    ]);
  });

  it('数字档：只出数字、长度即所求', () => {
    const out = generateAccountString('数字', 12);
    expect(out).toMatch(/^[0-9]{12}$/);
  });

  it('字母档：只出字母（大小写池）', () => {
    const out = generateAccountString('字母', 20);
    expect(out).toMatch(/^[A-Za-z]{20}$/);
  });

  it('汉字档：每个字符都在汉字池内', () => {
    const out = generateAccountString('汉字', 10);
    expect(out.length).toBe(10);
    // 池外字符（拉丁/数字/标点）绝不允许出现
    expect(out).toMatch(/^[^0-9A-Za-z\s!-~]+$/);
  });

  it('组合档：字符落在并集内（数字+字母 不出汉字）', () => {
    const out = generateAccountString('数字+字母', 30);
    expect(out).toMatch(/^[0-9A-Za-z]{30}$/);
  });

  it('未知类型串：回落数字池', () => {
    expect(generateAccountString('火星文', 8)).toMatch(/^[0-9]{8}$/);
    expect(generateAccountString('', 8)).toMatch(/^[0-9]{8}$/);
  });

  it('长度钳位：非法回落默认 8，越界钳 2-30', () => {
    expect(clampAccountGenLength(undefined)).toBe(ACCOUNT_GEN_DEFAULT_LEN);
    expect(clampAccountGenLength(NaN)).toBe(ACCOUNT_GEN_DEFAULT_LEN);
    expect(clampAccountGenLength(0)).toBe(ACCOUNT_GEN_DEFAULT_LEN);
    expect(clampAccountGenLength(-5)).toBe(ACCOUNT_GEN_DEFAULT_LEN);
    expect(clampAccountGenLength(1)).toBe(ACCOUNT_GEN_MIN_LEN);
    expect(clampAccountGenLength(999)).toBe(ACCOUNT_GEN_MAX_LEN);
    expect(generateAccountString('数字', 0).length).toBe(ACCOUNT_GEN_DEFAULT_LEN);
    expect(generateAccountString('数字', 1).length).toBe(ACCOUNT_GEN_MIN_LEN);
    expect(generateAccountString('数字', 999).length).toBe(ACCOUNT_GEN_MAX_LEN);
  });

  it('会话记忆：set 后 get 原样吐出，长度越界一并钳位', () => {
    setLastAccountGen('字母+汉字', 12);
    expect(getLastAccountGen()).toEqual({ type: '字母+汉字', length: 12 });
    setLastAccountGen('字母+汉字', 999);
    expect(getLastAccountGen().length).toBe(ACCOUNT_GEN_MAX_LEN);
  });

  beforeEach(() => setLastAccountGen('数字+字母', ACCOUNT_GEN_DEFAULT_LEN));
});

describe('导入映射（import.ts）', () => {
  it('十字段映射：QuickAdd 字段名 → 本域字段名，id 重发、fav=false', () => {
    const e = {
      id: 1722500000000,
      website: '硅基服务',
      url: 'https://siliconflow.cn',
      username: 'user01',
      phone: '13800138000',
      password: 'p@ss',
      notes: '主账号',
      created: '2026-01-02T03:04:05.000Z',
      usernameTypes: '数字+字母',
      passwordTypes: '手动输入',
      customFields: { 密保问题: '母校', 恢复码: 12345 },
    };
    const m = mapQuickAddEntry(e);
    expect(m.platform).toBe('硅基服务');
    expect(m.url).toBe('https://siliconflow.cn');
    expect(m.account).toBe('user01');
    expect(m.phone).toBe('13800138000');
    expect(m.password).toBe('p@ss');
    expect(m.note).toBe('主账号');
    expect(m.createdAt).toBe('2026-01-02T03:04:05.000Z');
    expect(m.accountGen).toBe('数字+字母');
    expect(m.passwordGen).toBe('手动输入');
    expect(m.customFields).toEqual({ 密保问题: '母校', 恢复码: '12345' });
    expect(m.fav).toBe(false);
    expect(m.id).toMatch(/^pw-\d+-/); // id 重发本域格式，不沿用 QuickAdd 数字 id
  });

  it('缺失字段兜底：created 空 → 当前时刻；usernameTypes 空 → undefined（视同手动）', () => {
    const m = mapQuickAddEntry({ website: 'x', password: 'p' });
    expect(m.createdAt).toBeTruthy();
    expect(m.accountGen).toBeUndefined();
    expect(m.passwordGen).toBeUndefined();
    expect(m.phone).toBe('');
    expect(m.customFields).toEqual({});
  });

  it('三元去重键：同三元同键、异键不撞、分隔符防拼串歧义', () => {
    expect(quickAddDedupeKey('A', 'B', 'C')).toBe(quickAddDedupeKey('A', 'B', 'C'));
    expect(quickAddDedupeKey('A', 'B', 'C')).not.toBe(quickAddDedupeKey('A', 'C', 'B'));
    // 防「AB」+「C」与「A」+「BC」拼串同形
    expect(quickAddDedupeKey('AB', 'C', 'x')).not.toBe(quickAddDedupeKey('A', 'BC', 'x'));
  });
});

describe('自定义字段归一（normalizeCustomFields）', () => {
  it('非对象/数组 → 空表；值统一 String；空键丢弃', () => {
    expect(normalizeCustomFields(undefined)).toEqual({});
    expect(normalizeCustomFields(null)).toEqual({});
    expect(normalizeCustomFields([1, 2])).toEqual({});
    expect(normalizeCustomFields('x')).toEqual({});
    expect(normalizeCustomFields({ a: 1, b: true, c: null, '': 'x' })).toEqual({ a: '1', b: 'true', c: '' });
  });
});
