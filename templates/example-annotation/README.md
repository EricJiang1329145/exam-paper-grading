# 批注版工具库（示例版式）

`annotate_lib.py` 是本次「试卷 4 页 + 答题卡 2 页」批注版用到的通用版式库：PIL 画布、字体回退、徽章/胶囊、绿勾红叉、红蓝框、卡片与底部批注栏。

它不是“输入 PDF 就自动出批注”的黑盒生成器。要生成新的批注版，仍需按 `SKILL.md` 的流程：

1. 先识别页型、逐题批改、提取时间标记与草稿证据；
2. 把你自己的逐题结论写进卡片数据；
3. 用本库的 `badge / pill / box_highlight / draw_card / layout_cards / add_band` 组合每页；
4. 直接在原卷上画核对/得分/时间/错误标记，在原页空白区或底部批注栏放详细点评；
5. 逐页检查遮挡，再合并 PDF。

## 依赖与路径

```bash
pip install pillow
```

默认字体为 macOS 自带路径（Hiragino Sans GB / Songti SC / Arial Unicode）；其他系统可用环境变量覆盖：

```bash
export FONT_BODY=/path/to/CJK-sans.ttc
export FONT_SERIF=/path/to/CJK-serif.ttc
export FONT_ARIAL=/path/to/Unicode-fallback.ttf
export ANNOTATE_WORK=/path/to/_work          # 内含 pages300/page-01.png ...
export ANNOTATE_PAGES=/path/to/_work/pages300
```

源页建议以 250dpi 渲染为 `page-01.png` ...；输出页按“试卷页 + 答题卡页”顺序命名。

## 最小示例

```python
import sys
sys.path.insert(0, "templates/example-annotation")
from PIL import Image, ImageDraw
from annotate_lib import *

im = load_page(1)
d = ImageDraw.Draw(im)
badge(d, 18, 205, "✓ 5/5", kind="ok", size=26, padx=10, pady=7)
box_highlight(d, (232, 392, 492, 492), color=RED, width=7)
pill(d, 520, 432, "应为 (-24,16)", kind="bad", size=25)
im.save("page-01-annotated.png")

# 底部批注栏
base = load_page(2)
cards = [
    {"title": "Q7 | 对 5/5", "kind": "ok", "body": "答案与关键步骤……"},
    {"title": "Q8 | 对 5/5", "kind": "ok", "body": "关键思路与时间……"},
]
out, d2, y0 = add_band(base, 700)
header(d2, 60, y0 + 28, out.width - 120, "第 2 页批注 | Q7–Q8", "用时/得分一句话")
_, draw_all = layout_cards(d2, cards, 60, y0 + 128, out.width - 120, cols=2, gap=24)
draw_all()
out.save("page-02-annotated.png")
```

完整时间线、草稿 X 光面板的最终效果见本 skill 的本次交付示例；如果要复刻，请把 `draw_timeline` / `draw_scratch_panel` 的逻辑按你的数据改写。
