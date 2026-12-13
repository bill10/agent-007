"""The back wall, flat from edge to edge: the picture was drawn with a pillar at
each end of the windows and a corner wall turning towards us, and this paints the
same flat cream wall over them, with its skirting. Every pixel is the room's own:
the wall's colours top to bottom are those of the strip beside the window, its
grain, its skirting and the floor at its foot those below the window. The corner
plants are kept as they stand. lower.py calls flatten() on the 1024 high picture;
surround.py goes on with the same wall (strip) past the picture's sides.
"""
import numpy as np
from scipy import ndimage

BASE = 253                                  # the first row of floor
SKIRT = 244                                 # the skirting's first row
CLEAN = slice(412, 1128)                    # below the window, between the bookshelves: bare wall, bare floor
GRAIN = slice(166, 236)                     # rows of that wall with nothing on them
BESIDE = slice(122, 130)                    # bare wall beside the window, from the ceiling down
LEFT, RIGHT = 131, 1404                     # the window's own casing is between these
CORNER = 34                                 # how far the corner walls came over the floor
FOOT = 312                                  # and how far down
PILLARS = ((93, 102), (1434, 1444))         # the pillars' feet beside the pots
POT = 224                                   # the corner pots' top row


def strip(src, w, turn=0):
    """A piece of flat wall w wide, BASE high; `turn` starts its grain somewhere else."""
    col = src[:SKIRT, BESIDE].mean(1)
    g = np.exp(-np.linspace(-2.5, 2.5, 41) ** 2 / 2); g /= g.sum()
    body = np.pad(col[10:], ((20, 20), (0, 0)), 'reflect')
    col[10:] = np.stack([np.convolve(body[:, c], g, 'valid') for c in range(3)], 1)
    grain = src[GRAIN, CLEAN]; grain = grain - grain.mean((0, 1))
    grain = np.concatenate([grain, grain[::-1]] * 2)[:SKIRT - 10]
    grain = np.concatenate([grain, grain[:, ::-1]], 1)
    out = np.repeat(col[:, None], w, 1)
    out[10:] += np.take(grain, np.arange(turn, turn + w), 1, mode='wrap')
    foot = src[SKIRT:BASE, CLEAN]; foot = np.concatenate([foot, foot[:, ::-1]], 1)
    return np.concatenate([out, np.take(foot, np.arange(turn, turn + w), 1, mode='wrap')])


def plant(part):
    """What is the corner plant in this piece: its leaves and trunk by their outline and colour, its pot whole."""
    r, g, b = part[..., 0], part[..., 1], part[..., 2]
    m = (part.max(-1) < 78) | (r - b > 62) | (g > r + 4)
    m[:, :6] = m[:, -6:] = False
    m[BASE - 2:] = False
    lab, n = ndimage.label(m)
    size = ndimage.sum_labels(m, lab, range(1, n + 1))
    m = lab == 1 + int(np.argmax(size))
    m = ndimage.binary_closing(m, np.ones((3, 3)))          # the light edges of the trunk and the leaves
    # The pot is as light as the wall: it is what the wall cannot run into past its outline.
    x = np.where(m[190:POT].any(0))[0]; x0, x1 = int(x.mean()) - 34, int(x.mean()) + 34
    box = part[POT - 4:, x0:x1].max(-1) >= 150
    lab, n = ndimage.label(box)
    wall = np.unique(np.concatenate([lab[0], lab[:, 0], lab[:, -1]]))
    m[POT - 4:, x0:x1] |= ~np.isin(lab, wall[wall > 0])
    return m


def flatten(src):
    """src: the picture as floats. Returns it with one flat wall across its whole width."""
    out = src.copy(); w = src.shape[1]
    for x0, x1, turn in ((0, LEFT, 0), (RIGHT, w, 300)):
        part = src[:BASE, x0:x1]
        out[:BASE, x0:x1] = np.where(plant(part)[..., None], part, strip(src, x1 - x0, turn))
    # The floor where the corner walls and the pillars stood: the same rows of planks, from the middle of the room.
    bare = src[BASE:FOOT, CLEAN]
    k = np.clip((CORNER - np.arange(CORNER)) / 6, 0, 1)[None, :, None]
    out[BASE:FOOT, :CORNER] = bare[:, :CORNER] * k + src[BASE:FOOT, :CORNER] * (1 - k)
    out[BASE:FOOT, -CORNER:] = bare[:, -CORNER:] * k[:, ::-1] + src[BASE:FOOT, -CORNER:] * (1 - k[:, ::-1])
    for x0, x1 in PILLARS: out[BASE:BASE + 9, x0:x1] = bare[:9, x0 % 300:x0 % 300 + x1 - x0]
    return out
