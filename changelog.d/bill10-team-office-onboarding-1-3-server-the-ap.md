---
bump: minor
---
### Added

- **Your app can host the team office, with one link for the whole team.** The office relay now runs inside the app's own server (at `/office-server`), so whatever address reaches your app reaches the office: no second server, no second port. Hosting seats you at once and comes back each time the app starts. Instead of a join line per person, you share one team link (`https://<your app>/office/join#…`); each app that joins with it gets a key of its own, and the link can be reset at any time. The UI for it comes in the next releases; the server API (`/api/office/host`, `/link/reset`, `/remove`, `/close`) is in docs/office-spec.md, section 6.6. `agent007 office serve` and per-person join lines work as before.
- **The team link opens a small page.** Its one button, "Open in Agent 007", opens the visitor's own app with the link filled in; three lines say how to install Agent 007 first. Nothing joins until that app's owner presses Join.
- **`agent007 start`** starts the app, the same as `agent007` with no command.
