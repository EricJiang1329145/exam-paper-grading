# -*- coding: utf-8 -*-
from PIL import Image, ImageDraw, ImageFont
import math, os

WORK = os.environ.get('ANNOTATE_WORK', os.path.join(os.getcwd(), '_work'))
PAGES = os.environ.get('ANNOTATE_PAGES', os.path.join(WORK, 'pages300'))

# ---------- palette ----------
INK = (42, 42, 42)
GREY = (105, 105, 105)
LIGHTGREY = (225, 220, 210)
PAPER = (255, 252, 244)
PAPER2 = (255, 255, 252)
RED = (183, 42, 36)
RED_BG = (253, 234, 231)
GREEN = (21, 120, 70)
GREEN_BG = (230, 246, 236)
BLUE = (28, 83, 155)
BLUE_BG = (231, 241, 252)
AMBER = (176, 98, 16)
AMBER_BG = (255, 243, 222)
TEAL = (14, 112, 108)
TEAL_BG = (227, 245, 242)
PURPLE = (102, 58, 150)
PURPLE_BG = (242, 235, 251)
NAVY = (22, 46, 74)

FONT_BODY = os.environ.get('FONT_BODY', '/System/Library/Fonts/Hiragino Sans GB.ttc')
FONT_ARIAL = os.environ.get('FONT_ARIAL', '/System/Library/Fonts/Supplemental/Arial Unicode.ttf')
FONT_SERIF = os.environ.get('FONT_SERIF', '/System/Library/Fonts/Supplemental/Songti.ttc')

_font_cache = {}
def font(path, size, index=0):
    key = (path, size, index)
    if key not in _font_cache:
        _font_cache[key] = ImageFont.truetype(path, size, index=index)
    return _font_cache[key]

def body(size): return font(FONT_BODY, size, 0)
def bold(size): return font(FONT_BODY, size, 2)
def serif(size, weight='bold'):
    # songti: index 1 bold, 6 regular
    return font(FONT_SERIF, size, 1 if weight == 'bold' else 6)
def fallback(size): return font(FONT_ARIAL, size, 0)

SPECIAL = set('²³⇒✓✗−')
def _char_font(ch, primary, size):
    if ch in SPECIAL:
        return fallback(size)
    return primary

def mixed_len(text, primary, size):
    total = 0.0
    for ch in text:
        f = _char_font(ch, primary, size)
        total += f.getlength(ch)
    return total

def mixed_draw(draw, xy, text, primary, size, fill, anchor_top=True):
    x, y = xy
    # group runs by font
    runs = []
    cur_f = None
    cur = ''
    for ch in text:
        f = _char_font(ch, primary, size)
        if f is not cur_f:
            if cur:
                runs.append((cur_f, cur))
            cur_f = f; cur = ch
        else:
            cur += ch
    if cur:
        runs.append((cur_f, cur))
    for f, run in runs:
        draw.text((x, y), run, font=f, fill=fill)
        x += f.getlength(run)
    return x

def _is_cjk(ch):
    o = ord(ch)
    return (0x4E00 <= o <= 0x9FFF) or (0x3400 <= o <= 0x4DBF) or (0x3000 <= o <= 0x303F) or (0xFF00 <= o <= 0xFFEF)

_CJK_PUNCT = set('，。；：、！？（）【】《》“”‘’『』「」〈〉')
_BREAK_AFTER = set('，。；：、！？）】》”’〉」』')
_CHINESE_PUNCT = set('，。；：、！？（）【】《》“”‘’『』「」〈〉')
_OPEN_QUOTES = set('“‘（【《〈「『')

def _tokens(para):
    toks = []
    cur = ''
    for ch in para:
        if ch.isspace():
            if cur:
                toks.append(cur); cur = ''
            toks.append(' ')
        elif _is_cjk(ch) or ch in _CHINESE_PUNCT:
            if cur:
                toks.append(cur); cur = ''
            toks.append(ch)
        else:
            cur += ch
    if cur:
        toks.append(cur)
    return toks

def wrap_mixed(draw, text, primary, size, max_width):
    """Wrap mixed Chinese/Latin text, keep formula runs together, avoid leading punctuation, and keep opening quotes with the next token."""
    lines = []
    for para in text.split('\n'):
        if para == '':
            lines.append('')
            continue
        cur = ''
        cur_w = 0.0
        pending = ''
        for tok in _tokens(para):
            if tok in _OPEN_QUOTES:
                pending += tok
                continue
            if pending:
                tok = pending + tok
                pending = ''
            tw = mixed_len(tok, primary, size)
            if tok == ' ' and cur == '':
                continue
            if cur and cur_w + tw > max_width:
                if tok in _BREAK_AFTER or tok == ' ':
                    if tok != ' ':
                        cur += tok
                    lines.append(cur)
                    cur = ''; cur_w = 0.0
                    continue
                lines.append(cur)
                cur = ''; cur_w = 0.0
            if not cur and tw > max_width:
                for ch in tok:
                    cw = mixed_len(ch, primary, size)
                    if cur and cur_w + cw > max_width:
                        lines.append(cur); cur = ch; cur_w = cw
                    else:
                        cur += ch; cur_w += cw
                continue
            cur += tok; cur_w += tw
        if pending:
            cur += pending
        if cur:
            lines.append(cur)
    return lines

def measure_text_block(draw, text, primary, size, max_width, line_h):
    lines = wrap_mixed(draw, text, primary, size, max_width)
    return lines, len(lines) * line_h

def draw_text_block(draw, x, y, text, primary, size, fill, max_width, line_h):
    lines = wrap_mixed(draw, text, primary, size, max_width)
    for i, line in enumerate(lines):
        if line:
            mixed_draw(draw, (x, y + i * line_h), line, primary, size, fill)
    return len(lines) * line_h

# ---------- geometric / pen marks ----------
def check(draw, x, y, s=30, color=GREEN, width=8):
    pts = [(x, y + 0.55*s), (x + 0.34*s, y + 0.88*s), (x + s, y + 0.08*s)]
    draw.line(pts, fill=color, width=width, joint='curve')

def cross(draw, x, y, s=28, color=RED, width=7):
    draw.line([(x, y), (x+s, y+s)], fill=color, width=width)
    draw.line([(x+s, y), (x, y+s)], fill=color, width=width)

KIND = {
    'ok':   (GREEN, GREEN_BG),
    'full': (GREEN, GREEN_BG),
    'bad':  (RED, RED_BG),
    'part': (AMBER, AMBER_BG),
    'info': (BLUE, BLUE_BG),
    'time': (BLUE, BLUE_BG),
    'neutral': (GREY, (245,245,245)),
}

def badge(draw, x, y, text, kind='ok', size=29, padx=14, pady=8, radius=13):
    color, bg = KIND.get(kind, KIND['neutral'])
    f = bold(size)
    w = mixed_len(text, f, size)
    W = int(w + 2*padx); H = size + 2*pady + 4
    draw.rounded_rectangle([x, y, x+W, y+H], radius=radius, fill=bg, outline=color, width=4)
    mixed_draw(draw, (x+padx, y+pady-1), text, f, size, color)
    return (x, y, x+W, y+H)

def pill(draw, x, y, text, kind='info', size=25, padx=14, pady=8, radius=18, outline=True, bold_font=True):
    color, bg = KIND.get(kind, KIND['neutral'])
    f = bold(size) if bold_font else body(size)
    w = mixed_len(text, f, size)
    W = int(w + 2*padx); H = size + 2*pady + 4
    draw.rounded_rectangle([x, y, x+W, y+H], radius=radius, fill=bg,
                           outline=color if outline else None, width=3 if outline else 0)
    mixed_draw(draw, (x+padx, y+pady-1), text, f, size, color)
    return (x, y, x+W, y+H)

def box_highlight(draw, box, color=BLUE, width=6, radius=16, fill=None):
    if fill is not None:
        draw.rounded_rectangle(box, radius=radius, fill=fill)
    draw.rounded_rectangle(box, radius=radius, outline=color, width=width)

def underline(draw, x0, y0, x1, y1, color=RED, width=6):
    draw.line([(x0,y0),(x1,y1)], fill=color, width=width)

# ---------- band layout ----------
HEADER_H = 128

def header(draw, x, y, W, title, subtitle, score_text=None, score_kind='ok', tag='批注版'):
    # small tag
    pill(draw, x, y, tag, kind='bad', size=22, padx=14, pady=6, radius=10)
    # title
    f = serif(46, 'bold')
    draw.text((x+130, y-2), title, font=f, fill=INK)
    # subtitle
    body_f = body(26)
    mixed_draw(draw, (x+2, y+70), subtitle, body_f, 26, GREY)
    if score_text:
        # right aligned score badge
        fs = bold(30)
        tw = mixed_len(score_text, fs, 30)
        bw = int(tw + 34)
        bx = x + W - bw
        badge(draw, bx, y+6, score_text, kind=score_kind, size=30, padx=17, pady=10, radius=16)

def measure_card(draw, card, width, title_size=30, body_size=25, pad=22, title_lh=41, body_lh=36, gap=10):
    inner = width - 2*pad - 12
    title = card.get('title', '')
    bodytxt = card.get('body', '')
    tf = bold(title_size)
    bf = body(body_size)
    tlines = wrap_mixed(draw, title, tf, title_size, inner)
    blines = wrap_mixed(draw, bodytxt, bf, body_size, inner)
    h = pad + len(tlines)*title_lh + gap + len(blines)*body_lh + pad
    return int(h)

def draw_card(draw, x, y, w, h, card, title_size=30, body_size=25, pad=22, title_lh=41, body_lh=36, gap=10):
    kind = card.get('kind', 'neutral')
    color, bg = KIND.get(kind, KIND['neutral'])
    # soft background
    fill = card.get('fill', PAPER2)
    draw.rounded_rectangle([x, y, x+w, y+h], radius=18, fill=fill, outline=(222,213,197), width=2)
    # accent bar
    draw.rounded_rectangle([x+10, y+16, x+16, y+h-16], radius=4, fill=color)
    inner_x = x + pad + 12
    inner_w = w - 2*pad - 12
    tf = bold(title_size)
    tlines = wrap_mixed(draw, card.get('title',''), tf, title_size, inner_w)
    ty = y + pad - 3
    for i, line in enumerate(tlines):
        mixed_draw(draw, (inner_x, ty + i*title_lh), line, tf, title_size, color)
    by = ty + len(tlines)*title_lh + gap
    bf = body(body_size)
    blines = wrap_mixed(draw, card.get('body',''), bf, body_size, inner_w)
    for i, line in enumerate(blines):
        if line:
            mixed_draw(draw, (inner_x, by + i*body_lh), line, bf, body_size, INK)

def layout_cards(draw, cards, x, y, W, cols=2, gap=24, **kw):
    col_w = (W - gap*(cols-1)) / cols
    heights = [measure_card(draw, c, col_w, **kw) for c in cards]
    # row heights
    rows = []
    for i in range(0, len(cards), cols):
        row_idx = list(range(i, min(i+cols, len(cards))))
        rows.append((row_idx, max(heights[j] for j in row_idx)))
    def draw_all(d):
        yy = y
        for idxs, rh in rows:
            for k, j in enumerate(idxs):
                cw = col_w if isinstance(col_w, float) else col_w
                x0 = x + k*(col_w+gap)
                draw_card(d, x0, yy, col_w, rh, cards[j], **kw)
            yy += rh + gap
        return yy - y - gap
    total = sum(rh for _, rh in rows) + gap*(len(rows)-1)
    return int(total), draw_all

def full_strip(draw, x, y, W, title, text, kind='info', title_size=29, body_size=25):
    card = {'title': title, 'body': text, 'kind': kind}
    h = measure_card(draw, card, W, title_size=title_size, body_size=body_size, pad=22)
    draw_card(draw, x, y, W, h, card, title_size=title_size, body_size=body_size, pad=22)
    return h

def add_band(base, band_h, bg=PAPER):
    w, h = base.size
    out = Image.new('RGB', (w, h+band_h), bg)
    out.paste(base, (0,0))
    d = ImageDraw.Draw(out)
    # divider
    d.line([(0,h),(w,h)], fill=(205,185,155), width=3)
    d.rectangle([0,h,w,h+8], fill=(205,185,155))
    return out, d, h

# load pages
def load_page(n):
    return Image.open(f'{PAGES}/page-{n:02d}.png').convert('RGB')
