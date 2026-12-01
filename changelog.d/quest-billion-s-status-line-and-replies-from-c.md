---
bump: minor
---
### Changed

- **Billion's step log and replies now come from Claude Code's own hooks, not its screen.** A Claude Code Billion starts with `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop` hooks. Each step under your message is now the tool's own short description ("Run the release test suite", "Reading …/billion/STATE.md") instead of a fixed phrase. The text Billion ends your message's turn with is the reply, even when it never calls `tell_owner`. A `tell_owner` in that turn shows at once but never makes you read the same answer twice. If the server is down when a hook fires, the hook keeps the payload in a spool that the next start takes in, and a message whose turn a restart cut short is typed in again, so its reply still comes. A turn with no Stop (Esc, an API error) closes once Billion rests at its prompt. The hooks use a token of their own that can only report turns, and board workers are denied its folder. Codex as Billion is unchanged (docs/BILLION.md, "Turns from Claude Code's hooks").
