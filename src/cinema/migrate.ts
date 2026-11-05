/**
 * 影院目录迁移（2026-11-05 自 bz fork ADR-0127 移植）：`我的/影视` → `我的/娱乐`。
 * 启动 onLoad 调用一次；失败不炸（下次启动重试）。
 * 迁移条件：cinemaFolderPath 设置为空或等于旧默认 → 改设置 + vault 整目录改名。
 * 跨域消费方（diary/home/memo/recap/path-classify）经 resolveCinemaFolderPath() 自动跟上。
 */
import type { App } from 'obsidian';
import { tryGetSettings, saveSettings } from '../core/settings-provider';
import { DEFAULT_FOLDER, OLD_DEFAULT_FOLDER } from './state';

export async function migrateCinemaFolder(app: App): Promise<void> {
  const s = tryGetSettings() as any;
  if (!s) return;
  const cur = (s.cinemaFolderPath || '').trim();
  if (cur !== OLD_DEFAULT_FOLDER && cur !== DEFAULT_FOLDER) return; // 用户已自设目录：不动
  if (cur === DEFAULT_FOLDER) {
    // 设置已是新默认：只需确保旧目录不存在（防残留）
    const old = app.vault.getAbstractFileByPath(OLD_DEFAULT_FOLDER);
    if (old) await tryRename(app, OLD_DEFAULT_FOLDER, DEFAULT_FOLDER);
    return;
  }
  // cur === OLD_DEFAULT_FOLDER（或空回落旧默认）→ 改设置 + 整目录改名
  s.cinemaFolderPath = DEFAULT_FOLDER;
  await saveSettings();
  const old = app.vault.getAbstractFileByPath(OLD_DEFAULT_FOLDER);
  if (old) await tryRename(app, OLD_DEFAULT_FOLDER, DEFAULT_FOLDER);
}

async function tryRename(app: App, from: string, to: string): Promise<void> {
  try {
    const src = app.vault.getAbstractFileByPath(from);
    if (!src) return;
    // 目标已存在：把子项逐个移入
    const dst = app.vault.getAbstractFileByPath(to);
    if (dst) {
      const children = (src as any).children ?? [];
      for (const child of children) {
        try { await app.vault.rename(child, `${to}/${child.name}`); } catch { /* 跳过 */ }
      }
      try { await app.vault.delete(src); } catch { /* 空目录残留无害 */ }
    } else {
      await app.vault.rename(src, to);
    }
  } catch (e) {
    console.warn('[cinema] 目录迁移失败（下次启动重试）:', e);
  }
}
