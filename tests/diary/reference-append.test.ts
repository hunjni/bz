// @vitest-environment node
/**
 * 影评引用帮手的日记侧写口（ADR-0307 · issue 572）：
 * appendReferenceToDiary 往当天日文件 `# 引用` 追加 `- [[条目名]]`——
 * 缺日文件铺 seed 建档、节缺失文末建节、节内追加、同链接去重幂等。
 * 影院侧只在保存影评时调用本口（persistItem 两路各一次），不另拼文件。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setApp } from '../../src/core/app';
import { applyDirectories } from '../../src/diary/config';
import { appendReferenceToDiary, REFERENCE_HEADING } from '../../src/diary/section-write';

const SEED = '---\ndate: 2026-12-06\n---\n\n# 随笔\n\n**✍️ 09:30**\n早上记了一笔\n';

let vault: MockVault;
let app: never;

beforeEach(() => {
  vault = new MockVault();
  app = mockAppWithVault(vault) as never;
  setApp(app);
  applyDirectories({ diaryDirectory: '我的/日记' });
});

describe('appendReferenceToDiary：`# 引用` 唯一写口', () => {
  it('日文件缺失：按 seed 建档并带出引用节（文末建节、created=true）', async () => {
    const res = await appendReferenceToDiary(app, '2026-12-06', '《好或坏的东载》', {
      seedWhenMissing: SEED,
    });
    expect(res.created).toBe(true);
    expect(res.placed).toBe('created'); // seed 骨架里没有引用节 → 文末建节
    expect(res.appended).toBe(true);
    const text = vault.files.get('我的/日记/2026-12-06.md')!;
    expect(text).toContain(REFERENCE_HEADING);
    expect(text).toContain('- [[《好或坏的东载》]]');
    expect(text).toContain('# 随笔'); // 骨架在，引用节没把别的节吃掉
  });

  it('节缺失的存量文件：文末建节（placed=created），原有内容原样', async () => {
    vault.files.set('我的/日记/2026-12-06.md', SEED);
    const res = await appendReferenceToDiary(app, '2026-12-06', '《沙丘》');
    expect(res.created).toBe(false);
    expect(res.placed).toBe('created');
    expect(res.appended).toBe(true);
    const text = vault.files.get('我的/日记/2026-12-06.md')!;
    expect(text).toContain('- [[《沙丘》]]');
    expect(text).toContain('**✍️ 09:30**'); // 旧块没动
  });

  it('节已存在：节内追加，不另建节（placed=section）', async () => {
    vault.files.set(
      '我的/日记/2026-12-06.md',
      `${SEED}\n# 引用\n\n- [[《沙丘》]]\n`
    );
    const res = await appendReferenceToDiary(app, '2026-12-06', '《好或坏的东载》');
    expect(res.placed).toBe('section');
    expect(res.appended).toBe(true);
    const text = vault.files.get('我的/日记/2026-12-06.md')!;
    expect(text).toContain('- [[《沙丘》]]');
    expect(text).toContain('- [[《好或坏的东载》]]');
    expect(text.match(/# 引用/g)?.length).toBe(1); // 只有一节
  });

  it('同一链接已在节内：去重不重复，文件一字不动（appended=false）', async () => {
    const before = `${SEED}\n# 引用\n\n- [[《沙丘》]]\n`;
    vault.files.set('我的/日记/2026-12-06.md', before);
    const res = await appendReferenceToDiary(app, '2026-12-06', '《沙丘》');
    expect(res.appended).toBe(false);
    expect(vault.files.get('我的/日记/2026-12-06.md')).toBe(before);
  });

  it('手写 `[[名|别名]]` 变体同样认得出目标：去重不重挂（规格轴审查补）', async () => {
    const before = `${SEED}\n# 引用\n\n- [[《沙丘》|沙丘电影]]\n`;
    vault.files.set('我的/日记/2026-12-06.md', before);
    const res = await appendReferenceToDiary(app, '2026-12-06', '《沙丘》');
    expect(res.appended).toBe(false);
    expect(vault.files.get('我的/日记/2026-12-06.md')).toBe(before);
  });
});
