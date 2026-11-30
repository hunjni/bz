// @vitest-environment node
/**
 * scripts/deploy-guard.mjs —— 真库部署守卫的判定表。
 *
 * 这块逻辑守的是「真库里跑的构建必须来自主干历史」：判错的两个方向代价都不小——放宽一次，
 * 调试好的功能就可能被下一次主干构建整个盖掉（2026-11-30 记账迁域事故）；收紧过头，发版机
 * 每次发布都要手动越过，守卫很快就会被 BZ_DEPLOY_ANYWAY=1 常态化地绕过去。所以把三条判定
 * （开发构建不落真库 / 未合并构建拒绝覆盖、合并后自动放行 / 无指纹只认仓库根产物）、两个放行口
 * （测试库、显式越过）、一次列全违规，连同指纹的写读往返与接线，都钉死。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BANNER_PREFIX,
  BANNER_SUFFIX,
  buildBanner,
  decideDeploy,
  parseBanner,
  sameDir,
} from '../../scripts/deploy-guard.mjs';

const repo = (p) => readFileSync(join(process.cwd(), p), 'utf8');

/** 主干干净树上的正式构建，真库里是自己上一版——最正常的那一种 */
const BASE = {
  override: false,
  targetsRealVault: true,
  mode: 'production',
  branch: 'master',
  dirty: [],
  deployed: { commit: 'a'.repeat(40), branch: 'master', dirty: false, mode: 'production' },
  sameAsRootArtifact: false,
  isAncestor: () => true,
};
const run = (patch) => decideDeploy({ ...BASE, ...patch });

describe('decideDeploy · 放行口', () => {
  it('落点不是真库（测试库）：一律放行，分支/模式/真库现状都不看', () => {
    const r = run({ targetsRealVault: false, branch: 'wt-accounting-domain', mode: 'once', dirty: ['src/a.ts'], deployed: null });
    expect(r).toEqual({ ok: true, note: 'test-vault' });
  });

  it('BZ_DEPLOY_ANYWAY=1：放行并标 override（真库现状再不对也不拦）', () => {
    const r = run({ override: true, branch: 'wt-x', mode: 'once', deployed: 'legacy', sameAsRootArtifact: false });
    expect(r).toEqual({ ok: true, note: 'override' });
  });
});

describe('decideDeploy · 2026-11-18 那一半（自己是不是主干）', () => {
  it('非 master 分支 → 拒绝并点名分支', () => {
    const r = run({ branch: 'wt-accounting-domain' });
    expect(r.ok).toBe(false);
    expect(r.reasons.join('\n')).toMatch(/wt-accounting-domain/);
  });

  it('git 不可用 → 拒绝', () => {
    const r = run({ branch: null });
    expect(r.ok).toBe(false);
    expect(r.reasons.join('\n')).toMatch(/git 不可用/);
  });

  it('master 但有非生成物改动 → 拒绝并列出文件', () => {
    const r = run({ dirty: ['src/accounting/ui.ts', 'tests/smoke.test.ts'] });
    expect(r.ok).toBe(false);
    expect(r.reasons.join('\n')).toMatch(/src\/accounting\/ui\.ts/);
    expect(r.reasons.join('\n')).toMatch(/tests\/smoke\.test\.ts/);
  });
});

describe('decideDeploy · 2026-11-30 那一半（真库里现在跑的是谁）', () => {
  it('主干干净树，但真库里是未合并分支的构建 → 拒绝，点名分支/提交/模式', () => {
    const r = run({
      deployed: { commit: '1fd64193' + '0'.repeat(32), branch: 'wt-accounting-domain', dirty: true, mode: 'once' },
      isAncestor: () => false,
    });
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(/wt-accounting-domain/);
    expect(r.reasons[0]).toMatch(/@1fd64193/);
    expect(r.reasons[0]).toMatch(/once，出自脏树/);
    expect(r.reasons[0]).toMatch(/先把它合进主干/);
  });

  it('那份构建合进主干之后 → 自动放行，不需要谁去清标记', () => {
    const r = run({
      deployed: { commit: '1fd64193' + '0'.repeat(32), branch: 'wt-accounting-domain', mode: 'once' },
      isAncestor: (c) => c.startsWith('1fd64193'),
    });
    expect(r).toEqual({ ok: true });
  });

  it('真库里是主干自己的旧构建（祖先）→ 放行（日常重出）', () => {
    expect(run({}).ok).toBe(true);
  });

  it('真库里还没有 main.js（全新安装）→ 放行', () => {
    expect(run({ deployed: null, isAncestor: () => false })).toEqual({ ok: true });
  });

  it('真库里是上游发布版/改写历史遗留的提交（对象还在但不是祖先）→ 拒绝', () => {
    const r = run({ deployed: { commit: '6d11c91a' + '0'.repeat(32), branch: 'master', mode: 'production' }, isAncestor: () => false });
    expect(r.ok).toBe(false);
    expect(r.reasons[0]).toMatch(/@6d11c91a/);
  });
});

describe('decideDeploy · 开发构建与无指纹产物', () => {
  it.each(['once', 'watch'])('主干干净树的 %s 开发构建落真库 → 拒绝（盖掉记账的那次就是它）', (mode) => {
    const r = run({ mode });
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(new RegExp(`${mode} 开发构建`));
    expect(r.reasons[0]).toMatch(/BZ_VAULT_DIR/);
  });

  it('真库产物不带指纹，且等于仓库根 main.js → 放行（守卫上线前发版机的常态）', () => {
    expect(run({ deployed: 'legacy', sameAsRootArtifact: true, isAncestor: () => false })).toEqual({ ok: true });
  });

  it('真库产物不带指纹，且不等于仓库根 main.js → 拒绝（来源不明）', () => {
    const r = run({ deployed: 'legacy', sameAsRootArtifact: false });
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatch(/来源不明/);
  });
});

describe('decideDeploy · 多条违规', () => {
  it('一次列全：分支、脏树、开发构建、真库是未合并构建', () => {
    const r = run({
      branch: 'wt-accounting-domain',
      dirty: ['src/a.ts'],
      mode: 'once',
      deployed: { commit: 'b'.repeat(40), branch: 'wt-other' },
      isAncestor: () => false,
    });
    expect(r.ok).toBe(false);
    expect(r.reasons).toHaveLength(4);
  });
});

describe('构建指纹', () => {
  it('buildBanner 写出的能被 parseBanner 原样读回，且在产物首行', () => {
    const fp = { v: 1, commit: 'c'.repeat(40), branch: 'master', dirty: false, mode: 'production' };
    const line = buildBanner(fp);
    expect(line.startsWith(BANNER_PREFIX)).toBe(true);
    expect(line.endsWith(BANNER_SUFFIX)).toBe(true);
    expect(parseBanner(`${line}\nvar __create = Object.create;\n`)).toEqual(fp);
  });

  it('指纹里没有构建时间：同一棵树重复构建必须逐字节相同（否则每构建一次仓库就多一处差异）', () => {
    const block = repo('esbuild.config.mjs').match(/const fingerprint = \{([\s\S]*?)\n\};/);
    expect(block).not.toBeNull();
    expect(block[1]).not.toMatch(/Date/);
  });

  it('没有指纹 → null（守卫上线前的产物）；截断的 → null；不像指纹的 → null', () => {
    expect(parseBanner('var __create = Object.create;\n')).toBeNull();
    expect(parseBanner(BANNER_PREFIX + '{"v":1,"commit":"abc"')).toBeNull();
    expect(parseBanner(buildBanner({ v: 1, branch: 'master' }))).toBeNull();
  });
});

describe('sameDir', () => {
  it('大小写、分隔符、尾部斜杠不敏感；不同目录不混', () => {
    expect(sameDir('N:/仓库/x/.obsidian/plugins/BZG', 'n:/仓库/x/.obsidian/plugins/bzg/')).toBe(true);
    expect(sameDir('N:\\仓库\\x\\BZG', 'N:/仓库/x/BZG')).toBe(true);
    expect(sameDir('N:/仓库/x/BZG', 'E:/Obsidian/测试/.obsidian/plugins/bz')).toBe(false);
  });
});

describe('接线（读源码文本断言：守卫在不在岗）', () => {
  it('esbuild.config.mjs 把指纹写进产物首行，并按 decideDeploy 的判定退出', () => {
    const cfg = repo('esbuild.config.mjs');
    expect(cfg).toMatch(/from "\.\/scripts\/deploy-guard\.mjs"/);
    expect(cfg).toMatch(/banner:\s*\{\s*js:\s*buildBanner\(/);
    expect(cfg).toMatch(/decideDeploy\(\{/);
    expect(cfg).toMatch(/process\.exit\(1\)/);
    // 真库目录名只认一处：BZ_VAULT_DIR 显式指到真库也按真库设防
    expect(cfg).toMatch(/sameDir\(VAULT_PLUGIN_DIR,\s*REAL_VAULT_PLUGIN_DIR\)/);
    // 指纹记「最后一次动过源码的提交」而非 HEAD：产物自己提交后再构建必须是空操作
    expect(cfg).toMatch(/"log", "-n", "1", "--format=%H", "--", "\.", ":\(exclude\)main\.js", ":\(exclude\)styles\.css", ":\(exclude\)tools\/dock-watch"/);
  });
});
