---
bump: patch
---
### Fixed

- **Long lines wrap in the file changes drawer.** Since the diff drawer takes half the main area, long lines (HTML especially) ran off its right edge. They now wrap inside the drawer, with a small hanging indent on continuation rows, and the green and red add/delete backgrounds cover the whole wrapped line. Leading indentation and tab width are kept.
