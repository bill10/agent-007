---
bump: minor
---
### Added

- **Billion and board workers say when Claude Code waits on a question, even a dialog the screen patterns miss.** Claude Code's Notification hook now runs for Billion (with its turn hooks) and for every Claude Code board worker (beside the PermissionRequest hook, with the worker's own token, scoped to its own card). A waiting worker's card shows Claude Code's message and "Answer it in its terminal", and its tab reads as needing you; Billion's status line says "Stuck on a question in its terminal". The wait ends on Stop, an idle or question-done notice, or the agent working again on screen. A permission ask Billion is already answering shows once. Codex has no Notification hook, so Codex agents are unchanged. See docs/BILLION.md, "Questions from Claude Code's Notification hook".
