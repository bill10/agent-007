---
bump: patch
---
### Fixed

- **A teammate's question can no longer be answered from a folder named like a secret.** The copy of Agent007 that answers teammates in a team office could not read `.env` or `server.pem`, but with Codex it could read `secrets/db.txt` or `credentials/prod.json`: the names were matched against files only. Each name on the deny-list now also covers a folder of that name with everything under it, in any letter case (`.ENV`, `Server.PEM`), with Claude Code and Codex, on macOS and Linux. The rest of the project is read as before.
- **A Codex installed loose in your home no longer opens that folder to the copy (macOS).** With `codex` sitting in your home, `~/bin` or `~/.local/bin`, the whole folder was readable to the copy's commands. Nothing of Codex's program needs to be, so nothing is.
- **A project registered inside a folder of keys or logins is not read.** A project that is, or lies inside, `~/.ssh`, `~/.aws`, `~/.claude`, `~/.codex`, the app's own folder and the like is left out of the answering copy, and Settings → Office names it. A project that only contains such a folder is read as before, without that folder.
- **Settings → Office says when a project cannot be read because of its own name.** A project in a folder named like a secret (`~/secret-santa`) was never read by Claude Code's copy, without a word. It is now named in Settings → Office, which says to rename the folder. The same now holds with Codex, which read such a project before folders were covered.
- **Codex on Linux answers with more projects registered.** About 60 fit now; about 30 did.

What the deny-list still cannot see is listed in `docs/REMOTE.md`: a hard link to a denied file, a secret in git history with Codex, a secret in a file with a plain name.
