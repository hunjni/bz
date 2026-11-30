// scripts/deploy-guard.mjs — 真库部署守卫（判定是纯函数；探事实与退出在 esbuild.config.mjs）
//
// 两次事故，同一类：
//   2026-11-18  ADR-0301 定稿只活在 worktree 里没合并，真库一直跑 master 旧构建——「构建即直出真库」
//               让任何 checkout 上的一次顺手构建都能把旧逻辑送回现场。当天立的守卫只堵了这一半：
//               非 master / 脏树不得直出真库。
//   2026-11-30  记账迁域（38 条提交）同样只活在 worktree 里，却被「出临时目录 + 手工拷贝」放进了真库；
//               另一会话照规矩从 master 构建了一次，记账整个被盖掉。每一步都合规——守卫只问
//               「你是不是主干」，从没问过「真库里现在跑的是谁」。
//
// 规矩（本文件机械强制，不靠每个会话自觉）：**真库里跑的构建，必须来自主干历史里的提交。**
// 要在真库用，先合进主干。判定三条：
//   ① 非 production 构建不落真库——开发构建必须带 BZ_VAULT_DIR 指向测试库；
//   ② 真库现有 main.js 带指纹时，指纹里的提交必须是 HEAD 的祖先：未合并分支的构建、上游发布版、
//      改写历史后遗留的旧提交，一律拒绝覆盖；它合进主干后自动放行，不需要谁来清标记；
//   ③ 真库现有 main.js 不带指纹（本守卫上线前的产物）时，只认与 HEAD 提交里仓库根 main.js 逐字节
//      相同的那一种（发版机的常态）；其余来源不明，拒绝。
// 指纹写在产物首行注释里（buildBanner），任何 checkout、任何模式出的构建都带着——所以「出临时目录
// 再手工拷进真库」也逃不掉：下一次主干构建读到它的指纹，发现不在自己的历史里，就停下来等人处理。
// 越过只有 BZ_DEPLOY_ANYWAY=1（沿 2026-11-18 口径）；越过后真库里那份仍带着它自己的指纹，
// 下一次不越过的主干构建照样会被拦——这是有意的：越权是例外，例外不该悄悄变成常态。

import path from "node:path";

/** 产物首行的构建指纹注释——定长前缀，守卫只读文件头 1KB 就能取到 */
export const BANNER_PREFIX = "/* bz-build ";
export const BANNER_SUFFIX = " */";

/** 写进 esbuild `banner.js` 的那一行 */
export function buildBanner(fp) {
  return BANNER_PREFIX + JSON.stringify(fp) + BANNER_SUFFIX;
}

/** 从 main.js 文本（给文件头即可）取指纹；没有或坏了 → null */
export function parseBanner(head) {
  const text = typeof head === "string" ? head : String(head ?? "");
  const a = text.indexOf(BANNER_PREFIX);
  if (a < 0) return null;
  const b = text.indexOf(BANNER_SUFFIX, a);
  if (b < 0) return null;
  try {
    const fp = JSON.parse(text.slice(a + BANNER_PREFIX.length, b));
    return fp && typeof fp === "object" && typeof fp.commit === "string" ? fp : null;
  } catch {
    return null;
  }
}

/** 两个目录路径是不是同一处（大小写、分隔符、尾部斜杠不敏感） */
export function sameDir(a, b) {
  try {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
  } catch {
    return false;
  }
}

/**
 * 判定这次构建能不能写进真库。入参全是已探明的事实（本函数不碰 git / 磁盘），所以可以直接测。
 *
 * @param {object} f
 * @param {boolean} f.override            BZ_DEPLOY_ANYWAY=1
 * @param {boolean} f.targetsRealVault     落点是不是真库（BZ_VAULT_DIR 显式指到真库也算）
 * @param {string} f.mode                  production / once / watch
 * @param {string|null} f.branch           当前 checkout 的分支；git 不可用 = null
 * @param {string[]} f.dirty               未提交的非生成物改动
 * @param {object|"legacy"|null} f.deployed
 *   真库里现在那份：null = 没有 main.js；"legacy" = 不带指纹；否则是 parseBanner 读出的指纹对象
 * @param {boolean} f.sameAsRootArtifact   仅 legacy 时看：真库 main.js 与 HEAD 提交里仓库根 main.js 逐字节相同
 * @param {(commit: string) => boolean} f.isAncestor  某个提交是不是 HEAD 的祖先
 * @returns {{ ok: true, note?: "test-vault" | "override" } | { ok: false, reasons: string[] }}
 */
export function decideDeploy(f) {
  if (!f.targetsRealVault) return { ok: true, note: "test-vault" };
  if (f.override) return { ok: true, note: "override" };

  const reasons = [];
  if (f.branch === null) reasons.push("git 不可用，判不出当前分支");
  else if (f.branch !== "master") reasons.push(`当前分支是「${f.branch}」，不是 master`);
  if (f.dirty.length) reasons.push(`工作树有未提交的非生成物改动：\n  ${f.dirty.join("\n  ")}`);
  if (f.mode !== "production") {
    reasons.push(`本次是 ${f.mode} 开发构建（不压缩、带 sourcemap）——开发构建请带 BZ_VAULT_DIR 指向测试库`);
  }

  const d = f.deployed;
  if (d === "legacy") {
    if (!f.sameAsRootArtifact) {
      reasons.push(
        "真库里现在这份 main.js 没有构建指纹，也不等于仓库根 main.js（HEAD 提交里的发布产物）——来源不明，" +
          "多半是本守卫上线前从别的分支或手工放进去的"
      );
    }
  } else if (d && typeof d.commit === "string" && !f.isAncestor(d.commit)) {
    reasons.push(
      `真库里现在跑的是「${d.branch ?? "?"}」@${d.commit.slice(0, 8)} 的构建（${d.mode ?? "?"}${d.dirty ? "，出自脏树" : ""}），` +
        "它不在当前 master 的历史里——先把它合进主干，再构建覆盖"
    );
  }

  return reasons.length ? { ok: false, reasons } : { ok: true };
}
