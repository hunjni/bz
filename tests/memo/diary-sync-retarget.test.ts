/**
 * ADR-0297 备忘录投影换靶（代办事项 → 日常行为记录）：
 *  - migrateProjectionToActivity：投影行整段搬移、非投影行原位不动、幂等、无行不动作；
 *  - 空文件 / 无代办节 / 无日常行为记录节各形态；
 *  - 搬移后投影行在活动节可被 parseProjectionLine 认出（反向同步语义不变）。
 */
import { describe, it, expect } from 'vitest';
import { migrateProjectionToActivity } from '../../src/memo/diary-sync';
import { parseProjectionLine } from '../../src/memo/diary-projection';
import { ACTIVITY_HEADING } from '../../src/diary/section-write';

describe('migrateProjectionToActivity（ADR-0297 当日迁移）', () => {
  it('投影行搬去日常行为记录（保留勾选态与行序），非投影行原位不动', () => {
    const src = [
      '# 日程规划',
      '',
      '## 代办事项',
      '- [x] 1. 记账移动端的边框有点超出了，需要调整-09:34',
      '- [ ] 2. 当看书已经超过了当天的计划的时候要个提-11:17',
      '',
      '## 完成情况跟踪',
      '',
      '## 备注',
      '1. ',
    ].join('\n');
    const r = migrateProjectionToActivity(src);
    expect(r.moved).toBe(2);
    // 代办事项只剩非投影行（空行），投影行全部到了活动节
    const todoPart = r.content.slice(r.content.indexOf('## 代办事项'), r.content.indexOf('## 完成情况跟踪'));
    expect(todoPart).not.toContain('记账移动端的边框');
    expect(todoPart).not.toContain('当看书已经超过了');
    const actStart = r.content.indexOf(ACTIVITY_HEADING);
    const act = r.content.slice(actStart);
    expect(act).toContain('- [x] 1. 记账移动端的边框有点超出了，需要调整-09:34');
    expect(act).toContain('- [ ] 2. 当看书已经超过了当天的计划的时候要个提-11:17');
    // 完成情况跟踪/备注不受伤
    expect(r.content).toContain('## 完成情况跟踪');
    expect(r.content).toContain('## 备注');
  });

  it('幂等：搬完再跑 moved=0 内容原样', () => {
    const src = [
      '## 代办事项',
      '- [ ] 1. 某条目-08:00',
    ].join('\n');
    const once = migrateProjectionToActivity(src);
    expect(once.moved).toBe(1);
    const twice = migrateProjectionToActivity(once.content);
    expect(twice.moved).toBe(0);
    expect(twice.content).toBe(once.content);
  });

  it('无投影行（空节/普通待办行）→ 原样返回', () => {
    const src = '## 代办事项\n- [ ] 不是投影的行\n\n## 备注';
    const r = migrateProjectionToActivity(src);
    expect(r.moved).toBe(0);
    expect(r.content).toBe(src);
  });

  it('无代办节 → 原样返回不炸', () => {
    const src = '# 随笔\n\n- 内容\n';
    expect(migrateProjectionToActivity(src)).toEqual({ content: src, moved: 0 });
  });

  it('活动节缺失 → 现场建节（文末追加）', () => {
    const src = '## 代办事项\n- [x] 1. 某条目-08:00\n';
    const r = migrateProjectionToActivity(src);
    expect(r.moved).toBe(1);
    expect(r.content).toContain(ACTIVITY_HEADING);
    expect(r.content).toContain('- [x] 1. 某条目-08:00');
  });

  it('搬过去的行仍被 parseProjectionLine 认出（反向同步语义不变）', () => {
    const src = '## 代办事项\n- [ ] 3. 日记里取消勾选备忘录要恢复-08:55\n';
    const r = migrateProjectionToActivity(src);
    const act = r.content.slice(r.content.indexOf(ACTIVITY_HEADING));
    const line = act.split('\n').find((l) => l.includes('日记里取消勾选'));
    expect(parseProjectionLine(line!)).toEqual({
      checked: false,
      seq: 3,
      title: '日记里取消勾选备忘录要恢复',
      time: '08:55',
    });
  });

  it('混居形态：用户手写待办行留在代办事项，投影行搬走', () => {
    const src = [
      '## 代办事项',
      '- [ ] 手写的一行不是投影',
      '- [x] 1. 投影条目-09:00',
      '',
    ].join('\n');
    const r = migrateProjectionToActivity(src);
    expect(r.moved).toBe(1);
    expect(r.content).toContain('手写的一行不是投影');
    expect(r.content.indexOf('手写的一行不是投影')).toBeLessThan(r.content.indexOf('## 代办事项') + 40);
    expect(r.content).not.toContain('- [x] 1. 投影条目-09:00\n'.repeat(2));
    // 投影行不再在代办节
    const todoPart = r.content.slice(r.content.indexOf('## 代办事项'), r.content.indexOf('手写的一行不是投影') + 30);
    expect(todoPart).not.toContain('投影条目');
  });
});
