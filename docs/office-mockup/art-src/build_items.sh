#!/bin/bash
# build_items.sh [px per unit]  : every item of the sheet at one scale
cd "$(dirname "$0")"
O=../art
S=${1:-8.2}
# Needs sheet.png and glass.png beside it: the images generated from sheet.txt and glass.txt (not kept in the repo).
i() { w=$(echo "$2" | cut -d, -f3); python3 cut.py item sheet.png "$2" $O/$1.png $(python3 -c "print(round($w/$S))") ${3:-32}; }
i desk 76,52,340,276
python3 cut.py item sheet.png 529,118,148,210 $O/chair.png 16 16   # smaller than the sheet's scale, so head and shoulders show over its back
i plant_tall 787,31,191,290
i plant_trailing 1321,171,146,168
i bookshelf 72,414,319,204
i coffee_table 489,474,287,131 16
i pouf 875,453,143,149 6
python3 cut.py item sheet.png 1103,424,361,201 $O/rug.png 84 5   # the rug is drawn larger than the sheet had it
i sofa 117,721,549,258 10
python3 cut.py item glass.png all $O/meeting_room.png 116 96 oak
