# Review Archive · 学习复盘档案（本地优先版，English UI）

一个可以完全在本地运行的 **Cloudflare Workers + D1** 个人学习复盘档案。适用于全学科：周测、周末作业、日常作业、月考、期中、期末、假期作业、专题训练、限时训练。

- 全英文界面（Overview / All reviews / Manage / Page-by-page notes），复盘正文可中文
- All reviews：搜索、按科目 / 类型筛选、排序
- 复盘详情：Markdown 渲染、自动目录、打印样式、**复盘材料图片画廊（作业原页 / 试卷 / 答题卡 / 过程稿 / 草稿；缩略图 + 灯箱，支持放大/拖动/双指缩放）**；作业类标题显示为 “Homework pages & annotations”；图片下方有 **Page-by-page notes**
- Manage：可选访问口令；登录后在线新增 / 编辑 / 删除，或从 `.md`/`.json` 导入
- 数据存储：本地 D1（SQLite）；不设口令时本地站点公开只读
- **只读分享版**：一条命令把全部复盘打包成可离线双击打开的单文件 HTML（材料图片自动内嵌；若同目录有 `*-full.jpg`，灯箱会使用高清伴图）
- 普通作业同样适配：无分数、无满分、无用时、无材料图都可以保存；无分数不参与均分，无图不显示画廊

> 这份模板不包含任何个人考试数据。要加入内容，请用导入脚本或进入管理页新增。

## 1. 本地运行（推荐，不需要 Cloudflare 账号）

```bash
npm install
npm run db:local          # 建立本地 D1 表（review + session）
npx wrangler dev --port 8787
```

打开 `http://127.0.0.1:8787`。

### 用脚本导入复盘

需先在 `.dev.vars` 设置 `ACCESS_PASSWORD` 并重启本地服务；没有口令时所有写入接口都是只读。

```bash
node scripts/import-review.mjs --file item.json --password "访问口令" --images-dir ./批注图片
```

字段说明见 skill 的 `references/content-format.md`。`--images-dir` 会把文件夹里的材料图按文件名排序复制到 `public/uploads/review-<id>/`，自动生成详情页画廊；也可以之后在 `/admin` 的 “Material images” 文本框中编辑；逐页说明写在 “Page notes” 或通过 `images[].notes` 导入。日常作业没有分数时，`score` / `full_score` 可以留空；没有用时或材料图也都可以留空。可导入 `templates/example-homework.json` 测试无分数作业。

### 开启在线管理

```bash
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars：ACCESS_PASSWORD=你的口令
# 重启 npx wrangler dev --port 8787
```

然后打开 `/admin` 登录。口令只保存在 Worker Secret / 本地 `.dev.vars`，不会进入前端；D1 中只保存会话哈希。登录失败有按 IP 的限流。

## 2. 导出只读完整分享版

```bash
npm run share -- --out share
# 设了口令时：
node scripts/export-share.mjs --password "访问口令" --out share
```

产物 `share/index.html`：

- 单个 HTML 文件，CSS / JS / 全部复盘数据内联，**不依赖网络，可离线双击打开**；
- 保留首页、全部复盘、搜索筛选、每份复盘完整 Markdown 正文、目录、打印样式；
- 移除管理入口、编辑删除按钮；静态数据只读，任何写 API 都返回 `READ_ONLY`；
- 材料画廊缩略图会内嵌为 data URL，单发 `share/index.html` 也能离线看图；如果同目录存在 `*-full.jpg`，导出会给每张图写入 `fullSrc: ./uploads/...-full.jpg`，灯箱加载高清图，此时请把整个 `share/` 文件夹一起发送（或部署 `share/`）。正文若还引用 `public/uploads/` 图片，同样会复制 `share/uploads/`。

每次更新本地库后重新运行导出即可刷新分享版。

## 3. 部署到 Cloudflare Workers（可选，需要账号）

> 本地版和只读分享版都不需要 Cloudflare 账号；只有想公网访问时才需要。

```bash
npx wrangler login          # 或 export CLOUDFLARE_API_TOKEN=...
npx wrangler d1 create study-review-archive-db
# 把输出的 database_id 填进 wrangler.jsonc 的 d1_databases[0].database_id
npm run db:remote
npx wrangler secret put ACCESS_PASSWORD   # 建议设置
npm run deploy
```

部署前检查清单：

- [ ] `wrangler.jsonc` 中 `database_id` 已换成真实 D1 ID
- [ ] 远程迁移已应用（`reviews` 与 `sessions`）
- [ ] 已设置 `ACCESS_PASSWORD`（否则公网站点公开只读）
- [ ] `npm run typecheck` 通过
- [ ] 部署后访问 `/api/auth/status` 确认 `authRequired: true`

## 目录结构

```
study-review-archive/
├── migrations/0001_init.sql     # reviews + sessions
├── public/
│   ├── index.html
│   ├── styles.css
│   ├── app.js                   # 原生 ESM SPA（本地/Worker 模式）
│   ├── favicon.svg
│   ├── _headers                 # CSP / 安全响应头 / noindex
│   ├── vendor/                  # marked + DOMPurify（本地化）
│   └── uploads/                 # 复盘材料图片画廊与正文图片（review-<id>/...）
├── scripts/
│   ├── import-review.mjs        # 导入/更新 JSON
│   └── export-share.mjs         # 导出只读单文件分享版
├── src/index.ts                 # Worker API + 静态资源
├── wrangler.jsonc
├── package.json
└── tsconfig.json
```

## 接口速览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/auth/status` | 是否需要口令、当前是否已登录 |
| POST | `/api/auth/login` | `{ password }`，成功后写入会话 Cookie |
| POST | `/api/auth/logout` | 退出登录 |
| GET | `/api/reviews?q=&subject=&type=` | 列表、搜索、筛选、facets |
| POST | `/api/reviews` | 新增复盘（需本地有写权限；分享版为只读） |
| GET | `/api/reviews/:id` | 单份复盘（含 Markdown 正文） |
| PUT | `/api/reviews/:id` | 更新（需登录） |
| DELETE | `/api/reviews/:id` | 删除（需登录） |

## 技术说明

- 运行时：Cloudflare Workers + Static Assets + D1
- 前端：原生 HTML / CSS / ESM，无构建步骤；分享导出时用 esbuild 打成单文件 IIFE
- Markdown：`marked` 渲染 + `DOMPurify` 清洗
- 安全：HttpOnly / SameSite Cookie、会话哈希、登录限流、CSP、`noindex`
- `wrangler` 固定 `4.61.1` 以兼容 Node 22.15；升级 Node ≥22.19 后可再评估升级
- 兼容日期：`2026-01-28`
