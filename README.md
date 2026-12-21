# Agent 007

[![Tests (Ubuntu)](https://github.com/bill10/agent-007/actions/workflows/test-ubuntu.yml/badge.svg)](https://github.com/bill10/agent-007/actions/workflows/test-ubuntu.yml)
[![Tests (Windows)](https://github.com/bill10/agent-007/actions/workflows/test-windows.yml/badge.svg)](https://github.com/bill10/agent-007/actions/workflows/test-windows.yml)

Run Claude Code and Codex agents from a job board in your browser. A manager agent, Agent007, posts the jobs, reviews the pull requests and merges them. You answer only what needs you.

![The owner asks Agent007 to ship dark mode and fix a login bug; two cards appear on the board, two agents work in their terminals, Agent007 merges the first pull request and asks one question](docs/billion-demo.gif)

*Recorded from the app with stand-in agents. [Full video (43s)](https://github.com/bill10/agent-007/releases/download/v0.29.0.0/billion-demo.mp4).*

## What it does

- **Web terminals.** Each agent runs in a real terminal in the browser, in its own git worktree and branch. Open any of them and type.
- **Job board.** Cards move from To do to In progress to Review. Each gets a worker and ends as a pull request, or a summary for work that isn't code. Run a card now, at a set time, or on a cron schedule.
- **Agent007.** Give it a goal. It posts the cards, reviews each diff, waits for CI and merges. It asks you first about anything that spends money, needs your credentials, touches security, deploys or can't be undone.
- **No GitHub needed.** In a repo without one, jobs run locally and merge on your machine.
- **Team office.** Teammates who each run Agent 007 join one self-hosted office: every agent sits at a desk in a shared room, and you can watch a teammate's agent or ask it a question ([setup](docs/REMOTE.md#office-server)).
- **From your phone.** Open it over Tailscale, talk to Agent007 and hear the replies. Speech runs on your machine.

It runs on your computer and uses the Claude Code and Codex subscriptions you already have. Free, MIT licensed, on macOS, Linux and Windows.

## Quick start

You need Node.js 20.12+, Git, and Claude Code signed in (`claude auth login`).

```bash
npx @bill10/agent-007
```

Open [http://localhost:7007](http://localhost:7007). Agent007 asks for your goal and where new repos go. Add a repo with **+** in the Repos panel, then **+ Job** to queue work or **+ Agent** to start an agent yourself.

To keep it running in the background and start it at login:

```bash
npm i -g @bill10/agent-007
agent007 start            # this computer only
agent007 start --remote   # also your phone and other devices, over Tailscale
```

Cards that open pull requests need a GitHub remote and [`gh`](https://cli.github.com) signed in. The server runs real shells: never expose it to the open internet ([remote access](docs/REMOTE.md)).

## Commands

| Command | What it does |
|---|---|
| `agent007 start` | Install and start the background service (`--remote`, `--voice`, `--all`) |
| `agent007 stop` | Stop and remove the service; your data in `~/.agent-007` stays |
| `agent007 status` | Whether it is running, version, port and workers |
| `agent007 restart` | Restart once workers finish their current step |
| `agent007 update` | Update, then restart |
| `agent007 logs -f` | Follow the server log |
| `agent007 doctor` | Check the setup and print a fix for each problem |
| `agent007 init` | Write `~/.agent-007/.env` with every setting commented out |

## Settings

It works without any. The ones people change, in `~/.agent-007/.env`:

| Setting | What it does |
|---|---|
| `AGENT007=0` | Turns Agent007 off; the app opens on the job board |
| `TELEGRAM_BOT_TOKEN` | Agent007's questions reach you on Telegram too ([setup](docs/AGENT007.md#telegram)) |
| `CLAUDE_PERMISSION_MODE` | Permission mode for Claude Code agents, e.g. `bypassPermissions` |
| `CODEX_PERMISSION_MODE` | The same for Codex |
| `PORT` | Port to listen on (default `7007`) |

Every setting is in [Configuration](docs/REFERENCE.md#configuration).

## FAQ

**Can't Claude Code do this on its own?** Much of it, with enough setup. Agent 007 is that setup, built: workers you can watch and type into, a manager that reviews and merges, and one place their questions reach you.

**Do agents merge their own work?** No. Workers open pull requests. Agent007 reads the diff, waits for CI, then merges or sends the card back.

**What does it cost?** Nothing. Workers use your existing subscriptions.

**What happens at a usage limit?** Cards wait for the reset, or move to your next account if you turn on [account rotation](docs/REFERENCE.md#rotating-accounts). Agent007 can also hand over between Claude Code and Codex.

**Do I have to use Agent007?** No. Use only the terminals, or post the cards yourself.

## Docs

- [Features](docs/FEATURES.md): every feature in detail
- [Agent007](docs/AGENT007.md): the manager agent, Telegram and voice
- [Remote access](docs/REMOTE.md): your phone, Tailscale, Cloudflare Tunnel
- [Reference](docs/REFERENCE.md): configuration, local jobs, setup commands, skill families, account rotation, HTTP API, troubleshooting, code layout
- [Solo Founder Field Guide](docs/SOLO-FOUNDER-GUIDE.md): what agents still leave to a one-person company

## Acknowledgements

- Inspired by [pixel-agents](https://github.com/pablodelucca/pixel-agents), which put AI agents in a pixel office first.
- Character sprites from [pixel-agents](https://github.com/pablodelucca/pixel-agents) (MIT, © Pablo De Lucca; license at `public/assets/characters/LICENSE`), with bases from JIK-A-4's ["Metro City" character pack](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack) (CC0).
- Desk sprites from the Free Furniture Office Equipment Set by Antea (CC-BY 4.0).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE)
