#!/usr/bin/env node
/**
 * 向本地复盘库导入/更新一份复盘。
 *
 * 用法：
 *   node scripts/import-review.mjs --file item.json
 *   node scripts/import-review.mjs --file item.json --password "访问口令"
 *   node scripts/import-review.mjs --file item.json --id 3        # 更新已有复盘
 *   node scripts/import-review.mjs --file item.json --url http://127.0.0.1:8787
 *   node scripts/import-review.mjs --file item.json --images-dir ./批注图片  # 自动复制并建立画廊
 *
 * item.json 字段：
 * {
 *   "title": "数学周测：函数与导数",
 *   "subject": "数学",
 *   "paper_type": "周测",              // 也可以是 周末作业 / 日常作业 / 限时训练 ...
 *   "date": "2027-01-05",
 *   "score": 127,                     // 可空；非考试作业可以留空
 *   "full_score": 150,                // 可空
 *   "duration_min": 120,              // 可空
 *   "summary": "一句话摘要",
 *   "tags": ["数学", "周测", "时间分配"],
 *   "content_md": "## 复盘\\n..."
 * }
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const args = { url: "http://127.0.0.1:8787", password: "", id: "" };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    if (key === "help") {
      args.help = true;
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
if (args.help || !args.file) {
  console.log("用法：node scripts/import-review.mjs --file item.json [--url http://127.0.0.1:8787] [--password 口令] [--id 已有复盘ID] [--images-dir 批注图片文件夹]");
  process.exit(args.help ? 0 : 1);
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
  if (!response.ok) throw new Error(`${options.method || "GET"} ${pathname} 失败（${response.status}）：${data?.error || "未知错误"}`);
  return { data, response };
}

async function main() {
  const file = path.resolve(process.cwd(), args.file);
  let item;
  try {
    item = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`读取 ${file} 失败：${error.message}`);
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("JSON 顶层必须是一个对象。");
  if (Array.isArray(item.tags)) {
    // 传数组或逗号字符串都可以，后端两种都接受。
  }

  const { data: status } = await request("/api/auth/status");
  if (status.authRequired) {
    if (!args.password) throw new Error("复盘库设置了口令，请追加 --password \"口令\"。");
    const { response } = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ password: args.password }),
    });
    const setCookie = response.headers.getSetCookie?.() || [];
    const session = setCookie.find((value) => value.startsWith("paper_session="));
    if (!session) throw new Error("登录成功但没有拿到会话 Cookie。");
    cookie = session.split(";")[0];
  }

  const updating = Boolean(args.id);
  const endpoint = updating ? `/api/reviews/${Number(args.id)}` : "/api/reviews";
  const { data } = await request(endpoint, {
    method: updating ? "PUT" : "POST",
    body: JSON.stringify(item),
  });
  let saved = data.item;
  console.log(`${updating ? "更新" : "导入"}成功：#${saved.id}《${saved.title}》`);

  if (args["images-dir"]) {
    const imageDir = path.resolve(process.cwd(), args["images-dir"]);
    if (!fs.existsSync(imageDir) || !fs.statSync(imageDir).isDirectory()) {
      throw new Error(`找不到图片文件夹：${imageDir}`);
    }
    const allowed = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif"]);
    const files = fs.readdirSync(imageDir)
      .filter((name) => allowed.has(path.extname(name).toLowerCase()) && !name.startsWith("."))
      .sort((a, b) => a.localeCompare(b, "zh-CN"));
    if (!files.length) throw new Error(`图片文件夹里没有 jpg/png/webp/gif：${imageDir}`);
    if (files.length > 30) throw new Error("批改图片最多 30 张，请先筛选。");
    const targetDir = path.join(appRoot, "public", "uploads", `review-${saved.id}`);
    fs.mkdirSync(targetDir, { recursive: true });
    const used = new Set();
    const images = files.map((name) => {
      const ext = path.extname(name).toLowerCase();
      const base = path.basename(name, path.extname(name)).replace(/[^\w.\-\u4e00-\u9fff]/g, "-").slice(0, 60) || "image";
      let safe = `${base}${ext}`;
      let n = 2;
      while (used.has(safe)) safe = `${base}-${n++}${ext}`;
      used.add(safe);
      fs.copyFileSync(path.join(imageDir, name), path.join(targetDir, safe));
      return { src: `/uploads/review-${saved.id}/${safe}`, caption: path.basename(name, path.extname(name)).replace(/^\d+[-_. ]*/, "") };
    });
    const update = await request(`/api/reviews/${saved.id}`, {
      method: "PUT",
      body: JSON.stringify({ ...item, images }),
    });
    saved = update.data.item;
    console.log(`已复制 ${images.length} 张批改图片到 public/uploads/review-${saved.id}/`);
  }
  if (Array.isArray(saved.images) && saved.images.length) {
    console.log(`画廊已更新：${saved.images.length} 张（本地访问 /review/${saved.id} 查看）`);
  }
}

main().catch((error) => {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
});
