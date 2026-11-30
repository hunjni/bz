import esbuild from "esbuild";
import process from "process";
import fs from "fs";
import path from "path";
import { execSync, spawnSync } from "node:child_process";
import { buildStyles, watchStyles } from "./scripts/build-css.mjs";
import { buildDockWatch } from "./scripts/build-dock-watch.mjs";
import { buildBanner, decideDeploy, parseBanner, sameDir } from "./scripts/deploy-guard.mjs";

// production = 发布构建（压缩、无 sourcemap、产出 dock-watch 判据核心）
// once = 一次性开发构建（不压缩、inline sourcemap，构建完即退出，供 dev-restart 用）
// 缺省 = watch 常驻（改动自动重出）
const mode = process.argv[2] === "production" ? "production" : process.argv[2] === "once" ? "once" : "watch";
const prod = mode === "production";

// 构建产物直接输出到 vault 的插件目录（安装即用）。
// BZ_VAULT_DIR 可覆盖落点（开发时指向测试库），
// 缺省 = 本机实际在用的库（2026-11-06 改：旧缺省「E:/Obsidian/叫我包仔/bz」是个无数据空壳，
// 用户真库在笔记汇总库且插件目录名为 BZG——发布七步依赖这个缺省值直出主库 + 仓库根）。
const REAL_VAULT_PLUGIN_DIR = "N:/仓库/仓库-新/-0.笔记汇总库/.obsidian/plugins/BZG";
const VAULT_PLUGIN_DIR = process.env.BZ_VAULT_DIR || REAL_VAULT_PLUGIN_DIR;
// 落点是不是真库——BZ_VAULT_DIR 显式指到真库也算，不能靠「设了变量」就当测试库放行
const targetsRealVault = sameDir(VAULT_PLUGIN_DIR, REAL_VAULT_PLUGIN_DIR);

// ── 部署守卫（2026-11-18 立，2026-11-30 补全）──────────────────────────────
// 两次事故的来龙去脉与三条判定写在 scripts/deploy-guard.mjs 文件头；这里只负责探事实、
// 按判定退出，以及给产物打指纹。一句话：真库里跑的构建必须来自主干历史里的提交——
// 要在真库用，先合进主干。
const GEN_PATH = /^(main\.js|styles\.css|tools\/dock-watch\/)/;
function git(args, encoding = "utf8") {
  return execSync(`git ${args}`, { cwd: process.cwd(), encoding, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
}
/**
 * 最后一次动过**非生成物**的提交。走参数数组不经 shell——pathspec 里的括号会被 cmd.exe 吃掉。
 * 指纹记它而不是 HEAD：产物自己也要提交，记 HEAD 的话提交完再构建一次只差首行这一行，
 * 仓库平白多一处差异。生成物提交不算源码变更，所以同一份源码永远出同一份产物；
 * 它必然是 HEAD 的祖先，守卫的祖先判定照常成立。
 */
function lastSourceCommit() {
  const r = spawnSync(
    "git",
    ["log", "-n", "1", "--format=%H", "--", ".", ":(exclude)main.js", ":(exclude)styles.css", ":(exclude)tools/dock-watch"],
    { cwd: process.cwd(), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
  );
  return r.status === 0 ? r.stdout.trim() : "";
}
/** 当前 checkout 的分支 / 源码提交 / 非生成物改动；git 不可用 → branch = null（守卫据此拒绝） */
function probeTree() {
  try {
    const branch = git("rev-parse --abbrev-ref HEAD").trim();
    const commit = lastSourceCommit();
    if (!commit) throw new Error("no source commit");
    const dirty = git("status --porcelain")
      .split("\n")
      .filter(Boolean)
      .map((l) => l.slice(3).trim())
      .filter((p) => !GEN_PATH.test(p));
    return { branch, commit, dirty };
  } catch {
    return { branch: null, commit: null, dirty: [] };
  }
}
/** 只读文件头 n 字节——真库 main.js 有二十多 MB，取指纹不必整份读进来 */
function readHead(file, n = 1024) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(n);
    return buf.subarray(0, fs.readSync(fd, buf, 0, n, null)).toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}
/** 真库里现在那份构建：null = 没有 main.js；"legacy" = 不带指纹；否则是指纹对象 */
function probeDeployed(dir) {
  const file = path.join(dir, "main.js");
  if (!fs.existsSync(file)) return null;
  return parseBanner(readHead(file)) ?? "legacy";
}
/** 无指纹的产物只认一种：与 HEAD 提交里仓库根 main.js 逐字节相同（发版机每次发布后的常态） */
function sameAsRootArtifact(dir) {
  try {
    const blob = git("cat-file blob HEAD:main.js", "buffer");
    return blob.equals(fs.readFileSync(path.join(dir, "main.js")));
  } catch {
    return false;
  }
}
function assertDeploySafe(tree) {
  const override = process.env.BZ_DEPLOY_ANYWAY === "1";
  const deployed = targetsRealVault ? probeDeployed(REAL_VAULT_PLUGIN_DIR) : null;
  const verdict = decideDeploy({
    override,
    targetsRealVault,
    mode,
    ...tree,
    deployed,
    sameAsRootArtifact: deployed === "legacy" ? sameAsRootArtifact(REAL_VAULT_PLUGIN_DIR) : false,
    isAncestor: (commit) =>
      spawnSync("git", ["merge-base", "--is-ancestor", commit, "HEAD"], { cwd: process.cwd(), stdio: "ignore" }).status === 0,
  });
  if (verdict.ok) {
    if (verdict.note === "override") {
      console.error(
        `⚠ BZ_DEPLOY_ANYWAY=1：越过真库部署守卫——真库将运行「${tree.branch ?? "?"}」@${(tree.commit ?? "").slice(0, 8)} 的 ${mode} 构建；` +
          `它不在主干历史里时，下一次不越过的主干构建会被拦下。\n`
      );
    }
    return;
  }
  console.error(
    `✗ 拒绝直出真库：\n  ${verdict.reasons.join("\n  ")}\n` +
      `  真库只跑 master 干净树的正式构建；要在真库用，先合进主干。\n` +
      `  开发构建请设 BZ_VAULT_DIR 指向测试库；确要越过设 BZ_DEPLOY_ANYWAY=1（会在会话里留一行提示）。\n`
  );
  process.exit(1);
}
const tree = probeTree();
assertDeploySafe(tree);
// 构建指纹：每个产物首行都带着「谁、哪种模式」出的——守卫就是靠它认出真库里跑的是谁。
// 不放构建时间：同一棵树重复构建必须逐字节相同，否则每构建一次仓库就多一处无意义差异。
const fingerprint = {
  v: 1,
  commit: tree.commit,
  branch: tree.branch,
  dirty: tree.dirty.length > 0,
  mode,
};
// 发布版 main.js 同步到仓库根目录（git 跟踪，README「手动安装」/ GitHub Release 以此为准）
const RELEASE_MAIN = path.join(process.cwd(), "main.js");

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "os", "node:fs", "node:path"],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  minify: prod,
  charset: "utf8",
  // 开发旗标（ADR-0276）：仅 BZ_VAULT_DIR 指向测试库时注入 true——core/dev-flows 测试合集
  // 只在测试库构建里存在；false 时 if (__BZ_DEV__) 分支被摇树，发布版零残留。
  define: { __BZ_DEV__: prod ? "false" : process.env.BZ_VAULT_DIR ? "true" : "false" },
  // 赞赏码内置（src/core/assets/reward-code.png）：png import 直接变 data URI 字符串，
  // 不进 downloads/ 远端资产通道（图固定不变，68KB 换一次网络往返不值）。
  loader: { ".png": "dataurl" },
  banner: { js: buildBanner(fingerprint) },
  outfile: path.join(VAULT_PLUGIN_DIR, "main.js"),
});

// 同步静态资源：manifest.json / styles.css。
// manifest 守卫：库内已装插件的 id 若与仓库 manifest（bz）不同（如 BZG fork 变体，id=BZG），
// 不覆盖——插件身份由库自持（community-plugins.json 的启用记录按 id 记），覆盖即失配。
function copyStatic() {
  for (const file of ["manifest.json", "styles.css"]) {
    const src = path.join(process.cwd(), file);
    if (!fs.existsSync(src)) continue;
    const dest = path.join(VAULT_PLUGIN_DIR, file);
    if (file === "manifest.json" && fs.existsSync(dest)) {
      try {
        const cur = JSON.parse(fs.readFileSync(dest, "utf8"));
        const next = JSON.parse(fs.readFileSync(src, "utf8"));
        if (cur.id !== next.id) {
          console.log(`• skipped manifest.json（库内 id=${cur.id} ≠ 仓库 id=${next.id}，插件身份不覆盖）`);
          continue;
        }
      } catch {
        /* 库内 manifest 解析失败 → 按损坏处理，照常覆盖救回 */
      }
    }
    fs.copyFileSync(src, dest);
    console.log(`✓ copied ${file}`);
  }
}

if (mode === "watch") {
  await context.watch();
  buildStyles();
  watchStyles(); // 监听 src/**/*.css 变化重新聚合（esbuild 只监听 TS 依赖图）
  copyStatic();
  console.log("watching for changes...");
} else {
  await context.rebuild();
  if (prod) {
    await buildDockWatch(); // ADR-0242：值守进程的判据核心（tools/dock-watch/dock-core.cjs，生成物入 git）
  }
  buildStyles(); // 铁律 9：聚合 src/**/styles.css → 根 styles.css（并同步插件目录）
  copyStatic();
  if (prod) {
    // 发布版：main.js 由 vault 产物复制到仓库根目录（styles.css 已被 buildStyles 写到根目录）
    fs.copyFileSync(path.join(VAULT_PLUGIN_DIR, "main.js"), RELEASE_MAIN);
    console.log("✓ copied main.js → 仓库根目录（GitHub 发布版）");
  }
  process.exit(0);
}
