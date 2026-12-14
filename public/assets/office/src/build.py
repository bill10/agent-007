"""Builds public/assets/office/ from the generated images.

The images come from the prompts here, one Codex image-generation run each
(run.sh <name> [second reference image]); prompts.py writes the first set:
  room: bg.txt, then room_step2_lower.txt with the result as second reference,
        then room_step3_deeper.txt with that result -> room-src.png
  sky.txt -> sky.png, kit.txt -> kit.png
  char.txt (the first person) -> char0.png; char1..5.txt with char0.png as
        second reference -> char1..5.png
Run in the folder holding those PNGs:  python3 build.py <out dir>
Then  python3 lower.py <out dir>  (which puts meeting.jpg in, meeting.py, makes
the back wall flat, wall.py, and cuts out lounge.png) and  python3 surround.py <out dir>.
The desk in that kit had a privacy screen: desk.py takes it off.
The kit's item boxes come from `cut.py boxes kit.png`.
"""
import subprocess, sys
from PIL import Image, ImageOps
import numpy as np
from scipy import ndimage

out = sys.argv[1].rstrip('/') + '/'

# The room: window panes (large magenta areas near the top) become holes in a
# frame overlay; in the room picture itself they are painted over.
a = np.asarray(Image.open('room-src.png').convert('RGB')).astype(int)
r, g, b = a[..., 0], a[..., 1], a[..., 2]
mag = (r - g > 40) & (b - g > 40) & (abs(r - b) < 110)
lab, n = ndimage.label(mag)
panes = np.zeros_like(mag)
for i, sl in enumerate(ndimage.find_objects(lab), 1):
    if (lab[sl] == i).sum() > 2000 and sl[0].start < 300:
        panes |= lab == i
panes = ndimage.binary_dilation(panes, iterations=2)   # eat the pink fringe
ys, xs = np.where(panes)
x0, y0, x1, y1 = xs.min() - 6, ys.min() - 6, xs.max() + 7, ys.max() + 7
print('WIN', x0, y0, x1 - x0, y1 - y0)                  # goes into index.html as WIN
Image.fromarray(np.dstack([a.astype(np.uint8), np.where(panes, 0, 255).astype(np.uint8)]), 'RGBA').crop((x0, y0, x1, y1)).save(out + 'window.png', optimize=True)
room = a.copy().astype(np.uint8); room[panes] = (40, 60, 120)
Image.fromarray(room).save(out + 'room.jpg', quality=90, subsampling=0, optimize=True)

# The skies: four stacked strips, each tiled mirrored to the window's width.
W, H = x1 - x0, y1 - y0
sky = Image.open('sky.png').convert('RGB'); q = sky.height / 4
for i, name in enumerate(['dawn', 'day', 'evening', 'night']):
    s = sky.crop((0, round(i * q) + 6, sky.width, round((i + 1) * q) - 6))
    s = s.resize((round(s.width * 0.6), round(s.height * 0.6)), Image.LANCZOS)
    s = s.crop((0, s.height - H - 8, s.width, s.height))
    strip = Image.new('RGB', (W + 8, H + 8)); x = j = 0
    while x < strip.width:
        strip.paste(s if j % 2 == 0 else ImageOps.mirror(s), (x, 0)); x += s.width; j += 1
    strip.save(out + 'sky_%s.jpg' % name, quality=88)

# The desk kit and the six people, scaled once to the room picture's scale.
cut = lambda *args: subprocess.run([sys.executable, 'cut.py', *map(str, args)], check=True)
cut('item', 'kit.png', '112,193,593,410', out + 'desk.png', 0.34)
subprocess.run([sys.executable, 'desk.py', out + 'desk.png', out + 'desk.png'], check=True)   # no privacy screen
cut('item', 'kit.png', '896,338,198,261', out + 'chair.png', 0.34)
cut('item', 'kit.png', '1266,122,224,471', out + 'plant.png', 0.35)
cut('item', 'kit.png', '1638,366,420,237', out + 'rug.png', 0.414)
for i in range(6):
    cut('chars', 'char%d.png' % i, out + 'person_%d.png' % i, 0.377, 84, 114)

# After a design review: a calmer floor, brown outlines on the people, a lower chair back.
from PIL import ImageEnhance
for n in ('room.jpg', 'window.png'):
    im = Image.open(out + n); al = im.getchannel('A') if im.mode == 'RGBA' else None
    rgb = ImageEnhance.Color(im.convert('RGB')).enhance(0.8)
    if al: rgb.putalpha(al); rgb.save(out + n, optimize=True)
    else: rgb.save(out + n, quality=90, subsampling=0, optimize=True)
for i in range(6):
    px = np.asarray(Image.open(out + 'person_%d.png' % i).convert('RGBA')).copy()
    px[(px[..., :3].max(axis=2) < 30) & (px[..., 3] > 0), :3] = (56, 40, 36)
    Image.fromarray(px, 'RGBA').save(out + 'person_%d.png' % i, optimize=True)
ch = np.asarray(Image.open(out + 'chair.png'))
Image.fromarray(np.concatenate([ch[:12], ch[28:]]), 'RGBA').save(out + 'chair.png', optimize=True)
