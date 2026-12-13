"""Stands the meeting room against the bottom edge of the room, its wall flat and
its corners empty: lays more rows of the picture's own floor between the open
floor and the furniture, and ends the picture just under the meeting room with
the top of a low wall (the window sill's own pixels). Whole rows of planks go
in, at the size they were drawn. The meeting room is replaced first
(meeting.py) and the back wall made flat (wall.py).

The two lounges come out of the picture: they stand in the corners of the
window, however wide it is, so the left one is cut out as lounge.png (the right
one is the same, mirrored) and bare floor is laid where both were.

Seven of those rows are the room's own depth (WH in office-geometry.js). The
other nine are the AISLE that office-room.js shows as much of as the window has
room for, so the furniture is at the window's bottom edge at any height.

  python3 lower.py <out dir>     (after build.py, before surround.py)

It needs the 1024 high room.jpg build.py makes; the one in use is in git:
  git show 5455794^:public/assets/office/room.jpg
"""
import sys
from PIL import Image
import numpy as np
from scipy import ndimage
from meeting import rebuild
from wall import flatten

out = sys.argv[1].rstrip('/') + '/'
AT = 651                                    # a line between two rows of planks, just above the furniture band
END = 1018                                  # the last row of floor, just under the meeting room's front wall
SILL = slice(147, 161)                      # the window sill: the bottom wall's top, clean from x 400 to 1140
# The rows laid in, top to bottom: y0 to y1 in the picture, and how far each is
# turned round its width so it does not repeat the row it came from. 18u each.
ROWS = [(597, 615, 611), (562, 580, 905), (633, 651, 389), (615, 633, 1130), (562, 580, 340), (597, 615, 1290), (615, 633, 560),       # 126u: the room's depth
        (633, 651, 1010), (562, 580, 1220), (597, 615, 250), (633, 651, 720), (615, 633, 210), (562, 580, 640), (597, 615, 930), (633, 651, 130), (615, 633, 830)]      # 162u: AISLE
LINES = [651, 670, 689, 709, 728, 747, 767, 785, 804, 822, 839, 858, 873, 888, 907, 925, 943, 963, 982, 1002, 1022]      # the dark lines between the planks, in the band
CLEAN = [(562, 580), (580, 597), (597, 615), (615, 633), (633, 651)]
src = np.asarray(Image.open(out + 'room.jpg').convert('RGB'))
if src.shape[0] != 1024: sys.exit('room.jpg is not the 1024 high picture build.py makes: run that first')
W = src.shape[1]
rng = np.random.default_rng(11)

def planks(y0, y1, w):                      # clean floor for rows y0 to y1 of the band: rows from the open floor, on the band's lines
    rows = []
    for a, b in zip(LINES, LINES[1:]):
        c, d = CLEAN[rng.integers(len(CLEAN))]; x = int(rng.integers(0, W - w))
        rows.append(np.asarray(Image.fromarray(src[c:d, x:x + w]).resize((w, b - a), Image.LANCZOS)))
    return np.concatenate(rows)[y0 - LINES[0]:y1 - LINES[0]].astype(float)

room = rebuild(flatten(src.astype(float)))
# A lounge is what is not bare floor in its corner, with its shadows; the coffee table and the rug are inside its outline.
for x0, x1 in ((0, 384), (1152, W)):
    band = room[AT:END, x0:x1].copy(); r, b = band[..., 0], band[..., 2]
    lab, n = ndimage.label(ndimage.binary_opening((r - b < 62) | (r < 150), iterations=1))
    size = ndimage.sum_labels(np.ones_like(lab), lab, range(1, n + 1))
    m = ndimage.binary_dilation(ndimage.binary_fill_holes(lab == 1 + int(np.argmax(size))), iterations=2)
    # All of the corner is laid anew, not only what was under the lounge, so nothing of its outline is left.
    k = np.clip(np.arange(x1 - x0) / 3, 0, 1)[None, :, None]        # faded in from the side the planters are on, short of the rug
    if x0 == 0: k = k[:, ::-1]
    band = planks(AT, END, x1 - x0) * k + band * (1 - k)
    if x0 == 0:
        ys, xs = np.where(m); box = np.s_[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        cut = np.dstack([room[AT:END, x0:x1], m * 255.])[box].clip(0, 255).astype(np.uint8)
        cut[cut[..., 3] == 0] = 0
        Image.fromarray(cut, 'RGBA').quantize(255, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(out + 'lounge.png', optimize=True)
        print('lounge', xs.min(), AT + ys.min(), cut.shape[1], cut.shape[0])      # LOUNGE in office-room.js
    room[AT:END, x0:x1] = band
room = room.clip(0, 255).astype(np.uint8)
new = [np.roll(src[a:b], by, axis=1)[:, ::-1] for a, b, by in ROWS]
sill = src[SILL, 400:1140]; sill = np.concatenate([sill, sill[:, ::-1], sill], axis=1)[:, :W]
room = np.concatenate([room[:AT], *new, room[AT:END], sill])
print('room', room.shape[1], room.shape[0], 'down', sum(b - a for a, b, _ in ROWS))      # PICTURE_H in office-room.js
Image.fromarray(room).save(out + 'room.jpg', quality=92, subsampling=0, optimize=True)
