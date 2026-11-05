// @vitest-environment node
/**
 * 计划卡打卡解析测试（自 bz fork ADR-0132/票 304 移植，2026-11-05）：
 * 「## ✅ 今日打卡」小节的复选框行计数——勾/未勾/混合/下一标题截断/无小节。
 */
import { describe, expect, it } from 'vitest';
import { parsePlanCheckins } from '../../src/home/shared';

describe('parsePlanCheckins（PlanFlow 每日笔记打卡解析）', () => {
  it('标准小节：勾/未勾混合计数', () => {
    const md = [
      '# 日程规划',
      '',
      '## ✅ 今日打卡',
      '- [x] 早起',
      '- [ ] 跑步 5km',
      '- [x] 阅读 30 分钟',
      '',
      '## 备注',
      '1. 其他内容',
    ].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 2, total: 3 });
  });

  it('下一个标题截断：小节后的复选框不计入', () => {
    const md = [
      '## ✅ 今日打卡',
      '- [x] A',
      '## 代办事项',
      '- [ ] 这是待办不是打卡',
    ].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 1 });
  });

  it('无打卡小节 → {0,0}', () => {
    expect(parsePlanCheckins('# 只有别的内容\n- [x] x')).toEqual({ done: 0, total: 0 });
    expect(parsePlanCheckins('')).toEqual({ done: 0, total: 0 });
  });

  it('层级宽容：### ✅ 今日打卡 同样命中；`*` 列表与全大写 X 同样计数', () => {
    const md = ['### ✅ 今日打卡', '* [X] 勾了', '* [ ] 没勾'].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 2 });
  });

  it('非复选框行跳过不计数', () => {
    const md = ['## ✅ 今日打卡', '普通文字行', '- 无框列表', '- [x] 真打卡'].join('\n');
    expect(parsePlanCheckins(md)).toEqual({ done: 1, total: 1 });
  });
});
