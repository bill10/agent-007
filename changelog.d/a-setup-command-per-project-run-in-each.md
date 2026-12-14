---
bump: minor
---
### Added

- **A setup command per project, run in each new worktree before its agent starts.** Set one (`npm ci`, say) with the settings button on a project's row in the Projects panel, and every new worktree, for board workers and agents you start yourself, is set up before the agent begins. The tab and the card say "Setting up" and the output shows live in the agent's terminal. If the command fails or runs past 10 minutes the agent starts anyway and is told what went wrong, and the card shows "Setup failed". Off unless you set it. The command is kept in Agent 007's own settings, never read from a repo, and only the owner can see or change it, in the app.
- **A project's buttons show on a phone and on keyboard focus.** They used to appear only under a mouse.
