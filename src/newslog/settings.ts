/**
 * 新闻记录（newslog 域）设置 schema（ADR-0309）。
 * 本票（576）只给导航占位；源清单编辑 / 每类条数 / 启动提示在 579 补全。
 */
import type { SettingsSchema } from '../core/settings-schema';
import { DEFAULT_NEWS_SOURCES, NEWS_CATEGORIES } from './data';

export function newslogSettingsSchema(): SettingsSchema {
  return {
    groups: [
      {
        icon: 'rss',
        name: '新闻源',
        rows: [
          {
            type: 'info',
            name: '内置新闻源',
            desc: `默认 ${DEFAULT_NEWS_SOURCES.length} 个（六类：${NEWS_CATEGORIES.join(' / ')}）`,
          },
        ],
      },
    ],
  };
}
