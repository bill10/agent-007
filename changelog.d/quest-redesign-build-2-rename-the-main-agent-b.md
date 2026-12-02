---
bump: minor
---
### Changed

- **The main agent is now called Agent007 (it was Billion).** Its tab, chat ("Message Agent007"), briefings, settings, Telegram messages, voice, the `agent007` command's help, `agent007 doctor` and the docs all say Agent007, and its charter has it introduce itself as Agent007. The settings are now `AGENT007=0`, `AGENT007_DIR`, `AGENT007_AGENT` and `AGENT007_AUTO_SWITCH`; its inbox tool is `agent007_ready`. The design notes moved to `docs/AGENT007.md`.

### Upgrading

- **Your chat history, settings, briefings and the agent's folder carry over by themselves.** The first start of this version moves `~/.agent-007/billion/` to `~/.agent-007/agent007/` (its git history, `STATE.md`, `COMPANY.md` and your rules in `CLAUDE.md` with it), gives `billion-agent.json` and the other `billion-*` files the `agent007-` prefix, and rewrites the agent's messages in `chat.json` and the `"billion"` key in `skill-families.json`. It logs one line saying what it moved, deletes nothing, and a second start does nothing. Moving the folder ends the conversation its CLI was in, so the end of it is written to `HANDOVER.md` first and the agent starts a new conversation that reads it (a folder set with `BILLION_DIR` stays put and resumes). For this release the old names still work: `BILLION`, `BILLION_DIR`, `BILLION_AGENT` and `BILLION_AUTO_SWITCH` are read (with a line at start asking you to rename them), `billion_ready` answers as `agent007_ready`, and `send_message` to "Billion" reaches Agent007. See "Renamed from Billion" in `docs/AGENT007.md`.
