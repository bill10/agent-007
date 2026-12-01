---
bump: patch
---
### Changed

- **`doctor` no longer fails on a missing ship skill.** Workers without one open their pull requests with `gh pr create`, so it is now a note: "No ship skill for claude: workers open pull requests with gh pr create." (or `codex`). It does not affect the exit code or the check at startup. Broken skill links are still ✗.
