---
bump: micro
---
### Fixed

- **Agent007's status line no longer keeps an old `set_status` line after its turn ends.** An idle Agent007 used to show its last `set_status` words (for up to 30 minutes) as if it were still doing that. The line now clears when the turn ends, on its Stop or, when no Stop comes, once the idle check closes the turn. The steps already logged under your message stay in Work details.
