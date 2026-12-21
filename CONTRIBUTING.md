# Contributing to Agent 007

Contributions are welcome! This project is intentionally simple: vanilla JS, no build step, no framework. That's on purpose to keep the barrier to entry low.

## Prerequisites

- **Node.js 20.12+**
- **Git**

`node-pty` ships prebuilt binaries for macOS, Linux and Windows (x64 and arm64), so `npm install` normally compiles nothing. If it does try to build `node-pty` and fails, see [Troubleshooting](docs/REFERENCE.md#troubleshooting) in the reference.

## Setup

```bash
git clone https://github.com/bill10/agent-007.git
cd agent-007
npm install
```

## Development

```bash
npm run dev    # Start with --watch (auto-restart on changes)
npm start      # Start without watch
```

Open http://localhost:7007 in your browser.

## Testing

```bash
npm test          # Run all tests once
npm run test:watch  # Run tests in watch mode
```

Tests live in `test/`. We use [Vitest](https://vitest.dev/).

- `test/project-setup.test.js` -- A project's setup command: set, cleared and refused (no page, another origin, user accounts on); success, failure, time limit, cancel and a restart of Agent 007 mid-setup, with real worktrees and PTYs and a fake `claude`; `test/client-project-setup.test.js` covers its dialog and the "Setting up" row
- `test/account-rotation.test.js` -- Account enrollment defaults and saved off settings, ordering, refreshed credentials, cooldowns, rollback and crash recovery; `test/claude-rotation-sessions.test.js` covers exact conversation IDs, preserved startup options, stopping every managed Claude session, failed restarts and external-process checks. `test/account-rotation-server.test.js` exercises the owner socket with real PTYs, stable session/job links, queued messages retained after a restart failure, Settings retry and the interrupted-switch spawn block. `test/client-account-panel.test.js` covers discovery, settings, recovery controls and visible errors, and the one list of Claude and Codex accounts (tags, a saved mixed order, each CLI's own active account, the CLI picker for a manual folder). `test/codex-rotation.test.js` is the Codex side, in temp homes with fake `auth.json` files and a stubbed `codex`: the token's account id, capture and an atomic 0600 activation through a symlink, its own registry, A → B → C → A with each refreshed `auth.json` saved back, rollback and recovery, Codex's local reset times, `codex resume <id>` with the session's options, and the outside-process check that lets Codex's background server through; Agent007's Codex pool before the handover to Claude Code is in `test/billion-limit.test.js`.
- `test/helpers.test.js` -- Pure function unit tests (state detection, including that `MESSAGE_PATTERNS` match each CLI's real dialog wording and not prose about permissions, and that `detectState` reads a Codex session's last synchronized-output frame in place of the five-line window while the frame is the newer source; ANSI stripping, git parsing, file-name sanitising, the UTF-8 locale a pty gets when the server has none)
- `test/pty-chunking.test.js` -- Drives the real PTY output handler with captured bytes cut at read boundaries: line reassembly across chunks, and the DEC 2026 synchronized frames Codex paints its pane in (a marker split across reads, a partial repaint merged onto the pane, a frame abandoned after 1s, frame bytes kept out of the line stream, frames read for Codex sessions only). The captures live in `test/fixtures/`: a Claude Code AskUserQuestion dialog, and the Claude Code 2.1 Bash and edit permission dialogs
- `test/server.test.js` -- Integration tests (HTTP API including the job attachment route, WebSocket, PTY lifecycle including a command that is not installed coming back as a readable spawn error, a terminal shown in two windows taking the smaller owner window's size)
- `test/client-markdown.test.js` -- Agent007's chat replies as markdown (`public/modules/markdown.js`): bold, italic, lists nested by indent, code spans and fenced blocks, headings, quotes, rules and aligned tables; raw HTML shown as text, only http(s) and mailto links (each `target="_blank" rel="noopener noreferrer"`), no way out of a link's attribute, bare URLs without the sentence's punctuation, and no forged placeholders. `test/client-waiting.test.js` covers the reply's one-row footer (Work details left, time and speaker right), markdown in Agent007's bubbles but not the owner's, and closing an agent: one out of view (behind the chat, the board or another tab) changes nothing on screen, one in view gives way to its right-hand neighbour, else its left, else the chat (`closeLanding` in `public/modules/state.js`); `test/client-billion-tab.test.js` that a restarted Agent007 never takes over the chat
- `test/client-dom-patch.test.js` -- The keyed in-place list update the Jobs and Agent007 tabs redraw with (`public/modules/dom-patch.js`): an unchanged item kept as the same node, a changed one swapped in place with its focus carried over, the list never emptied so its scroll stays, and the 40px "at the bottom" rule the chat follows new messages by
- `test/client-*.test.js` -- Client module unit tests (auth, state, keyboard shortcuts, the terminal reporting what fits and rendering at the pty's size, resyncing its scroll area when shown so output written while hidden stays reachable (with the xterm version pinned to the one that fix was verified on), voice input, the explorer's collapsible repo sections, the Jobs tab (cards, the job form, its Agent select and the permission modes it hides for a Codex card, pasted and picked attachments), the tab row's stations (each agent at its desk in the office's old art: the status-to-pose mapping and its 300ms typing beat, the line counts on a ready screen, the red X and the bubble, the character and desk per agent with a sprite on disk for each, the Jobs board's post cap and "+N" note against the In progress column, the tab order of Agent007, Jobs and then the agents, the right-click and long-press menu with Rename and Close, the open tab's small x and the arrow keys, in `test/client-stations.test.js`; inline rename in `test/client-rename-tab.test.js`) are unit-tested; `test/client-mobile-view.test.js` covers the phone layout's view state (`setView` moves `body[data-view]` and the bottom nav's `aria-current`, opening a diff lands on the Agents panel and closing it returns to Projects, picking a tab with a diff open stays on Agents, while switching sessions or opening the board in the background leaves the view alone)
- `test/rename-agent007.test.js` -- The rename from Billion (`server/rename-agent007.js`): a fresh install left alone, an old install's folder, files, chat and skill families moved with the handover written first, a second start doing nothing, the old name left where the new one exists, a folder set by `AGENT007_DIR`/`BILLION_DIR` kept in place, and the old names still read (files, env vars with their notices, the `.billion` marker, `billion_ready`)
- `test/billion*.test.js` -- Agent007: its folder and templates, starting and resuming it, the tab it shows when Claude Code is not installed, running it on Codex (the command, AGENTS.md, which CLI wins between `AGENT007_AGENT` and a saved switch, and the switch's order: `test/billion-codex.test.js`), the server's wake-ups and `set_next_wake` (`test/billion-wake.test.js`), switching CLI at a usage limit (the limit-notice matcher against each CLI's wording and ordinary prose, the nudge once per threshold, no second switch within 30 minutes, both CLIs spent, `AGENT007_AUTO_SWITCH=0`: `test/billion-limit.test.js`), the handover read off sample transcripts (`test/billion-handover.test.js`), the on/off switches, its mail and board notices, its board tools, answering workers' permission requests through the hook (and every way that falls back to you), and the review-fix edge cases; the client side is `test/client-billion-explorer.test.js` and `test/client-billion-tab.test.js`, and your chat with it is `test/client-waiting.test.js` (the Agent007 tab next to Jobs as a chat bubble and "Agent007", its badge counting open questions and its aria-label, the phone's *Agent007* button, the chat as the tab a page opens on with no close control, Agent007's terminal tab hidden until opened and closing it leaving the board or the chat up, the thread with the owner on the right and Agent007 on the left and text never as HTML, questions with their choices, recommended first, answered by a tap and collapsing to "you answered", Dismiss, the text box sending on Enter and keeping its text when refused, which open question it answers and × to send a plain message instead, the pinned strip of open questions as one button with its one-time "tap to see all", the Open questions panel it opens (sections by project and their order, answering from a row, a row's text jumping to its bubble, × and Esc, open or closed remembered, the badge opening it), and reading aloud and dictating in the tab: the speaker on Agent007's messages only and its stop state, auto-read off by default, remembered, queued and waiting on *Resume reading* after a reload, and the box's mic sending each stretch of speech to whisper.cpp and appending what it heard, sending nothing, answering the question the box is set to, the one line with the setup command without whisper.cpp or Kokoro, and the silence stop), and `test/client-readaloud.test.js` covers what a message is read as (markdown stripped, URLs as "link", Q-numbers, a question's choices), the pieces sent to Kokoro (the first short, the next fetched while one plays), the voice and speed chosen in Settings, skipped and failed pieces, the one line without Kokoro and the speaker's queue; `test/client-settings-voice.test.js` the Settings voice section
- `test/self-update.test.js` -- Settings' Update (`server/self-update.js`): the npm latest in VERSION form and asked once per 10 minutes, never for npx, `agent007 update` spawned detached into `update.log` (a fake spawn), one update at a time, the busy-worker wait and a failure read back from the log, and What's new (`updateNotes`): only the CHANGELOG sections after this version up to the latest, read from GitHub once per release, and the failure answer with the CHANGELOG link; `test/client-settings-version.test.js` renders the version line and each step, the What's new link and its markdown, and `test/server.test.js` refuses `/api/update` to a signed-in user and another origin
- `test/folder-projects.test.js` -- Plain-folder projects (kind `folder`): adding one, an agent's cwd being the folder itself with no worktree or branch, the one-agent-at-a-time rule (a second start refused, two at once letting one through, a board card held while any agent works there), a card needing no PR and getting a prompt with no git steps, and a folder that is `git init`-ed becoming a git project at the next start or the next agent
- `test/proxy.test.js` -- Running behind a reverse proxy (`PUBLIC_URL`): the URL reduced to its origin, its hostname let through the origin check and no other, its page counted as the owner's browser when the proxy rewrites `Host`, Telegram links using it, a loopback proxy's `X-Forwarded-Proto/For` believed (a real Express app), each Cloudflare Access email logged once, `status`'s remote lines, and `install --public-url` writing `.env` with its warnings; the doctor and install sides are in `test/doctor.test.js` and `test/service.test.js`
- `test/review.test.js` -- Review changes on real repos: the range against a moved base, uncommitted and new files, renames, binary, large and generated files, a deleted worktree or branch, hostile names, notes kept, outdated, sent and not lost, and who may; `test/client-review.test.js` is the drawer (notes added, edited, deleted, reloaded, sent, refused).
- `test/pr-finish-path.test.js` -- A PR job reaches Review only through `finish_job`: the PR poll leaves an In progress card alone with or without an open PR, types one reminder into an idle worker per PR (never mid-turn or into a dialog), tells Agent007 when the worker cannot be typed into, and forgets it on requeue; a worker with no ship skill gets the `gh pr create` steps in its prompt and in `finish_job`'s refusals, and the `/ship` prompt is unchanged with the skill. `test/setup.js` gives the whole suite a skill home with a ship skill, so a machine's own skills never change a prompt
- `test/skill-families.test.js` -- Skill families (`server/skill-families.js`) from fixture skill folders and a `.skill-lock.json`: grouping by lock-file source, gstack's folder and the engineering carve-out, the owner's `skill-families.json` over the defaults (a skill moved, a source renamed, `null` kept listed), the generated family plugin (a family that is gone removed), `name-only` overrides with a card's families and the owner's own overrides left out, merging into a spawn's `--settings` JSON (a settings file left alone, `SKILL_FAMILIES=0`), the defaults (engineering on a PR card, Agent007's map), a card's `skills` field checks, and the unfiled-skills notice to Agent007 sent once per skill
- `test/skill-store.test.js` -- The one skill store (`server/skill-store.js`) in temp homes: a Claude or Codex folder moved into `~/.agents/skills` with its backup and the Claude link, a store skill linked, identical copies kept once, a conflict left alone and told to Agent007 once, links, `synced`, `.system`, gstack, `.git` folders and `claudeOnly` skipped, `codexOnly`, a dry run and a second run changing nothing, families still grouping a linked skill, and the server's sync off until turned on; `test/client-settings-version.test.js` renders its Settings lines, `test/cli.test.js` runs `agent007 skills sync`, and `test/server.test.js` covers `/api/skill-store` (the dry run, the switch, refused to a signed-in user)
- `test/cli-update.test.js` -- Settings' agent CLI versions (`server/cli-update.js`): each CLI's version off its `--version` line against npm's latest (fake registry), Update running the CLI's own `update` one at a time with how it ended (fake execFile), and an unknown or missing CLI refused; `test/client-settings-version.test.js` renders those lines. Restart itself is in `test/server.test.js`: an exited Codex agent back in place on `codex resume <its worktree's session id>` with its model and flags, an exited Claude Code agent on `claude --resume <its conversation id>`, a second click and a running agent refused, `check_for_update_on_startup=false` on every Codex spawn, a non-owner refused, and the orphan Restart (the old re-adopt) tests
- `test/client-ws-progress.test.js` -- A dropped WebSocket keeps the owner's pending message and its placeholder reply (shown still, not pulsing, "Reconnecting… your message is kept") and the reconnect's replay brings it up to date without a reload; the keep-alive ping drops a half-dead socket and reconnects in place; a new server boot reloads once.
- `test/jobs-worker-cap.test.js` -- The board-wide worker limit (`jobBoard.maxWorkers`, default 5, clamped) across repos on top of `maxPerRepo`, Agent007's session not counted, the queue order (Agent007's urgent cards and schedule runs first, then oldest), and memory back-pressure on mocked readings: the swap/disk/macOS-level/mac-mini-guard thresholds (pressure runs two fewer, critical starts none and running workers continue), a stale guard file ignored, `vm.swapusage` and `/proc/meminfo` parsing, the reading cache and `MEMORY_BACK_PRESSURE=0`, cards marked "delayed by memory" and a delayed schedule run going first once memory recovers, and `agent007 doctor`'s memory and worker-limit lines.
- `test/notice-hooks.test.js` -- Claude Code's Notification hook (`server/asks.js`, `server/notice-hook.js`): each notification type (asks, settles, quiet ones, an unknown type logged once across agents), a wait ending on Stop (not a subagent's), on a settle notice and on the screen working again after a quiet look but not on the asking turn's footer, a blank repaint or one quiet frame, the tab reading MESSAGE while it waits, workers' Notification and Stop hooks beside the PermissionRequest hook (none for Codex), the script posting only the type and message with the worker's token, `/hook/notice` touching only the token's own worker and card and refusing Agent007's agent token, a permission ask Agent007 holds shown once, and Agent007's status line saying it is stuck until its next turn event (a spooled notice ignored).
- `test/billion-hooks.test.js` -- Agent007's turns from Claude Code's hooks (`server/billion-hook.js`, `server/billion-turns.js`): the hook script silent and exiting 0 with the server down and the payload spooled, its post with the hooks' token, what `trimPayload` keeps, `/billion-hook` refusing a wrong, missing or agent token, a turn opening on the owner's message, a step per tool call (Bash's description, a path's end, the fixed phrase for a board tool, cut to 140 characters, redacted and credentials masked), another `prompt_id` and a subagent's Stop ignored, the closing text as the reply with its Work details, the one rule for a `tell_owner` in that turn, the spool taken in oldest first (24-hour cut-off, before the payload in hand, after a restart), the idle close of a turn with no Stop (and its Stop still delivering, the message marked `noReply` and cleared when a turn on it opens again, `currentRequest` moving on to the open turn's message or the oldest one not marked), a Codex Agent007 without hooks keeping its screen steps, and board workers denied the hooks' folder; `test/billion-codex-hooks.test.js` is the same pipeline on Codex's hooks, from a recorded turn in `test/fixtures/codex-hooks/` (made-up values): `turn_id` as the turn, a shell call's short command, apply_patch as "Editing" its files, an MCP tool's phrase and main input, the closing text as the reply, the idle close read off Codex's last frame, the four `-c` hook flags with their `hooks.state` trust read from `hooks/list`, and a Codex too old for hooks (version, feature off) passing none, telling Agent007 to use `tell_owner`, and doctor saying so; `test/client-step-text.test.js` is a step's line in the tab (a break allowed after each slash, never HTML).
- `test/billion-step-log.test.js` -- The step log under the owner's waiting message (`server/billion-status.js`): each `set_status` appended as a timestamped step, a Codex Agent007's tool calls read off its screen as fixed phrases only (no command, argument, output, path, secret or prose gets through, an unknown tool or `set_status`/`tell_owner` adds none), only lines below the owner's message on the first look, nothing for a queued message or while Agent007 rests, and the log moving into the reply's Work details; the tab's side (the timestamps, the running timer, following the newest step, queued versus being worked on, the collapse) is in `test/client-billion-round.test.js`.
- `test/client-ws-progress.test.js` -- WebSocket disconnects clear active Agent007 progress, including authentication failures and reconnects, without sending anything to the server.
- `test/client-slow-link.test.js` -- A slow or dropped link: the chat box's send outlasting its timeout, the socket's heartbeat, a reconnect to the same server (same `bootId`) keeping the page, a restart (new `bootId`) reloading it exactly once, the backoff while a proxy opens sockets no server answers, the chat draft across that reload, and the stalled badge for a terminal not on screen.
- `test/theme-tokens.test.js` -- Guards the light theme: the DESIGN.md palette fence against the CSS tokens in `public/style.css`, the terminal's background/foreground/cursor in `public/modules/terminal.js` against those tokens, and that every `:root` token has a light override, and that each `animation: none` under `prefers-reduced-motion` comes after the rules it overrides (a later rule with the same selector would win the cascade and keep the animation running)
- `test/service.test.js` -- `agent007 start/stop/status/restart/logs/update` (and their aliases install and uninstall) against a stubbed launchctl, systemctl, loginctl, git and npm and a temp HOME (never the real `~/Library/LaunchAgents` or systemd): the plist and unit (absolute node and bin, the login shell's PATH read between markers from a bare environment, the log path, XML and systemd escaping read back), launchd's EIO retry, linger, starting when already running, the handover from a copy in a terminal, refusing when the port is taken, `start --remote` in one step, no prompt from start, the status parsers, update's git decisions (local changes, diverged, up to date, `npm install` only on a changed lock), the npm global path, restart's wait for idle workers, the log cap; and one real server started in a terminal, restarted by `agent007 restart` onto a new pid in the same process tree
- `test/office.test.js` -- The office server (`server/office.js`, `server/office-members.js`, `bin/office.js`) in a temp config dir, on its own port: tokens kept only as hashes and the join line read back, names (1 to 40 characters, unique whatever the case), the 12-member limit and seats, two invited apps joining, renaming and one being removed, a wrong token, another protocol version, a missing hello and a browser `Origin` refused, Away on close or two missed pings, the member file's lock and an unreadable member list, what `invite`, `remove` and `list` say when something is wrong, `agent007 office serve`, and that no app module imports the office server
- `test/office-client.test.js` -- The app's side of the office (`server/office-client.js`) against a real office server on its own port, each app with its own `office.json` in a temp dir: the status line through the secret filter (known values and shapes), the fallback line's order, two apps joining and seeing each other with a status, a taken name refused with nothing saved, rename, step out and back, leave, reconnecting after the server restarts, no retry when removed or replaced, `agent007 office join`, the rate limits, and that no view carries the token. `test/client-office-settings.test.js` covers Settings → Office: each state, and teammates' names and lines set as text
- `test/office-ask.test.js` -- Questions end to end (`server/office-ask.js`, and `ask`/`answer` in `server/office.js`): two real apps and a real office server, a hostile member on the raw protocol, the desk rule, limits, an Away app's queue, forged and repeated answers, the secret filter on what leaves.
- `test/side-answer.test.js` -- The read-only side answer (`server/side-answer.js`): the frame, each CLI's flags and settings; the real `claude` binary against a stand-in model that tries to write, read `.env` and the denied paths, run any shell command, reach the network and call MCP tools (skipped where the CLI or a sandbox is missing); the real `codex sandbox` under the run's own profile. `SIDE_ANSWER_LIVE=claude,codex` adds runs with the real models (they spend a little usage).
- `test/client-office-chat.test.js` -- The Chat page, the thread, the row button and the unread counts in happy-dom: text only, checked sizes, nothing added with no office.
- `test/client-office-drawer.test.js` -- The office drawer's left edge (`public/modules/office-drawer.js`): the width limits, the saved width, drag, arrow keys and double-click, and one terminal refit per resize.
- `test/client-office-room.test.js` -- The room (`public/modules/office-room.js`) in happy-dom: where the desks stand for 1 to 12 members, the four looks and their screens (still under reduced motion), names and status lines staying text, the page put back exactly when the app is not connected to an office, the 10 seconds a room outlives an office that stopped answering, My agent's pull-out panel, and the art in `public/assets/office/` being complete and under 1.7 MB
- Plus focused server-side suites: the `agent007` command, `init`, settings-file precedence and the startup Settings line, and the package.json/VERSION match (`cli`), `agent-007 doctor`'s checks, its report and the start's quick check against stubbed probes, with no real CLI or network (`test/doctor.test.js`), turning `changelog.d/` fragments into a version and a CHANGELOG section (`test/release.test.js`), finding a CLI before a spawn and the install hint when it is missing, plus Windows PATHEXT resolution (`test/command-path.test.js`), adduser, auth, origin checks, branch cleanup/sync, worktree cleanup (what is deleted and what is kept as an orphan, including a squash-merged branch whose files are already on `origin/<base>`), git diff, worktree retry (including concurrent adds into one repo taking turns, with a failed add not holding up the rest), entry-point detection (`test/direct-run.test.js`), the job board's prompt, dispatch, permission mode, agent choice (Claude Code or Codex, the Codex permission-flag mapping, the mid-spawn recheck that abandons a card edited while its agent was starting, and re-spawning an orphan with the CLI it ran and its card's permission mode, or, for a hand-spawned agent, the permission flags it was started with: read through the `PERMISSION_FLAGS` allowlist in `lib/jobs.js` in every spelling, stopping at `--`, one per flag, with a board dispatch recording none and a board orphan whose card is gone following the board's current mode; both the Codex mode mapping and the allowlist's Codex and Claude Code entries are run through the installed CLI's parser when there is one, so the tables cannot drift from what the CLIs accept; and the transcript probe in `server/agent-transcripts.js`, including the Codex session id a re-spawn resumes by, which must be that exact worktree's and never a sibling worktree's) and attachment storage (`test/jobs.test.js`, `test/jobs-dispatch.test.js`, `test/jobs-permission-mode.test.js`, `test/jobs-agent.test.js`), the cron parser, scheduled-job lifecycle and what a server restart recovers, including the CLI note and permission flags an orphan inherits from a crashed session's record (`test/cron.test.js`, `test/jobs-scheduled.test.js`, `test/jobs-scheduled-dispatch.test.js`, `test/jobs-restart.test.js`), one-time schedules (`test/jobs-once.test.js`: `run_at` turned into a one-date cron, `once` archiving the schedule after its single run and staying due through a hold, the restart sweep of one-date schedules that have already run, archiving a To do card, and an archived schedule staying archived across a restart; Agent007's `close_job` on a To do card is in `test/billion-board-tools.test.js`), the CI watch on Review cards (`test/jobs-ci-watch.test.js`: Agent007's CI-finished notice once per head commit and run, re-armed by a push or a re-run of a failed job, never for a card it did not post, and a merged PR filed on the same poll), and the board's MCP tools (`test/mcp-protocol.test.js`, `test/mcp-endpoint.test.js`, `test/agent-mcp-config.test.js`, `test/agent-mcp-bridge.test.js`), and reaching the owner (`test/owner-telegram.test.js`: notify_owner's Telegram send, its errors with the token redacted and its rate limit, replies from any chat but the owner's ignored and the owner's typed into Agent007's terminal, the getUpdates offset, stopping the poll, everything off without settings, the Agent007 tab's questions persisting and dismissing, and `tell_owner` and the owner's messages kept in the chat thread, all against a mocked fetch; `test/owner-rounds.test.js`: rounds, with the round times read from config.json (defaults, `[]` off, the owner's time zone across DST), notify_owner queueing per project with its position and `rank`, blocking or `telegram: true` going out at once, a release taking the top two per project and consolidating the last round's open questions (not ones asked outside a round), one Telegram message per round with the brief and link, Agent007's one-line notice kept until it runs, the first-start migration, a missed round released once, `list_round_queue`/`drop_queued`/`set_round_brief`/`set_status`, the status line's fading text, starting a round early (and the clock not releasing it again), the round's item numbers and "1d 3d" from the chat or Telegram, each owner message pending until a `tell_owner` of its own (a server notice answering none), Cancel on a queued owner message (`test/owner-cancel.test.js`: taking it out of Agent007's queue, idempotent, the delivery race, kept through a reload or restart, an Agent007 CLI switch, voice, attachments and Telegram), and per-message progress persisted across restart, with terminal output excluded and the token redacted at the explicit status source; `test/client-billion-round.test.js` is the tab's This round view (sections per project, numbered cards answered by tap, Done, "1d" or a typed reply folding in place, the counter, Start the round now, Earlier closed, a draft, focus and scroll kept through an update, the This round / Chat switch), its status line, and the thread's pending messages and the placeholder reply on Agent007's side (created on send, updated per step in place as a polite live region with the timer outside it, replaced by the reply where it stands with Work details kept open or closed, gone on a no-reply close, one only for the message being answered with queued and later ones quiet in their meta line, no duplicate with a mid-turn `tell_owner`, back after a reload), and a queued message's Cancel (two taps, struck through once cancelled, "Already sent to Agent007" when delivery won); `test/owner-answers.test.js`: `choices`/`recommended` checks and the MCP schema, Telegram inline buttons, answers from the app as `[Owner via app] Q<n>:` and from Telegram by button or reply-to, other chats ignored, open → answered / dismissed, the phone's copy edited even when the app answered first, a question's `project` (a board repo in any case, `general`, an unknown name lower-cased and capped, or read off a GitHub URL or a repo's name in the text), old `waiting.json` items, the 50 open / 30 closed cap, and who may answer; `test/chat-reply-matching.test.js`: which waiting message a reply answers (a typed "Q3:" answer's turn is the owner's and its closing text is its reply, a queued typed answer's Cancel opening its question again, and a `tell_owner` or `set_status` from a background turn answering and adding a step to none, so the waiting message's steps stay until its own reply); `test/owner-chat.test.js`: the Agent007 tab's chat thread, the owner's typed message reaching Agent007 as `[Owner via app]` or refused while Agent007 is not running, empty and oversized text refused, a message that answers the question it names, questions as bubbles that follow their status, the bot token redacted from everything kept, the newest 500 kept in `chat.json` with open questions kept past the cap, a missing or broken file, and Telegram messages and replies in the same thread; and `test/owner-voice.test.js`: TELEGRAM_VOICE's mirror/always/never and the long or links/code/paths text-only rule, the multipart `sendVoice` upload with its caption, spoken by a stand-in Kokoro in `KOKORO_VOICE` at `KOKORO_SPEED`, text when the Kokoro model or ffmpeg is missing, the owner's voice note transcribed and delivered as `[Owner via Telegram, voice]` with any caption kept, a note with no words answered and nothing delivered, a stranger's ignored, the reply when whisper.cpp is not set up, the 5 minute / 20 MB caps, and the token kept out of errors, with fetch and spawn mocked; `test/tts.test.js`: Kokoro's child process run with a stand-in worker script (loaded once and kept warm, restarted after a crash with the cut-off piece said by the fresh child, a piece or a load that takes too long, memory given back when idle), the one line with the setup command without the model, voice and speed checks, one piece at a time and a flood refused, the pieces a text is cut into (the first short), the `/api/voice` routes, and a grep that no `SpeechRecognition` or `speechSynthesis` is left in `public/` and no ElevenLabs or `say` setting in the code, config, docs or doctor), and agent-to-agent messaging (`test/messages.test.js`: delivery only while the recipient rests at its prompt and nobody is typing, who can reach whom including the never-asks rule, `AGENT_MESSAGING=open` lifting it and the reason a refused sender is given, the per-pair rate limit and queue cap, and the `list_agents`/`send_message` tools), and Agent007 reading a worker's screen (`test/read-agent-screen.test.js`: ANSI stripping, the line and size caps, only workers on Agent007's own cards, an exited worker, and the screen quoted as untrusted), and the `.env` permission defaults (`test/permission-defaults.test.js`: `CLAUDE_PERMISSION_MODE`/`CODEX_PERMISSION_MODE` added to a command someone starts unless it already names a permission flag, never to a board worker's command, the board using each CLI's default until a mode is picked in its dropdown, and what a re-spawned agent resumes in), and pre-trusting board worktrees (`test/claude-trust.test.js`: for Claude Code, the one `~/.claude.json` entry added with everything else kept and a malformed or missing file left alone; for Codex, the per-run `-c projects=` trust flag reaching a board worker's spawn and not a hand-started one's, and nothing written; and `TRUST_BOARD_WORKTREES=0` and hand-started agents opting out)

> **Windows note:** `vitest.config.js` keeps node-pty external so its native
> addon is never transformed, which is what lets `test/server.test.js` load on
> Windows at all. The two `0600` mode assertions in
> `test/agent-mcp-config.test.js` are skipped there because Windows has no POSIX
> permission bits, so the MCP config file is not owner-only on Windows (see
> TODOS.md). The PTY lifecycle tests spawn `echo`, `cat` and `sleep`, so they
> need those on `PATH` (Git for Windows provides them). CI runs the suite on
> both ubuntu and Windows, so a change that passes locally on macOS/Linux can
> still go red on the Windows leg. Windows also refuses to delete a folder a
> process still has open (EBUSY/EPERM), so remove a test's temp folder with
> `removeTempDir` from `test/temp-dir.js`, which retries and only warns if it
> still can't.

### Releases

**A PR never edits `VERSION`, `package.json`'s version, `package-lock.json`'s
version or `CHANGELOG.md`.** It adds one changelog fragment instead,
`changelog.d/<branch-name>.md`:

```markdown
---
bump: patch
---
### Added

- **What changed, in bold.** Why it matters and how to use it.
```

`bump` is `major`, `minor`, `patch` or `micro` (the part of `VERSION` it
raises). Each PR's fragment is its own file, so PRs written in parallel never
conflict on the version or the changelog. Title the PR without a version
(`feat: ...`, not `v0.6.7.0 feat: ...`): the version is picked at merge.

Releases are automatic. On every push to `main`,
`.github/workflows/release.yml` runs `scripts/release.js`, which reads the
fragments, raises `VERSION` by the largest `bump` among them, writes
`package.json` and `package-lock.json`, adds a `## [X] - date` section to
`CHANGELOG.md` with the fragments' notes, and deletes the fragments; the
workflow commits that to `main` as `vX release: <PR headline>`. It then tags
that commit `vX`, publishes a GitHub Release whose notes are that section, and
publishes the version to npm as
`@bill10/agent-007` (npm rejected the unscoped `agent-007` as too close to
`agent007`). PRs merged close together can share one release. A merge with no
fragment (a typo fix, a test) makes no release. `test/release.test.js` covers
the version arithmetic and the fragment collection.

npm publishing uses OIDC trusted publishing, so there is no npm token: the owner
sets it up once on npmjs.com, on the `@bill10/agent-007` package page under
Settings → Trusted Publisher, with GitHub Actions, repository
`bill10/agent-007` and workflow `release.yml`. npm only shows that page once
the package exists, so the very first version is published by hand
(`npm publish --access public` from a clean checkout of the release commit,
after `npm pkg set version=` the npm version below).

### Versions

`VERSION` is four-part (`MAJOR.MINOR.PATCH.MICRO`), but npm only takes
three-part semver. Two translations follow from it:

- `package.json` (and `package-lock.json`) carry `MAJOR.MINOR.PATCH`, the
  first three parts. `scripts/release.js` writes them with `VERSION`.
  `test/cli.test.js` fails when they disagree, and the release workflow
  refuses to publish.
- npm gets `MAJOR.MINOR.(PATCH*1000 + MICRO)`, which the release workflow
  sets just before `npm publish`, so a MICRO release reaches npm too:

| VERSION | package.json | npm |
|---------|--------------|-----|
| 0.6.0.0 | 0.6.0 | 0.6.0 |
| 0.6.0.3 | 0.6.0 | 0.6.3 |
| 0.6.2.1 | 0.6.2 | 0.6.2001 |

The order holds as long as MICRO stays under 1000. `agent-007 --version`
prints `VERSION` itself.

## Code Style

- **Vanilla JS.** No TypeScript, no framework, no build step. This is intentional.
- **ES modules.** All files use `import`/`export`, not `require`.
- **No external linter.** Keep it readable. Match the style of surrounding code.
- **Design system.** Colors, naming pools, and UI conventions live in [DESIGN.md](DESIGN.md).

## Architecture

```
server.js          Entry point + orchestrators
server/
  state.js         Shared mutable state
  settings.js      Config dir, ./.env + ~/.agent-007/.env loading, startup Settings line
  doctor.js        `agent-007 doctor` and the start's quick check (report only)
  config.js        Config persistence
  direct-run.js    Entry-point detection (npm start guard)
  git.js           Git operations
  jobs.js          Job board dispatcher (scans, spawns agents, watches PRs)
  command-path.js  Checks a CLI is installed before a spawn; resolves commands to spawnable files on Windows (PATHEXT)
  pty.js           PTY lifecycle
  ws.js            WebSocket routing
  http.js          HTTP routes and the user/agent auth gates
  agent-accounts.js  Installed agent CLIs and their logged-in accounts (Settings panel; read-only)
  mcp.js           The board's MCP server (post_job, list_jobs, read_job, edit_job, finish_job, list_agents, send_message; Agent007 also gets agent007_ready (billion_ready, its old name, still works), add_repo, close_job, answer_permission)
  messages.js      Agent-to-agent messages and board notices (reach, rate limit, delivery queue)
  billion.js       Agent007's folder, templates and charter refresh (docs/AGENT007.md)
  billion-hook.js  The hook script Claude Code runs for Agent007's turns (posts to /billion-hook, or spools), and its --settings
  billion-turns.js Agent007's turns from those hooks: steps, the reply, the spool, the idle close
  account-rotation.js   Persistent account pool, cooldowns, refreshed logins and recovery (docs/FEATURES.md)
  account-migration.js  Platform credential stores, selective account writes and legacy rollback
  codex-login.js   The Codex side of rotation: capture and activate auth.json, stop Codex's background server
  claude-rotation-sessions.js  Resume exact Claude or Codex conversations after a shared login switch
  claude-processes.js  Detect Claude or Codex processes outside the app before a login switch
  approvals.js     Hands a worker's permission request to Agent007 and waits for its answer
  permission-hook.js  PermissionRequest hook (Claude Code and Codex) for workers on Agent007's cards
  notice-hook.js   Notification and Stop hooks for Claude Code board workers (posts to /hook/notice)
  asks.js          A question Claude Code says an agent waits on: its notification types and when the wait ends
  agent-mcp.js     Per-session MCP config for spawned Claude Code and Codex agents
  agent-mcp-bridge.js  Codex stdio bridge to the board's HTTP endpoint
  agent-transcripts.js  Which CLI last ran in a worktree, and the Codex session id to resume, read off its transcripts (re-spawn)
  auth.js          Login tokens, ownership, agent session tokens
  office.js        The office server `agent007 office serve` runs: a WebSocket relay with a member list, apart from the app (docs/office-spec.md)
  office-members.js  Its member file (~/.agent-007/office-server.json): invite tokens kept as hashes, names, seats, the member limit
  office-client.js The app's side of the office: ~/.agent-007/office.json (the token, 0600), the one outbound connection with retry, the facts it sends (status line through the secret filter), step out, leave
  office-ask.js    Questions between teammates' agents: the threads (~/.agent-007/office-threads.json, 0600), what waits for an Away app, the host's own checks and limits, one answer at a time
  side-answer.js   The read-only side answer: the frame for a visitor's text, and the run of Claude Code or Codex that answers it (forked, never saved, no writes, no network, no MCP, no shell on Claude Code and a sandbox confined to the work folders on Codex, the deny-list, a bare environment)
bin/agent-007.js   The agent-007 command (npx @bill10/agent-007, npm start): flags, init, settings, start
bin/adduser.js     Create a login user (npm run adduser)
bin/office.js      agent007 office serve/invite/remove/list/join
scripts/release.js changelog.d/ fragments -> VERSION, package.json, CHANGELOG (run by release.yml)
scripts/demo/      Re-records the README demos with stub claude/gh on a scratch server (scratch.mjs): the hero GIF, video and screenshot (record.mjs) and the phone-call video and teaser (phone-call.mjs); usage atop each
lib/               Pure functions, tested (helpers.js, jobs.js job logic, cron.js parser)
public/            Frontend (vanilla JS, no build)
templates/agent007/ Agent007's starting files (charter, owner rules, STATE.md, COMPANY.md)
                   (STATE.md and CLAUDE.md size limits: SIZE_LIMITS in server/billion-size.js)
```

## Submitting a PR

1. Fork the repo
2. Create a branch (`git checkout -b my-feature`)
3. Make your changes
4. Run tests: `npm test`
5. Add your `changelog.d/<branch-name>.md` fragment (see [Releases](#releases))
6. Open a PR with a clear description of what and why
