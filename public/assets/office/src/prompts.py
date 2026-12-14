"""Writes the image prompts (one .txt per image) next to this file."""
import os
here = os.path.dirname(os.path.abspath(__file__))

HEAD = """Use your image generation tool to generate ONE image and save it as a PNG at the path given at the end, inside the current folder. Do nothing else: do not edit, create or delete any other file, do not run git, do not write code to draw the picture. If image generation is not available on this login, or it asks for a key or mentions extra charges, stop and print exactly what it said.

The first attached image is the approved concept of a pixel-art office. Match its pixel-art style, palette, shading, outline weight, pixel size and level of detail exactly. 16-bit console RPG pixel art, crisp square pixels, no anti-aliasing, no blur, no text, no labels, no watermark.
"""
MAG = "Background: one flat pure magenta (#FF00FF) fill everywhere outside the items. No floor, no cast shadows on the background, no gradients, no vignette. No magenta or pink anywhere inside the items themselves."

P = {}
P["bg"] = """Redraw the SAME room from the SAME camera (3/4 top-down view looking at the back wall), as an EMPTY room with no people. Wide landscape image, 16:9.
Keep, drawn with the same richness as the concept: the pale back wall with its one wide band of windows with slim grey mullions and a pale sill; the pale side walls at the far left and far right edges; the low light-wood bookshelves with pale blue and white books standing against the back wall under the windows at the left and at the right, with trailing plants on top; tall leafy plants in tall white square planters along the left and right edges; the light oak plank floor; soft shadows under furniture.
REMOVE completely: all people, the whole desk bench, every desk, monitor, office chair and the planters that stood in the bench. The upper-middle of the room, from the back wall down to 58 percent of the image height and across the middle 80 percent of the width, is EMPTY clean oak plank floor (desks will be added there later). Keep the wall plain between the two bookshelves.
The bottom of the room, from 60 percent of the height down to the bottom edge: in the centre the glass-walled meeting room from the concept, drawn in the same perspective with its glass double door at the front, white table, four grey chairs and two small plants inside, but a little smaller than in the concept so that it starts at 60 percent of the height; a tall plant in a white planter on each side of it; in the bottom-left corner and the bottom-right corner the grey and teal L-shaped modular sofas with a low wood coffee table and a teal pouf on a round cream rug, exactly as in the concept.
WINDOWS: every glass pane of the window band is filled with one flat pure magenta (#FF00FF), nothing drawn in the panes, no reflections, no sky, no buildings (the panes will be cut out). No magenta or pink anywhere else in the image, and no pink light spilling onto the room. The room is evenly and brightly lit, daytime-bright.
"""
P["sky"] = """The view out of the office windows only, with no window frames, no wall and no room. The image is exactly FOUR horizontal panoramic strips stacked on top of each other, each strip exactly one quarter of the image height and the full image width, touching each other with no gap, no border and no divider line. Wide landscape image, 16:9. Each strip shows the same kind of city skyline as in the concept's windows (blocky pixel-art towers along the bottom of the strip, sky above), at a different time of day:
Strip 1 (top): DAWN. Soft peach and pink sky brightening to pale blue at the top, a few thin clouds, buildings in muted lilac-blue with a few lit windows.
Strip 2: DAY. Bright clear light-blue sky with a few white pixel clouds, buildings in pale blue-grey with glints on the windows.
Strip 3: EVENING. Warm orange and gold sunset low on the horizon fading up into violet, buildings in dusky purple with many warm lit windows.
Strip 4 (bottom): NIGHT, exactly like the concept: a bright, lit navy-blue sky with small stars, dark blue buildings with many glowing yellow windows and small red roof lights. It must stay bright and blue, never near black.
"""
P["kit"] = """A sprite sheet of SEPARATE office items in the concept's style, each drawn once, large and detailed, in the same 3/4 top-down camera as the concept (we look from the front of the room towards the back wall). Lay them out left to right with at least 80 pixels of empty background between any two items; nothing touches or overlaps. Landscape image.
Item 1 (largest, left): ONE compact single-person workstation as in the concept's bench, seen FROM BEHIND THE PERSON WHO SITS AT IT (the sitter would have their back to us and face the back wall). Light oak desk top, white legs, a white two-drawer unit under the right side. The desk top is open on all sides, with nothing standing along its far edge or its side edges: to the left and right of the monitor its far edge is a clean straight line with the plain background directly behind it. In the middle, near the far edge, a LARGE flat monitor on a short stand with its SCREEN FACING THE VIEWER: the screen is one plain flat dark navy rectangle, switched off, completely empty, with a thin dark grey bezel. A small white keyboard and mouse on the desk in front of the monitor, and a small mug. No person, no chair. The desk is about twice as wide as the monitor.
Item 2: ONE grey office chair with castors seen from directly behind (we see the back of the backrest), in the concept's style, no person, sized to match the desk.
Item 3: ONE tall leafy plant in a tall white square planter, as stands between the desks in the concept, same scale as the desk.
Item 4: ONE small round woven cream floor rug seen from the same camera (a flat wide ellipse), a little wider than the chair.
""" + MAG + "\n"

PEOPLE = [
    "a woman with a blonde top-knot bun, a cream jumper and dark grey trousers, light skin",
    "a man with spiky dark navy-blue hair, a light grey shirt and charcoal trousers, light skin",
    "a woman with shoulder-length auburn red-brown hair, a mustard yellow cardigan and navy trousers, light-brown skin",
    "a man with short black curly hair, a white shirt under a coral red sleeveless vest and grey trousers, dark brown skin",
    "a woman with long straight black hair, a lilac purple hoodie and dark trousers, tan skin",
]
for i, who in enumerate(PEOPLE, 1):
    P["char%d" % i] = """The second attached image is an approved sprite sheet for one office worker. Make a NEW sprite sheet in EXACTLY the same layout, cell size, character size, proportions, pixel size, outline and poses, frame for frame (3 columns, 5 rows: rows 1 to 4 walking towards the viewer, away from the viewer, to the right, to the left, each as stride / standing / opposite stride; row 5 seen from behind, seated and typing, upper body only cut flat at the waist: arms out left, arms neutral, arms out right), but for a DIFFERENT person: %s. The same person, same colours and same proportions in every frame, feet on the same baseline in every cell of a row. Portrait image, same shape as the second attached image.
%s
""" % (who, MAG)

for name, body in P.items():
    with open(os.path.join(here, name + ".txt"), "w") as f:
        f.write(HEAD + "\n" + body + "\nSave the image as: %s.png\n" % name)
