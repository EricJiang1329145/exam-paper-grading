#!/usr/bin/env node
/**
 * 从 bundle 内的模板创建一个属于你的本地复盘库。
 *
 * 用法（在解压后的 bundle 目录里）：
 *   node scripts/setup-archive.mjs --target ./我的复盘库
 *   node scripts/setup-archive.mjs --target ./我的复盘库 --install
 *
 * --target 省略时默认 ./study-review-archive。
 * --install 会执行 npm install（需要联网第一次下载依赖）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundleRoot = path.resolve(__dirname, "..");
const template = path.join(bundleRoot, "templates", "archive-app");

const args = { target: "study-review-archive", install: false };
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (arg === "--install") args.install = true;
  else if (arg === "--help") {
    console.log("用法：node scripts/setup-archive.mjs [--target ./我的复盘库] [--install]");
    process.exit(0);
  } else if (arg === "--target") {
    args.target = process.argv[++i];
    if (!args.target) throw new Error("--target 缺少路径");
  }
}

const target = path.resolve(process.cwd(), args.target);
if (fs.existsSync(target) && fs.readdirSync(target).length) {
  throw new Error(`目标目录非空：${target}\n请换一个目录，或先手动备份/移走现有文件。`);
}
fs.mkdirSync(target, { recursive: true });
fs.cpSync(template, target, { recursive: true });
console.log(`✅ 已创建本地复盘库模板：${target}`);
console.log("下一步：");
console.log(`  cd "${target}"`);
console.log("  npm install");
console.log("  npm run db:local");
console.log("  npx wrangler dev --port 8787");
console.log("本地地址默认 http://127.0.0.1:8787（需要管理登录时在 .dev.vars 中设置 ACCESS_PASSWORD）。");

if (args.install) {
  const result = spawnSync("npm", ["install"], { cwd: target, stdio: "inherit", env: process.env });
  process.exit(result.status ?? 1);
}
