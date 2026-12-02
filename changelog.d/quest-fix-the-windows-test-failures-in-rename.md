---
bump: micro
---
### Fixed

- **The rename to Agent007 keeps the conversation on Windows whichever way Claude Code names the folder.** The copied transcripts now go under both the folder's long-name form (what Claude Code under Bun records, with 8.3 short names such as `RUNNER~1` expanded) and the form it was given (what a Node build of Claude Code records), so `--resume` finds the conversation either way. The rename-carry tests resolve their temp home the same way as the code, so they pass on the Windows CI again.
