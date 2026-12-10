// @vitest-environment jsdom
/**
 * B站外链播放器组件单源（ADR-0313）：id 提取 / 外链地址 / 播放器壳。
 * 消费方：剪藏本详情双端 + 知识盒影像「OB 内播放」浮层。
 */
import { describe, it, expect } from 'vitest';
import { biliVideoIdOf, biliEmbedSrcOf, uiBiliPlayer } from '../../src/core/ui/bili-player';

describe('biliVideoIdOf：B站视频 id 提取', () => {
  it('BV 长链（条目库唯一形态）', () => {
    expect(biliVideoIdOf('https://www.bilibili.com/video/BV1abc1234567/')).toBe('BV1abc1234567');
    expect(biliVideoIdOf('https://www.bilibili.com/video/BV1abc1234567?spm_id_from=333.337.0.0')).toBe('BV1abc1234567');
  });
  it('av 号同路', () => {
    expect(biliVideoIdOf('https://www.bilibili.com/video/av170001')).toBe('av170001');
  });
  it('b23.tv 短链 / 非 B站 / 空 → null（b23 需跳转解析，条目库内恒为 BV 长链）', () => {
    expect(biliVideoIdOf('https://b23.tv/BV1abc1234567')).toBeNull();
    expect(biliVideoIdOf('https://guokr.com/article/1')).toBeNull();
    expect(biliVideoIdOf('')).toBeNull();
  });
});

describe('biliEmbedSrcOf：官方外链播放器地址', () => {
  it('BV → bvid 参数 + 默认关弹幕不抢播高清档', () => {
    const src = biliEmbedSrcOf('https://www.bilibili.com/video/BV1abc1234567');
    expect(src).toContain('https://player.bilibili.com/player.html?');
    expect(src).toContain('bvid=BV1abc1234567');
    expect(src).toContain('autoplay=0');
    expect(src).toContain('danmaku=0');
    expect(src).toContain('high_quality=1');
  });
  it('av → aid 参数', () => {
    expect(biliEmbedSrcOf('https://www.bilibili.com/video/av170001')).toContain('aid=170001');
  });
  it('非 B站视频 → null', () => {
    expect(biliEmbedSrcOf('https://b23.tv/x')).toBeNull();
  });
});

describe('uiBiliPlayer：播放器壳', () => {
  it('容器 + iframe 满铺属性齐全；非 B站 → null', () => {
    const el = uiBiliPlayer('https://www.bilibili.com/video/BV1abc1234567', { title: '测试视频' });
    expect(el).toBeTruthy();
    expect(el!.className).toBe('bz-bili-player');
    const iframe = el!.querySelector('iframe');
    expect(iframe).toBeTruthy();
    expect(iframe!.getAttribute('allowfullscreen')).toBe('true');
    expect(iframe!.title).toBe('测试视频');
    expect(iframe!.src).toContain('player.bilibili.com');
    expect(uiBiliPlayer('https://guokr.com/1')).toBeNull();
  });
});
