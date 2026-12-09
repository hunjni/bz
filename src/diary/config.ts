/**
 * 日记本（diary）域配置：目录常量、标签配置（emoji 编码）。
 * 本域 = 原回忆墙升格正名（ADR-0115，issue 256）：唯一日记 UI + 写链路宿主。
 * - 目录常量：DIARY_DIRECTORY（日记）/LETTER_DIRECTORY（信）为可变常量（设置应用时更新）；
 *   目录唯一真理跨域化：影视读影院域 resolveCinemaFolderPath、书库读书架墙域 resolveFolderPath
 *   （movieDirectory()/bookDirectory() 实时解析，D6 修复——改影院/书架目录无需重启），
 *   （用户拍板「影视部分走影院的」，本域不再有独立 movieDirectory/bookDirectory 设置键）；
 * - 标签表与 emoji 双向映射、resetTagsConfig（测试/重置入口）、写弹窗标签序 getSortedTagsForAddDialog；
 * - 标签表 = 内置默认 + 可自定义（2026-12-09，票①）：设置键 diaryTags 持有自定义清单（含置顶标记，
 *   股票/随笔默认置顶），缺失/为空回落内置；loadTagsConfig 启动加载、commitTagsConfig 落盘重载；
 *   置顶前置 applyPinnedFirst 在渲染管线末端（频次排序之后）分区，概览不走这条。
 */
import type { SubTagConfig, TagConfig } from './types';
import { resolveCinemaFolderPath } from '../cinema/state';
import { tryGetSettings, getSettings, saveSettings } from '../core/settings-provider';
import { resolveFolderPath as resolveBookshelfFolderPath } from '../bookshelf/data';
import { notice } from '../core/notice';

// ===== 可变常量（设置应用时更新） =====
export let DIARY_DIRECTORY = '我的/日记';
export let LETTER_DIRECTORY = '我的/信';

/**
 * 影视/书库目录（D6 修复）：函数实时解析对端域设置——旧实现只在 applyDirectories
 * （插件启动/日记设置变更）时快照一次，用户改影院/书架目录后日记本一直读旧目录直到重启。
 * 每次读取实时 resolve，与 applyDirectories 注释「实时读对域设置」的既有契约对齐。
 */
export function movieDirectory(): string {
  return safeResolve(resolveCinemaFolderPath, '我的/娱乐');
}
export function bookDirectory(): string {
  return safeResolve(resolveBookshelfFolderPath, '书库');
}
/** 剪藏目录（ADR-0309 剪藏票数据源）：剪藏域设置键 `articleDirectory`（网页剪藏落点）。
 *  未配置（空）= 本源不参与书页——与信目录缺失同一处理，绝不回落字面量（ADR-0274 口径）。 */
export function articleDirectory(): string {
  try {
    const s = tryGetSettings() as Record<string, unknown>;
    const v = typeof s.articleDirectory === 'string' ? s.articleDirectory.trim() : '';
    return v;
  } catch (e) {
    return '';
  }
}

/** 跨域目录解析兜底：对域设置未注入/抛错时回落本域默认，绝不让目录应用整体失败 */
function safeResolve(resolver: () => string, fallback: string): string {
  try {
    const v = resolver();
    return v && v.trim() ? v : fallback;
  } catch (e) {
    return fallback;
  }
}

/**
 * 墙四内容目录（日记/影视/信/书）路径命中判定——单源：data 层缓存失效订阅与
 * ui 层 vault 订阅/引用同步共用，避免同一判定散落三份（改口径只动这里）。
 */
export function inWallDirs(p: string): boolean {
  return [DIARY_DIRECTORY, movieDirectory(), LETTER_DIRECTORY, bookDirectory(), articleDirectory()].some(
    (d) => p.startsWith(d + '/') || p === d + '.md'
  );
}

/** 应用目录常量（设置变更时调用；日记/信两键归本域设置）。
 *  影视/书库走跨域实时解析（movieDirectory/bookDirectory），不再在此快照（D6 修复）。
 *  N6：两键 trim 尾斜杠（与 data.ts collectMdPaths 同口径 normalize）——否则监听侧
 *  `startsWith(dir + '/')` 拼成双斜杠恒不命中，改名/删除/修改的自动回刷整体失效。 */
export function applyDirectories(settings: { diaryDirectory?: string; letterDirectory?: string }) {
  const clean = (v: string | undefined, fallback: string): string => {
    const t = (v || '').trim().replace(/\/+$/, '');
    return t || fallback;
  };
  DIARY_DIRECTORY = clean(settings.diaryDirectory, '我的/日记');
  LETTER_DIRECTORY = clean(settings.letterDirectory, '我的/信');
}

/** 加密分类标签名（ADR-0017；写块标题、筛选/计数、排序用） */
export const ENCRYPT_TAG = '加密';

/**
 * 主标签展示顺序（筛选栏）：配置固定顺序，但「加密」标签固定排在最后（用户决策）。
 * 用于筛选栏主标签按钮的遍历顺序（回忆墙 chips 行）。
 */
export function getPrimaryTagsInDisplayOrder(): string[] {
  const tags = Object.keys(PRIMARY_TAGS_CONFIG);
  const idx = tags.indexOf(ENCRYPT_TAG);
  if (idx === -1) return tags;
  const rest = tags.filter((t) => t !== ENCRYPT_TAG);
  rest.push(ENCRYPT_TAG);
  return rest;
}

/** 恢复默认标签配置（测试与设置重置使用） */
export function resetTagsConfig() {
  PRIMARY_TAGS_CONFIG = JSON.parse(JSON.stringify(DEFAULT_TAGS_CONFIG));
  buildTagMaps();
}

/** 从设置加载标签配置（启动 applyDiarySettingsToRuntime 时调用）。
 *  自读 tryGetSettings（与 collect getCategories 同构），缺失/为空/全脏回落内置预置表。 */
export function loadTagsConfig(): void {
  const cfg = normalizeTagsConfig((tryGetSettings() as { diaryTags?: unknown } | null)?.diaryTags);
  PRIMARY_TAGS_CONFIG = cfg ? JSON.parse(JSON.stringify(cfg)) : JSON.parse(JSON.stringify(DEFAULT_TAGS_CONFIG));
  buildTagMaps();
}

/** 规范化自定义标签配置：过滤脏数据（非对象项/空名/缺 emoji/坏 subTags）；无有效项返回 null（回落默认） */
export function normalizeTagsConfig(raw: unknown): Record<string, TagConfig> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out: Record<string, TagConfig> = {};
  for (const [name, cfg] of Object.entries(raw as Record<string, unknown>)) {
    if (!cfg || typeof cfg !== 'object') continue;
    const n = name.trim();
    if (!n) continue;
    const c = cfg as Record<string, unknown>;
    const emoji = typeof c.emoji === 'string' ? c.emoji.trim() : '';
    if (!emoji) continue;
    const subTags = Array.isArray(c.subTags)
      ? (c.subTags as Record<string, unknown>[])
          .filter((s) => s && typeof s === 'object' && typeof s.tag === 'string' && s.tag.trim() && typeof s.emoji === 'string' && s.emoji.trim())
          .map((s) => ({ tag: (s as { tag: string }).tag.trim(), emoji: (s as { emoji: string }).emoji.trim() }))
      : undefined;
    out[n] = {
      emoji,
      ...(subTags && subTags.length ? { subTags } : {}),
      ...(typeof c.section === 'string' && c.section.trim() ? { section: c.section.trim() } : {}),
      ...(c.pinned === true ? { pinned: true } : {}),
    };
  }
  return Object.keys(out).length ? out : null;
}

/** 保存自定义标签配置（管理入口提交）：写设置键 + 落盘 + 重载运行时（含 emoji 映射） */
export async function commitTagsConfig(config: Record<string, TagConfig>): Promise<void> {
  const s = getSettings() as unknown as Record<string, unknown>;
  s.diaryTags = config;
  PRIMARY_TAGS_CONFIG = JSON.parse(JSON.stringify(config));
  buildTagMaps();
  try {
    await saveSettings();
  } catch {
    notice('标签配置保存失败', 'error');
  }
}

// ===== 默认标签配置 =====
const DEFAULT_TAGS_CONFIG: Record<string, TagConfig> = {
  日记: { emoji: '📖' },
  // 每日触动点记录条目标签（daily.ts openDiaryReview 预选；自 bz fork 移植，2026-11-04）
  触动点: { emoji: '🪞' },
  加密: { emoji: '🔐' },
  念念碎: { emoji: '😶' },
  对谈: { emoji: '🤝' },
  // 常用标签（2026-12-09）：置顶恒居写日记标签选取处最前（股票/随笔为默认置顶，可自定义勾选/取消）
  随笔: { emoji: '✍️', pinned: true },
  梦: { emoji: '🌙' },
  诗: { emoji: '🌟' },
  书: { emoji: '📕' },
  信: { emoji: '✉️' },
  摘抄: { emoji: '📌' },
  摄影: { emoji: '📸' },
  骑行: { emoji: '🚴' },
  代码: { emoji: '⚙️' },
  // 标签自带小节（ADR-0302）：选股票贴纸 → 落笔进当天日文件的 `# 股票` 小节（缺失插在 `# 随笔` 上面）
  股票: { emoji: '📈', section: '# 股票', pinned: true },
  做饭: { emoji: '🥘' },
  游戏: { emoji: '🎮' },
  音乐: { emoji: '🎧' },
  电影: { emoji: '📽' },
  电视剧: { emoji: '📺' },
  动漫: { emoji: '🎨' },
  纪录片: { emoji: '🎞' },
  猫: { emoji: '🐱' },
  狗: { emoji: '🐶' },
  仓鼠: { emoji: '🐹' },
  熊猫: { emoji: '🐼' },
  博物馆: { emoji: '🏛️' },
  美食: { emoji: '🍔' },
  旅游: {
    emoji: '✈️',
    subTags: [
      { tag: '四川', emoji: '🀄' },
      { tag: '大理', emoji: '🛶' },
    ],
  },
  收藏: {
    emoji: '⭐',
    subTags: [
      { tag: '咪咪', emoji: '🐈' },
      { tag: '广告', emoji: '📢' },
      { tag: '神评', emoji: '🤣' },
      { tag: '冷笑话', emoji: '😅' },
      { tag: '抽象', emoji: '🌀' },
      { tag: 'AI', emoji: '🤖' },
      { tag: '愚人节', emoji: '🤪' },
      { tag: '舞蹈', emoji: '🕺' },
      { tag: '达人秀', emoji: '🤹' },
      { tag: '艺术', emoji: '🧑‍🎨' },
      { tag: '摄影集', emoji: '📷' },
      { tag: '植物', emoji: '🌳' },
      { tag: '创意', emoji: '🧩' },
    ],
  },
};

let PRIMARY_TAGS_CONFIG: Record<string, TagConfig> = JSON.parse(JSON.stringify(DEFAULT_TAGS_CONFIG));

// ===== emoji 映射表（与 config 同步） =====
export const tagToEmojiMap: Record<string, string> = {};
export const emojiToTagMap: Record<string, string> = {};

// ===== 模块加载时立即构建映射（须在映射表声明之后；此调用是唯一构建入口，不可删除） =====
buildTagMaps();

/** 构建标签↔emoji 双向映射 */
export function buildTagMaps() {
  for (const key of Object.keys(tagToEmojiMap)) delete tagToEmojiMap[key];
  for (const key of Object.keys(emojiToTagMap)) delete emojiToTagMap[key];
  for (const [tag, config] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    tagToEmojiMap[tag] = config.emoji;
    emojiToTagMap[config.emoji] = tag;
    if (config.subTags) {
      for (const sub of config.subTags) {
        tagToEmojiMap[sub.tag] = sub.emoji;
        emojiToTagMap[sub.emoji] = sub.tag;
      }
    }
  }
}

/** 获取标签对应的 emoji（自动识别主/二级） */
export function getTagEmoji(tag: string): string {
  return tagToEmojiMap[tag] || '📖';
}

/** 获取主标签的二级标签配置 */
export function getSubTagsOfPrimary(primaryTag: string): SubTagConfig[] | null {
  const config = PRIMARY_TAGS_CONFIG[primaryTag];
  return config && config.subTags ? config.subTags : null;
}

/** 标签自带小节（ADR-0302）：所选标签里第一个带 section 的决定落笔目标小节；都没有返回 null（落缺省随笔） */
export function sectionForTags(tags: string[]): string | null {
  for (const tag of tags) {
    const cfg = PRIMARY_TAGS_CONFIG[tag];
    if (cfg?.section) return cfg.section;
  }
  return null;
}

/** 该小节标题是否为某标签自带小节（writeDiaryEntry 判定缺失时是否建节、建在哪） */
export function isTagOwnedSection(section: string): boolean {
  for (const cfg of Object.values(PRIMARY_TAGS_CONFIG)) {
    if (cfg.section === section) return true;
  }
  return false;
}

/** 判断一个标签是否是二级标签 */
export function isSubTag(tag: string): boolean {
  for (const [, config] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    if (config.subTags && config.subTags.some((sub) => sub.tag === tag)) {
      return true;
    }
  }
  return false;
}

/** 获取二级标签所属的主标签 */
export function getParentPrimaryTag(subTag: string): string | null {
  for (const [primary, config] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    if (config.subTags && config.subTags.some((sub) => sub.tag === subTag)) {
      return primary;
    }
  }
  return null;
}

/**
 * 获取写日记弹窗里标签的排序列表：
 * 有二级标签的主标签隐藏，只显示其二级标签（按配置顺序）
 */
export function getSortedTagsForAddDialog(): string[] {
  const result: string[] = [];
  for (const [primary, config] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    if (primary === '加密') continue; // 加密分类不进入写日记弹窗（新建不建加密条目，ADR-0017）
    if (config.subTags && config.subTags.length > 0) {
      for (const sub of config.subTags) {
        result.push(sub.tag);
      }
    } else {
      result.push(primary);
    }
  }
  return result;
}

// ===== 置顶（2026-12-09）：股票/随笔默认置顶，可自定义勾选/取消 =====

/** 当前标签配置表（管理弹窗读取用；深拷贝，不含「加密」） */
export function getTagsConfig(): Record<string, TagConfig> {
  const out: Record<string, TagConfig> = {};
  for (const [name, cfg] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    if (name === '加密') continue;
    out[name] = JSON.parse(JSON.stringify(cfg));
  }
  return out;
}

/** 置顶标签列表（叶子名，配置序）：pinned 主标签自身（含二级时展开成叶子） */
export function getPinnedTags(): string[] {
  const out: string[] = [];
  for (const [primary, config] of Object.entries(PRIMARY_TAGS_CONFIG)) {
    if (primary === '加密' || !config.pinned) continue;
    if (config.subTags && config.subTags.length > 0) {
      for (const sub of config.subTags) out.push(sub.tag);
    } else {
      out.push(primary);
    }
  }
  return out;
}

/** 置顶前置（渲染管线末端调用，须在频次排序之后）：[...置顶(配置序), ...其余(保持传入序)] */
export function applyPinnedFirst(tags: string[]): string[] {
  const pinned = getPinnedTags();
  if (!pinned.length) return tags;
  const rest = tags.filter((t) => !pinned.includes(t));
  return [...pinned.filter((t) => tags.includes(t)), ...rest];
}
