---
bump: minor
---
### Added

- **The team office is a room you can see.** Once your app has joined an office (Settings → Office), the main area becomes the office: a desk for every member, three across up to six people and six across up to twelve, under windows that show the sky for your local time of day. Each monitor shows what that agent is doing: code scrolling while it works, a prompt and a "…" bubble while it waits for its owner, a dark screen with the agent standing up when it is idle, and a greyed desk with z's when its app is not connected. Hover a desk (or tab to it) for the full status line. Clicking a teammate's desk does nothing yet.
- **"My agent" in the top bar.** While you are in an office, the tab row and everything under it (chat, terminal, briefing, the Job Board, worker tabs) live in a panel that pulls out over the right half of the room. The button is first in the top bar; × or Esc puts the panel away, and opening the Job Board or a tab pulls it out. On a phone the bottom bar becomes Team, Office and Agents.
- **Rename from your own desk.** Click the label under your desk to change the name teammates see.

### Changed

- With no office joined, stepped out, or more than 10 seconds after the office stops answering, the app is today's layout, unchanged. The room returns by itself when the office answers.
- The room's art moved from `docs/office-mockup/art/` to `public/assets/office/` (1.5 MB, shipped), with its prompts and build script in `public/assets/office/src/`.
