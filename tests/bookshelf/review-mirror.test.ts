// @vitest-environment node
/**
 * 书评镜像（ADR-0308 / issue 574）：`我的/书籍` 手记 = 书评真相源，单向回流书库。
 * - 同名（basename/title）匹配 → 空书评回流；值相同幂等不写；
 * - 源书评更新 → 覆盖目标；源书评为空跳过（不清空书库侧）；匹配不上跳过（不造笔记）；
 * - 书库目录未配置 → 整轮空跑。
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { MockVault, mockAppWithVault } from '../mock-vault';
import { setSettingsProvider } from '../../src/core/settings-provider';
import { applyDirectories } from '../../src/diary/config';
import { syncBookReviews } from '../../src/bookshelf/review-mirror';

function bookNote(title: string, bookReview = ''): string {
  return [
    '---',
    `title: ${title}`,
    'tags:',
    '  - book',
    `bookReview: ${bookReview}`,
    'readingDate: 2026-07-27',
    'completionDate: 2026-11-08',
    '---',
    '',
    '正文',
  ].join('\n');
}

function sourceNote(review: string): string {
  return ['---', '书名: 战胜一切市场的人', '开始日期: 2026-07-27', `书评: ${review}`, '---', '', '正文'].join('\n');
}

let vault: MockVault;
let app: never;

beforeEach(() => {
  vault = new MockVault();
  app = mockAppWithVault(vault) as never;
  applyDirectories({});
  setSettingsProvider(() => ({ bookshelfFolderPath: '书库' }) as never);
});

describe('syncBookReviews：书评真相源回流', () => {
  it('同名匹配空书评 → 回流；幂等二跑 0 写', async () => {
    vault.files.set('书库/读完/战胜一切市场的人.md', bookNote('战胜一切市场的人'));
    vault.files.set('我的/书籍/《战胜一切市场的人》.md', sourceNote('本来是冲着凯利公式来看的'));
    expect(await syncBookReviews(app)).toBe(1);
    expect(vault.files.get('书库/读完/战胜一切市场的人.md')).toContain('bookReview: 本来是冲着凯利公式来看的');
    expect(await syncBookReviews(app)).toBe(0); // 幂等
  });

  it('源书评更新而目标非空 → 不覆盖（真相源重裁：面板/既有书评是最高真相，ADR-0308 补记）', async () => {
    vault.files.set('书库/读完/战胜一切市场的人.md', bookNote('战胜一切市场的人', '旧版书评'));
    vault.files.set('我的/书籍/《战胜一切市场的人》.md', sourceNote('新版书评'));
    expect(await syncBookReviews(app)).toBe(0);
    expect(vault.files.get('书库/读完/战胜一切市场的人.md')).toContain('bookReview: 旧版书评');
  });

  it('源书评为空跳过（不清空书库侧）；匹配不上跳过（不造笔记）；目录未配置空跑', async () => {
    vault.files.set('书库/读完/学会提问.md', bookNote('学会提问', '面板侧已有的书评'));
    vault.files.set('我的/书籍/《学会提问》.md', sourceNote(''));
    vault.files.set('我的/书籍/《没有对应书库笔记的书》.md', sourceNote('有评无目标'));
    expect(await syncBookReviews(app)).toBe(0);
    expect(vault.files.get('书库/读完/学会提问.md')).toContain('bookReview: 面板侧已有的书评');

    setSettingsProvider(() => ({}) as never); // bookshelfFolderPath 未配置
    vault.files.set('我的/书籍/《战胜一切市场的人》.md', sourceNote('再改一次'));
    expect(await syncBookReviews(app)).toBe(0);
  });
});
