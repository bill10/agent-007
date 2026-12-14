"""Takes the privacy screen off the desk the first kit image drew.

  python3 desk.py <desk.png> <out.png>

That image (kit.png) is not in the repo, so desk.png was made by running this
on the sprite cut from it. build.py runs it too, so building from the first
image does not bring the screen back. prompts.py no longer asks for a screen:
a desk drawn without one is written out as it is. Every colour is copied from
the desk's own wood; nothing outside the screen's area changes.
"""
import sys
from PIL import Image
import numpy as np

src = np.asarray(Image.open(sys.argv[1]).convert('RGBA'))
grey = np.abs(src[35, [30, 170]].astype(int) - (212, 198, 198, 255)).max() < 12 if src.shape == (139, 202, 4) else False
if not grey:                               # no screen on either side of the monitor
    Image.fromarray(src).save(sys.argv[2], optimize=True)
    sys.exit()
out = src.copy()

BACK = 44                                  # the desktop's far edge: where its side edges already end
L, R = (5, 56), (145, 196)                 # the desktop left and right of the monitor, first and last column

# Above the far edge: floor. The monitor is columns 57 to 144.
out[:BACK, :L[1] + 1] = 0
out[:BACK, R[0]:] = 0


def bounce(i, a, b):
    """Walk a..b and back again, so a short run of wood fills a longer one without a seam."""
    n = b - a
    i %= 2 * n
    return a + (i if i <= n else 2 * n - i)


# The far edge, as the front edge is drawn (its outline row 95, its light row 88), and the wood it hid.
for (x0, x1), (a, b), top in ((L, (146, 178), 60), (R, (155, 194), 78)):
    for x in range(x0, x1 + 1):
        s = bounce(x - x0, a, b)
        out[BACK, x] = src[95, s]
        out[BACK + 1, x] = src[88, s]
        out[BACK + 2:54, x] = src[top:top + 8, s]

# Where the wings stood on the desktop, with their shadow: the same rows, from beside them.
for x in range(L[0], 22):
    out[54:64, x] = src[54:64, 43 - x]
for x in range(180, R[1] + 1):
    out[54:65, x] = src[54:65, 357 - x]

# The light line down each side edge, which steps out a pixel at row 59.
out[BACK + 1:59, L[0]] = src[62, 4]
out[BACK + 1:59, R[1]] = src[65, 197]

# The screen's foot showed under the monitor's two round corners.
out[49, 57], out[49, 144] = out[49, 56], out[49, 145]

Image.fromarray(out).save(sys.argv[2], optimize=True)
