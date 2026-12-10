/* ============================================================
 * bz 组件库 · B站外链播放器（src/core/ui/bili-player.ts，ADR-0313）
 * 「OB 内看 B 站」的组件单源：剪藏本详情双端（桌面 reader / 移动详情）与
 * 知识盒影像任务卡共用同一只播放器壳。
 *
 * 为什么是 iframe 官方外链播放器：B站视频是流媒体，正文里只有封面+链接，
 * 本地直连拉流不可行（防盗链/清晰度/登录态都在 B站播放器侧）；官方
 * player.bilibili.com 支持 bvid/aid 直嵌、免密钥，是唯一低维护通道。
 * 本地交付（影像任务下载完成）不受影响——那时走 Obsidian 本地视频播放。
 * ============================================================ */

/** B站视频 id 提取：/video/BV…（十进制 av 号同路）——b23.tv 短链需跳转解析，不支持（条目库内恒为 BV 长链） */
export function biliVideoIdOf(url: string): string | null {
  const m = String(url || '').match(/bilibili\.com\/video\/(BV[0-9A-Za-z]+|av\d+)/i);
  return m ? m[1] : null;
}

/** 官方外链播放器地址（autoplay=0 不抢播、danmaku=0 默认关弹幕、high_quality=1 高清档）；
 *  非 B站视频 url → null（调用方据此跳过嵌入/不出动作） */
export function biliEmbedSrcOf(url: string): string | null {
  const id = biliVideoIdOf(url);
  if (!id) return null;
  const key = id.toLowerCase().startsWith('bv') ? 'bvid' : 'aid';
  const num = key === 'aid' ? id.slice(2) : id;
  return `https://player.bilibili.com/player.html?${key}=${encodeURIComponent(num)}&autoplay=0&danmaku=0&high_quality=1`;
}

/** 播放器壳（16:9 自适应容器 + iframe 满铺；.bz-bili-player 见 components.css）。
 *  非 B站视频 url → null。iframe 免 sandbox（B站播放器需脚本与同源存储，域可信） */
export function uiBiliPlayer(url: string, opts?: { title?: string }): HTMLElement | null {
  const src = biliEmbedSrcOf(url);
  if (!src) return null;
  const wrap = document.createElement('div');
  wrap.className = 'bz-bili-player';
  const iframe = document.createElement('iframe');
  iframe.src = src;
  iframe.loading = 'lazy';
  iframe.setAttribute('frameborder', '0');
  iframe.setAttribute('scrolling', 'no');
  iframe.setAttribute('allowfullscreen', 'true');
  iframe.setAttribute('allow', 'fullscreen; screen-wake-lock');
  iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
  iframe.title = opts?.title || 'B站视频播放器';
  wrap.appendChild(iframe);
  return wrap;
}
