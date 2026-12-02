---
bump: minor
---
### Added

- **Quote any message in the Agent007 chat.** Every bubble (Agent007's, yours, system updates) has a quiet Quote beside its time: it shows on hover or focus on a desktop and is always there on a phone. Quote puts `re: “…”` over the text box, like answering a question's "Answers Qn" (picking one replaces the other; × drops it). The sent message keeps what it quotes (`quotes`/`quoted` in chat.json) and shows the same `re: “…”` line on top, which scrolls to and flashes the quoted message. Agent007 gets the quoted words on a first line, `[Owner via app] (re: "…")`, then your message with its line breaks. A `/command` sent with a quote goes as a message about the quote, never run; drop the quote to run it.
