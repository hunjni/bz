/**
 * 内容首页（home 域）入口顺序持久化（2026-09-10 用户拍板：入口列表可自由上下排序）。
 *
 * 存储：CONFIG/STORAGE/home.json（沿用旧钉选版同一文件）。
 *  - v1 的 `pinned` 字段随 issue 232「钉选/快照退役」作废；本层 v2 只认 `desk` / `mob` 两套顺序，
 *    读旧文件时 pinned 自然被忽略，首次保存时才整文件重写为 v2 形状。
 *  - v3 形状 desk/mob 各一份（2026-09-10 拍板建形）；2026-11-08 ADR-0293 修订：**顺序拖一次
 *    两端同步**——写方（首页本体拖拽 / 设置编辑器）经 shared.reorderSynced 把两端算成同步对
 *    后整份提交，desk/mob 的可见序列自此锁步一致；hiddenDesk/hiddenMob 仍各端独立。
 *
 * 形状校验从宽（容错契约同 home 其它只读源）：非数组/非字符串项一律丢弃，
 * 缺字段回落空序——空序 = 用 DOMAINS 默认顺序（shared.applyOrder），绝不因坏数据报错。
 * 读改写经 enqueueFileTask 串行（同文件多写者防丢写，storage.ts 既有原语）。
 */
import type { App } from 'obsidian';
import { jsonFileStore, storageFile, enqueueFileTask } from '../core/storage';
import type { HomeOrder } from './shared';

/** 当前顺序文件结构版本（v3：顺序与隐藏都按端各一份；写行为自 ADR-0293 起锁步成对） */
export const HOME_ORDER_VERSION = 3;

// 类型单源在 ./shared（纯层，消费方只依赖它，不拉 storage）
export type { HomeOrder } from './shared';

export function emptyHomeOrder(): HomeOrder {
  return { version: HOME_ORDER_VERSION, desk: [], mob: [], hiddenDesk: [], hiddenMob: [] };
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];
}

/** 任意读入 → 合法顺序（丢弃坏项；版本号一律归一为当前版）。
 *  v2 → v3 迁移：v2 的单一 `hidden`（两端共用）由两端各继承一份，用户既有隐藏项不会丢；
 *  v3 文件里缺 hiddenDesk/hiddenMob 字段时同样回落该继承值。 */
export function normalizeHomeOrder(raw: unknown): HomeOrder {
  const o = (raw ?? {}) as Record<string, unknown>;
  const legacy = strList(o.hidden);
  return {
    version: HOME_ORDER_VERSION,
    desk: strList(o.desk),
    mob: strList(o.mob),
    hiddenDesk: o.hiddenDesk === undefined ? legacy : strList(o.hiddenDesk),
    hiddenMob: o.hiddenMob === undefined ? legacy : strList(o.hiddenMob),
  };
}

const store = (app?: App) =>
  jsonFileStore<unknown>(storageFile('home.json'), { defaultValue: () => emptyHomeOrder(), app });

/** 读顺序（缺失/损坏/旧版一律回落空序；空序 = 默认顺序，不报错、不打断首页渲染） */
export async function loadHomeOrder(app?: App): Promise<HomeOrder> {
  try {
    return normalizeHomeOrder(await store(app).read());
  } catch {
    return emptyHomeOrder();
  }
}

/**
 * 一次性覆盖写（设置面板「首页 → 入口」组的内联列表保存用）：v3 四份数组一起提交，
 * 避免多次读改写；经 enqueueFileTask 与其它写者串行。
 * 提交的是**读到的整份 order**（含另一端）——顺序对由调用方经 reorderSynced 算好（两端锁步，
 * ADR-0293），隐藏清单按端各管各的；本层不做端语义，交来什么写什么。
 */
export async function saveHomeConfig(order: HomeOrder, app?: App): Promise<void> {
  return enqueueFileTask(storageFile('home.json'), async () => {
    await store(app).write({
      version: HOME_ORDER_VERSION,
      desk: [...order.desk],
      mob: [...order.mob],
      hiddenDesk: [...order.hiddenDesk],
      hiddenMob: [...order.hiddenMob],
    });
  });
}
