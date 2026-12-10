---
bump: micro
---
### Added

- **The team office's secret filter.** `server/secret-filter.js` takes text and returns it with secrets replaced by `[hidden]`: exact known values (raw, URL-encoded and JSON-escaped), provider keys (`sk-`, `sk_live_`, `ghp_` and kin, `github_pat_`, `xoxb-`, `AKIA`, `AIza`, `npm_`) and the app's own tokens, `Bearer`/`Basic` credentials, JWTs, PEM private keys, URL passwords and secret-looking `NAME=value` / JSON fields. It strips terminal escape codes first, stays linear on 1 MB lines and never throws. Nothing calls it yet: the office cards that send a status line, side answers and Live frames will. No behaviour changes.
