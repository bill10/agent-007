# Floor and wall tiles from the generated images.
from PIL import Image
import numpy as np
OUT = '../art/'
# Floor: one 6-plank period, box-reduced to 6u planks, pulled to the concept's light oak, 8 colours.
f = Image.open('floor.png').convert('RGB').crop((0, 4, 1254, 627)).resize((160, 36), Image.BOX)
a = np.asarray(f).astype(float)
target = np.array([235, 185, 137.]); m = a.reshape(-1, 3).mean(0)
lum = a.mean(2, keepdims=True); a = lum + (a - lum) * 0.55          # less orange
a = a * (target / a.reshape(-1, 3).mean(0))
a = (a - a.reshape(-1, 3).mean(0)) * 0.7 + a.reshape(-1, 3).mean(0)  # softer seams
f = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).quantize(8, dither=Image.NONE)
f.save(OUT + 'floor.png', optimize=True); print('floor', f.size)
# Wall: one pane of the window band, nearest-neighbour, panes cut out; the pane widened to 30u.
w = Image.open('wall.png').convert('RGB').crop((139, 0, 278, 419)).resize((15, 45), Image.NEAREST)
a = np.asarray(w).astype(int)
bg = (a[..., 0] - a[..., 1] > 60) & (a[..., 2] - a[..., 1] > 60)
rgba = np.dstack([a, np.where(bg, 0, 255)]).astype(np.uint8)
mid = rgba[:, 7:8]
wide = np.concatenate([rgba[:, :2], np.repeat(mid, 30, 1), rgba[:, -1:]], 1)
wide[wide[..., 3] > 0] = wide[wide[..., 3] > 0]   # (alpha untouched)
cream = (wide[..., 0] > 240) & (wide[..., 1] > 235) & (wide[..., 2] < 230) & (wide[..., 3] > 0)
wide[cream, :3] = (246, 238, 222)          # a calmer cream than the model's yellow
# Three slices, so the band of glass can be any height: the top edge, one row of glass, the sill-wall-skirting.
top, glass = wide[0:3], wide[10:11]
base = np.concatenate([wide[28:31], np.repeat(wide[33:34], 18, 0), wide[-2:]], 0)   # sill 3, wall 18, skirting 2
for name, part in (('wall_top', top), ('wall_glass', glass), ('wall_base', base)):
    Image.fromarray(part, 'RGBA').save(OUT + name + '.png', optimize=True); print(name, part.shape)
