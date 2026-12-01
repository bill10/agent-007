---
bump: minor
---
### Added

- **Works without GitHub: local jobs.** A job whose repo has no remote, a remote that isn't on GitHub (github.com or GitHub Enterprise), or no `gh` signed in for it on the machine now runs as a local job instead of stalling at its pull request. Its worker branches from the repo's own base, commits on its branch, never pushes or runs ship, reviews its own diff and finishes with a summary; `finish_job` refuses while anything is uncommitted. The card wears a **Local** tag and, in Review, shows the branch's commits and diff size. Decided per job when a worker picks the card up.
- **`merge_job` and a Merge button for local jobs.** Billion's new `merge_job` tool, the owner's **Merge into main** button and `POST /api/jobs/:id/merge` squash a local job's branch onto the base in the repo's own checkout, titled like the card, and file the job as done. Refused, with nothing changed, on a conflict, uncommitted changes in either checkout, the checkout on another branch, or a merge driver or filter set in the repo's own git config; it never stashes, resets or forces. Needs Git 2.38+. `read_job` shows a local job's branch, commits ahead of the base and diff stat.
- **`add_repo` with `create: true`** makes a new local repo on `main` with a README and a first commit; a GitHub remote is optional.

### Changed

- **Billion's charter treats local jobs as first-class**: new repos start local, and its Merging section covers reviewing a local card's diff and merging it with `merge_job` beside the GitHub path (CI, `merge_check`).
- **doctor no longer fails a board that doesn't need GitHub**: a repo with no remote, and `gh` missing with no GitHub repo on the board, are "–, not needed"; a local card needs no ship skill. merge-check, the PR watch and CI notices skip local jobs.
