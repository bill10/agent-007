---
bump: minor
---
### Added

- **Join a team office from Settings → Office.** Paste the join line whoever runs the office server sent you (`agent007 office invite`), pick the name teammates see, and Settings lists everyone in the office with a status line and whether each agent is working, needs its owner, is idle or is Away. `agent007 office join '<line>' --name "Name"` does the same from a terminal. Rename there at any time; a taken name is refused with a sentence.
- **Step out of the office.** One switch disconnects the app: nothing is shared while out, teammates see your agent as Away, and it stays out across restarts until you switch back. Leave this office forgets the invite.
- **Your status line is filtered before it leaves.** Only the copy sent to the office: secret-named settings, the app's tokens and well-known key shapes become `[hidden]`. Your own status bar is unchanged. In the office the line stays for its 30 minutes; with none, the office shows "Needs its owner: 2 questions", "3 workers running", "Working" or "Idle".
- The app's server holds the one connection to the office and reconnects by itself, with backoff, when the office server restarts. The token is kept in `~/.agent-007/office.json` (owner-only) and never reaches a browser. An app with no office set up is unchanged. See docs/REMOTE.md, "Joining an office".
