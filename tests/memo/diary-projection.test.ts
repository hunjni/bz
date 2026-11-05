// @vitest-environment node
/**
 * 备忘录日记投影纯函数层测试（自 bz fork ADR-0122 移植，2026-11-05）：
 * 解析/构建/匹配键/序号（含手打编号占号）/行变换（追加/勾退/改题/删行）。
 */
import { describe, expect, it } from 'vitest';
import {
  appendLine,
  buildProjectionLine,
  collectProjections,
  itemKey,
  itemKeyOf,
  itemTime,
  maxSeq,
  maxWrittenSeq,
  parseProjectionLine,
  projectionKey,
  tfRemove,
  tfSetChecked,
  tfSetTitle,
} from '../../src/memo/diary-projection';

describe('投影行解析与构建', () => {
  it('parseProjectionLine：`- [x] 3. 标题-08:30` → 结构；非投影行返回 null', () => {
    expect(parseProjectionLine('- [ ] 1. 买牛奶-09:30')).toEqual({ checked: false, seq: 1, title: '买牛奶', time: '09:30' });
    expect(parseProjectionLine('- [x] 12. 写周报-14:00')).toEqual({ checked: true, seq: 12, title: '写周报', time: '14:00' });
    expect(parseProjectionLine('- [ ] 内容-08:20')).toBeNull(); // 无号捕获行
    expect(parseProjectionLine('- [ ] 5. 没时间后缀')).toBeNull(); // 编号但无 -HH:mm
    expect(parseProjectionLine('普通文本')).toBeNull();
    expect(parseProjectionLine('')).toBeNull();
  });

  it('buildProjectionLine：勾/退两态', () => {
    expect(buildProjectionLine(3, '标题', '08:30', false)).toBe('- [ ] 3. 标题-08:30');
    expect(buildProjectionLine(3, '标题', '08:30', true)).toBe('- [x] 3. 标题-08:30');
  });

  it('匹配键：去序号 `标题-HH:mm`；itemKey 取 created 第 11..16 位', () => {
    const p = parseProjectionLine('- [x] 99. 写周报-14:00')!;
    expect(projectionKey(p)).toBe('写周报-14:00');
    expect(itemKey('写周报', '2026-11-05 14:00:00')).toBe('写周报-14:00');
    expect(itemKeyOf({ title: '写周报', created: '2026-11-05 14:00:00' })).toBe('写周报-14:00');
  });

  it('itemTime：created 缺形回退 00:00', () => {
    expect(itemTime({ created: '2026-11-05 14:23:00' })).toBe('14:23');
    expect(itemTime({ created: '' })).toBe('00:00');
    expect(itemTime({ created: 'bad' })).toBe('00:00');
  });
});

describe('序号与追加', () => {
  const lines = [
    '- [ ] 1. 买牛奶-09:30',
    '- [x] 2. 写周报-10:00',
    '- [ ] 5.手打编号-11:00', // 手打（无空格）占号
    '- [ ] 9. 还没写完的', // 编号但无时间后缀，占号但不算投影行
  ];
  it('maxSeq 只计投影行（有时间后缀的编号行）', () => {
    expect(maxSeq(lines)).toBe(5);
  });
  it('maxWrittenSeq 计所有 `- [x] N.` 形态编号行（含手打/无时间）', () => {
    expect(maxWrittenSeq(lines)).toBe(9);
  });
  it('appendLine 插在最后一个非空行之后（尾部空行不动）', () => {
    const out = appendLine(['a', '', ''], 'new');
    expect(out).toEqual(['a', 'new', '', '']);
  });
});

describe('行变换（供 editSectionLines 用）', () => {
  const base = ['- [ ] 1. 买牛奶-09:30', '- [x] 2. 写周报-10:00'];

  it('tfSetChecked：按键打钩/退钩；状态已是目标值 → null', () => {
    const res = tfSetChecked('买牛奶-09:30', true)(base);
    expect(res).toEqual(['- [x] 1. 买牛奶-09:30', '- [x] 2. 写周报-10:00']);
    expect(tfSetChecked('买牛奶-09:30', false)(base)).toBeNull(); // 已是 false
    expect(tfSetChecked('不存在-00:00', true)(base)).toBeNull(); // 键不存在
  });

  it('tfSetTitle：按键改标题（保留序号/勾选态/时间）', () => {
    const res = tfSetTitle('买牛奶-09:30', '买酸奶')(base);
    expect(res).toEqual(['- [ ] 1. 买酸奶-09:30', '- [x] 2. 写周报-10:00']);
    expect(tfSetTitle('买牛奶-09:30', '买牛奶')(base)).toBeNull(); // 标题已一致
  });

  it('tfRemove：按键删行；键不存在 → null', () => {
    const res = tfRemove('写周报-10:00')(base);
    expect(res).toEqual(['- [ ] 1. 买牛奶-09:30']);
    expect(tfRemove('不存在-00:00')(base)).toBeNull();
  });
});
