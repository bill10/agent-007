"""Builds surround.jpg from room.jpg: the same floor and wall, carried on past
the picture's left and right edges. The room is as deep as its area
(office-room.js, roomView), and this fills what is left beside it.

  python3 surround.py <out dir>     (after lower.py)
"""
import sys
from PIL import Image
import numpy as np

out = sys.argv[1].rstrip('/') + '/'
SIDE, BASE = 500, 306                       # u past each side (SURROUND in office-room.js), where the side walls meet the floor at the edges
src = np.asarray(Image.open(out + 'room.jpg').convert('RGB')).astype(float)
H, W = src.shape[:2]
rng = np.random.default_rng(7)

# The floor is rows of planks; these are the dark lines between them.
LINES = [319, 333, 348, 363, 377, 391, 405, 418, 432, 447, 462, 477, 493, 509, 526, 543, 562, 580, 597, 615, 633, 651]
DOWN = 288                                  # what lower.py laid in after the last of them, sixteen rows of 18
SILL = 14                                   # the bottom wall's top, the picture's last rows
rows = [BASE, *LINES, *range(669, 651 + DOWN + 1, 18),
        *(y + DOWN for y in (670, 689, 709, 728, 747, 767, 785, 804, 822, 839, 858, 873, 888, 907, 925, 943, 963, 982, 1002, 1022))]

def planks(w, h):                           # a row of planks cut from the clean middle of the floor, at a row's height
    i = rng.integers(4, len(LINES) - 1); a, b = LINES[i], LINES[i + 1]
    sw = round(w * (b - a) / h); x = rng.integers(0, W - sw)
    return np.asarray(Image.fromarray(src[a:b, x:x + sw].astype(np.uint8)).resize((w, h), Image.LANCZOS)).astype(float)

full = np.zeros((H, W + 2 * SIDE, 3))
full[:] = src[330:640].mean((0, 1))         # under the picture: never seen, so one flat colour
for a, b in zip(rows, rows[1:]):
    b2 = min(b, H)
    for left in (True, False):
        strip = planks(SIDE, b - a)
        edge = src[a:b2, :12][:, ::-1] if left else src[a:b2, -12:][:, ::-1]      # mirrored, then faded into the new planks
        k = np.linspace(0, 1, 12)[None, :, None]
        if left: strip[:b2 - a, -12:] = edge * k + strip[:b2 - a, -12:] * (1 - k)
        else: strip[:b2 - a, :12] = edge * (1 - k) + strip[:b2 - a, :12] * k
        full[a:b2, slice(0, SIDE) if left else slice(SIDE + W, None)] = strip[:b2 - a]
# The side walls go on flat: the colours of the picture's edge, smoothed so no
# row shows as a streak, with the line the back wall has where it meets the floor.
g = np.exp(-np.linspace(-2.5, 2.5, 41) ** 2 / 2); g /= g.sum()
def wall(col):
    top = col[:24]
    col = np.pad(col[:BASE - 16], ((20, 36), (0, 0)), 'edge')
    col = np.stack([np.convolve(col[:, c], g, 'valid') for c in range(3)], 1)
    k = np.clip((np.arange(24) - 14) / 10, 0, 1)[:, None]; col[:24] = top * (1 - k) + col[:24] * k      # the ceiling's shadow stays sharp
    col[-4:] = src[249:253, 500:1000].mean(1)
    return col[:, None]
wall_top = src[-SILL:, 400:400 + SIDE]        # the bottom wall goes on
full[-SILL:, :SIDE] = wall_top; full[-SILL:, SIDE + W:] = wall_top[:, ::-1]
# The page repeats this picture sideways, so its two outer edges meet: each wall
# fades from its own colours to the ones halfway between the two.
lw, rw = wall(src[:, :3].mean(1)), wall(src[:, -3:].mean(1))
k = np.linspace(0, 1, SIDE)[None, :, None]
full[:BASE, :SIDE] = lw * k + (lw + rw) / 2 * (1 - k)
full[:BASE, SIDE + W:] = rw * (1 - k) + (lw + rw) / 2 * k
# A little of the picture itself under its edge, so no seam shows between the two at any scale.
full[:H, SIDE:SIDE + 4] = src[:, :4]; full[:H, SIDE + W - 4:SIDE + W] = src[:, -4:]
Image.fromarray(full.clip(0, 255).astype(np.uint8)).save(out + 'surround.jpg', quality=74, optimize=True)
