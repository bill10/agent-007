# Cut generated art off its magenta background and bring it to sprite scale.
#   cut.py boxes <sheet.png>                  list the items found (x y w h), and save a numbered preview
#   cut.py item <src.png> <x,y,w,h|all> <out.png> <width_u> [colors]
# Nearest-neighbour only, alpha is 0 or 255, palette cut to [colors] (default 48).
import sys
from PIL import Image, ImageDraw
import numpy as np
from scipy import ndimage


def key(im):
    a = np.asarray(im.convert('RGB')).astype(int)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    # magenta: red and blue high and close, green well below both
    bg = (r - g > 40) & (b - g > 40) & (abs(r - b) < 110)
    return a.astype(np.uint8), ~bg


def boxes(mask):
    # join parts of one item (leaves, chair legs) before labelling
    lab, n = ndimage.label(ndimage.binary_dilation(mask, iterations=12))
    out = []
    for sl in ndimage.find_objects(lab):
        ys, xs = np.where(mask[sl])
        if len(ys) < 400:
            continue
        out.append((sl[1].start + xs.min(), sl[0].start + ys.min(), xs.max() - xs.min() + 1, ys.max() - ys.min() + 1))
    return sorted(out, key=lambda b: (round(b[1] / 150), b[0]))


def main():
    cmd, src = sys.argv[1], sys.argv[2]
    im = Image.open(src)
    rgb, mask = key(im)
    if cmd == 'boxes':
        pv = im.convert('RGB'); d = ImageDraw.Draw(pv)
        for i, (x, y, w, h) in enumerate(boxes(mask)):
            print(i, f'{x},{y},{w},{h}')
            d.rectangle([x, y, x + w, y + h], outline=(255, 255, 0), width=3); d.text((x + 4, y + 4), str(i), fill=(255, 255, 0))
        pv.save(src.replace('.png', '-boxes.png'))
        return
    box, out, wu = sys.argv[3], sys.argv[4], int(sys.argv[5])
    colors = int(sys.argv[6]) if len(sys.argv) > 6 else 48
    if 'oak' in sys.argv:
        r, g, b = (rgb[..., k].astype(int) for k in range(3))
        wood = (r > g + 25) & (g > b + 25) & (r - b > 75) & (r > 120) & mask
        rgb = rgb.astype(float); rgb[wood] *= np.array([235, 185, 137.]) / rgb[wood].mean(0)   # the meeting room's floor, pulled to the room's oak
        rgb = np.clip(rgb, 0, 255).astype(np.uint8)
    if box == 'all':
        ys, xs = np.where(mask); x, y, w, h = xs.min(), ys.min(), xs.max() - xs.min() + 1, ys.max() - ys.min() + 1
    else:
        x, y, w, h = map(int, box.split(','))
    # erode the mask one pixel: the keyed edge is a magenta-tinted blend
    m = ndimage.binary_erosion(mask, iterations=2)[y:y + h, x:x + w]
    rgba = np.dstack([rgb[y:y + h, x:x + w], (m * 255).astype(np.uint8)])
    hu = max(1, round(h * wu / w))
    small = Image.fromarray(rgba, 'RGBA').resize((wu, hu), Image.NEAREST)
    # stray magenta: an edge pixel goes, an inner one takes its left neighbour's colour
    p = np.asarray(small).copy(); pr, pg, pb = (p[..., k].astype(int) for k in range(3))
    pink = (pr - pg > 30) & (pb - pg > 30) & (p[..., 3] > 0)
    clear = p[..., 3] == 0
    edge = np.zeros_like(clear)
    edge[1:] |= clear[:-1]; edge[:-1] |= clear[1:]; edge[:, 1:] |= clear[:, :-1]; edge[:, :-1] |= clear[:, 1:]
    edge[0] = edge[-1] = True; edge[:, 0] = edge[:, -1] = True
    for yy, xx in zip(*np.where(pink)):
        if edge[yy, xx] or xx == 0: p[yy, xx, 3] = 0
        else: p[yy, xx] = p[yy, xx - 1]
    p[p[..., 3] == 0, :3] = p[p[..., 3] > 0, :3].mean(0).astype(np.uint8)   # keep the keyed colour out of the palette
    small = Image.fromarray(p, 'RGBA')
    a = small.getchannel('A')
    q = small.convert('RGB').quantize(colors, method=Image.MEDIANCUT, dither=Image.NONE).convert('RGB')
    q.putalpha(a)
    q.save(out, optimize=True)
    print(out, q.size)


main()
