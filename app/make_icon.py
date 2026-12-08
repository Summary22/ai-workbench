#!/usr/bin/env python3
"""生成 AI 工作台的 macOS 图标（深色 + 荧光青柠）。"""
import os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

SIZE = 1024
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "AppIcon.iconset")
os.makedirs(OUT, exist_ok=True)


def rounded_mask(size, radius):
    m = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(m)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=255)
    return m


def font(size):
    for path in (
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/System/Library/Fonts/Supplemental/Arial.ttf",
        "/System/Library/Fonts/SFNS.ttf",
    ):
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# 底板
margin = 64
radius = 210
draw.rounded_rectangle(
    [margin, margin, SIZE - margin, SIZE - margin],
    radius=radius,
    fill=(6, 8, 12, 255),
)

# 细网格
grid = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
gd = ImageDraw.Draw(grid)
step = 96
for x in range(margin, SIZE - margin, step):
    gd.line([(x, margin), (x, SIZE - margin)], fill=(255, 255, 255, 8), width=1)
for y in range(margin, SIZE - margin, step):
    gd.line([(margin, y), (SIZE - margin, y)], fill=(255, 255, 255, 8), width=1)
img = Image.alpha_composite(img, grid)

# 荧光光晕
glow = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([270, 300, 790, 820], outline=(200, 255, 61, 90), width=26)
gd.ellipse([210, 240, 850, 880], outline=(62, 230, 255, 40), width=8)
glow = glow.filter(ImageFilter.GaussianBlur(24))
img = Image.alpha_composite(img, glow)

draw = ImageDraw.Draw(img)
# 主环
draw.arc([300, 330, 760, 790], start=205, end=515, fill=(200, 255, 61, 255), width=34)
# 断口点
draw.ellipse([722, 338, 782, 398], fill=(200, 255, 61, 255))
# 中心 AI
f = font(300)
text = "AI"
bbox = draw.textbbox((0, 0), text, font=f)
w, h = bbox[2] - bbox[0], bbox[3] - bbox[1]
draw.text(((SIZE - w) / 2 - bbox[0], (SIZE - h) / 2 - bbox[1] - 10),
          text, font=f, fill=(233, 238, 247, 255))
# 底部小点
draw.ellipse([480, 820, 544, 884], fill=(62, 230, 255, 235))

# 圆角裁切
mask = rounded_mask(SIZE, radius)
out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
out.paste(img, (0, 0), mask)

# 生成 iconset
for base in (16, 32, 64, 128, 256, 512):
    out.resize((base, base), Image.LANCZOS).save(os.path.join(OUT, f"icon_{base}x{base}.png"))
    out.resize((base * 2, base * 2), Image.LANCZOS).save(os.path.join(OUT, f"icon_{base}x{base}@2x.png"))

out.save(os.path.join(os.path.dirname(OUT), "AppIcon-1024.png"))
print("iconset generated:", OUT)
