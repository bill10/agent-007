"""Moves the lounges and the meeting room down: makes room.jpg 126u deeper by
laying more rows of its own floor between the open floor and the furniture band
across the bottom. The band moves as one piece, pixel for pixel, so nothing is
cut out or redrawn. Whole rows of planks go in, at the size they were drawn.

  python3 lower.py <out dir>     (after build.py, before surround.py)
"""
import sys
from PIL import Image
import numpy as np

out = sys.argv[1].rstrip('/') + '/'
AT = 651                                    # a line between two rows of planks, just above the furniture band
# The rows laid in, top to bottom: y0 to y1 in the picture, and how far each is
# turned round its width so it does not repeat the row it came from. Seven rows of 18 = 126u.
ROWS = [(597, 615, 611), (562, 580, 905), (633, 651, 389), (615, 633, 1130), (562, 580, 340), (597, 615, 1290), (615, 633, 560)]
src = np.asarray(Image.open(out + 'room.jpg').convert('RGB'))
if src.shape[0] != 1024: sys.exit('room.jpg is not the 1024 high picture build.py makes: run that first')
new = [np.roll(src[a:b], by, axis=1)[:, ::-1] for a, b, by in ROWS]
room = np.concatenate([src[:AT], *new, src[AT:]])
print('room', room.shape[1], room.shape[0], 'down', room.shape[0] - src.shape[0])      # WH and the furniture in office-geometry.js
Image.fromarray(room).save(out + 'room.jpg', quality=92, subsampling=0, optimize=True)
