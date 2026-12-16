# The seated, turning frames: a person on the chair, eight directions.
#   python3 seat.py ref <office dir> <n> seat-ref<n>.png   the reference for person n
#   python3 seat.py build <out dir> seat0.png ... seat5.png
# Each seatN.png is one Codex image from prompts.py's seatN.txt, with
# seat-refN.png (the person's sheet and its working look, seated from behind on
# the chair) as the first reference and, for 1 to 5, seat0.png as the second
# (run.sh does it with ref.png: copy seat-refN.png there). Five frames in a row on magenta, the
# chair turning from its back to its front by way of its right side: back,
# back-right, right, front-right, front. The left side is those mirrored.
# Out: seat_N.png, 8 cells of CELL_W by CELL_H in one row, clockwise seen from above:
#   0 back, 1 back-right, 2 right, 3 front-right, 4 front, 5 front-left, 6 left, 7 back-left.
# Scaled once so the back view's chair is as wide as chair.png (the working
# look's chair), castors on the cell's bottom edge, the chair's post on the
# cell's centre line in every frame, so the turn happens in place.
import sys
from PIL import Image
import numpy as np
from scipy import ndimage

CELL_W, CELL_H = 96, 128
CHAIR_W = 67                                  # chair.png's width


def key(im):
    a = np.asarray(im.convert('RGB')).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    bg = (r - g > 40) & (b - g > 40) & (abs(r - b) < 110)
    mask = ndimage.binary_erosion(~bg, iterations=1)
    mask = ndimage.binary_opening(mask, iterations=1)
    return a.astype(np.uint8), mask


def frames(mask, n=5):
    lab, k = ndimage.label(ndimage.binary_dilation(mask, iterations=10))
    objs = [(sl, (lab[sl] > 0).sum()) for sl in ndimage.find_objects(lab)]
    objs = sorted(objs, key=lambda o: -o[1])[:n]
    return sorted([o[0] for o in objs], key=lambda sl: sl[1].start)


def scaled(im, s):
    w, h = max(1, round(im.width * s)), max(1, round(im.height * s))
    out = im.convert('RGBa').resize((w, h), Image.LANCZOS).convert('RGBA')
    a = np.asarray(out).copy()
    a[..., 3] = np.where(a[..., 3] >= 128, 255, 0)
    a[a[..., 3] == 0] = 0
    return Image.fromarray(a, 'RGBA')


def post_x(f):
    """The chair's post: the middle of the bottom-most castor (the front one)."""
    a = np.asarray(f)[..., 3] > 0
    ys = np.where(a.any(axis=1))[0]
    low = a[ys.max() - 3:ys.max() + 1]
    xs = np.where(low.any(axis=0))[0]
    return (xs.min() + xs.max() + 1) / 2


def build(src, dst):
    rgb, mask = key(Image.open(src))
    im = Image.fromarray(np.dstack([rgb, np.where(mask, 255, 0).astype(np.uint8)]), 'RGBA')
    sls = frames(mask)
    assert len(sls) == 5, (src, len(sls))
    crops = []
    for sl in sls:
        sub = mask[sl]
        ys, xs = np.where(sub)
        y0, x0 = sl[0].start + ys.min(), sl[1].start + xs.min()
        crops.append(im.crop((x0, y0, sl[1].start + xs.max() + 1, sl[0].start + ys.max() + 1)))
    s = CHAIR_W / crops[0].width
    fs = [scaled(c, s) for c in crops]
    fs += [f.transpose(Image.FLIP_LEFT_RIGHT) for f in (fs[3], fs[2], fs[1])]
    sheet = Image.new('RGBA', (CELL_W * 8, CELL_H), (0, 0, 0, 0))
    # the outline's near-black becomes the people's brown outline, as build.py does
    for i, f in enumerate(fs):
        assert f.height <= CELL_H and f.width <= CELL_W, (src, i, f.size)
        x = i * CELL_W + round(CELL_W / 2 - post_x(f))
        x = min(max(x, i * CELL_W), (i + 1) * CELL_W - f.width)
        sheet.alpha_composite(f, (x, CELL_H - f.height))
    px = np.asarray(sheet).copy()
    px[(px[..., :3].max(axis=2) < 30) & (px[..., 3] > 0), :3] = (56, 40, 36)
    # 63 colours and a transparent one: a quarter of the bytes, and it looks the same.
    q = Image.fromarray(px[..., :3]).quantize(colors=63, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    idx = np.asarray(q).astype(np.uint8) + 1
    idx[px[..., 3] == 0] = 0
    out = Image.fromarray(idx, 'P')
    out.putpalette([0, 0, 0] + q.getpalette()[:3 * 63])
    out.save(dst, optimize=True, transparency=0)
    print(dst, [f.size for f in fs])


def ref(office, n, dst):
    """Person n's sheet beside its working look (the seated row with the chair over it), on magenta, 4x."""
    p = Image.open(f'{office}/person_{n}.png').convert('RGBA')
    c = Image.open(f'{office}/chair.png').convert('RGBA')
    sheet = Image.new('RGBA', (p.width + 160, p.height), (255, 0, 255, 255))
    sheet.alpha_composite(p)
    look = Image.new('RGBA', (120, 200), (255, 0, 255, 255))
    look.alpha_composite(p.crop((84, 456, 168, 570)), (18, 0))
    look.alpha_composite(c, (26, 75))       # as the room places them: chair 8.5u right of and 75u below the cell
    sheet.alpha_composite(look, (p.width + 30, 40))
    sheet.resize((sheet.width * 4, sheet.height * 4), Image.NEAREST).save(dst)


if __name__ == '__main__':
    if sys.argv[1] == 'ref':
        ref(sys.argv[2], int(sys.argv[3]), sys.argv[4])
    else:
        out = sys.argv[2].rstrip('/') + '/'
        for i, src in enumerate(sys.argv[3:]):
            build(src, out + 'seat_%d.png' % i)
