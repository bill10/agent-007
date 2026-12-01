---
bump: minor
---
### Changed

- **The Billion tab shows what Billion is doing as a placeholder for its reply, not as a box in your message.** As soon as you send a message, a quiet bubble appears on Billion's side of the chat. It shows the current step ("Reading …/billion/STATE.md"), a timer, and the steps so far under a closed *Work details*. When the reply comes, it takes that bubble's place, with *Work details (N steps)* on it as before. Only the message being answered gets a placeholder. Messages behind it say "queued" or "waiting for Billion…" in their time line. If a turn ends with no reply (Esc, an API error), the placeholder goes away and your message reads "no reply". A restart brings the placeholder back. A `tell_owner` shown during the turn never adds a second copy of the answer. Codex as Billion shows its `set_status` and screen steps the same way. The placeholder is a polite live region, so screen readers hear each new step once and never the timer, and its pulsing dots stay still under reduced motion. Telegram and Talk to Billion are unchanged.
