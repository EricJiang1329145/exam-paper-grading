#!/usr/bin/env node
/**
 * 把一个本地复盘库导出为「单文件、只读、可离线打开」的分享版 HTML。
 *
 * 用法：
 *   node scripts/export-share.mjs --url http://127.0.0.1:8787 --out ../share
 *   node scripts/export-share.mjs --password "访问口令" --out share
 *
 * 说明：
 * - 未设 ACCESS_PASSWORD 的本地站点直接导出。
 * - 设了口令时用 --password 登录后导出；口令不会写入分享文件。
 * - 分享版包含：全部复盘列表、每份完整 Markdown 正文、筛选搜索、目录、打印样式。
 * - 分享版没有任何写接口：管理入口隐藏，所有写操作返回 READ_ONLY。
 * - 材料图片画廊（images 字段）会内嵌为 data URL，单文件即可显示。
 * - Markdown 里如果引用 `./uploads/...` 或 `/uploads/...`，导出时会把 public/uploads/ 一起复制进 share/uploads/。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, "..");
const publicDir = path.join(appRoot, "public");

function parseArgs(argv) {
  const args = { url: "http://127.0.0.1:8787", out: "share", password: "", "allow-empty": false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (key === "allow-empty" || key === "help") {
      args[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`参数 ${arg} 缺少值`);
    args[key] = value;
    i += 1;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("用法：node scripts/export-share.mjs [--url http://127.0.0.1:8787] [--out share] [--password 口令] [--allow-empty]");
  process.exit(0);
}

const base = String(args.url).replace(/\/+$/, "");
let cookie = "";

async function request(pathname, options = {}) {
  const headers = { Accept: "application/json", ...(options.headers || {}) };
  if (options.body) headers["Content-Type"] = "application/json";
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${base}${pathname}`, { ...options, headers });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(`${options.method || "GET"} ${pathname} 失败（${response.status}）：${data?.error || "未知错误"}`);
  }
  return { data, response };
}

async function loginIfNeeded() {
  const { data: status } = await request("/api/auth/status");
  if (!status.authRequired) return;
  if (!args.password) {
    throw new Error("这个复盘库设置了 ACCESS_PASSWORD；请追加 --password \"你的口令\" 后再导出。");
  }
  const { response } = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ password: args.password }),
  });
  const setCookie = response.headers.getSetCookie?.() || [];
  const session = setCookie.find((value) => value.startsWith("paper_session="));
  if (!session) throw new Error("登录成功但没有拿到会话 Cookie，导出中止。");
  cookie = session.split(";")[0];
}

async function main() {
  await loginIfNeeded();
  const { data: list } = await request("/api/reviews");
  const items = [];
  for (const summary of list.items || []) {
    const { data } = await request(`/api/reviews/${summary.id}`);
    const item = data.item;
    // 分享版里 Markdown 的相对图片引用改成可在本地文件夹打开的形式。
    if (typeof item.content_md === "string") {
      item.content_md = item.content_md
        .replace(/\]\(\/uploads\//g, "](./uploads/")
        .replace(/src="\/uploads\//g, 'src="./uploads/');
    }
    if (Array.isArray(item.images) && item.images.length) {
      item.images = await Promise.all(item.images.map(async (image) => {
        const src = String(image.src || "");
        if (!src || /^data:/i.test(src)) return image;
        const target = src.startsWith("/uploads/") ? `${base}${src}` : src;
        const response = await fetch(target);
        if (!response.ok) throw new Error(`下载画廊图片失败（${response.status}）：${src}`);
        const type = response.headers.get("content-type") || "image/jpeg";
        const buffer = Buffer.from(await response.arrayBuffer());
        return { ...image, src: `data:${type};base64,${buffer.toString("base64")}` };
      }));
    }
    items.push(item);
  }
  if (!items.length && !args.allowEmpty) {
    throw new Error("复盘库目前是空的，没有可分享的内容。先导入至少一份复盘，或加 --allow-empty。");
  }
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)) || b.id - a.id);

  const outDir = path.resolve(process.cwd(), args.out);
  fs.mkdirSync(outDir, { recursive: true });

  // 把静态前端打成一个经典 IIFE bundle，避免 file:// 下 ES Module 的 CORS 限制。
  const bundle = await build({
    entryPoints: [path.join(publicDir, "app.js")],
    bundle: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    write: false,
    legalComments: "none",
    logLevel: "silent",
    plugins: [{
      name: "public-root",
      setup(build) {
        build.onResolve({ filter: /^\/(vendor|uploads)\// }, (args) => ({
          path: path.join(publicDir, args.path.slice(1)),
        }));
      },
    }],
  });
  const js = bundle.outputFiles[0].text;
  const css = fs.readFileSync(path.join(publicDir, "styles.css"), "utf8");
  const favicon = fs.readFileSync(path.join(publicDir, "favicon.svg"), "utf8");
  const faviconUri = `data:image/svg+xml;base64,${Buffer.from(favicon).toString("base64")}`;

  const safeData = JSON.stringify({
    generatedAt: new Date().toISOString(),
    readOnly: true,
    items,
  }).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

  let html = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
  html = html
    .replace(/<title>[\s\S]*?<\/title>/, "<title>复盘集 · 只读分享版</title>")
    .replace(/<meta name="description"[^>]*>/, '<meta name="description" content="个人学习复盘档案的只读分享版。" />')
    .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="${faviconUri}" />`)
    .replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${css}\n</style>`)
    .replace(
      /<script type="module" src="(?:\.\/|\/)app\.js"><\/script>/,
      () => `<script>\nwindow.__ARCHIVE_STATIC__ = true;\nwindow.__ARCHIVE_DATA__ = ${safeData};\n</script>\n    <script>\n${js.replace(/<\/script/gi, "<\\/script")}\n</script>`,
    );
  if (!html.includes("window.__ARCHIVE_STATIC__")) throw new Error("生成分享版失败：未能注入静态数据脚本。");
  fs.writeFileSync(path.join(outDir, "index.html"), html, "utf8");

  // 复制可选上传资源（Markdown 里的图片/附件）。
  const uploadsDir = path.join(publicDir, "uploads");
  if (fs.existsSync(uploadsDir)) {
    fs.cpSync(uploadsDir, path.join(outDir, "uploads"), { recursive: true });
  }

  fs.writeFileSync(
    path.join(outDir, "使用说明.txt"),
    [
      "复盘集 · 只读分享版",
      "",
      "1. 双击 index.html 即可用浏览器打开；无需联网，也无需服务器。",
      "2. 这是完整的只读版本：包含全部复盘、成绩/用时/标签、每份复盘的全部正文。",
      "3. 没有管理入口，也不能修改任何内容。",
      `4. 导出时间：${new Date().toLocaleString("zh-CN")}`,
      "5. 材料图片画廊已内嵌在 index.html 里；如果正文 Markdown 里还有图片，请把整个分享文件夹一起发给对方。",
      "",
      "重新导出：在本地复盘库里运行 node scripts/export-share.mjs --out share",
    ].join("\n"),
    "utf8",
  );

  const bytes = fs.statSync(path.join(outDir, "index.html")).size;
  console.log(`✅ 已导出自包含分享版：${path.join(outDir, "index.html")}`);
  console.log(`   复盘 ${items.length} 份，HTML ${(bytes / 1024).toFixed(1)} KB，单文件可离线打开。`);
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});
