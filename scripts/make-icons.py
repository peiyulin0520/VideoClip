"""產生 PWA 圖示（自繪：深色底＋粉紅播放三角＋時間軸條，不使用任何第三方圖案）。
用法：python3 -I scripts/make-icons.py public/icons
"""
import sys, os
from PIL import Image, ImageDraw

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
BG, PINK, WHITE = (17, 17, 17), (255, 77, 141), (244, 244, 244)
PANEL = (34, 34, 34)

def hexrgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))

def darker(c, k=0.86):
    return tuple(int(v * k) for v in c)

# 主題版桌面圖示（跟 src/ui/theme.ts 的 THEMES[].colors 對得上：底＝第 1 色、面板＝第 2 色、重點色＝第 4 色）
THEMES = {
    'mono': ('#ffffff', '#ececec', '#111111', '#cfcfcf'),
    'fresh': ('#f4fbf9', '#e3f3f0', '#0b7f72', None),
    'warm': ('#f6f0e6', '#efe5d6', '#b8553a', None),
}

def draw(size, pad, bg=BG, panel=PANEL, accent=PINK, track=WHITE):
    S = size * 4  # 超取樣
    im = Image.new('RGB', (S, S), bg)
    d = ImageDraw.Draw(im)
    p = int(S * pad)
    inner = S - 2 * p
    d.rounded_rectangle([p, p, S - p, S - p], radius=int(inner * 0.22), fill=panel)
    PINK = accent
    WHITE = track
    # 播放三角
    cx, cy = S * 0.5, S * 0.44
    r = inner * 0.22
    d.polygon([(cx - r * 0.8, cy - r), (cx - r * 0.8, cy + r), (cx + r * 1.1, cy)], fill=PINK)
    # 時間軸條
    y0 = S * 0.70
    h = inner * 0.07
    x0 = p + inner * 0.16
    d.rounded_rectangle([x0, y0, x0 + inner * 0.68, y0 + h], radius=h / 2, fill=WHITE)
    d.rounded_rectangle([x0, y0, x0 + inner * 0.34, y0 + h], radius=h / 2, fill=PINK)
    return im.resize((size, size), Image.LANCZOS)

draw(192, 0.06).save(os.path.join(out, 'icon-192.png'))
draw(512, 0.06).save(os.path.join(out, 'icon-512.png'))
draw(512, 0.20).save(os.path.join(out, 'icon-maskable-512.png'))   # maskable：內容放在安全區內
draw(180, 0.0).save(os.path.join(out, 'apple-touch-icon.png'))
draw(64, 0.04).save(os.path.join(out, 'favicon.png'))
for name, (bg, panel, accent, track) in THEMES.items():
    pn = hexrgb(panel)
    draw(180, 0.0, hexrgb(bg), pn, hexrgb(accent), hexrgb(track) if track else darker(pn)).save(
        os.path.join(out, f'apple-touch-icon-{name}.png')
    )
print('ok')
