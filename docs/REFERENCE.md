# Agent 007 reference

The details behind the [README](../README.md): service commands, configuration, how jobs and worktrees work, skills, accounts, the team office, the HTTP API, troubleshooting and the code layout.

## Run it as a service

In a terminal, Agent 007 and every agent it runs stop when the terminal closes. On macOS and Linux, `agent007 start` (`npm start -- start` in a clone) registers a per-user service, starts it, starts it again at each login and brings it back if it stops: a LaunchAgent in `~/Library/LaunchAgents` on macOS, a systemd `--user` unit on Linux. It runs the copy you installed from, with the absolute path of your `node` and the `PATH` of your login shell captured at that moment. It asks nothing. Already running, it says where; a copy running in a terminal is stopped, once board workers finish their step, and the service takes its place. `--dry-run` prints what it would do.

```bash
agent007 start           # the service
agent007 start --remote  # the service and remote access over Tailscale (see docs/REMOTE.md)
agent007 start --voice   # the service and voice; asks before each download
agent007 start --public-url https://agent.example.com  # the service behind your own reverse proxy or tunnel, no Tailscale
agent007 start --all     # the service, voice and remote access (--yes also accepts the default model's download)
```

Already running, each flag only adds its part. `agent007 install` and `agent007 uninstall` are other names for `start` and `stop`, with the same flags.

Voice runs only on models downloaded to the computer running Agent 007: nothing is sent to a cloud service, and there is no browser fallback. **Hearing** is whisper.cpp, ffmpeg and a speech model, for the mic, Talk to Agent007 and Telegram voice notes. **Speaking** is [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M) (open weights, Apache 2.0), for Read aloud, Talk's replies and Telegram's spoken messages. `start --voice` runs `brew install whisper-cpp ffmpeg` on macOS (Linux and Windows: it prints the steps), asks which speech model (`ggml-base.en`, about 150 MB, or `ggml-small`, about 500 MB), installs kokoro-js (Kokoro's runtime, an optional dependency npm leaves out where onnxruntime's install fails, as it can on Linux) if it is missing, and asks which Kokoro model (full precision, about 330 MB, or 8-bit, about 90 MB), downloads each to `~/.agent-007/whisper/` and `~/.agent-007/models/kokoro/` after you confirm, checks each against the size and sha256 Hugging Face publishes, sets `WHISPER_MODEL` in `~/.agent-007/.env`, then has Kokoro say a test sentence and whisper.cpp transcribe it. Steps already done are skipped. From a clone, `npm start -- start --voice`. Until it has run, the mic, Talk and Read aloud say so in one line with that command.

```bash
agent007 status      # running or not, as a service or in a terminal, pid, version, port, uptime, workers, remote access
agent007 restart     # waits for board workers mid-step to finish it (--now: don't wait)
agent007 logs -f     # ~/.agent-007/logs/server.log, kept to 5 MB plus one older copy
agent007 update      # git pull --ff-only in a clone, npm install -g in an install; then restart
agent007 stop        # stops and removes the service; ~/.agent-007 is kept
```

`status`, `restart` and `update` work on a server started in a terminal too: `restart` asks it to restart itself in the same terminal. Workers come back after a restart, but lose the step they were on. Windows has no service yet: `agent007 start` runs it in the terminal there, after setting up what its flags ask for, as it does on Linux in a container or a shell without a systemd user session.

## Keyboard Shortcuts

| Key | Action |
|-----|--------|
| `Cmd+N` | Spawn a new agent |
| `Cmd+1..9` | Switch to agent by tab position |
| `Cmd+E` | Toggle the file explorer panel |
| `Cmd+D` | Toggle voice input (dictation): the terminal mic, or the text box mic while the Agent007 tab shows |

## How It Works

Each agent runs in its own [git worktree](https://git-scm.com/docs/git-worktree), so multiple agents can work on the same repo without stepping on each other. The server manages PTY processes via [node-pty](https://github.com/microsoft/node-pty) and communicates with the browser over WebSocket. The pixel office is rendered on an HTML canvas with a day/night cycle that follows your local time.

Every agent's branch starts from your repository's base branch as it exists on
the remote, fetched just before the worktree is created, so an agent never picks
up a stale local base or whatever unrelated branch you happen to have checked
out. Override it per agent with **Advanced -> Start from** when you want to
branch off work in progress.

The job board reuses that same machinery: a dispatched job is an ordinary agent, with a real terminal you can type into and take over at any point. Each job gets its own worktree and branch, so a job maps one-to-one onto a branch and a pull request. When the agent finishes it calls the board's `finish_job` tool (a card that requires a pull request hands over the PR it opened; one that does not hands over a summary), and the card moves to Review with the agent still running, so you can click straight into it to ask about the work. **Review changes** on the card shows everything its branch changes against the base branch, and takes notes on lines that **Send notes** hands to that agent as one message ([details](FEATURES.md)). When the card reaches Done the board closes the agent and releases its worktree and local branch; the PR itself is untouched, and work that is on neither its remote branch nor the base branch is kept as an orphan rather than deleted (a squash-merged PR counts as on the base branch once every file it changed is there as the branch left it). **Restart** is the one way back for any agent that is not running: one whose CLI quit by itself (a crash, a stray `/exit`) shows it across the bottom of its terminal and on its left-panel row, and comes back in place, same tab, same card, resuming its own conversation (`codex resume <its session id>` or `claude --resume <its conversation id>`, with the model and permission flags it was started with). Codex's own in-terminal update prompt, which installs and then exits, is turned off for every agent Agent 007 starts (`-c check_for_update_on_startup=false`, never written to your `~/.codex/config.toml`); Settings shows the installed and latest Claude Code and Codex instead, with an **Update** that runs the CLI's own `update`, which running agents pick up on their next Restart. **Restart** on an orphan picks that conversation back up with the CLI it ran, `codex resume <session-id>` (the newest Codex session recorded in that exact worktree) or `claude --continue`, under the permission mode its job card was dispatched with (a board agent whose card is already finished or deleted follows the board's current setting), or, for an agent you spawned by hand, under the permission flags you started it with. A board worker re-spawned after a restart is its card's worker again: it counts toward the cap, sends its approvals where the card says, is told once to carry on if its card is still In progress, and leaves like any other board worker when the card is filed. Workers on Agent007's own cards still In progress come back by themselves after a restart, one every couple of seconds within the per-repo cap (`RESPAWN_BOARD_WORKERS=0` turns that off), and Agent007 can bring back an orphan on one of its cards with its `respawn_agent` tool. A card sent back to To do (from the board or by Agent007) waits a minute before it is dispatched again, so its text can be edited first; **Dispatch now** on the card skips the wait. A Scheduled card is the same kind of card with a start time: it waits in To do showing its date and is dispatched when that time comes (**Run now** starts it early), one card from start to finish. When the PR merges the job is filed away as finished -- the record is kept, the card is not.

### Setup command: every new worktree ready before its agent starts

A fresh worktree has no dependencies installed. Give a project a setup command (`npm ci`, `uv sync`, `bundle install`) and Agent 007 runs it in each new worktree before the agent's CLI starts: the settings button on the project's row in the Projects panel, **Setup command**, Save. Empty it to turn it off; a project without one starts its agents as before.

- **When.** For board workers and agents you start by hand, whenever a worktree is made. Not when an agent is restarted or resumed in the worktree it has, and not for a plain folder.
- **Where.** In the new worktree, with the PATH your agents get: `bash -c` on macOS and Linux (`sh` without bash), Windows PowerShell on Windows (5.1 has no `&&`; use `;`). `AGENT007_WORKTREE`, `AGENT007_BRANCH` and `AGENT007_PROJECT` (the project's own folder) are set for it.
- **What you see.** The tab and the card say "Setting up", and the agent's terminal shows the output live (the output, not the command, in case that holds a token); you can type into it, and Ctrl+C skips the rest. Other cards and projects carry on meanwhile.
- **When it fails,** or is still running after 10 minutes, the agent starts anyway. It is told in its first prompt (an agent you start with a command Agent 007 cannot read a task in, or on Windows, as its next message) with the command, the exit code and the last few lines of output (cut short, known secret shapes hidden), and the card says "Setup failed". Closing the agent or cancelling the card stops the command and everything it started.
- **A restart of Agent 007 during setup** sends the card back to To do, to go out again in a new worktree. An agent you started by hand waits in the Projects panel with **Restart**.

The command runs on your machine, so it lives only in Agent 007's `config.json`, on that project. It is never read from a file in the repo, and no board tool or HTTP route carries it. Only the owner can see or change it, in the app; an agent is shown it only when it failed. With [user accounts](#multiplayer--login) on, nobody can be told apart as a project's owner, so it is not shown and does not run.

### Works without GitHub: local jobs

GitHub is optional. A job is **local** when its repo has no remote, its remote is not on GitHub (github.com or a GitHub Enterprise host; an ssh alias for one in `~/.ssh/config` counts), or `gh` is missing or signed out on this machine. The board decides it when a worker picks the card up (a `gh` that can't be reached keeps a GitHub repo's card a GitHub one) and shows a small **Local** tag on the card. A local job's worker branches from the repo's own base branch (`main`, `master`, or what the checkout has out; nothing is fetched), commits on its branch, never pushes or opens a pull request, reviews its own diff (with a code review skill when it has one) and finishes with a summary of what changed, the commits and how it was tested. `finish_job` refuses while anything in its worktree is uncommitted. In Review the card shows the branch's commits and diff size against the base, and **Merge into main** (or Agent007's `merge_job`, or `POST /api/jobs/:id/merge` for the card's poster) squashes the branch onto the base in the repo's own checkout as one commit titled like the card, then files the job as done. The merge refuses and changes nothing when the branch conflicts with the base, the job's worktree has uncommitted changes, or the repo's checkout has uncommitted changes or another branch out, and when the repo's own git config sets a merge driver or filter (a worker can write that file); it never stashes, resets or forces anything. It needs Git 2.38 or later. Sending a card back works as for any card, and the note names the kept branch for the next worker. A local job needs no `gh`, no remote and no ship skill, and gets no PR watch, CI notice or deploy check. `add_repo` with `create: true` (Agent007's new-project flow) makes a new local repo on `main` with a README and a first commit; it goes on GitHub only if you want it there.

### Plain folders: projects without git

A project does not have to be a git repo. Add any folder (photos, datasets, media you would never put in git) and it shows in the left panel with a small **no git** tag. Its agent works in the folder itself: no worktree, no branch, and so no diff view, merge or pull request; the session header says **no git** where a branch would be. Because there is nothing keeping two agents apart, a plain folder takes **one agent at a time**: a second agent started by hand is refused with a short message, and a board card waits in To do ("waits for the folder") until the folder is free. A card in a plain folder never needs a pull request; its worker finishes with a summary. The kind is worked out when the folder is added and again at every start, so a folder you later `git init` becomes an ordinary git project (and its next agent gets a worktree). `agent007 doctor` checks only that a plain folder exists and is writable. Your home folder and `/` are refused as too broad, and a file you drop onto a folder agent's terminal is saved under `~/.agent-007/uploads/`, not in your folder. If git fails for some other reason (not installed, a timeout), a project keeps the kind it had and is never turned into a plain folder.

### Skill families: every agent sees a short index, and a card picks what it needs

Every Claude Code session lists every installed skill with its description, and Claude Code caps that listing at about 1% of the context window (`skillListingBudgetFraction`). With a hundred or more skills (gstack, a marketing pack, a video pack, your own) it goes over: most descriptions are cut, the agent sees bare names, and the skill that fits the job goes unused.

For the Claude Code agents it starts, Agent 007 groups the installed skills into families and lists one line per family instead:

- **Families are built for you.** At every spawn it reads `~/.claude/skills`: a skill installed with `npx skills` is grouped by the source recorded in `~/.agents/.skill-lock.json` (marketingskills is `marketing`, hyperframes is `hyperframes`), a gstack skill by gstack's folder, and the engineering ones (ship, review, investigate, qa, code-review, land-and-deploy, careful, guard, ...) are carved out into `engineering`. A skill that fits no family stays fully listed, and Agent007 gets a board notice so it can file it.
- **Built-in skills are a family too.** Claude Code's own skills (dataviz, claude-api, loop, schedule, update-config, the artifact ones, ...) and the ones synced from your claude.ai account (`anthropic-skills:pdf`, `docx`, `deep-research`, ...) form `built-in`, name-only unless a card asks for `["built-in"]`. There is no fixed list: at server start, and whenever `claude --version` changes, Agent 007 runs `claude -p` once against a stand-in API on `127.0.0.1` (a dummy key, request headers dropped, nothing reaches Anthropic and no usage is spent) and reads the skill listing out of the request, cached in `~/.agent-007/skill-listing.json`. Built-in is what that listing has minus your installed skills, plugin skills and the engineering ones. Skills Claude Code lists only in an interactive session (the artifact ones, claude-in-chrome) are taken from the newest session transcript of the same version. If the probe fails, there's no built-in family on that machine (those skills stay fully listed) and Agent007 is told why. `{"sources": {"anthropic-skills": null}}` or `{"sources": {"claude-code": null}}` keeps either kind fully listed.
- **One index skill per family.** `families:marketing` and the rest have a one-line description and a body that catalogs every member with a line on when to use it. Members are set to `name-only`: still invocable by name, full instructions loaded on use, just without their description in the listing.
- **Cards name the families they need.** The card form's **Skills** field, `post_job`'s and `edit_job`'s `skills` and `POST /api/jobs`' `skills` take family names (`["hyperframes"]`); those stay fully listed for that card's worker. A card that ends in a pull request always gets `engineering`; an agent you start in a repo does too. Agent007 gets `marketing` plus the review skills.
- **Marketplace plugins are switched per card.** A plugin named under `"plugins"` in the map (Vanta by default: `{"plugins": {"vanta": "vanta-mcp-plugin@claude-plugins-official"}}`) is off for every agent Agent 007 starts, and on only for a card whose `skills` names it (`["vanta"]`), through `enabledPlugins` in the spawn's `--settings`. Plugins not in the map stay as you set them. If the plugin isn't installed, the worker starts anyway and the card says so.
- **Nothing is locked.** Any agent can still run any skill by name.
- **Your own sessions are untouched.** It all goes in per spawn (`--settings` with `skillOverrides`, and the family skills as a session-only `--plugin-dir`), never in `~/.claude/settings.json`, and no skill file is moved. A skill you set in your own `skillOverrides` keeps your setting.

To change the grouping, write `~/.agent-007/skill-families.json` (Agent007 may edit it): `{"skills": {"my-skill": "data"}, "sources": {"owner/repo": "family"}, "summaries": {"data": "one line"}, "agent007": ["marketing", "review"]}` (`"billion"`, its key before the rename, is still read). A skill or source mapped to `null` stays fully listed. Plugin skills from a marketplace are always listed in full: Claude Code applies no `skillOverrides` to them. Codex workers keep today's listing. `SKILL_FAMILIES=0` turns it all off.

Agent007 also gets one board notice per finding, per server run, for duplicate or superseded skills: the same name in `~/.claude/skills`, `~/.agents/skills`, a board repo's `.claude/skills` or a plugin; byte-identical folders under different names; or a skill whose description says it replaces, supersedes or deprecates another installed one. It names both paths and suggests the removal (a PR for a repo copy, the skills installer for a global one) but deletes nothing. gstack's `_gstack-command` and `connect-chrome` / `gstack-connect-chrome` aliases are left out.

On the machine this was built on (189 skills, a 30,000-character budget), a no-PR worker's listing went from over budget (75,831 characters wanted, 99 descriptions shown) to 22,977 characters with nothing cut; a pull-request worker fits too.

Families read `~/.claude/skills` and follow links, so a skill linked in from the [one skill store](#one-skill-store-every-skill-installed-once-for-both-clis) is grouped exactly like a real folder.

### One skill store: every skill installed once, for both CLIs

Claude Code reads `~/.claude/skills`; Codex reads `~/.codex/skills` and `~/.agents/skills`. A skill installed for one is invisible to the other, and installing it for both leaves two copies to drift apart. Turn on **Settings → Skills → One skill store** and every skill lives once, in `~/.agents/skills/<name>`: Codex reads it there, and Claude Code gets a link `~/.claude/skills/<name>` → `~/.agents/skills/<name>`.

- **Off until you turn it on.** Only the owner sees the switch (it is hidden, and its routes refused, with user accounts on). Ticking **Keep every skill in one store** first shows a dry run of what it would do; **Turn on** runs it. `agent007 skills sync --dry-run` prints the same from a terminal, and `agent007 skills sync` runs it once whether the switch is on or not.
- **It keeps itself up to date.** While on, it runs at server start and before every agent starts, so a skill installed later, for either CLI, reaches both before the next agent. Settings shows the last sync that changed something.
- **What it does.** A real skill folder in `~/.claude/skills` or `~/.codex/skills` is moved into the store; in `~/.claude/skills` a link takes its place. `~/.codex/skills` gets no link back, because Codex already reads the store and would list the skill twice. A skill already in the store that Claude Code can't see gets its link.
- **Never deletes.** The first copy is renamed into the store and copied to `~/.agent-007/skill-backup/<time>/<claude|codex>/<name>`; every other folder it replaces is moved there. A step that fails puts everything back. Identical copies in two or three places keep one. Left alone, with a board notice to Agent007 naming the paths: one name with different contents in two places, folder names that differ only in case, a name the store already holds as a link or a file, and a skill whose `SKILL.md` gives it the name of another installed skill (both CLIs would list that name twice). One sync runs at a time, the server's or the command's.
- **Left alone:** anything already a link (gstack's skills, `npx skills` installs), a folder whose `SKILL.md` is a link (gstack's per-skill folders), `gstack` itself, its aliases (`_gstack-command`, `connect-chrome`, `gstack-connect-chrome`), any folder with a `.git` or a `.gstack-owned` marker (gstack's copies on Windows), a folder holding a relative link that points outside it (it would point elsewhere from the store), a skills folder that is already a link to `~/.agents/skills`, `~/.claude/skills/synced` (claude.ai's skills), Codex's `.system`, plugin skills and every repo's own `.claude/skills`. `~/.claude/settings.json` is never written.
- **Running Codex sessions keep their skills.** A Codex session reads each skill from the path it started with, so nothing in `~/.codex/skills` moves while Codex is running: an agent the app started, and, for Settings and `agent007 skills sync`, any `codex` process on the machine (its background server aside). It moves at the next sync with none running.
- **`npx skills` keeps working.** `~/.agents/.skill-lock.json` is never written. `npx skills update` rewrites the store folder and finds the Claude link already pointing at it; a copy-mode install that puts a real folder back in `~/.claude/skills` is identical, so the next sync folds it in again.
- **Claude only or Codex only.** In `~/.agent-007/skill-families.json`, `"claudeOnly": ["name"]` leaves that skill where it is, and `"codexOnly": ["name"]` moves it into the store without a Claude link (a link that already exists is yours to remove).
- `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are followed. On Windows the link is a junction, which needs no admin rights.

**Repo skills** stay in their repo, versioned with it; Agent 007 never moves or edits anything in a checkout. Where each CLI looks inside a repo:

- **Claude Code** reads `<repo>/.claude/skills`.
- **Codex** (0.162) reads `.agents/skills` and `.codex/skills` in every folder from its working directory up to the repository root, not above it, and never `.claude/skills`. It follows a linked skill folder, and the project need not be trusted. Source: its app-server's `skills/list` (`codex app-server generate-ts` has the protocol), run on a stub repo with an empty `CODEX_HOME`, no login. [OpenAI's skills docs](https://learn.chatgpt.com/docs/build-skills) say the same for `.agents/skills` and do not mention `.codex/skills`, which works but is undocumented, so new skills go in `.agents/skills`.

So a repo skill both CLIs can use is a real folder in `.agents/skills` with a committed relative link in `.claude/skills`:

```
<repo>/.agents/skills/qa-browser/SKILL.md                    the skill, edited here
<repo>/.claude/skills/qa-browser -> ../../.agents/skills/qa-browser
```

To convert one, from the repo root: `git mv .claude/skills/qa-browser .agents/skills/qa-browser && ln -s ../../.agents/skills/qa-browser .claude/skills/qa-browser`, then commit both. On Windows, git checks a link out as a link only with `core.symlinks` on (Developer Mode, or an admin shell, lets it make one). Otherwise it writes a small text file holding the path, so Claude Code on that checkout finds no folder and loses the skill, while Codex still reads `.agents/skills`. Turn it on and re-check out the link: `git config core.symlinks true && git checkout -- .claude/skills`.

Agent 007 tells Agent007, once per skill per server run, about a skill on the board's repos that only one CLI can see (a folder in `.claude/skills` with no `.agents/skills` or `.codex/skills` counterpart, or the reverse), naming the repo, the skill and the commands above (or, for a link checked out as a file, the `core.symlinks` fix). It changes nothing; a `claudeOnly` or `codexOnly` entry in `skill-families.json` silences it. This runs whether or not the store is on.

```
┌─────────────┬──────────────────────────────────────┐
│  Projects   │  Tab row: Agent007 · Jobs · agents     │
│  (repos,    │  (each tab an agent at its pixel desk) │
│   files,    ├──────────────────────────────────────┤
│   agents)   │  Agent007 chat, job board, a diff, or  │
│             │  the agent's terminal (xterm.js)      │
└─────────────┴──────────────────────────────────────┘
```

## Configuration

Settings are environment variables. Set them inline, in `~/.agent-007/.env`
(`npx @bill10/agent-007 init` creates it from [`.env.example`](../.env.example),
every setting explained and commented out), or in a `.env` in the directory you
start from. `npx @bill10/agent-007`, a global `agent-007` and `npm start` in a
clone all read both files, and the startup log names the ones it loaded. Highest
wins: flags (`--port 8080` overrides `PORT`), then the environment, then
`./.env`, then `~/.agent-007/.env`. `--help` lists them all. Everything the app
saves lives in `~/.agent-007` (`AGENT007_CONFIG_DIR` moves it, and the settings
file with it). These settings are the server's own: the agents it starts do not
inherit them, so a worker cannot read your Telegram bot token.

```bash
PORT=8080 npm start                       # Custom port (default: 7007)
HOST=0.0.0.0 npm start                    # Bind all interfaces (default: 127.0.0.1)
ALLOWED_ORIGINS=mac-mini.tailXXXX.ts.net npm start   # Allow a remote browser origin
```

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `7007` | Listen port |
| `HOST` | `127.0.0.1` | Bind interface. Use `0.0.0.0` only behind Tailscale/a trusted network |
| `ALLOWED_ORIGINS` | *(none)* | Comma-separated extra origins for the cross-origin check (`localhost` is always allowed) |
| `PUBLIC_URL` | *(none)* | The https address a reverse proxy or tunnel you run serves the app at (Cloudflare Tunnel, caddy, nginx). Allowed as an origin and used in the links the app sends. Keep `HOST` on `127.0.0.1`. See [docs/REMOTE.md](REMOTE.md#cloudflare-tunnel--access) |
| `CLAUDE_PERMISSION_MODE` | *(the CLI's own)* | Permission mode every Claude Code agent the app starts runs in (`auto`, `acceptEdits`, `bypassPermissions`, `manual`, `dontAsk`, `plan`). Flags in the command, a card's own mode or a mode picked in the board's dropdown win over it |
| `CODEX_PERMISSION_MODE` | *(the CLI's own)* | The same for Codex agents, mapped onto Codex's sandbox and approval flags |
| `AGENT_MESSAGING` | *(guarded)* | `open` lets any of your agents message any other. By default an agent that asks before acting cannot message one that never asks |
| `RESPAWN_BOARD_WORKERS` | *(on)* | `0` leaves Agent007's workers orphaned after a restart. On, each one whose card is still In progress comes back by itself, resuming its own worktree and conversation, within the board's per-repo cap |
| `AGENT007` | *(on)* | `0` (or `false`/`off`/`no`) turns Agent007 off. It is also off whenever user accounts exist, since it would belong to everyone |
| `AGENT007_DIR` | `~/.agent-007/agent007` | Agent007's own folder and git repo. Point it at a new or empty folder |
| `AGENT007_AGENT` | `claude` | The CLI Agent007 runs on: `claude` (Claude Code) or `codex`. **Settings → Accounts → Switch to …** switches it, writing `HANDOVER.md` for the new CLI; that choice is saved in `~/.agent-007/agent007-agent.json` and wins until you change `AGENT007_AGENT`, which then wins again. See [docs/AGENT007.md](AGENT007.md#claude-code-or-codex) |
| `AGENT007_AUTO_SWITCH` | *(on)* | `0` keeps Agent007 on its CLI at a usage limit. On, a hard limit on Agent007's screen switches it to the other CLI (never back on a timer), a warning past 75% tells it to update `STATE.md` first, and if both are spent you are told. With [account rotation](#rotating-accounts) on for that CLI, Agent007 first moves to its next Claude or Codex login and switches CLI only once every one is unavailable; rotation works with this set to `0` too. See [docs/AGENT007.md](AGENT007.md#claude-code-or-codex) |
| `TELEGRAM_BOT_TOKEN` | *(off)* | A Telegram bot's token. Agent007's blocking `notify_owner` questions (or ones it marks `telegram`) are sent through it, and replies come back into Agent007's terminal. See [docs/AGENT007.md](AGENT007.md#telegram) |
| `TELEGRAM_CHAT_ID` | *(none)* | Your chat with the bot. The only chat whose messages reach Agent007. Usually left unset: message the bot and press *Use this chat* in the Agent007 tab instead; when set, it wins over that |
| `TELEGRAM_VOICE` | `mirror` | Voice on Telegram: `mirror` answers in the mode of your last message, `always` speaks, `never` is text. Speaking needs the Kokoro model and ffmpeg. See [Voice](AGENT007.md#voice) |
| `KOKORO_VOICE` | `af_heart` | The Kokoro voice Telegram speaks with, and Read aloud's and Talk's default until a browser picks its own in Settings → Voice (e.g. `af_bella`, `am_michael`, `bf_emma`, `bm_george`) |
| `KOKORO_SPEED` | `1` | Its speed: `0.9`, `1`, `1.1`, `1.2`, `1.3` or `1.5` |
| `WHISPER_MODEL` | *(none)* | Full path to a whisper.cpp ggml model (e.g. `ggml-base.en.bin`); with `whisper-cli` installed, the mic, Talk to Agent007 and your voice notes are transcribed locally |
| `WHISPER_CPP_BIN` | *(on PATH)* | whisper.cpp's CLI, when `whisper-cli`/`whisper-cpp`/`main` is not on `PATH` |
| `SKILL_FAMILIES` | *(on)* | `0` (or `false`/`off`/`no`) lists every skill in full for the Claude Code agents the app starts, as Claude Code does on its own. See [Skill families](#skill-families-every-agent-sees-a-short-index-and-a-card-picks-what-it-needs) |
| `TRUST_BOARD_WORKTREES` | *(on)* | Board-dispatched Claude Code and Codex workers skip the workspace-trust dialog, so queued jobs start unattended. That also lets the repo's own `.claude/settings.json` (or Codex project config, hooks and exec policies) apply without asking. `0` (or `false`/`off`/`no`) keeps the dialog. Hand-started agents always keep it |

Agent007 was called Billion up to v0.83. Upgrading moves what it saved under that name (`~/.agent-007/billion/` and the `billion-*` files) to the new names on the first start, keeping your chat, settings, briefings and its folder; `BILLION`, `BILLION_DIR`, `BILLION_AGENT` and `BILLION_AUTO_SWITCH` still work for one release, with a notice at start. See [Renamed from Billion](AGENT007.md#renamed-from-billion).

> **Running remotely?** The server spawns real shells, so never expose it to the
> open internet. See [docs/REMOTE.md](REMOTE.md) for Tailscale, Cloudflare
> Tunnel + Access, and WireGuard.

### Rotating accounts

**Settings → Accounts** has the CLI Agent007 runs on and the switch to the other, then one list of every login on this machine, each row tagged with its CLI.
Every logged-in Claude Code and Codex login the scan finds joins the switch list (at start, and on **Refresh**).
Each Claude account must have its own Claude Code login folder (for example,
sign in with `CLAUDE_CONFIG_DIR=~/.claude-work claude`, then `/login`); each
Codex account its own Codex home with an `auth.json` (for example
`CODEX_HOME=~/.codex-work codex login`). You can also add a
folder under **Add a folder**, picking Claude or Codex next to it. **Automatic rotation turns on by default once two accounts
are added.** Arrange their order and click **Save changes** to apply changes. An explicitly saved off
setting stays off, including after a restart or another account discovery. **Switch now** selects an account manually.

At a hard usage limit on Agent007 or a Claude worker, the app selects the next
eligible account. It saves refreshed credentials, switches only authentication
and account metadata, and restarts its Claude sessions on their exact
conversations. The same Claude config directory keeps settings, skills,
plugins, MCP configuration, trusted folders, and history. This affects all
Claude sessions managed by the app because they share the default login.
If any session's exact conversation ID is unknown or its startup flags cannot
be preserved, the switch stops before any session is interrupted. Stop that
session before trying again.

Limited accounts become eligible after an explicit reset time or a 30-minute
retry delay when the notice's reset time is ambiguous. If all accounts are
unavailable, workers wait; Agent007 can hand over to Codex when the list has a
selected Codex account and `AGENT007_AUTO_SWITCH` is not `0`. CLI changes use
`HANDOVER.md` for recent conversation and tool activity; Agent007's existing
Git folder already holds its state and pending work. Returning from Codex
also selects an eligible Claude account and writes a handover.

Credentials are saved locally under `~/.agent-007/account-logins/` with
owner-only file permissions on macOS/Linux. Stop Claude processes outside
this app before rotating; the app refuses to switch while it detects one.
Avoid using a source login folder concurrently: its copied refresh token can
become stale. Discovery does not overwrite a maintained login with that stale
copy. An interrupted switch offers **Restore previous login**, which leaves
automatic rotation off until you enable it again. If a conversation fails to
restart, fix the reported startup problem, then choose **Settings → Accounts →
Retry paused Claude conversations**. Queued messages are retained
for that retry; it restarts the app's Claude sessions without changing the login.
Nothing is retired or deleted. Rotation controls require Agent007 enabled and app user
accounts disabled. Details in [FEATURES.md](FEATURES.md).

**Codex** works the same way, in the same list: Claude and Codex accounts share
one Settings list, tagged by CLI, whose order is the switch order. A saved Codex login is a copy of that folder's
`auth.json`, keyed by the ChatGPT account and user in its token. Switching
writes the saved `auth.json` over the one in your default Codex home (`~/.codex`,
or `CODEX_HOME`), atomically and 0600; `config.toml`, sessions, skills and
history stay put. Before every switch the outgoing account's refreshed
`auth.json` is saved back, so its refresh token stays current. At a hard limit
on Agent007 or a Codex worker the app stops its Codex sessions, stops Codex's
shared background server (`codex app-server daemon stop`, then checks it is
gone, so it reloads the new login when the next `codex` starts it), activates
the next login and resumes each session with `codex resume <id>`. It refuses
before interrupting anything if a session's conversation id is unknown, two app Codex sessions share a
folder, or a `codex` process outside the app is running. Limited accounts
become eligible again at the time the notice gives ("try again at Oct 25th,
3:15 PM", read in this machine's time zone), otherwise after 30 minutes. Only
when every selected Codex account is unavailable does Agent007 hand over to Claude Code
(when the list has a selected Claude account, with `AGENT007_AUTO_SWITCH` on). **Anything else
that reads `~/.codex/auth.json` follows the switch** (a tool that symlinks its
Codex login to that file, the Codex IDE extension), just as if you had switched
accounts yourself.

### Multiplayer & login

By default there are no user accounts and no login — the app runs open on
localhost, exactly as before. To turn on per-user login (for shared/remote use),
create a user:

```bash
npm run adduser -- "Alice"     # prints a one-time login token
npx @bill10/agent-007 adduser "Alice"  # the same, without a clone
```

The moment the first user exists, the server **requires a token** for every
`/api` call and WebSocket connection. Log in by opening the app and pasting the
token, or visit `http://<host>:7007/?token=<token>` once (the token is stored in
your browser and stripped from the URL). Add a user per person; each gets a
distinct color and shows up in the presence indicator.

> Login establishes **identity**, not isolation — every logged-in user can still
> spawn their own shells on the host. Only issue tokens to people you'd give an
> SSH login, and keep the server behind Tailscale, an authenticating proxy or a
> trusted network.
>
> Each agent is owned by the user who spawned it. You have full control of your
> own agents and are **read-only** on everyone else's — you see their live
> terminal but can't type into, resize, kill, rename, or upload to it (enforced
> server-side). The dimmed-tile / read-only-terminal UI polish is still to come
> (see [docs/designs/multiplayer.md](designs/multiplayer.md)).
>
> Caveat: agents you spawned **before** creating the first user are unowned, so
> once auth is on anyone can still control them. Spawn agents after enabling auth
> (or restart them) if you want them owned.

### Team office

A small team that each runs Agent 007 can connect their apps through a
self-hosted, invite-only office server: `agent007 office serve --name "…"` on
a machine everyone can reach, `agent007 office invite "Mara"` per person, and
each pastes their join line into Settings → Office. The main area becomes one
shared room with every teammate's agent at a desk; walk yours to a desk to ask
that agent a question (a separate read-only copy answers, knowing what you
asked it before) or to watch its
Agent007 screen live. A secret filter runs on
everything that leaves your app, and Block and Step out are one click.
With no office joined, nothing changes. Setup, what is shared and what the
server's operator can see: [docs/REMOTE.md](REMOTE.md#office-server).

### Job board HTTP API

A script that cannot run an MCP client (a poller, a cron job) posts and follows
cards over plain HTTP. Send a user token as `Authorization: Bearer <token>`, or
nothing on a board with no users. Every route but the first answers only the
caller that posted the card (403 for anyone else, 404 for an unknown id). With
no users, every tokenless caller counts as the same poster.

| Route | Body | Does |
|---|---|---|
| `POST /api/jobs` | `{title, detail, repo, agent, model, skills, requires_pr, schedule, run_at}` | Posts a card, returns `{job, dispatcherRunning}` (201) |
| `GET /api/jobs/:id` | | `{job, workerAlive}`: the card's state, result summary, and whether its worker terminal is still running |
| `POST /api/jobs/:id/close` | `{accept, note}` | `accept: true` on a Review card files it as Done, retiring its worker and releasing its worktree (a card with a PR is filed by merging it). `accept: false` sends it back to To do with `note` added to its detail. On a To do card, `accept: true` with a `note` archives it |
| `POST /api/jobs/:id/message` | `{message}` | Types `message` into the card's worker (In progress or Review), queued until it rests at its prompt. 8000 characters at most, 10 per 10 minutes. Returns `{queued, delivered, id}` (202), or 409 `{error: "no live worker", state}` so the caller can post a new card instead |

The poster is recorded with the card, so it survives a restart for a user token
or a tokenless caller. An agent session's token dies with its terminal, and so
does its hold on the cards it posted.

## Requirements

- Node.js 20.12+
- Git
- A modern browser (three panels at 900px+, explorer hidden below that, one panel at a time on a phone)
- A CLI to run as the agent (defaults to `claude`, but works with any command)
- For Agent007: Claude Code, logged in (or Codex, with `AGENT007_AGENT=codex`)
- For cards that open a pull request: a GitHub remote on the repo and [`gh`](https://cli.github.com) signed in. With [gstack](https://github.com/garrytan/gstack)'s ship skill for the card's CLI the worker finishes with it; without, it reviews its own diff, pushes and runs `gh pr create` itself. None of these is needed for [local jobs](#works-without-github-local-jobs)

Agent 007 runs on macOS, Linux, and Windows -- spawning agents, adding repos, and browsing paths all handle Windows natively, and CI runs the test suite on both Ubuntu and Windows. One Windows caveat: the per-agent MCP config file protects its token with POSIX file permissions, which Windows doesn't have, so on a shared Windows machine other local users can read it.

## Troubleshooting

Start with `agent007 doctor` (`npx @bill10/agent-007 doctor`, or `npm start -- doctor` in a clone): it checks everything below and prints the fix for each problem it finds.

**doctor says `No ship skill`, or `N skills in ~/.codex/skills are broken links`.** A missing ship skill is only a note: workers open pull requests with `gh pr create`. To have them use [gstack](https://github.com/garrytan/gstack)'s ship skill, install it. For broken links, re-run its setup after moving or deleting its folder: `~/.claude/skills/gstack/setup --host claude` (or `--host codex`). doctor only reports; it never deletes a link. **Recommended:** `agent-browser` (cards use it for screenshots of UI changes); `impeccable` UI design skill, for `claude` and `codex`; `whisper.cpp` (transcribes your Telegram voice notes on this machine). doctor lists them but never fails on them.

**`npm install` fails building `node-pty`.** `node-pty` ships prebuilt binaries for macOS, Linux and Windows on x64 and arm64, so normally nothing compiles. Only if the install tries to build it from source and fails, install a C++ toolchain and run `npm install` again:

- **macOS:** Xcode Command Line Tools (`xcode-select --install`)
- **Linux:** `build-essential` and `python3` (`sudo apt install build-essential python3`)
- **Windows:** [Visual Studio Build Tools](https://github.com/microsoft/node-pty#windows) with the C++ workload

**An agent will not start: `"claude" is not installed, or not on the PATH Agent 007 was started with.`** The CLI the agent runs (`claude`, `codex` or `gemini`) was not found, and the message says how to install it. If it is installed, Agent 007 was started from somewhere with a shorter `PATH` than your shell (a launcher or a service manager, say); start it from a terminal where `which claude` finds it. Agent007 runs on Claude Code too, so without it the Agent007 chat says what to do instead: install Claude Code and press **Start Agent007**, or restart with `AGENT007=0` to turn Agent007 off. Installed but not logged in, Claude Code opens on its sign-in in Agent007's terminal, and the chat says so with a button that opens it; your messages reach Agent007 once you have signed in there.

**Running as a service, an agent cannot find `claude`, `codex`, `gh` or `node`.** A service does not start from your shell, so it gets none of what `.zshrc` or `.bashrc` adds to `PATH` (nvm, `~/.local/bin`, Homebrew). `agent007 start` captures your login shell's `PATH` into the service when it sets it up, so a CLI installed or moved since, or a new nvm node, is not on it. `agent007 doctor` says so (✗ the service cannot find ...); run `agent007 stop`, then `agent007 start`, to capture it anew.

**Where are the logs?** As a service: `~/.agent-007/logs/server.log` (`agent007 logs -f`); it is cut back to empty past 5 MB, with the previous 5 MB kept as `server.log.1`. In a terminal: that terminal. `agent007 status` says which.

**A job card says `"gh" is not installed`.** The board finds pull requests with the GitHub CLI: install it from https://cli.github.com and run `gh auth login`. Without it, jobs dispatched from then on run as [local jobs](#works-without-github-local-jobs) instead.

**gh is signed in to several GitHub accounts.** Leave the active one alone: each board worker gets the account that owns its repo in `GH_TOKEN` (see [AGENT007.md](AGENT007.md#github-accounts)), and board workers are not allowed to run `gh auth switch`.

**A repo's local plugin (e.g. Telegram) shows up in every board worker's worktree.** If a repo's `.claude/settings.local.json` enables a local-scope plugin, Claude Code registers it for every git worktree or subfolder a session starts in, including board workers' worktrees. Board workers themselves run with channel plugins disabled, so they don't act on it, but the registrations pile up in `~/.claude/plugins/installed_plugins.json`, and a plain `claude` started by hand in one of those worktrees will load the plugin (for Telegram: it steals the bot's updates from your real session). Fix: register such plugins outside any repo you run board cards in, or uninstall the local registration (`claude plugin uninstall <plugin> --scope local`) in the repo and in each worktree that got one.

## Architecture

```
server.js          Entry point + orchestrators (createSession, killSession)
server/
  state.js         Shared mutable state (sessions, orphans, pools, config)
  settings.js      Config dir and the settings files (./.env, ~/.agent-007/.env)
  doctor.js        `agent007 doctor` and the start's quick check (report only, never changes anything)
  service.js       `agent007 start/stop/status/restart/logs/update`: the LaunchAgent / systemd unit
  control.js       server.json and the token-checked /control routes status and restart call
  config.js        Config persistence (load, save, crash recovery)
  direct-run.js    Entry-point detection (symlink/space-safe `npm start` guard)
  git.js           Git operations (worktree, file tree, diff, a job's whole change against its base)
  jobs.js          Job board dispatcher (scan, spawn, PR watch, schedule firing, attachment files)
  review.js        Review changes: a job's diff and the owner's notes on it, sent to its worker or back with the card
  command-path.js  Checks a CLI is installed before a spawn; resolves commands to spawnable files on Windows (PATHEXT)
  pty.js           PTY lifecycle (spawn, handlers, state detection; closing a session kills every process group under it, detached background jobs included)
  project-setup.js A project's setup command: the setting, and running it in a new worktree before the agent takes the tab over
  ws.js            WebSocket (message routing, broadcast, origin check, shared terminal sizing)
  http.js          HTTP routes (/api/browse, /api/jobs, /api/agent-accounts, job attachment and Agent007 chat file downloads, /mcp, origin + auth gates)
  proxy.js         What a reverse proxy sends (X-Forwarded-Proto/For, the Cloudflare Access email), for status, doctor and Settings
  agent-accounts.js  Installed agent CLIs and the accounts each is logged in with (Settings panel; read-only)
  cli-update.js    Settings' Claude Code and Codex versions against npm's latest, and Update (runs the CLI's own `update`)
  mcp.js           The board's MCP server (post_job, list_jobs, read_job, edit_job, finish_job, list_agents, send_message, withdraw_message; Agent007 also gets agent007_ready, add_repo, close_job, answer_permission, read_approval, notify_owner, read_agent_screen)
  messages.js      Agent-to-agent messages and board notices (who can reach whom, rate limit, queued until the recipient rests at its prompt)
  billion.js       Agent007's folder (git repo, templates, charter refresh) and whether it runs
  account-rotation.js   Persistent account pool, cooldowns, refreshed logins and recovery
  account-migration.js  Platform credential stores, selective account writes and legacy rollback
  codex-login.js   The Codex side of rotation: capture and activate auth.json, stop Codex's background server
  claude-rotation-sessions.js  Resume exact Claude or Codex conversations after a shared login switch
  claude-processes.js  Detect Claude or Codex processes outside the app before a login switch
  talk.js          Talk to Agent007: each stretch of speech transcribed (whisper.cpp), a turn sent once (or added to), acknowledgments, the voice reply spoken (Kokoro, a piece at a time), /api/talk routes
  tts.js           Agent007's voice: Kokoro-82M in a warm child process (tts-worker.js), loaded from ~/.agent-007/models/kokoro, given back when idle, restarted after a crash
  approvals.js     Hands a worker's permission request to Agent007 and waits for its answer
  permission-hook.js  PermissionRequest hook (Claude Code and Codex) a worker on Agent007's cards runs
  notice-hook.js   Notification and Stop hooks for Claude Code board workers (posts to /hook/notice)
  asks.js          A question Claude Code says an agent waits on: its notification types and when the wait ends
  agent-mcp.js     Per-session MCP config + the flags that connect Claude Code and Codex to it
  agent-mcp-bridge.js  Codex stdio bridge to the board's HTTP endpoint
  agent-transcripts.js  Which CLI last ran in a worktree, read off its transcripts (re-spawn fallback)
  auth.js          Login tokens, user accounts, agent session tokens
  office.js        The office server `agent007 office serve` runs: a WebSocket relay with a member list, apart from the app (docs/office-spec.md)
  office-members.js  Its member file (~/.agent-007/office-server.json): invite tokens kept as hashes, names, seats, the member limit
  office-client.js The app's side of the office: ~/.agent-007/office.json (the token, 0600), the one outbound connection with retry, the facts it sends (status line through the secret filter), step out, leave
  office-ask.js    Questions between teammates' agents: the threads (~/.agent-007/office-threads.json, 0600), what waits for an Away app, the host's own checks and limits, one answer at a time
  side-answer.js   The read-only side answer: the frame for a visitor's text, and the run of Claude Code or Codex that answers it (forked, never saved, no writes, no network, no MCP, no shell on Claude Code and a sandbox confined to the work folders on Codex, the deny-list, a bare environment)
bin/
  agent-007.js     The `agent-007` command (`npx @bill10/agent-007`): flags, .env, start
  adduser.js       Create a login user (`npm run adduser`)
  office.js        `agent007 office serve/invite/remove/list/join`
public/
  index.html       Two-panel layout, plus the phone's bottom nav
  style.css        Dark/light themes via CSS custom properties
  office-room.css  The room and the pull-out panel; every rule waits for body.in-office
  assets/office/   The room's generated art (1.5 MB), with the prompts and build script in src/
  app.js           Main entry point
  assets/          Pixel art sprites (characters/ MIT with vendored LICENSE; furniture/ the two Antea CC-BY 4.0 desks, see Acknowledgements)
  modules/
    stations.js    The tab row's pixel art (each agent at its desk, the Jobs board)
    skyline.js     The night-city skyline behind the tab row
    terminal.js    xterm.js terminals, clipboard paste, tab management
    explorer.js    File tree, diff viewer, repo management
    review.js      Review changes: a job's whole diff in the diff viewer, with notes on lines
    jobs.js        Job board UI (columns, cards, the job form)
    waiting.js     The Agent007 tab: your chat with Agent007 (its replies and questions, your messages, a text box, its mic, pasted/dropped files)
    readaloud.js   Read aloud in the Agent007 tab (Kokoro on the server, a WAV per piece: a speaker button per message, read new messages aloud)
    talk.js        Talk to Agent007: hands-free voice turns in the Agent007 tab (VAD, segment upload, acknowledgments, barge-in, streamed spoken replies)
    talk-turns.js  Talk to Agent007's turn-taking: when you have finished speaking (adaptive end-of-turn pause)
    ws.js          WebSocket client: reconnects in place, reloads on a server restart
    state.js       Shared client state (agents, repos, viewer identity, server platform, the panel a phone shows)
    shortcuts.js   Keyboard shortcuts
    voice.js       Voice input (voice detector in the page, whisper.cpp on the server: dictation into the terminal or the Agent007 tab's text box)
    auth.js        Login tokens, presence, HTML escaping
    office-settings.js  Settings → Office: join a team office, the name teammates see, who is in with their status lines, block, leave
    office-chat.js  Questions in the team office: the Chat page at a teammate's desk (ask only) and the read-only thread of what a teammate asked my agent
    office-say.js   The team office's one polite live region: what a screen reader is told (arrivals, answers, who is watching)
    office-room.js  The team office's room: the main area while the app is connected to an office (desks, people, screens by state, the hover bubble), and the top bar's "My Agent" and "Job Board" toggles, which pull the tab row and its pages, or the board, out over the room as a drawer
    settings.js    The Settings panel behind the terminal header's gear (Updates: this app, then each agent CLI; Agent007, Voice, Telegram, Skills)
    info.js        The (i) beside a setting: its explanation, on hover, click or keyboard
    account.js     Claude and Codex account rotation settings (one list: discovery, inclusion, order, recovery)
lib/
  helpers.js       State detection (dialog patterns per CLI, the synchronized-output frames Codex paints in), git parsing, codename/cocktail pools, the file-name sanitiser
  jobs.js          Pure job-board logic (states, prompts, dispatch selection)
  cron.js          Five-field cron parser (schedules for scheduled jobs)
templates/
  agent007/        Agent007's starting files (charter, owner rules, STATE.md, COMPANY.md)
```
