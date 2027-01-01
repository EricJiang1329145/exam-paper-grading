# 本地复盘网页与只读分享版

内置应用：`templates/archive-app/`。它是“复盘集”：Cloudflare Worker + D1 + 原生 SPA，无前端构建步骤；适合全学科考试、周测、周末作业、日常作业、专题训练。详情页支持批改原卷/答题卡图片画廊（缩略图 + 灯箱）。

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
| `images` | 否 | 批改原卷图片数组，元素 `{src, caption}`；`src` 以 `/uploads/` 开头或 https，最多 30 张 |
| `content_md` | 否 | 完整 Markdown 正文，≤500000 字符 |

网页对没有分数的作业显示“未填分”，不会强行算得分率；首页“平均得分率”只统计同时有得分和满分的记录。

### 用 `--images-dir` 建立批改图片画廊

把批改版 PNG/JPEG 按文件名排序（建议 `01-...jpg`、`02-...jpg`）放在同一文件夹：

```bash
node scripts/import-review.mjs --file item.json --password "访问口令" --images-dir ./批注图片
```

脚本会把图片复制到 `public/uploads/review-<id>/`，并把 `images` 字段保存到 D1；文件名会作为默认图注（去掉开头序号）。导入/更新后，详情页显示“批改原卷”画廊，点击放大、左右切换、Esc 关闭。管理后台的“批改图片”文本框也可以逐行填写 `地址 | 说明` 来增删或改图注。

## 3. 导出只读分享版（核心）

```bash
# 本地库没设口令
npm run share -- --out share

# 本地库设了口令
node scripts/export-share.mjs --password "访问口令" --out share
```

输出 `share/index.html` 是**单文件、自包含、只读、可离线双击打开**的完整版本：

- 全部复盘卡片、筛选搜索、每份复盘完整 Markdown 正文、目录、打印样式、**批改图片画廊**；
- 数据全部内联，Markdown 渲染库与画廊图片也内联（data URL），不依赖网络或本地服务器；
- 没有管理入口，没有写接口；即使打开 DevTools 调用写 API 也会得到 `READ_ONLY`；
- 因为使用经典脚本（esbuild 打成 IIFE），用 `file://` 双击打开也不受 ES Module CORS 限制。

分享版内容几乎与本地版一致，区别只有“只读”。每次更新本地库后，重新运行导出即可刷新分享版；把 `share/` 整个文件夹或压缩包发给别人。

### 图片/附件

- **批改图片画廊**：存在 `images` 字段中的 `/uploads/...` 图片，导出时会被下载并转成 data URL 内嵌到 `share/index.html`。因此单发 `index.html` 也能离线看到画廊。
- **正文图片**：把图片放在 `public/uploads/`，正文写 `![说明](./uploads/图.png)` 或 `/uploads/图.png`；导出脚本会复制 `public/uploads/` 并规范成 `./uploads/`。此类图片仍需把整个 `share/` 文件夹一起发送。

### 可选：真的部署到 Cloudflare Workers

本地版与分享版都不需要 Cloudflare 账号。如果以后想公网访问，再按模板 `README.md` 的部署步骤操作。当前用户的选择是：**本地网页应用 + 只读打包分享，不部署公网**。

## 4. 测试与排错

```bash
npm run typecheck
npm run db:local
npm run share -- --out /tmp/share-check
```

- `share/index.html` 生成后，用浏览器打开：应该能看到所有复盘、可搜索、可打开详情、无“管理”入口。
- 如导出时提示“复盘库是空的”，先导入一份，或加 `--allow-empty` 调试空页面。
- 如导入报 403 READ_ONLY：本地没有设置 `ACCESS_PASSWORD`，写接口被关闭；先配置 `.dev.vars` 并重启 dev，再带 `--password` 导入。
- `wrangler` 固定在 `4.61.1`：当前模板开发环境 Node 22.15 不满足最新 wrangler 的 Node ≥22.19 要求；升级 Node 后可再升级 wrangler。
