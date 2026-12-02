---
bump: patch
---
### Fixed

- **The rename to Agent007 keeps the agent's own conversation.** Moving its folder from `billion/` to `agent007/` used to end the CLI conversation and start a new one from a `HANDOVER.md`. Now the conversation is carried over and the next start resumes the same session in the new folder, with no handover: Claude Code's transcripts are copied (never moved) to the new folder's project dir and resumed by id, and a Codex session is resumed by id with `tui.resume_cwd="current"`. The handover is written only when there is no conversation on disk to carry.
