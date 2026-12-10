---
bump: minor
---
### Added

- **The team office is finished and ready for a third person (team office 9/9).** `docs/REMOTE.md` now walks the whole path in order: run the office server, invite, join, the room, what leaves your app and when, what the server's operator can see, the secret filter's limits, and Pause, Block, Step out and Leave.
- **The office has a name.** `agent007 office serve --name "Ember Works"` keeps it in the member file; every app shows it at the top of the Teammates list and in Settings → Office, with the address beside it.
- **Keyboard and screen reader.** Every desk is a button whose label says who sits there, in what state, who is standing at it and what Enter does. Enter on a row or a desk walks there and puts the focus in the question box; Esc closes the panel and returns the focus to where it was; arrows move between Chat and Live. A teammate arriving at your desk, someone starting or stopping to watch your screen, an answer, a refusal and a new question to your agent are announced politely, once each.

### Changed

- **Every refusal says what happened and what to do, where you are looking.** A full office says how many it seats and that the host can restart with a higher `--limit`; a join line used by a second app says one line is for one app; too many renames, questions or moves each get their own sentence (under the name box, in the thread, over the room); an office server of another version says to update both.
- **A crowded desk stays readable.** Names are drawn over every figure, never under one. Visitors behind the chair stand a full figure apart, and the middle spot, which covers the host, is given out last, so the host stays in view until a fifth visitor arrives.
- **A removed member's question threads go with them**, and the thread file is written at most once every 300 ms instead of on every change.

### Fixed

- **Esc on the Chat | Live switch did not close the panel**, and a switch in Settings → Office (Pause Live, Pause questions, Step out) dropped the keyboard focus while it saved.
