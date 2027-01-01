# 复盘内容与 JSON 数据格式

适用于全学科作业/试卷。下面是一份逻辑完整的复盘建议结构；没有考试分数的日常作业可删去分数栏，用“完成度/正确率/错因”替代。

## 1. 复盘 Markdown 建议结构

```markdown
## 0. 结论速览
- 估分/正确率：
- 最可惜的丢分：
- 最大的问题：
- 一句话行动：

## 1. 成绩单 / 完成度
| 模块 | 得分/完成 | 满分 | 备注 |
|---|---:|---:|---|

## 2. 逐题批改
### Q1（5分）｜得 5/5
- 我的答案：
- 标准答案：
- 判分依据：
- 错因/亮点：
- 下次动作：

## 3. 错因归类
| 类型 | 题号 | 证据 | 下次动作 |

## 4. 时间线与草稿习惯（有标记/草稿时写）
- 原始时间标记：
- 已用/剩余换算：
- 草稿页证据：
- 结论：

## 5. 行动清单
1. ...
2. ...
```

## 2. 导入 JSON 示例

```json
{
  "title": "数学周测：函数与导数",
  "subject": "数学",
  "paper_type": "周测",
  "date": "2027-01-05",
  "score": 128.5,
  "full_score": 150,
  "duration_min": 90,
  "summary": "估分 128.5/150；前 60 分钟节奏正常，最后 20 分钟卡在导数第二问，最后两步没写完。",
  "tags": ["数学", "周测", "函数", "时间分配"],
  "content_md": "## 0. 结论速览\n- ..."
}
```

### 非考试作业（无分数）示例

```json
{
  "title": "物理日常作业：牛顿第二定律图像题",
  "subject": "物理",
  "paper_type": "日常作业",
  "date": "2027-01-06",
  "score": null,
  "full_score": null,
  "duration_min": 35,
  "summary": "完成度 8/10；图像斜率意义会，连接体受力分析漏了支持力。",
  "tags": ["物理", "日常作业", "受力分析"],
  "content_md": "## 完成度\n- 10 题中 8 题完整...\n\n## 错题\n..."
}
```

## 3. 字段约定

- `paper_type` 是自由文本，但建议使用统一词表：`周测`、`周末作业`、`日常作业`、`课后作业`、`课堂练习`、`项目 / 实践作业`、`月考`、`期中`、`期末`、`假期作业`、`专题训练`、`限时训练`、`其他`。网页 UI 为英文，但内容字段可中文；画廊标题按类型自适应：作业/练习类→“Homework pages & annotations”，考试类→“Marked papers & scratch work”，其他→“Source materials & annotations”。
- `score` / `full_score` 要么同时填，要么同时留空；只填得分不填满分时页面显示“128.5 pts”，不计算得分率。
- 非限时作业可把 `duration_min` 留空；有“实际投入时间”时再填。
- `tags` 用于搜索和卡片标签，建议 3–8 个。
- 正文里的表格、标题、引用、代码块会由 marked 渲染，DOMPurify 清洗后显示。
- 复盘材料图片请放进 `images` 数组（最多 30 张）：可以是作业原页、试卷、答题卡、过程稿或草稿批注图，例如 `[{ "src": "/uploads/review-1/01-exam-page-1.jpg", "caption": "Exam page 1 · marked", "notes": "### Q1–Q6\n- ..." }]`；`notes` 是可选的逐页 Markdown 说明，显示在网页画廊下方的 **Page-by-page notes**（最多 6000 字符）。用导入脚本的 `--images-dir ./批注图片` 会自动复制到 `public/uploads/review-<id>/` 并写入 `images`。
- 普通作业也可以没有 `images`、没有 `score`、没有 `duration_min`；网页会显示“Not scored/—”，不显示空画廊。草稿 / 过程页可以单独做批注版后挂到 `images`，不必进批改版 PDF。
- 正文里的图片请放 `public/uploads/` 并用相对路径 `./uploads/...`；导出分享版时会被一起打包。

## 4. 已有示例

`templates/example-review.json` 是一份可直接导入的示例（没有引用任何个人考试数据）。先把 target 复盘库启动，再：

```bash
node scripts/import-review.mjs --file templates/example-review.json --password "访问口令" --images-dir ./批注图片
```
