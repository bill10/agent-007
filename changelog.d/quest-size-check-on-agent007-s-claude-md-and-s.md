---
bump: patch
---
### Added

- **Agent007 keeps its STATE.md and CLAUDE.md small.** On each wake the server measures STATE.md (limit 8 KB), CLAUDE.md (10 KB) and each file CLAUDE.md imports with an @-line (8 KB each), never the charter or other files Agent 007 writes on start. One over its limit adds a line to the cycle prompt asking Agent007 to prune it, at most once a day unless it grows another 20%. The charter's new "Keeping your files small" says how: drop finished items, merge duplicates, never cut an owner's rule on its own, and ask the owner, one question per cut it isn't sure of.
