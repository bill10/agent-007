---
bump: minor
---
### Changed

- **`agent007 start` now starts Agent 007 and keeps it running.** After `npm i -g @bill10/agent-007`, that one command registers the login service (macOS and Linux), starts it and prints the address, without asking anything. Already running, it says where. A copy running in a terminal is stopped and the service takes over its port, once board workers finish their step (`--now` skips the wait). To run it in a terminal as before, use plain `agent007` (or `npm start` in a clone); scripts and containers that ran `agent007 start` in the foreground should switch to that.
- **`agent007 start --remote` starts it with remote access over Tailscale, in one step,** and prints the local and the tailnet address. Already started, it only adds the remote access. `--voice`, `--public-url` and `--all` work the same way.
- **`agent007 install` is now another name for `start`.** So `install --remote` and `install --voice` also start the service, and plain `install` no longer asks about voice and remote access. After moving node or a CLI, run `agent007 stop`, then `agent007 start`.
- **Windows, npx copies and shells without a systemd or launchd user session,** which have no service, run in the terminal with `agent007 start`, with a line saying so.

- **`start` copies only Agent 007's own settings** from the current folder's `.env` to `~/.agent-007/.env`, never a project's other keys.

### Added

- **`agent007 stop`** stops and removes the service; `~/.agent-007` is kept. `agent007 uninstall` still works.
