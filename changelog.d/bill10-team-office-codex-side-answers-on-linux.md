---
bump: patch
---
### Fixed

- **A teammate's question to an app whose Agent007 runs on Codex is now answered on Linux.** Before, every such question was refused ("The agent could not answer this one."): bubblewrap could not build the read-only profile, which hid the home folders and then let Agent007's folder inside them back in. On Linux the copy's commands now run on an empty disk that holds only the system's programs, Agent007's folder, your registered projects and Codex's own program, all read-only, with no network. `.env`, key and credential files stay unreadable inside those folders, and nothing else of the disk is there to read. macOS is unchanged. Needs `bubblewrap` installed; `docs/REMOTE.md` lists where Linux differs.
