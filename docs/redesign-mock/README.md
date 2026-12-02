# Layout redesign mock

Static, clickable mock for owner approval. Nothing in the app changed.
Open `index.html` straight from disk (no server, no build).

## What it shows

- No office canvas. Each agent's character and desk sit in its tab: the tab
  header is a small lit "window" in the city with the desk + character inside,
  then the name.
- Tab row background: a pixel night skyline (layered building silhouettes,
  sparse gold and blue lit windows, the odd red antenna light, one crescent
  moon). It stays night in both light and dark themes; the city scrolls with
  the tabs, the moon stays put.
- Agent007 (was Billion) first, Jobs second, then the agents. The pinned pair is
  set apart from the agents by a thin divider.
- Tabs scroll sideways. "Auto" tab mode switches to narrow tabs (station only,
  name in the tooltip; the active tab keeps its name) as soon as the row
  overflows.
- Left panel heading reads "Projects".
- Three poses: working (typing, two-frame animation), needs you (hand up,
  orange "!" bubble that bobs), idle/done (head down, lid shut, z's, dimmed
  window). Animations stop under `prefers-reduced-motion`.

## Controls in the mock

- Click tabs or agents in the Projects panel; arrow keys move between tabs.
- Double-click an agent tab to rename it; the x on a tab closes it.
- Sun icon toggles light/dark.
- "Mock" box (bottom right, not part of the design): 3 or 8 agents,
  tab mode Auto / Full / Compact, link to the poses close-up.
- URL parameters for screenshots: `?agents=8&tabs=full&view=raven&scroll=end&theme=light&ctl=hide`.

## Sprite size

Station: 22 x 20 art px (a 20 x 18 room in a 1px window frame), drawn at 2x
= 44 x 40 CSS px in the tab row. Character: 8 x 11 art px. Close-ups at 6x.
SVG rects with `shape-rendering: crispEdges` and `image-rendering: pixelated`.
Skyline: 320 x 30 art px tile at 2x (640 x 60), so the tab row is 60px tall.
All art is placeholder.

## Notes

- `--text-dim` is lifted from `#6b7280` (3.9:1) to `#7a818e` (4.7:1) here, for
  readable labels. That's a suggestion for the real token.
- Below 900px the Projects panel hides; below 700px a bottom bar picks
  Projects or Agents (the old Files / Office / Terminal bar loses Office).
