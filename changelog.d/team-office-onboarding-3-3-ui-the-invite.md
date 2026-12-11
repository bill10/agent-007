---
bump: minor
---
### Added

- **Invite teammates: start the team office from the page.** Settings → Office has an **Invite teammates** button. It opens a dialog with one field, **Your agent's name**, and **Start the office**. This app then hosts the office, the room appears with you at your desk, and the same dialog shows the **team link** with **Copy**.
- **The host's controls, in one place.** The room's **Invite teammates** button (top left) and Settings → Office show the same things: the link, who is in (online or away), seats ("3 of 12 seats"), **Remove** for each teammate (with "Also reset the link" ticked), **Reset link** and **Close office**. Each one asks once, inline. Teammates who don't host see none of these controls.
- **Notices about the link, shown only when they apply.** A link that only works on this machine says to run `agent007 install --remote`. A plain `http://` link says it is not encrypted. The lock notice says who can still open the app from another machine.

### Fixed

- **A closed office no longer offers "Try again".** A member whose office was closed is told to leave it and ask for a new link.
