---
bump: micro
---
### Fixed

- **The Live frame-rate tests no longer depend on how fast the machine is.** They now drive their own clock, so a slow CI runner cannot fail them. Tests only; nothing in the app changes.
