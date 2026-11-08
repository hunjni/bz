/**
 * 记账自动打卡（ADR-0292）：今天总账有记录 → 首页刷新顺带把「今天记账了没？」写已答（true），
 * 当天任务弹问（runTaskCheck / selectDueTasks）跳过它。本文件锁写入语义：
 *  - 今天尚无值 / 值为 false（答过「待记」）→ 写 true；
 *  - 已答完成类选项（true，含「不需要记」）是明确意志，不覆盖；
 *  - 其他任务（diary 等）与其他日期的段落一字不动（段级合并）；
 *  - 状态文件缺失 → 从空建今天一段（与 runTaskCheck 同一条 updateFileSections 链路）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { moment } from 'obsidian';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { autoCheckAccountingTask, TASK_STATUS_PATH } from '../../src/diary/daily';

const TODAY = moment().format('YYYY-MM-DD');

const readStatus = (vault: MockVault): Record<string, Record<string, boolean>> => {
  const raw = vault.files.get(TASK_STATUS_PATH);
  return raw ? JSON.parse(raw) : {};
};

describe('autoCheckAccountingTask（ADR-0292）', () => {
  let vault: MockVault;

  beforeEach(() => {
    vault = new MockVault();
    setApp(mockAppWithVault(vault) as any);
    setSettingsProvider(() => ({}) as any);
  });

  it('状态文件缺失 → 从空建今天一段写 true；其他日期不受影响', async () => {
    vault.files.set(TASK_STATUS_PATH, JSON.stringify({ '2026-01-01': { accounting: true } }));
    expect(await autoCheckAccountingTask()).toBe(true);
    const status = readStatus(vault);
    expect(status[TODAY]?.accounting).toBe(true);
    expect(status['2026-01-01']).toEqual({ accounting: true });
  });

  it('答过「待记」（false）后实际记了 → 覆盖为 true；同段其他任务不动', async () => {
    vault.files.set(TASK_STATUS_PATH, JSON.stringify({ [TODAY]: { accounting: false, diary: false } }));
    expect(await autoCheckAccountingTask()).toBe(true);
    expect(readStatus(vault)[TODAY]).toEqual({ accounting: true, diary: false });
  });

  it('已答完成类（true，含「不需要记」）→ 明确意志不覆盖，返回 false', async () => {
    vault.files.set(TASK_STATUS_PATH, JSON.stringify({ [TODAY]: { accounting: true } }));
    expect(await autoCheckAccountingTask()).toBe(false);
    expect(readStatus(vault)[TODAY]?.accounting).toBe(true);
  });

  it('坏 JSON → 存储层留档重建（与手动弹问同一条恢复链路），自动打卡照写不抛', async () => {
    vault.files.set(TASK_STATUS_PATH, '{{{bad json');
    await expect(autoCheckAccountingTask()).resolves.toBe(true);
    expect(readStatus(vault)[TODAY]?.accounting).toBe(true);
  });
});
