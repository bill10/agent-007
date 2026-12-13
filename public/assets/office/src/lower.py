"""Stands the lounges and the meeting room against the bottom edge of the room:
lays more rows of the picture's own floor between the open floor and the
furniture, ends the picture where the meeting room ends, and moves each lounge
down those last few pixels with it. Whole rows of planks go in, at the size
they were drawn. The meeting room is rebuilt first (meeting.py).

  python3 lower.py <out dir>     (after build.py, before surround.py)

It needs the 1024 high room.jpg build.py makes; the one in use is in git:
  git show 5455794^:public/assets/office/room.jpg
"""
import sys
from PIL import Image
import numpy as np
from scipy import ndimage
from meeting import rebuild

out = sys.argv[1].rstrip('/') + '/'
AT = 651                                    # a line between two rows of planks, just above the furniture band
END = 1014                                  # the last row kept: the meeting room's front wall stands on the edge
LOUNGE = 13                                 # how far the lounges move down on top of that: the rug's edge on the edge
# The rows laid in, top to bottom: y0 to y1 in the picture, and how far each is
# turned round its width so it does not repeat the row it came from. Eleven rows of 18 = 198u.
ROWS = [(597, 615, 611), (562, 580, 905), (633, 651, 389), (615, 633, 1130), (562, 580, 340), (597, 615, 1290), (615, 633, 560),
        (633, 651, 1010), (562, 580, 1220), (597, 615, 250), (633, 651, 720)]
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

room = rebuild(src.astype(float), planks)
# A lounge is what is not bare floor in its corner, with its shadows; the coffee table and the rug are inside its outline.
for x0, x1 in ((0, 384), (1152, W)):
    band = room[AT:END, x0:x1].copy(); r, b = band[..., 0], band[..., 2]
    lab, n = ndimage.label(ndimage.binary_opening((r - b < 62) | (r < 150), iterations=1))
    size = ndimage.sum_labels(np.ones_like(lab), lab, range(1, n + 1))
    m = ndimage.binary_dilation(ndimage.binary_fill_holes(lab == 1 + int(np.argmax(size))), iterations=2)
    floor = planks(AT, END, x1 - x0)
    band[m] = floor[m]
    to = np.zeros_like(m); to[LOUNGE:] = m[:-LOUNGE]
    moved = np.zeros_like(band); moved[LOUNGE:] = room[AT:END - LOUNGE, x0:x1]
    band[to] = moved[to]
    room[AT:END, x0:x1] = band
room = room.clip(0, 255).astype(np.uint8)
new = [np.roll(src[a:b], by, axis=1)[:, ::-1] for a, b, by in ROWS]
room = np.concatenate([room[:AT], *new, room[AT:END]])
print('room', room.shape[1], room.shape[0], 'down', sum(b - a for a, b, _ in ROWS))      # WH and the furniture in office-geometry.js
Image.fromarray(room).save(out + 'room.jpg', quality=92, subsampling=0, optimize=True)
