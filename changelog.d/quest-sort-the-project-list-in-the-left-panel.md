---
bump: minor
---
### Changed

- **The project list in the left panel is sorted by last modified, newest first.** A project's time is its newest commit on any local branch (agents' worktree branches included) or its newest uncommitted change; a folder project's is its newest top-level file. Projects that are not found go to the bottom. The list re-sorts only when it is refreshed (a project added, an agent started or stopped, a commit noticed), so it never jumps while you work in it. Hover a project's name to see when it last changed.
