# exam-paper-grading · 全学科批改、复盘与学习档案

一个给 DeepSeek Harness（DSH）用的可复用 Skill Bundle：把一份扫描试卷 / 答题卡 / 普通作业 / 过程稿，变成 **去水印原卷（如有）+ 批改与反馈 + 批注版 PDF/PNG + 时间线/草稿习惯复盘 + 可搜索的本地复盘网页 + 只读离线分享版**。

**核心不是给答案，而是可解释的评分、可读的批注、可复用的复盘。**

## 它能做什么

- **全学科、全作业形态**：周测、周末作业、日常作业、课后作业、课堂练习、月考、期中/期末、假期作业、专题训练、限时训练、项目/实践作业。网页不假设材料一定是试卷。
- **去水印原卷**：优先移除 PDF 中独立的二维码图片 XObject 与文字对象，不重压缩主扫描图。
- **批改与评分**：客观题精确核对；主观题按步骤估分区间；逐题卡、总分/模块分表；分数合计自洽。
- **批改版批注**：原页红框/绿勾/得分徽章、时间标记蓝框、每页题卡与页脚结论；批改版 PDF 输出页型由用户指定，草稿/参考答案默认不进成品。
- **草稿/过程页批注（可选）**：即使草稿不进入批改版 PDF，也可以另做批注版挂到网页画廊，框出题号缺失、时间戳、错误回验点、空白区等。
- **时间线复盘**：把卷面“剩余时间”换算成已用时间，按题号区间统计用时/分值/得分/每分钟得分。
- **草稿习惯 X 光**：题号与分区、书写密度、图形标注、自检回验、时间记录、情绪与止损动作；结论用可见证据说话。
- **复盘网页（本地优先）**：Cloudflare Workers + D1 的本地应用；**全英文界面**；首页统计、全部复盘、搜索/科目/类型筛选、Markdown 详情、自动目录、打印样式；**复盘材料图片画廊 + 灯箱大图，支持放大/缩小/重置/原图、拖动与双指缩放**；画廊下方显示 **Page-by-page notes**（图片只保留直接批改痕迹，逐页说明以网页文字展示）；画册支持缩略图 + `*-full.jpg` 高清伴图；可选访问口令与 `/admin` 管理。
- **普通作业同样适配**：没有分数、满分、用时或答题卡也可以保存和展示；无分数不参与均分，无材料图不显示画廊；画廊标题按类型自适应（Homework pages & annotations / Marked papers & scratch work / Source materials & annotations）。
- **只读离线分享版**：一条命令打成单文件 HTML，双击即可离线打开；保留全部阅读内容与图片画廊，隐藏管理入口、写接口全部 `READ_ONLY`。

## 安装为 DSH Skill

仓库根目录就是 skill bundle，`SKILL.md` 在根目录：

```bash
# 安装到当前用户（推荐）
git clone https://github.com/EricJiang1329145/exam-paper-grading.git ~/.dsh/skills/exam-paper-grading

# 或者安装到某个项目
git clone https://github.com/EricJiang1329145/exam-paper-grading.git <项目>/.dsh/skills/exam-paper-grading
```

安装后重启/刷新 DeepSeek Harness，即可在 Skill 目录看到 `exam-paper-grading`。DSH 需要启用文件系统 skill provider（例如 `dsh-skill-filesystem` + `dsh-tool-skill`）。也可以在 DSH 里直接说“用 exam-paper-grading 这个 skill 批改这份试卷 / 作业”。

> 不想 clone 也可以下载本仓库 ZIP，解压后保证 `~/.dsh/skills/exam-paper-grading/SKILL.md` 存在即可。不要把 `SKILL.md` 直接散放在 `skills/` 根目录下。

## 快速使用

安装后，把试卷/答题卡/作业 PDF 或图片交给 DSH，并描述你想要的输出范围，例如：

> 用 exam-paper-grading：批改这份数学作业，去水印，输出“试卷 4 页 + 答题卡 2 页”的批注版 PDF/PNG，保留逐题卡、时间线和草稿习惯复盘；草稿页另做批注版挂到复盘网页；再把这次复盘导入本地复盘网页。

也可以直接处理一份日常作业：

> 用 exam-paper-grading：批改这份物理日常作业，输出批注版 PDF；把原页和过程稿挂到网页，分数留空，按完成度和错因复盘。

### 生成个人复盘网页

```bash
cd ~/.dsh/skills/exam-paper-grading
node scripts/setup-archive.mjs --target ./我的复盘库
cd 我的复盘库
npm install
npm run db:local
printf 'ACCESS_PASSWORD=换成长口令\n' > .dev.vars
npm run dev -- --port 8787
```

打开 <http://127.0.0.1:8787>；在 `/admin` 登录后新增/编辑，或用导入脚本：

```bash
node scripts/import-review.mjs --file item.json --password "访问口令" --images-dir ./批注图片
```

`--images-dir` 会把材料图按文件名排序复制到 `public/uploads/review-<id>/`，自动生成详情页画廊。字段说明见 [`references/content-format.md`](references/content-format.md)。普通作业没有分数时把 `score` / `full_score` 留空即可。

### 导出只读完整分享版

```bash
npm run share -- --out share
# 设了口令时：
node scripts/export-share.mjs --password "访问口令" --out share
```

产物是 `share/index.html` 单文件；材料图会内嵌为 data URL，单发 HTML 也能离线查看画廊。若正文 Markdown 还引用了 `public/uploads/` 图片，请把整个 `share/` 文件夹一起发送。也可以把 `share/` 发布到 Cloudflare Pages，得到无需登录的只读在线版。

## 目录结构

```text
exam-paper-grading/
├── SKILL.md                         # DSH skill 入口与标准工作流
├── references/
│   ├── grading-sop.md               # 批改、去水印、批注、时间线、草稿复盘规范
│   ├── archive-web.md               # 本地复盘网页、导入、分享、可选 Cloudflare 部署
│   └── content-format.md            # 复盘 Markdown 与 JSON 字段
├── templates/
│   ├── archive-app/                 # 可复制的本地复盘网页应用（Workers + D1）
│   ├── example-review.json          # 无个人数据的考试复盘示例
│   ├── example-homework.json        # 无个人数据的普通作业示例（无分数）
│   └── example-annotation/          # 批注版式工具库 annotate_lib.py
├── scripts/setup-archive.mjs        # 创建个人复盘库
└── examples/share-demo/             # 只读分享版示例
```

## 说明

- 本仓库不包含任何个人试卷扫描件、作业内容、成绩或姓名；模板与示例使用匿名/虚拟数据。
- 本地网页与只读分享版都不需要 Cloudflare 账号；只有部署公网时才需要。
- 批注工具库依赖 Pillow；本地网页模板主要依赖 Node.js（建议 22.x）与 Wrangler 4.61.1。
- 估分是参考性估分，不是官方分数；有评分细则时以细则为准。

## License

[MIT](LICENSE)
