---
bump: minor
---
### Added

- **The office server, the first piece of the team office.** `agent007 office serve` runs a small relay that a team's Agent 007 apps will connect to, with `agent007 office invite "Name"`, `office remove "Name"` and `office list` to manage who may. It is invite-only with one token per app, keeps only token hashes, seats 12 members unless `--limit` says more, and stores nothing but the member list. Apps cannot join it yet, and the app itself is unchanged. See "Office server" in `docs/REMOTE.md` and `docs/office-spec.md`.
