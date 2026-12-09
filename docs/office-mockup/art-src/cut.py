# Cut generated art off its magenta background, keeping it at the density it was drawn at.
#   cut.py boxes <sheet.png>                         list the items found, save a numbered preview
#   cut.py item  <src.png> <x,y,w,h> <out.png> <scale>   one item, cut out
#   cut.py chars <sheet.png> <out.png> <scale> <cellw> <cellh>   a 3x5 character sheet -> an even 3x5 sheet
# The room picture, its window frame and the skies are built by build.py.
# No palette cut. Scaling is done on premultiplied colour so no pink fringe is left; alpha stays hard.
import sys
from PIL import Image, ImageDraw
import numpy as np
from scipy import ndimage


def key(im, erode=1):
    a = np.asarray(im.convert('RGB')).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    bg = (r - g > 40) & (b - g > 40) & (abs(r - b) < 110)
    mask = ~bg
    if erode:
        mask = ndimage.binary_erosion(mask, iterations=erode)
    return a.astype(np.uint8), mask


def rgba(rgb, mask):
    return Image.fromarray(np.dstack([rgb, np.where(mask, 255, 0).astype(np.uint8)]), 'RGBA')


def scaled(im, s):
    if s == 1:
        return im
    w, h = max(1, round(im.width * s)), max(1, round(im.height * s))
    out = im.convert('RGBa').resize((w, h), Image.LANCZOS).convert('RGBA')
    a = np.asarray(out).copy()
    a[..., 3] = np.where(a[..., 3] >= 128, 255, 0)
    return Image.fromarray(a, 'RGBA')


def boxes(mask, join=12, least=400):
    lab, n = ndimage.label(ndimage.binary_dilation(mask, iterations=join))
    out = []
    for sl in ndimage.find_objects(lab):
        ys, xs = np.where(mask[sl])
        if len(ys) < least:
            continue
        out.append((sl[1].start + xs.min(), sl[0].start + ys.min(), xs.max() - xs.min() + 1, ys.max() - ys.min() + 1))
    return out


def groups(v, n):
    """The n widest runs of True in a 1-d mask, in order."""
    runs, start = [], None
    for i, on in enumerate(list(v) + [False]):
        if on and start is None:
            start = i
        elif not on and start is not None:
            runs.append((start, i)); start = None
    # join runs closer than 12 px (a stray gap inside one figure)
    merged = []
    for r in runs:
        if merged and r[0] - merged[-1][1] < 12:
            merged[-1] = (merged[-1][0], r[1])
        else:
            merged.append(r)
    merged.sort(key=lambda r: r[0] - r[1])
    return sorted(merged[:n])


def main():
    cmd, src = sys.argv[1], sys.argv[2]
    im = Image.open(src)
    if cmd == 'boxes':
        rgb, mask = key(im)
        pv = im.convert('RGB'); d = ImageDraw.Draw(pv)
        for i, (x, y, w, h) in enumerate(sorted(boxes(mask), key=lambda b: b[0])):
            print(i, f'{x},{y},{w},{h}')
            d.rectangle([x, y, x + w, y + h], outline=(255, 255, 0), width=3); d.text((x + 4, y + 4), str(i), fill=(255, 255, 0))
        pv.save(src.replace('.png', '-boxes.png'))
    elif cmd == 'item':
        x, y, w, h = map(int, sys.argv[3].split(','))
        rgb, mask = key(im)
        out = scaled(rgba(rgb, mask).crop((x, y, x + w, y + h)), float(sys.argv[5]))
        out.save(sys.argv[4], optimize=True); print(sys.argv[4], out.size)
    elif cmd == 'chars':
        out_path, s, cw, ch = sys.argv[3], float(sys.argv[4]), int(sys.argv[5]), int(sys.argv[6])
        rgb, mask = key(im)
        rows = groups(mask.any(axis=1), 5)
        sheet = Image.new('RGBA', (cw * 3, ch * 5), (0, 0, 0, 0))
        src_im = rgba(rgb, mask)
        for r, (y0, y1) in enumerate(rows):
            cols = groups(mask[y0:y1].any(axis=0), 3)
            for c, (x0, x1) in enumerate(cols):
                ys = np.where(mask[y0:y1, x0:x1].any(axis=1))[0]
                f = scaled(src_im.crop((x0, y0 + ys.min(), x1, y0 + ys.max() + 1)), s)
                # feet on the cell's bottom edge, centred; the seated row too
                sheet.alpha_composite(f, (c * cw + (cw - f.width) // 2, r * ch + ch - f.height))
                print(r, c, f.size)
        sheet.save(out_path, optimize=True)


main()
