"""Build docs/assets/social-card.jpg (1200x630), the image shown when the website is shared.

Run it again after retaking assets/screenshot-light.png:

    python3 scripts/social-card.py . docs/assets/social-card.jpg

Needs Pillow and the Inter fonts (set INTER_DIR if they are not in the default folder).
"""
import os
import sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter

root = sys.argv[1]
out = sys.argv[2]
W, H = 1200, 630
S = 2  # draw at 2x, then downsample for smooth edges
F = os.environ.get('INTER_DIR', '/usr/share/fonts/opentype/inter').rstrip('/') + '/'

bg = Image.new('RGB', (W*S, H*S), '#fbfafd')
d = ImageDraw.Draw(bg)
# soft violet glow behind the screenshot
glow = Image.new('L', (W*S, H*S), 0)
gd = ImageDraw.Draw(glow)
gd.ellipse((560*S, -120*S, 1500*S, 760*S), fill=110)
glow = glow.filter(ImageFilter.GaussianBlur(120*S))
bg.paste(Image.new('RGB', bg.size, '#e4d9fb'), (0, 0), glow)
d = ImageDraw.Draw(bg)

# Screenshot, bleeding off the right edge
shot = Image.open(f'{root}/assets/screenshot-light.png').convert('RGB')
shot = shot.crop((446, 0, shot.width, shot.height))  # skip the file explorer: show the note and the chat
sh_h = 560*S
sh_w = int(shot.width * sh_h / shot.height)
shot = shot.resize((sh_w, sh_h), Image.LANCZOS)
sx, sy = 604*S, 50*S
r = 18*S
mask = Image.new('L', shot.size, 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, sh_w, sh_h), r, fill=255)
shadow = Image.new('L', bg.size, 0)
ImageDraw.Draw(shadow).rounded_rectangle((sx, sy+14*S, sx+sh_w, sy+sh_h+14*S), r, fill=70)
shadow = shadow.filter(ImageFilter.GaussianBlur(26*S))
bg.paste(Image.new('RGB', bg.size, '#3b2a6b'), (0, 0), shadow)
border = Image.new('RGB', (sh_w+2*S, sh_h+2*S), '#d9d1ea')
bmask = Image.new('L', border.size, 0)
ImageDraw.Draw(bmask).rounded_rectangle((0, 0, border.width, border.height), r+S, fill=255)
bg.paste(border, (sx-S, sy-S), bmask)
bg.paste(shot, (sx, sy), mask)

d = ImageDraw.Draw(bg)
# Logo + wordmark
logo = Image.open(f'{root}/assets/logo-hero.png').convert('RGBA')
lh = 52*S
logo = logo.resize((int(logo.width*lh/logo.height), lh), Image.LANCZOS)
bg.paste(logo, (64*S, 62*S), logo)
d.text((64*S + logo.width + 14*S, 62*S + lh//2), 'Antidian', font=ImageFont.truetype(F+'Inter-SemiBold.otf', 34*S), fill='#1c1826', anchor='lm')

# Headline
hf = ImageFont.truetype(F+'InterDisplay-Bold.otf', 70*S)
y = 176*S
for line in ['Free AI agent', 'for Obsidian']:
    d.text((60*S, y), line, font=hf, fill='#1c1826')
    y += 82*S

# Subline
sf = ImageFont.truetype(F+'Inter-Medium.otf', 27*S)
y += 20*S
for line in ['Powered by Gemini and', 'Google Antigravity.']:
    d.text((64*S, y), line, font=sf, fill='#5a5469')
    y += 38*S

# Proof points
pf = ImageFont.truetype(F+'Inter-SemiBold.otf', 19*S)
y += 34*S
x = 64*S
for label in ['Review every edit', 'Undo anytime', 'No API key']:
    tw = d.textlength(label, font=pf)
    pad = 14*S
    d.rounded_rectangle((x, y, x+tw+2*pad, y+40*S), 20*S, fill='#ebe4fc')
    d.text((x+pad, y+20*S), label, font=pf, fill='#5a2bcb', anchor='lm')
    x += tw + 2*pad + 8*S

img = bg.resize((W, H), Image.LANCZOS)
img.save(out, 'JPEG', quality=88, optimize=True, progressive=True)
print(out, img.size)
