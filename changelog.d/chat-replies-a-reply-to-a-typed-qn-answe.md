---
bump: patch
---
### Fixed

- **A typed answer to a question gets its reply in the Billion chat.** Answering with *Reply* and typing ("Q3: …"), or replying to the question on Telegram, now waits for Billion's reply like any message: queued with Cancel while Billion is busy (cancelling opens the question again), the placeholder with its steps, then the text Billion ends that turn with, shown under it. Before, that reply never appeared.
- **A note from a turn you did not start no longer answers your waiting message.** A `tell_owner` or `set_status` from a board notice or a scheduled cycle now shows on its own, even when it names your message with `reply_to`. Your message keeps its steps until its own turn's reply arrives, and that reply shows under it, instead of the note taking its place and the real reply being dropped.
