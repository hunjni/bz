/**
 * 日常收集（collect 域）入口（issue 246）。
 *
 * 命令由 main.ts COMMANDS 表裸注册（铁律 2）；本文件只导出回调与数据/纯函数，
 * 供命令、home 快照与测试消费。命令 id 三段式 `bz-collect-<动作>`，内置分类
 * 各一条汉字 id 命令（用户决策 9：自用裸调用直观优先，Obsidian 支持非 ASCII id）。
 */
import { openCollectCapture } from './ui';
import { getCategories } from './data';

export { openCollectPanel, closeCollectPanel, openCollectCapture, captureSelection, openCollectSettings, unloadCollect, collectSettingsSchema } from './ui';
export {
  COLLECT_HEADING, DEFAULT_COLLECT_FOLDER, DEFAULT_COLLECT_CATEGORIES,
  HUMANITY_CATEGORY, HUMANITY_FACES, HUMANITY_FACE_HEADINGS, categoryHeadings,
  formatStamp, parseStamp, splitContentLines, buildEntryLines,
  appendEntryLines, appendEntryLinesUnder, appendCollect, appendCollectUnder,
  initialFileContent, parseEntries, truncateText,
  normalizeCategories, ensureMdName, categoryFilePath,
  getCategories, getCollectFolder, upsertCategory, removeCategory, renameCategory,
} from './data';
export type { CollectCategory, CollectEntry } from './data';
export { captureToCategory, readRecentEntries, countSameDay, ensureFolder, readFileText, findCategoryDocument } from './store';
export type { CaptureResult } from './store';

/** 分类命令 id（`bz-collect-<分类名>`） */
export function categoryCommandId(name: string): string {
  return `bz-collect-${name}`;
}

/** 分类命令回调：直达该分类的捕获输入（跳过分类选择步） */
export function openCategoryCapture(app: any, name: string): void {
  openCollectCapture(app, name);
}

/**
 * 分类直达菜单项清单（ADR-0294）：首页 collect 卡右键在「收集内容」与「设置」之间插入本清单，
 * 每条 = 直达该分类捕获弹窗。映射归 collect（哪些分类、什么命令 id、什么图标是本域知识），
 * 插到菜单哪个位置归 home/ui.ts；每次调用实时读分类清单（⚙️ 改完下次开首页即生效）。
 * 图标统一 inbox（与磁贴/ribbon 同源，一组同图标 = 同类动作 × N，用户拍板不逐条配图）。
 */
export function categoryMenuActions(): { label: string; commandId: string; icon: string }[] {
  return getCategories().map((c) => ({ label: c.name, commandId: categoryCommandId(c.name), icon: 'inbox' }));
}
