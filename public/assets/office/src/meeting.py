"""Puts the glass meeting room in the picture: its double door in the back wall
(facing the desks), a low front wall of plain glass, and the table with its four
chairs in the middle of the floor, with nothing in front of them.

The room is meeting.jpg: one Codex image-generation run of meeting.txt with the
old meeting room as its reference: the 600 by 400 piece of the picture at AT,
enlarged 2.56 times, its door panels already copied to the back wall (by the
meeting.py of commit 09d969c, pull request 335). The
image that came back is the same piece, so it goes back in the same place at
the same size (600 by 400). Only what is inside the room's own outline is used;
the floor round it stays the picture's. lower.py calls this on the 1024 high
picture build.py makes.
"""
import os
from PIL import Image, ImageDraw
import numpy as np

AT = (468, 624)
K = 2.56                                    # the image as generated, per pixel here
OUTLINE = [(157, 107), (1372, 107), (1504, 560), (1504, 999), (29, 999), (29, 560)]     # the room's outer edge, as generated
FLOOR = np.s_[5:38, 80:500]                 # floor above the room in both pictures: their shades are matched on it


def rebuild(src):
    """src: the picture as floats. Returns it with the meeting room replaced."""
    new = np.asarray(Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'meeting.jpg')).convert('RGB')).astype(float)
    h, w = new.shape[:2]; x, y = AT
    old = src[y:y + h, x:x + w]
    new = new * old[FLOOR].mean((0, 1)) / new[FLOOR].mean((0, 1))
    mask = Image.new('L', (w * 4, h * 4)); ImageDraw.Draw(mask).polygon([(a / K * 4, b / K * 4) for a, b in OUTLINE], fill=255)
    m = np.asarray(mask.resize((w, h), Image.BOX)).astype(float)[..., None] / 255
    out = src.copy(); out[y:y + h, x:x + w] = new * m + old * (1 - m)
    return out
