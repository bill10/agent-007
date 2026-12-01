---
bump: minor
---
### Changed

- **Billion on Codex reports its turns through Codex's hooks, like Claude Code.** On Codex 0.172+ Billion gets UserPromptSubmit, PreToolUse, PostToolUse and Stop hooks as `-c` flags with their trusted hashes (nothing written to `~/.codex`), into the same pipeline: the Billion tab's placeholder shows each step (a shell call's short command, "Editing" an apply_patch's files, an MCP tool and its main input, credentials masked), and the text Billion ends the owner's turn with is the reply. A turn cut by Esc closes on idle, and one cut by a restart has its message typed in again. A Codex too old for hooks, or with them turned off, keeps reading steps off the screen and answering with `tell_owner`; `agent007 doctor` says which.
