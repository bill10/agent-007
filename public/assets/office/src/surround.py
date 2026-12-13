"""Builds surround.jpg from room.jpg: the same floor and wall, carried on past
the picture's left and right edges. The room is as deep as its area
(office-room.js, roomView), and this fills what is left beside it.

  python3 surround.py <out dir>     (after lower.py)
"""
import sys
from PIL import Image
import numpy as np
from wall import BASE as WALL, CLEAN, strip as flat_wall

out = sys.argv[1].rstrip('/') + '/'
SIDE, BASE = 500, 306                       # u past each side (SURROUND in office-room.js), where the rows of planks laid here begin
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
# The floor along the wall's foot, with the wall's shadow: the same rows from the middle of the room.
for x, left in ((0, True), (SIDE + W, False)):
    foot = src[WALL:BASE, CLEAN][:, :SIDE].copy()
    k = np.linspace(0, 1, 12)[None, :, None]
    if left: foot[:, -12:] = src[WALL:BASE, :12][:, ::-1] * k + foot[:, -12:] * (1 - k)
    else: foot[:, :12] = src[WALL:BASE, -12:][:, ::-1] * (1 - k) + foot[:, :12] * k
    full[WALL:BASE, x:x + SIDE] = foot
    full[:WALL, x:x + SIDE] = flat_wall(src, SIDE, 480 if left else 120)      # the back wall goes on, flat
wall_top = src[-SILL:, 400:400 + SIDE]        # the bottom wall goes on
full[-SILL:, :SIDE] = wall_top; full[-SILL:, SIDE + W:] = wall_top[:, ::-1]
# A little of the picture itself under its edge, so no seam shows between the two at any scale.
full[:H, SIDE:SIDE + 4] = src[:, :4]; full[:H, SIDE + W - 4:SIDE + W] = src[:, -4:]
Image.fromarray(full.clip(0, 255).astype(np.uint8)).save(out + 'surround.jpg', quality=74, optimize=True)
