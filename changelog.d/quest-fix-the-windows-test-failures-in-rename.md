---
bump: micro
---
### Fixed

- **The rename-carry tests pass on Windows again.** They resolved their temp home with the JS `realpathSync`, which keeps Windows 8.3 short names (`RUNNER~1`), while the rename copies Claude Code's transcripts under the long name, as Claude Code itself does (it files a project under the native realpath of its folder). The tests now resolve it the same way; the rename's code was already right.
