"""Render the static social card from the shelf's own fonts and trinkets."""
from pathlib import Path
import random

from PIL import Image, ImageDraw, ImageFont

root = Path(__file__).resolve().parents[1] / 'public'
random.seed(16)
canvas = Image.new('RGB', (1200, 630), '#f7f4ee')
draw = ImageDraw.Draw(canvas)
for _ in range(2800):
    x, y = random.randrange(1200), random.randrange(630)
    draw.point((x, y), fill=random.choice(['#f3eee7', '#f8f6f1', '#f4f0e9']))
draw.rectangle((25, 25, 1174, 604), outline='#d3c5b7', width=2)
draw.line((44, 45, 1156, 45), fill='#e4d9cd', width=1)
draw.line((44, 584, 1156, 584), fill='#e4d9cd', width=1)

serif = root / 'fonts' / 'IMFellDWPica-Regular.ttf'
title_font = ImageFont.truetype(str(root / 'fonts' / 'Lovers in New York.otf'), 68)
script_font = ImageFont.truetype(str(root / 'fonts' / 'Wisteria Tale.otf'), 38)
small = ImageFont.truetype(str(serif), 18)
spine_font = ImageFont.truetype(str(serif), 18)

def centered(text, font, y, color):
    box = draw.textbbox((0, 0), text, font=font)
    draw.text(((1200 - (box[2] - box[0])) / 2 - box[0], y - box[1]), text, font=font, fill=color)

centered('A PERSONAL COLLECTION OF STORIES TO COME', small, 71, '#8b7869')
centered('TBR Shelf', title_font, 101, '#292421')
centered('for the books you can’t wait to read', script_font, 282, '#78364c')

def trinket(name, x, bottom, max_w, max_h):
    img = Image.open(root / 'trinkets' / f'{name}.png').convert('RGBA')
    bounds = img.getchannel('A').getbbox()
    if bounds: img = img.crop(bounds)
    img.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
    canvas.paste(img, (x, bottom - img.height), img)

books = [
    (208, 77, 188, '#b56756', 'STORIES'), (285, 65, 159, '#6e394a', 'FOR LATER'),
    (351, 74, 201, '#4f654f', 'FANTASY'), (427, 62, 172, '#bd8e8a', 'MYSTERY'),
    (653, 66, 164, '#53677a', 'FOLKLORE'), (720, 82, 206, '#bb7758', 'ADVENTURE'),
    (804, 69, 178, '#d3b47c', 'ROMANCE'), (875, 73, 191, '#744954', 'MORE STORIES'),
]
for x, width, height, color, label in books:
    top, bottom = 535 - height, 535
    draw.rounded_rectangle((x, top, x + width, bottom), radius=3, fill=color, outline='#6e574b', width=1)
    draw.rectangle((x + 7, top + 8, x + width - 8, bottom - 8), outline='#e1c7a4', width=1)
    cx, cy = x + width // 2, top + 22
    for dx, dy in ((0, 6), (6, 0), (4, 4), (4, -4)):
        draw.line((cx - dx, cy - dy, cx + dx, cy + dy), fill='#f3e3ce', width=1)
    label_layer = Image.new('RGBA', (height - 50, width - 12))
    label_draw = ImageDraw.Draw(label_layer)
    label_draw.text((8, (width - 12) / 2), label, font=spine_font, fill='#f8ebd9', anchor='lm')
    label_layer = label_layer.rotate(270, expand=True)
    canvas.paste(label_layer, (x + 6, top + 44), label_layer)

trinket('candle-pink', 130, 535, 72, 195)
trinket('mushrooms', 500, 535, 150, 120)
trinket('apple', 955, 535, 80, 78)
trinket('star', 1040, 534, 54, 75)
draw.rectangle((100, 535, 1100, 545), fill='#b9755e')
draw.line((100, 536, 1100, 536), fill='#e0aa8d', width=2)
centered('tbrshelf.vercel.app', small, 558, '#8b7869')
canvas.save(root / 'social-preview.png', optimize=True)
