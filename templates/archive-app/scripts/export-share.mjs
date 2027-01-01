#!/usr/bin/env node
/**
 * Export a local review archive as a single-file, read-only, offline HTML share。
 *
 * 用法：
 *   node scripts/export-share.mjs --url http://127.0.0.1:8787 --out ../share
 *   node scripts/export-share.mjs --password "访问口令" --out share
 *
 * 说明：
 * - 未设 ACCESS_PASSWORD 的本地站点直接导出。
 * - 设了口令时用 --password 登录后导出；口令不会写入分享文件。
 * - The share contains every review, full Markdown write-ups, search/filter, outline, and print styles.
 * - The share has no write API: manage entry is hidden and every write returns READ_ONLY.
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
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for argument ${arg}`);
    args[key] = value;
    i += 1;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log("Usage: node scripts/export-share.mjs [--url http://127.0.0.1:8787] [--out share] [--password PASSWORD] [--allow-empty]");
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
    throw new Error(`${options.method || "GET"} ${pathname} failed (${response.status}): ${data?.error || "Unknown error"}`);
  }
  return { data, response };
}

async function loginIfNeeded() {
  const { data: status } = await request("/api/auth/status");
  if (!status.authRequired) return;
  if (!args.password) {
    throw new Error("This archive is protected by ACCESS_PASSWORD. Pass --password \"your password\" to export.");
  }
  const { response } = await request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ password: args.password }),
  });
  const setCookie = response.headers.getSetCookie?.() || [];
  const session = setCookie.find((value) => value.startsWith("paper_session="));
  if (!session) throw new Error("Login succeeded but no session cookie was returned; export aborted.");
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
        if (!response.ok) throw new Error(`Failed to download gallery image (${response.status}): ${src}`);
        const type = response.headers.get("content-type") || "image/jpeg";
        const buffer = Buffer.from(await response.arrayBuffer());
        let fullSrc = "";
        if (src.startsWith("/uploads/") && /\.(jpe?g)$/i.test(src)) {
          const fullPath = src.replace(/\.(jpe?g)$/i, "-full.jpg");
          const fullFile = path.join(publicDir, fullPath.slice(1));
          if (fs.existsSync(fullFile)) fullSrc = `.${fullPath}`;
        }
        return { ...image, src: `data:${type};base64,${buffer.toString("base64")}`, ...(fullSrc ? { fullSrc } : {}) };
      }));
    }
    items.push(item);
  }
  if (!items.length && !args.allowEmpty) {
    throw new Error("The archive is empty. Import at least one review, or pass --allow-empty.");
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
    .replace(/<title>[\s\S]*?<\/title>/, "<title>Review Archive · Read-only Share</title>")
    .replace(/<meta name="description"[^>]*>/, '<meta name="description" content="A read-only share of a personal study review archive." />')
    .replace(/<link rel="icon"[^>]*>/, `<link rel="icon" type="image/svg+xml" href="${faviconUri}" />`)
    .replace(/<link rel="stylesheet"[^>]*>/, `<style>\n${css}\n</style>`)
    .replace(
      /<script type="module" src="(?:\.\/|\/)app\.js"><\/script>/,
      () => `<script>\nwindow.__ARCHIVE_STATIC__ = true;\nwindow.__ARCHIVE_DATA__ = ${safeData};\n</script>\n    <script>\n${js.replace(/<\/script/gi, "<\\/script")}\n</script>`,
    );
  if (!html.includes("window.__ARCHIVE_STATIC__")) throw new Error("Share build failed: could not inject the static data script.");
  fs.writeFileSync(path.join(outDir, "index.html"), html, "utf8");

  // 复制可选上传资源（Markdown 里的图片/附件）。
  const uploadsDir = path.join(publicDir, "uploads");
  if (fs.existsSync(uploadsDir)) {
    fs.cpSync(uploadsDir, path.join(outDir, "uploads"), { recursive: true });
  }

  fs.writeFileSync(
    path.join(outDir, "README.txt"),
    [
      "Review Archive · Read-only Share",
      "",
      "1. Double-click index.html to open it in any browser. No network or server is required.",
      "2. This is the complete read-only edition: all reviews, scores/time/tags, and every full write-up.",
      "3. There is no manage entry and nothing can be edited.",
      `4. Exported: ${new Date().toLocaleString("en-US")}`,
      "5. The materials gallery is embedded in index.html. If write-ups reference additional images, send the whole share folder.",
      "",
      "Re-export: run node scripts/export-share.mjs --out share in the local archive project.",
    ].join("\n"),
    "utf8",
  );

  const bytes = fs.statSync(path.join(outDir, "index.html")).size;
  console.log(`✅ Self-contained share exported: ${path.join(outDir, "index.html")}`);
  console.log(`   ${items.length} review${items.length === 1 ? "" : "s"}, ${(bytes / 1024).toFixed(1)} KB HTML, opens offline as a single file.`);
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});
