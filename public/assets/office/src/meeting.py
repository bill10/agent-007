"""Rebuilds the glass meeting room from its own pixels: the double door moves
from the front wall to the back one (facing the desks), the front wall becomes
plain glass, and the table with its four chairs stands in the middle.
lower.py calls it on the 1024 high picture build.py makes; every number here is
in that picture's pixels. Nothing is drawn: panels, table and floor are cut
from the picture.
"""
from PIL import Image, ImageDraw
import numpy as np
from scipy import ndimage

DOWN = 52                                   # how far the table and chairs move, to the middle of the room's floor
GLASS = slice(887, 1014)                    # the front wall under its top rail, down to the floor
LINES = [778, 785, 804, 822, 839, 858, 873]  # the rows of planks on the room's floor
RAIL = slice(873, 887)                      # that rail
DOOR = slice(710, 821)                      # the door leaves, between their posts
# What the front glass does to a colour behind it, per channel: c * KEEP + TINT.
KEEP, TINT = np.array([0.82, 0.68, 0.47]), np.array([31, 65, 85])


def poly(shape, pts):
    im = Image.new('1', shape[1::-1]); ImageDraw.Draw(im).polygon(pts, fill=1)
    return np.array(im)


def resize(a, w, h):
    return np.asarray(Image.fromarray(a.clip(0, 255).astype(np.uint8)).resize((w, h), Image.LANCZOS)).astype(float)


def rebuild(src, planks):
    """src: the picture as floats. planks(y0, y1, w): clean floor for those rows."""
    out = src.copy(); H, W = src.shape[:2]

    # 1. The table and chairs, cut out. The front rail hides 14 rows of them;
    # what shows under it (the castors, the legs' ends) closes up against the rest.
    soft = src[..., 0] - src[..., 2] < 32                             # not floor, nor glass over floor
    cut = poly(src.shape, [(645, 766), (889, 766), (899, 787), (905, 817), (904, 832), (629, 832), (628, 817), (635, 787)])
    for x0, x1 in ((676, 745), (790, 859)): cut[731:768, x0:x1] |= soft[731:768, x0:x1]
    ends = src[887:894]; below = np.zeros((7, W), bool)
    for x0, x1 in ((637, 655), (879, 897), (668, 747), (787, 867)):   # the legs, the front chairs
        cut[832:873, x0:x1] |= soft[832:873, x0:x1] | (src[832:873, x0:x1].sum(2) < 260)
        below[:, x0:x1] = ends[:, x0:x1].sum(2) < 330
    below[:, 702:710] = below[:, 821:829] = False                     # the door's posts
    top = 731
    group = np.concatenate([src[top:873], (ends - TINT) / KEEP])
    mask = ndimage.binary_fill_holes(np.concatenate([cut[top:873], below]))
    mask[101:] = ndimage.binary_opening(mask[101:], np.ones((4, 1)))   # no bits of the lines between the planks
    lab, k = ndimage.label(mask, np.ones((3, 3))); big = ndimage.sum_labels(mask, lab, range(k + 1)) > 40
    mask &= big[lab]

    # 2. The front glass without them: those rows again from one row of planks
    # lower, moved sideways with the slant of the reflections.
    for y in range(887, 900):
        for a, b in ((609, 702), (710, 763), (770, 821), (829, 923)):
            xs = np.arange(a, b); out[y, a:b] = src[y + 19, np.where((xs - 13 >= a + 4) & (xs < b - 2), xs - 13, xs)]

    # 3. The back wall between its two posts is the front wall's middle, door and
    # all, at the size things are back there.
    wall = resize(out[GLASS, 600:931], 269, 99)

    # 4. The front wall's door opening takes the plain panel beside it.
    out[GLASS, DOOR] = resize(out[GLASS, 609:702], DOOR.stop - DOOR.start, GLASS.stop - GLASS.start)
    for x in (702, 821): out[GLASS, x:x + 8] = src[GLASS, 601:609]             # and its posts end on the bottom rail, as the others do

    # 5. Clean floor where the table stood, in the room's own shade.
    x0, x1 = 622, 912
    tone = src[785:870, 560:622].mean((0, 1)) / src[330:640].mean((0, 1))
    fill, rng = planks(778, 873, x1 - x0 + 80) * tone, np.random.default_rng(3)
    for a, b in zip(LINES, LINES[1:]):                                # each row of planks ends somewhere else
        lo, hi = (0, 0) if a < 815 else rng.integers(0, 40, 2)
        out[a:b, x0 - lo:x1 + hi] = fill[a - 778:b - 778, 40 - lo:40 + x1 - x0 + hi]
    out[679:778, 632:901] = wall
    for s in (slice(x0, 632), slice(903, x1)): out[778:792, s] = src[778:792, s]    # the plants' shadows

    # 6. The table's shadow, then the table, in their new place, behind the glass.
    shade = np.ones((H, W))
    shade[poly(src.shape, [(637, 826 + DOWN), (899, 826 + DOWN), (906, 881 + DOWN), (628, 881 + DOWN)])] = 0.83
    sharp = out.copy(); rows = slice(778, 873)
    sharp[rows] *= shade[rows][..., None]
    glass = slice(887, 998)
    sharp[glass] -= (src[785:870, 560:622].mean((0, 1)) * KEEP)[None, None] * (1 - shade[glass][..., None])
    y0 = top + DOWN
    for i in range(group.shape[0]):
        y = y0 + i; m = mask[i]
        if y < 873: sharp[y, m] = group[i, m]
        elif y >= 887:
            streak = np.clip(out[y] - np.median(out[y, 609:923], axis=0), 0, 40)[m]
            sharp[y, m] = group[i, m] * KEEP + TINT + streak * 0.6
    sharp[RAIL] = src[RAIL]
    for x in (702, 821): sharp[GLASS, x:x + 8] = out[GLASS, x:x + 8]           # the posts stand in front
    return sharp
