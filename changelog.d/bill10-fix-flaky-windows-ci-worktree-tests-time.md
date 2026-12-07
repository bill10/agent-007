---
bump: micro
---
### Fixed

- **A spawn into a repo with no `origin` remote no longer runs a doomed fetch.** git read "origin" as a local path and started `sh` just to fail. On Windows that starts the MSYS runtime, which on CI runners could hang about 10 seconds per spawn and timed out the worktree tests. The start-point test fixtures are now built without clone or push for the same reason.
