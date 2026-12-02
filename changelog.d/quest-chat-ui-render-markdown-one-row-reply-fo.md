---
bump: minor
---
### Changed

- **Billion's chat replies render markdown.** Bold, italic, lists, inline code, code blocks, links, headings and tables show formatted instead of as raw symbols. Rendering is safe: every character is escaped first, so HTML in a message shows as text, and links (http, https and mailto only) open in a new tab.
- **A reply's footer is one row.** Work details on the left; the time and the Read aloud speaker on the right. Opened, the steps take the bubble's full width below. It stays one row on a phone too.

### Fixed

- **Closing an agent no longer pulls you off the chat.** Closing an agent whose terminal isn't on screen leaves the current tab as it is (the chat, the job board or another terminal). Closing the one on screen moves to the tab beside it, or to the chat when none is left. A restarted Billion no longer takes over the chat either.
