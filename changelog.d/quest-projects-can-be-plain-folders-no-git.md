---
bump: minor
---
### Added

- **A project can be a plain folder, not only a git repo.** Add a folder of photos, datasets or other big files you don't want in git: it shows in the left panel with a **no git** tag, and its agent works in the folder itself, with no worktree, branch, diff, merge or pull request (the session header says **no git** where the branch would be). One agent at a time works in a plain folder: a second one started by hand is refused with a short message, and a board card waits in To do until the folder is free; its worker finishes with a summary. The folder picker lists git repos first but lets you select any folder. A folder you later `git init` becomes a git project at the next start, and `agent007 doctor` checks only that a plain folder exists and is writable.
