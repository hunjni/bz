/**
 * 活动河快照（ADR-0295）：把最近一次 collectRiver 的结果落盘 `home-river.json`（数据根），
 * 冷启动预热先回读它填 H.river——用户在启动风暴窗口里打开首页，看到的也是上一次的
 * 完整内容而不是骨架屏；随后的正常采集（预热或打开时的刷新）以新数据静默覆盖。
 *
 * 契约：
 *  - 写 = enqueueFileTask 同路径串行（预热与打开刷新双写者不互相踩）；内容带 version/savedAt；
 *  - 读 = 宽校验（today.dateStr + days 数组形状），任何不合格回落 null——快照只是兜底，宁缺勿假；
 *  - 不设新鲜度门槛：快照再旧也先渲染（总好过骨架），刷新到达即替换。
 */
import type { App } from 'obsidian';
import { enqueueFileTask, storageFile } from '../core/storage';
import type { RiverData } from './shared';

const SNAPSHOT_FILE = 'home-river.json';

/** 快照落盘（fire-and-forget 场景消费，调用方自行 catch） */
export async function saveRiverSnapshot(app: App, river: RiverData): Promise<void> {
  const path = storageFile(SNAPSHOT_FILE);
  return enqueueFileTask(path, async () => {
    await app.vault.adapter.write(path, JSON.stringify({ version: 1, savedAt: Date.now(), river }));
  });
}

/** 快照回读：文件缺失 / 坏 JSON / 形状不合格一律 null（绝不给渲染层半截数据） */
export async function loadRiverSnapshot(app: App): Promise<RiverData | null> {
  const path = storageFile(SNAPSHOT_FILE);
  try {
    const f = app.vault.getAbstractFileByPath(path);
    if (!f) return null;
    const raw = await app.vault.adapter.read(path);
    const parsed = JSON.parse(raw) as { river?: unknown } | null;
    const river = parsed && typeof parsed === 'object' ? parsed.river : null;
    return isPlausibleRiver(river) ? river : null;
  } catch {
    return null;
  }
}

/** 形状宽校验：只确认渲染层必然消费的字段存在且类型正确，不验内容新旧 */
function isPlausibleRiver(r: unknown): r is RiverData {
  if (!r || typeof r !== 'object') return false;
  const d = r as RiverData;
  return typeof d.today?.dateStr === 'string'
    && Array.isArray(d.days)
    && d.days.length >= 2
    && d.days.every((day) => typeof day?.dateStr === 'string' && Array.isArray(day.events));
}
