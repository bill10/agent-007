# Layout redesign mock, v2

Static, clickable mock for owner approval. Nothing in the app changed.
Open `index.html` straight from disk (no server, no build).

v2 change, from the owner: "Keep the current pixel characters. Just put them
at the place of the tab header. Keep them the same old size."

## What it shows

- No office canvas. Each tab is that agent's own office workstation, drawn
  with the office's own art at the office's own size, name underneath (as the
  office labels its desks).
- Art: the app's own sprite files, loaded by relative path
  (`../../public/assets/characters/char_N.png`, `../../public/assets/furniture/desk.png`
  / `desk2.png`); nothing copied. `office-art.js` follows
  `public/modules/office.js`: desk sprite cropped below its baked-in monitor at
  Z = 3 (96 px wide), the office's procedural monitor, character frames 16x32
  at CHAR_SCALE 2 (32x64 CSS px) at DESK_CHAR_X/Y, monitor glow, bubble.
- Status is the office's, frame for frame:
  - Working: back to you, typing (sheet columns 3/4 every 300 ms), code scrolls on the screen, desk glow pulses.
  - Needs you (MESSAGE): chair turned to you (column 3), white "..." bubble by the head.
  - Ready for you (WAITING): facing you (column 3), prompt + blinking cursor on the screen, or +/- line counts.
  - Idle: standing at the desk (column 1), dark screen with one drifting dot. The office also walks idle agents to the sofas; a tab keeps them at the desk.
  - Ended (DISCONNECTED): empty chair, the office's dark overlay and red X.
- Jobs tab: the office's "In progress" job board on its A-frame stand, one
  pinned post per running job, plus an orange count of jobs that need you.
- Agent007 (Billion, who has its own desk in the office) first, Jobs second,
  then the agents, set apart by a thin divider.
- Night skyline behind the row (now 320 x 66 art px at 2x = 640 x 132, to match
  the row); stays night in light and dark themes; the city scrolls with the
  tabs, the moon stays put. The art uses the dark theme's gold accent in both
  themes for the same reason.
- Close and rename live in a right-click menu on an agent tab (long-press on a
  phone, Shift+F10 / the menu key from the keyboard; F2 renames the focused
  tab). No x on the tabs. Agent007 and Jobs have no menu: they can't be closed.
- Tabs scroll sideways. "Auto" switches to narrow tabs once the row overflows.
  The art never shrinks, so narrow only means an agent tab gets no wider than
  its desk (96 px) and a long name is cut with an ellipsis (full name in the
  tooltip). Agent007, Jobs and the open tab keep their whole names.
- Left panel heading reads "Projects". Below 900px it hides; below 700px a
  bottom bar picks Projects or Agents.

## Sizes

- Tab row: **132 px tall** (was 60 px in v1): 8 top + 98 art + 2 + 18 name + 6 bottom.
- Tab: 108 x 132 (96 px art + 6 px each side; 104 px in narrow mode).
- At 1440 x 900 with the Projects panel open, Agent007 + Jobs + 8 agents just
  fit (1204 px). A ninth agent, or a narrower window, starts the sideways scroll.

## Controls in the mock

- Click tabs or agents in the Projects panel; arrow keys move between tabs.
- Right-click an agent tab for Rename / Close agent.
- Sun icon toggles light/dark.
- "Mock" box (bottom right, not part of the design): 3 or 8 agents, tab mode
  Auto / Full / Compact, link to the status close-ups (`poses.html`).
- URL parameters for screenshots:
  `?agents=8&tabs=full&view=raven&scroll=end&theme=light&ctl=hide`, plus
  `menu=<agent id>` (open the right-click menu), `rename=<agent id>` (inline
  rename), `t=<ms>` (freeze the animation clock).

## Notes

- `--text-dim` is lifted from `#6b7280` (3.9:1) to `#7a818e` (4.7:1) here, for
  readable labels. That's a suggestion for the real token.
- Under `prefers-reduced-motion` the tab art is drawn once and holds still.
- Which character sheet and desk each agent gets is fixed in the mock for a
  spread; the app picks them by hashing the agent id (`charVariant`).
