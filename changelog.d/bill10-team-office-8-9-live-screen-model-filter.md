---
bump: minor
---
### Added

- **Live: watch a teammate's Agent007 screen from their desk (team office 8/9).** Walk to a teammate's desk and open **Live** in their panel to see what is on their Agent007 terminal right now: one screen, read-only, never its history. It is off until each person turns it on: joining an office now asks once, with no answer picked, and the switch stays in Settings → Office.
- **The host always knows and stays in control.** While someone has Live open on your agent their name tag and the Teammates list say "watching", and the Agent007 bar shows **Pause Live** with the count. Pause Live, turning Live off, stepping out of the office, or blocking a teammate in Settings → Office each stop the frames at once.
- **Secrets are hidden before a frame leaves your app.** Each frame is the whole visible screen, with wrapped rows joined, passed through the secret filter; what it hides shows as a grey block marked "hidden by <name>'s app". The filter is a net, not a wall: it cannot promise to catch every secret, so assume a teammate may see what is on that screen.
- **A viewer's page only ever draws text.** Frames are rows of plain text with colour numbers, checked for size and shape by the office server, the viewer's app and the page; escape codes and markup from another app are never interpreted. At most 4 frames a second, only when the screen changed, 64 KB each, and the office server keeps none.

### Changed

- New dependency `@xterm/headless` (the same terminal emulator the browser already uses, without a screen): the host's app needs it to know what is on the screen without sending scrollback.
