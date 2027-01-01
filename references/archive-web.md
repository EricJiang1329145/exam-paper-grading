# 本地复盘网页与只读分享版

内置应用：`templates/archive-app/`。它是 **Review Archive**（全英文 UI，复盘正文可中文）：Cloudflare Worker + D1 + 原生 SPA，无前端构建步骤；适合全学科考试、周测、周末作业、日常作业、专题训练。详情页支持复盘材料图片画廊（作业原页 / 试卷 / 答题卡 / 过程稿 / 草稿，按类型自适应标题；缩略图 + 灯箱，支持放大/缩小/重置/原图、拖动与双指缩放）；画廊下方显示 Page-by-page notes。

## 1. 复制并启动

```bash
# 在解压后的 skill 目录里
node scripts/setup-archive.mjs --target ./我的复盘库
cd 我的复盘库
npm install
npm run db:local          # 建立本地 D1 表
npx wrangler dev --port 8787
```

打开 `http://127.0.0.1:8787`。本地数据保存在 `.wrangler/state/`，不要误删。

- **不设置口令**：网页公开只读，写入接口关闭；只适合查看。**导入脚本也需要先设置口令**，否则会得到 `403 READ_ONLY`。
- **要新增/编辑（网页或导入脚本）**：复制 `.dev.vars.example` 为 `.dev.vars`，设置 `ACCESS_PASSWORD=你的长口令`，重启 dev；网页打开 `/admin` 登录，或给 `import-review.mjs` 加 `--password`。口令不会写入前端或分享版。
- 本地开发环境若 `HOME` 只读导致 wrangler 下载失败，请在可写目录运行或设置可写 `HOME`。

## 2. 用 JSON 导入一份复盘

> 先确认 `.dev.vars` 里设置了 `ACCESS_PASSWORD` 并已重启本地服务；没有口令时所有写入接口都是只读。

```bash
node scripts/import-review.mjs --file item.json --password "访问口令" --images-dir ./批注图片
node scripts/import-review.mjs --file item.json --id 3 --password "访问口令" --images-dir ./批注图片   # 更新已有 #3
```

`item.json` 的字段见 `references/content-format.md`。核心字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `title` | 是 | 标题 |
| `subject` | 是 | 学科/领域，如 数学、物理、语文、英语、作文 |
| `paper_type` | 是 | 类型：周测 / 周末作业 / 日常作业 / 月考 / 期中 / 期末 / 假期作业 / 专题训练 / 限时训练 |
| `date` | 是 | `YYYY-MM-DD` |
| `score` | 否 | 可空；日常作业没有百分制分数时可留空 |
| `full_score` | 否 | 可空；得分高于满分会被拒绝 |
| `duration_min` | 否 | 用时（分钟），可空；非限时作业可留空 |
| `summary` | 否 | 卡片摘要，≤2000 字符 |
| `tags` | 否 | 字符串数组或逗号分隔字符串，≤20 个 |
| `images` | 否 | 复盘材料图片数组（作业原页/试卷/答题卡/过程稿/草稿批注等），元素 `{src, caption, notes?}`；`src` 以 `/uploads/` 开头或 https，最多 30 张；`notes` 是该页的 Markdown 说明，网页显示在画廊下方（最多 6000 字符） |
| `content_md` | 否 | 完整 Markdown 正文，≤500000 字符 |

网页对没有分数的作业显示“Not scored”/“—”，不会强行算得分率；首页“Average score”只统计同时有得分和满分的记录。`paper_type` 为作业/练习/训练类时，画廊标题自适应为“Homework pages & annotations”，考试类为“Marked papers & scratch work”，其他为“Source materials & annotations”。

### 用 `--images-dir` 建立复盘材料画廊

把批改版页、作业原页、过程稿或草稿批注图按文件名排序（建议 `01-...jpg`、`02-...jpg`）放在同一文件夹：

```bash
node scripts/import-review.mjs --file item.json --password "访问口令" --images-dir ./批注图片
```

脚本会把图片复制到 `public/uploads/review-<id>/`，并把 `images` 字段保存到 D1；文件名会作为默认图注（去掉开头序号）。导入/更新后，详情页按类型显示画廊（作业类“Homework pages & annotations”、考试类“Marked papers & scratch work”、其他“Source materials & annotations”），点击放大、左右切换、Esc 关闭，灯箱内支持缩放/重置/原图与拖动、双指缩放。管理后台（Manage → Material images）可以逐行填写 `地址 | 说明` 来增删或改图注。草稿/过程页即使不进入批改版 PDF，也可以做批注版后挂到网页画廊。

## 3. 导出只读分享版（核心）

```bash
# 本地库没设口令
npm run share -- --out share

# 本地库设了口令
node scripts/export-share.mjs --password "访问口令" --out share
```

输出 `share/index.html` 是**单文件、自包含、只读、可离线双击打开**的完整版本：

- 全部复盘卡片、筛选搜索、每份复盘完整 Markdown 正文、目录、打印样式、**材料图片画廊（含草稿批注）**、**Page-by-page notes**；
- 数据全部内联，Markdown 渲染库与画廊图片也内联（data URL），不依赖网络或本地服务器；
- 没有管理入口，没有写接口；即使打开 DevTools 调用写 API 也会得到 `READ_ONLY`；
- 因为使用经典脚本（esbuild 打成 IIFE），用 `file://` 双击打开也不受 ES Module CORS 限制。

分享版内容几乎与本地版一致，区别只有“只读”。每次更新本地库后，重新运行导出即可刷新分享版；把 `share/` 整个文件夹或压缩包发给别人。

### 图片/附件

- **材料图片画廊**：存在 `images` 字段中的 `/uploads/...` 图片，导出时会被下载并转成 data URL 内嵌到 `share/index.html`。因此单发 `index.html` 也能离线看到画廊；`images[].notes` 会作为 Page-by-page notes 显示在画廊下方。
- **高清放大（推荐）**：在每张缩略图同目录准备同名伴图 `*-full.jpg`（如 `01-exam-page-1.jpg` → `01-exam-page-1-full.jpg`，全尺寸、质量 92–95）。灯箱与“原图”按钮会自动优先加载 `fullSrc`，没有时按 `*-full.jpg` 约定寻找，再失败才回退缩略图。导出时脚本会把 `fullSrc` 写成 `./uploads/...`，因此在线部署或发送整个 `share/` 文件夹时高清图可用；单独发送 `index.html` 时仍能看缩略图，但无法取得高清伴图。
- **为什么糊**：常见原因不是扫描件本身，而是展示图被压到 1600/2300px，在灯箱里被放大到 2–5 倍。先检查原图/批注页分辨率，再生成 `-full.jpg`；若原图本身只有千元级像素，应重新以 250–300 DPI 渲染或重拍，而不是做 AI 超分。
- **正文图片**：把图片放在 `public/uploads/`，正文写 `![说明](./uploads/图.png)` 或 `/uploads/图.png`；导出脚本会复制 `public/uploads/` 并规范成 `./uploads/`。此类图片仍需把整个 `share/` 文件夹一起发送。

### 可选：把只读分享版发布到 Cloudflare Pages

只想让别人在线看复盘时，优先发布**只读分享版**，不必先搭 Workers + D1 动态版。

```bash
npm run share -- --out share
npx wrangler login
npx wrangler pages project create <project-name> --production-branch main
npx wrangler pages deploy share --project-name <project-name> --branch main --commit-dirty=true
```

- 首次部署后地址形如 `https://<project-name>.pages.dev`；以后只需重新 `share` 再 `pages deploy`。
- `share/index.html` 已内联全部数据、Markdown 和材料图片，所以 Pages 上不需要 D1、不需要 Worker 环境变量。
- 动态可写版（Workers + D1 + 管理后台）仍是可选方案；只有需要多端在线编辑时才部署，参见模板 `README.md`。

## 4. 测试与排错

```bash
npm run typecheck
npm run db:local
npm run share -- --out /tmp/share-check
```

- `share/index.html` 生成后，用浏览器打开：应该能看到所有复盘、可搜索、可打开详情、无“Manage”入口；用一份无分数、无材料图的日常作业和一份带草稿图的试卷测试画廊标题自适应、Page-by-page notes 与空值展示。
- 如导出时提示“复盘库是空的”，先导入一份，或加 `--allow-empty` 调试空页面。
- 如导入报 403 READ_ONLY：本地没有设置 `ACCESS_PASSWORD`，写接口被关闭；先配置 `.dev.vars` 并重启 dev，再带 `--password` 导入。
- `wrangler` 固定在 `4.61.1`：当前模板开发环境 Node 22.15 不满足最新 wrangler 的 Node ≥22.19 要求；升级 Node 后可再升级 wrangler。
