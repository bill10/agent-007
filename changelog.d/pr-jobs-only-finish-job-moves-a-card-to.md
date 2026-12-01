---
bump: minor
---
### Changed

- **Only `finish_job` moves a pull-request card to Review.** An open PR on the branch no longer moves it on its own, since the worker may still be pushing review fixes. A worker that opened its PR and then sat idle at its prompt without calling `finish_job` gets one reminder typed into its terminal ("Your pull request … is open: call finish_job with it as pr_url."), once per PR and never mid-turn or into a dialog. If the board can't type into it (its CLI exited, or a restart took it and nothing brings it back), the card says to move it to Review by hand, the board shows a notice, and Billion is told. The poll still writes the "cannot check this repo's pull requests" note, a merged PR still files a card as Done, and a closed one still files a Review card.
- **A worker with no ship skill opens its pull request with `gh`.** Its prompt and `finish_job`'s refusals no longer say `/ship`. They give the steps: review the diff, commit the fixes, push, `gh pr create` with a title and body, then `finish_job`. On the Jobs page the red "install gstack" warning is now a muted "opens its PR with gh" note. Workers with the ship skill are unchanged.
