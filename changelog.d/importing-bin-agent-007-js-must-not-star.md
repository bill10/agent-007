---
bump: patch
---
### Fixed

- **Importing `bin/agent-007.js` no longer starts the server.** The CLI's startup path now runs only when the file is the process entry point (the npm bin symlink and `npx` still count), so a test or tool can import it safely.
