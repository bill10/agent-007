#!/usr/bin/env node
// agent007 (or agent-007, the older name) — the command `npx @bill10/agent-007`
// (or a global install, a service from `agent007 start`, or `npm start` in a
// clone) runs.
//
// Loads settings (server/settings.js: ./.env, then ~/.agent-007/.env; the real
// environment and --port win over both), then starts server.js. Everything the
// server reads or writes resolves from the package or from ~/.agent-007, so it
// runs the same from node_modules as from a clone.

import { spawn, spawnSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'fs';
import { basename, join } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { parseArgs } from 'util';
import { configDir, loadSettings, settingsLine } from '../server/settings.js';

// Each .env.example setting has a line here; test/cli.test.js checks that.
const HELP = `Usage: agent007 start [--remote | --voice | --public-url <url> | --all [--yes]] [--port <n>] [--dry-run]
       agent007 stop | status
       agent007 restart [--now] | logs [-f] [-n <lines>] | update [--now]
       agent007 [--port <n>]
       agent007 init
       agent007 adduser "Display Name"
       agent007 handover
       agent007 doctor
       agent007 skills sync [--dry-run]
       agent007 office serve [--name "Office name"] [--port <n>] [--host <address>] [--limit <n>]
       agent007 office invite "Name" [--url <address>] | remove "Name" | list
       agent007 office join '<join line>' [--name "Name"]

agent007 start runs Agent 007 at http://localhost:7007 (or --port) and keeps it
running; add --remote to reach it from your other devices too. With no command,
it runs in this terminal until you close it. agent-007 is the same command under
its older name; in a clone, npm start -- <command>.

Run it (macOS and Linux; on Windows, start runs it in the terminal):
  start            Start Agent 007 now and at every login, and bring it back if
                   it stops (a LaunchAgent, or a systemd --user unit), with your
                   login shell's PATH. Asks nothing. Already running, it says
                   where; a copy running in a terminal is stopped and the
                   service takes over (once board workers finish their step,
                   unless --now). After moving node or a CLI: stop, then start.
                   --dry-run prints what it would do, with any flag below
  start --remote   The same, plus remote access over Tailscale: tailscale serve
                   --bg <port> (kept across reboots) and this machine's ts.net
                   name added to ALLOWED_ORIGINS in ~/.agent-007/.env, then a
                   restart. Needs Tailscale installed and logged in; never
                   replaces another site on the HTTPS port. Already started?
                   It only adds the remote access
  start --voice    The same, plus voice, all on this computer: whisper.cpp
                   + ffmpeg (Homebrew on macOS; instructions on Linux and
                   Windows) and a speech model in ~/.agent-007/whisper to hear
                   you, the Kokoro-82M voice model in ~/.agent-007/models/kokoro
                   to speak. Each download shows its size and asks first, and
                   is checked; WHISPER_MODEL goes in ~/.agent-007/.env
  start --public-url <url>
                   The same, reached through a reverse proxy or tunnel you run
                   (Cloudflare Tunnel + Access, caddy over WireGuard), no
                   Tailscale: PUBLIC_URL=<url> in ~/.agent-007/.env, and the
                   service bound to 127.0.0.1. Point the proxy at
                   http://127.0.0.1:<port>; docs/REMOTE.md. With --all, takes
                   the place of Tailscale
  start --all      The service, voice and remote access; --yes accepts the
                   default model's download
  stop             Stop and remove the service; ~/.agent-007 is kept
  install, uninstall
                   Other names for start and stop, with the same flags
  status           Running or not, how, pid, version, port, uptime, workers,
                   remote access (PUBLIC_URL, the proxy's last request)
  restart          Restart it, in a terminal or as a service. Waits for board
                   workers mid-run to finish their step unless --now
  logs             The service's log (~/.agent-007/logs/server.log); -f follows
  update           git pull (a clone) or npm install -g (an install), then
                   restart

Other commands:
  init             Create ~/.agent-007/.env, a commented settings template
  adduser          Create a login user and turn on login for the server
  handover         Write Agent007's HANDOVER.md now, from the conversation of
                   the CLI it runs on (a switch writes one by itself)
  doctor           Check what Agent 007 needs (Node, claude/codex, gh, git,
                   your repos, the port, settings, Telegram, the service) and
                   say how to fix what is missing. Changes nothing. Exits 1 on
                   a problem
  skills sync      Move every skill folder in ~/.claude/skills and
                   ~/.codex/skills into ~/.agents/skills and link it back
                   for Claude Code, so both CLIs see each skill once. Old
                   folders go to ~/.agent-007/skill-backup; two different
                   copies of one name are left alone. --dry-run only says
                   what it would do. Settings can run it by itself

Team office (docs/office-spec.md, docs/REMOTE.md):
  office serve     Run the office server, the relay a team's apps will connect
                   to, on ws://127.0.0.1:7008 (--port, --host). Invite-only: it
                   keeps a member list in ~/.agent-007/office-server.json and
                   nothing else. Seats 12 members unless --limit says more.
                   --name is what teammates see the office called (kept).
                   Reach it over a tailnet or a TLS proxy; docs/REMOTE.md
  office invite    Add a member and print their join line once: the server's
                   address and a new token, of which only the hash is kept.
                   --url is that address (wss://...), asked for once
  office remove    Delete a member, by name or by the id list shows; a
                   running server drops them at once
  office list      Members, their ids, and when each was last seen
  office join      Join an office with this machine's Agent 007: the join line
                   you were sent, in quotes, and --name for the name teammates
                   see (else the one on the invite). The same as Settings →
                   Office. The token is kept in ~/.agent-007/office.json

Options:
  -p, --port <n>   Port to listen on (overrides PORT)
  -h, --help       Show this help
  -v, --version    Print the version

Settings (default in brackets):
  PORT                    Port to listen on [7007]
  HOST                    Interface to bind; 0.0.0.0 to reach it from a phone
                          or over Tailscale [127.0.0.1]
  ALLOWED_ORIGINS         Extra hostnames the browser may use, comma-separated,
                          e.g. your tailnet name [none]
  PUBLIC_URL              The https address a reverse proxy or tunnel serves
                          the app at; allowed as an origin and used in links
                          (docs/REMOTE.md) [none]
  OFFICE_OWNER            While hosting an office, who besides this machine's
                          own Tailscale login may open the app from another
                          machine: logins or emails, comma-separated [none]
  CLAUDE_PERMISSION_MODE  Mode Claude Code agents start in: auto, acceptEdits,
                          bypassPermissions, manual, dontAsk, plan [Claude's own]
  CODEX_PERMISSION_MODE   The same for Codex agents [Codex's own]
  AGENT_MESSAGING         open = any agent may message any other [guarded]
  RESPAWN_BOARD_WORKERS   0 = Agent007's workers stay orphaned after a restart [on]
  MEMORY_BACK_PRESSURE    0 = start board workers whatever swap and disk say [on]
  AGENT007                0 turns off Agent007, the always-on agent [on]
  AGENT007_DIR            Agent007's folder and repo [~/.agent-007/agent007]
  AGENT007_AGENT          claude or codex: the CLI Agent007 runs on. A switch
                          from the app holds until this changes [claude]
  AGENT007_AUTO_SWITCH    0 = Agent007 stays on its CLI at a usage limit
                          instead of switching to the other [on]
  TELEGRAM_BOT_TOKEN      Bot token for Agent007's questions on your phone [off]
  TELEGRAM_CHAT_ID        Your chat with that bot; only it reaches Agent007 [none]
  TELEGRAM_VOICE          mirror, always or never: Agent007's messages as
                          voice (Kokoro + ffmpeg) [mirror]
  KOKORO_VOICE            Kokoro voice for Telegram, and Read aloud's and
                          Talk's default (af_heart, am_michael...) [af_heart]
  KOKORO_SPEED            Its speed: 0.9, 1, 1.1, 1.2, 1.3 or 1.5 [1]
  WHISPER_MODEL           whisper.cpp model file; your speech is transcribed
                          locally [off]
  WHISPER_CPP_BIN         whisper.cpp CLI if not on PATH [whisper-cli]
  TRUST_BOARD_WORKTREES   0 keeps Claude Code's and Codex's folder-trust
                          prompt for job board workers [on]
  SKILL_FAMILIES          0 lists every skill in full for the Claude Code
                          agents Agent 007 starts, no families [on]

Set them in the environment, in ~/.agent-007/.env (\`agent007 init\` writes it,
every setting explained and commented out), or in a .env in the current
directory. Highest first: flags, environment, ./.env, ~/.agent-007/.env.
The older names BILLION, BILLION_DIR, BILLION_AGENT and BILLION_AUTO_SWITCH
still work for now, with a notice at start (the new name wins where both are
set); rename them.

State lives in ~/.agent-007 (AGENT007_CONFIG_DIR to move it).
See https://github.com/bill10/agent-007#settings
`;

async function main() {
  // As launched, before any settings file: what a restart or a service starts
  // from, so an edited .env is read again rather than frozen in.
  const launchEnv = { ...process.env };
  const SERVICE_COMMANDS = ['start', 'install', 'stop', 'uninstall', 'status', 'restart', 'logs', 'update'];

  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        port: { type: 'string', short: 'p' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        'dry-run': { type: 'boolean' },
        now: { type: 'boolean' },
        voice: { type: 'boolean' },
        remote: { type: 'boolean' },
        'public-url': { type: 'string' },
        all: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        follow: { type: 'boolean', short: 'f' },
        lines: { type: 'string', short: 'n' },
        limit: { type: 'string' },
        host: { type: 'string' },
        url: { type: 'string' },
        name: { type: 'string' },
      },
    });
  } catch (err) {
    console.error(`${err.message}\n\n${HELP}`);
    process.exit(2);
  }
  const { values, positionals } = parsed;

  if (values.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (values.version) {
    console.log(readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim());
    process.exit(0);
  }

  if (values.port !== undefined) {
    const port = Number(values.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      console.error(`--port must be a whole number from 1 to 65535, not "${values.port}"`);
      process.exit(2);
    }
    // Before the files load, which never overwrite a variable already set.
    process.env.PORT = String(port);
    launchEnv.PORT = String(port);
  }
  // A server `start` ran in a terminal (Windows, an older version) that restarts itself stays in that terminal.
  if (['start', 'install'].includes(positionals[0]) && positionals.length === 1 && process.env.AGENT007_RESTARTED) positionals.shift();
  const starting = ['start', 'install'].includes(positionals[0]);
  // With no command it is PUBLIC_URL for this run; start writes it to the settings file instead.
  if (values['public-url'] !== undefined && !starting) {
    process.env.PUBLIC_URL = values['public-url'];
    launchEnv.PUBLIC_URL = values['public-url'];
  }
  if (starting && positionals.length > 1) {
    console.error(`${positionals[0]} takes no "${positionals[1]}"\n\n${HELP}`);
    process.exit(2);
  }
  if (positionals.length && !['init', 'adduser', 'handover', 'doctor', 'skills', 'office', ...SERVICE_COMMANDS].includes(positionals[0])) {
    console.error(`Unknown command: ${positionals[0]}\n\n${HELP}`);
    process.exit(2);
  }

  const settingsFiles = loadSettings();

  // Said the way it was launched, so it can be pasted back.
  // A service runs bin/agent-007.js itself: a clone's is `npm start`, an install's `agent007`.
  function ownCommand(sub) {
    const said = (() => {
      if (process.env.npm_command === 'exec') return `npx @bill10/agent-007 ${sub}`;
      if (process.env.npm_lifecycle_event) return `npm start -- ${sub}`;
      const name = basename(process.argv[1] || '');
      if (name === 'agent007' || name === 'agent-007') return `${name} ${sub}`;
      if (process.env.AGENT007_SERVICE) return existsSync(new URL('../.git', import.meta.url)) ? `npm start -- ${sub}` : `agent007 ${sub}`;
      return `npx @bill10/agent-007 ${sub}`;
    })();
    return said.trim().replace(/ --$/, '');
  }
  const initCommand = () => ownCommand('init');

  // This program again in this terminal, reading the settings files anew. Its exit code.
  const again = (args) => [...process.execArgv.filter(a => !a.startsWith('--watch')), process.argv[1], ...args];
  const relaunch = (args, env) => spawnSync(process.execPath, again(args), { stdio: 'inherit', env }).status ?? 1;

  if (SERVICE_COMMANDS.includes(positionals[0])) {
    const { runCommand, defaultContext, FOREGROUND } = await import('../server/service.js');
    const result = await runCommand(positionals[0], values, defaultContext({ launchEnv, cmd: ownCommand }));
    if (result !== FOREGROUND) { process.exitCode = result; return; }
    // No service here: run it in this terminal, below. What a flag just wrote
    // to the settings file is only read by a new process.
    if (values.voice || values.remote || values.all || values['public-url'] !== undefined) {
      const child = spawn(process.execPath, again([]), { stdio: 'inherit', env: launchEnv });
      // Ctrl-C reaches both; a signal sent to this process alone is passed on.
      process.on('SIGINT', () => {});
      for (const signal of ['SIGTERM', 'SIGHUP']) process.on(signal, () => child.kill(signal));
      process.exitCode = await new Promise((done) => { child.on('error', () => done(1)); child.on('exit', (code) => done(code ?? 1)); });
      return;
    }
    positionals.shift();
  }

  if (positionals[0] === 'init') {
    const file = join(configDir(), '.env');
    mkdirSync(configDir(), { recursive: true });
    try {
      // wx: never overwrite someone's settings.
      writeFileSync(file, readFileSync(new URL('../.env.example', import.meta.url)), { flag: 'wx' });
      console.log(`Created ${file}\nEvery setting in it is commented out, so nothing changes yet. Edit it, then restart agent-007.`);
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      console.log(`${file} already exists, left as it is. Edit it, then restart agent-007.`);
    }
  } else if (positionals[0] === 'adduser') {
    // adduser.js reads the display name from argv[2..].
    process.argv = [process.argv[0], fileURLToPath(new URL('./adduser.js', import.meta.url)), ...positionals.slice(1)];
    await import('./adduser.js');
  } else if (positionals[0] === 'handover') {
    // Imported only now, like server.js: server/state.js reads settings when it loads.
    const { billionDir, billionAgent } = await import('../server/billion.js');
    const { writeHandover } = await import('../server/billion-handover.js');
    const { path, messages } = writeHandover(billionDir(), { from: billionAgent() });
    console.log(`Wrote ${path} (${messages} messages)`);
  } else if (positionals[0] === 'doctor') {
    const { runDoctor, defaultProbes, formatSection, formatSummary, useColor, failed } = await import('../server/doctor.js');
    const color = useColor(process.stdout, process.env);
    // Each section prints as it finishes, in a fixed order. A service's fixes
    // name the installed command: an npx copy can stop one but not start it.
    const results = await runDoctor({
      probes: defaultProbes({ settingsLine: settingsLine(settingsFiles, initCommand()), startCommand: ownCommand('start').replace(/^npx @bill10\/agent-007/, 'agent007') }),
      onSection: (section) => process.stdout.write(formatSection(section, { color })),
    });
    // Exit once written (a pipe on macOS is asynchronous), not on its own: a
    // probe that has not timed out yet would hold the loop open.
    process.stdout.write(`${formatSummary(results, { color })}\n`, () => process.exit(failed(results) ? 1 : 0));
  } else if (positionals[0] === 'skills') {
    if (positionals[1] !== 'sync' || positionals.length > 2) {
      console.error(`Unknown skills command: ${positionals.slice(1).join(' ') || '(none)'}. Try: ${ownCommand('skills sync --dry-run')}`);
      process.exit(2);
    }
    const { syncSkillStore, summarize, readStoreState, writeStoreState, codexBusy } = await import('../server/skill-store.js');
    // A running Codex read its skills from ~/.codex/skills: those wait for it.
    const codexMoves = !await codexBusy();
    if (!codexMoves) console.log('Codex is running, so skills in ~/.codex/skills stay where they are until it stops.');
    const result = syncSkillStore({ dryRun: Boolean(values['dry-run']), codexMoves });
    if (result.busy) {
      console.error('Another skill store sync is running (the server, as an agent starts). Try again in a moment.');
      process.exit(1);
    }
    console.log(`${result.dryRun ? 'Dry run, nothing changed. ' : ''}${summarize(result)}`);
    for (const [label, list] of [['Move into the store', result.moved], ['Link for Claude Code', result.linked], ['Identical copies, one kept', result.folded]]) {
      if (list.length) console.log(`  ${label}: ${list.join(', ')}`);
    }
    for (const c of result.conflicts) console.log(`  Left alone, ${c.why}: ${c.paths.join(' and ')}`);
    if (result.backup) console.log(`Backup of every folder replaced: ${result.backup}`);
    // Shown in Settings too, as its last sync.
    if (!result.dryRun) writeStoreState({ ...readStoreState(), last: result });
    process.exitCode = result.errors.length ? 1 : 0;
  } else if (positionals[0] === 'office') {
    const { runOffice } = await import('./office.js');
    process.exitCode = await runOffice(positionals.slice(1), values);
  } else {
    // Said out loud: run from inside another project, its .env (a HOST=0.0.0.0,
    // say) would otherwise change this server without a word.
    console.log(`  ${settingsLine(settingsFiles, initCommand())}`);
    // The fast checks run while server.js loads, and the start waits for them
    // no longer than STARTUP_CHECK_MS in all. Only problems are printed.
    const STARTUP_CHECK_MS = 2000;
    const doctor = import('../server/doctor.js').then(d => d.runDoctor({ fast: true, budgetMs: STARTUP_CHECK_MS })
      // With --port, so doctor checks this port and not PORT's.
      .then(results => d.formatStartup(results, ownCommand(values.port ? `doctor --port ${values.port}` : 'doctor'), { color: d.useColor() })))
      .catch(() => '');
    // Imported only now: server/state.js reads PORT when it loads.
    const { startup, gracefulShutdown } = await import('../server.js');
    const { RESTART_EXIT } = await import('../server/control.js');
    if (process.env.AGENT007_LOG) {
      // Under the service: its log, kept to a size now and every hour.
      const { capLog } = await import('../server/service.js');
      capLog(process.env.AGENT007_LOG);
      setInterval(() => capLog(process.env.AGENT007_LOG), 3600_000).unref();
    } else if (!process.env.AGENT007_RESTARTED) {
      // In a terminal, `agent007 restart` makes the server exit with
      // RESTART_EXIT; start it again here, in the same terminal, until it exits
      // for any other reason. The old process waits (blocked, its loops
      // stopped) and leaves with the new one's exit code.
      process.on('exit', (code) => {
        let status = code;
        while (status === RESTART_EXIT) {
          status = relaunch(process.argv.slice(2), { ...launchEnv, AGENT007_RESTARTED: '1' });
        }
        process.exitCode = status;
      });
    }
    const problems = await doctor;
    if (problems) console.log(problems);
    startup();
    process.on('SIGINT', gracefulShutdown);
    process.on('SIGTERM', gracefulShutdown);
  }
}

// Only running this file as a program starts anything; importing it (for a
// helper, say) must not. The real path, so the npm bin symlink and npx count.
function isEntryPoint() {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

export { HELP, main };

if (isEntryPoint()) await main();
