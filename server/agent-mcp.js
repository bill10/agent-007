// Handing a spawned agent the board's MCP tool.
//
// Three pieces: where the board is reachable, a per-session MCP config file,
// and the flags that connect Claude Code and Codex to it. Separate from pty.js so it can be
// tested without importing node-pty.

import { spawn } from 'child_process';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { basename, join } from 'path';
import { fileURLToPath } from 'url';
import { PORT, HOST, WILDCARD_BIND_HOSTS, CONFIG_DIR } from './state.js';
import { commandExists, resolveExecutable } from './command-path.js';
import { NOTICE_HOOK, NOTICE_HOOK_TIMEOUT_S } from './notice-hook.js';

// Alongside config.json and users.json rather than in the worktree: a config
// file dropped into the repo the agent is working in would show up in
// `git status` and eventually in somebody's commit.
//
// Keyed by port, which is what makes sweepMcpConfigs() safe. Two Agent 007
// servers on one machine necessarily hold different ports, so a boot-time sweep
// of this directory can only ever delete files from a previous run of THIS
// instance — never a live file belonging to one running alongside it.
export const MCP_CONFIG_DIR = process.env.AGENT007_MCP_DIR
  || join(homedir(), '.agent-007', 'mcp', String(PORT));

// The server name the agent sees. Tools are namespaced by it
// (mcp__agent-007-board__post_job), so it must not collide with a server the
// user has configured themselves — `--mcp-config` merges with their own setup
// rather than replacing it, which is the whole reason we do not pass
// --strict-mcp-config (that would take away their MCP servers inside every
// agent this app spawns).
export const MCP_SERVER_NAME = 'agent-007-board';

// How long a worker's permission request waits for Agent007 (server/approvals.js),
// and the two limits that must outlast it so the server, answering "no
// decision", always gives up first: a CLI that times its hook out counts that
// as a deny. The hook script's own wait, then the CLI's timeout for the hook.
export const APPROVAL_WAIT_MS = 120_000;
export const HOOK_WAIT_MS = APPROVAL_WAIT_MS + 20_000;
export const HOOK_TIMEOUT_S = (APPROVAL_WAIT_MS + 30_000) / 1000;
// read_approval returns a request's whole input up to this many bytes of
// quoted UTF-8; past it the request stays owner-only on allow
// (server/approvals.js). Bytes, not characters: a token is at least a byte,
// so this stays under Claude Code's MCP output cap (25k tokens by default)
// whatever the text is. A result the CLI truncated would still count as seen.
export const READ_APPROVAL_BYTES = 20 * 1024;

// Agents run on this machine, so the board is reachable over loopback — which
// also keeps the token off the network when HOST is a tailnet address. A
// non-wildcard bind is the one case where loopback may not be listening, so use
// the bind address itself there.
export function boardBaseUrl() {
  const host = WILDCARD_BIND_HOSTS.includes(HOST) ? '127.0.0.1' : HOST;
  const bracketed = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `http://${bracketed}:${PORT}`;
}

export function mcpConfigPath(sessionId) {
  return join(MCP_CONFIG_DIR, `${sessionId}.json`);
}

export function mcpConfigBody(agentToken) {
  return {
    mcpServers: {
      [MCP_SERVER_NAME]: {
        type: 'http',
        url: `${boardBaseUrl()}/mcp`,
        // The token rides in a header, not in the agent's environment. An env
        // var is inherited by every child process the agent starts — a test
        // run, an install script in a repo under review — and any of them could
        // read it. A 0600 file that only the MCP client opens at startup is a
        // meaningfully smaller blast radius.
        headers: { Authorization: `Bearer ${agentToken}` },
      },
    },
  };
}

// Written before the spawn, removed when the PTY exits. Returns the path, or
// null if it could not be written — in which case the agent simply spawns
// without the tool, which is a missing convenience and not a failed spawn.
export function writeMcpConfig(sessionId, agentToken) {
  try {
    mkdirSync(MCP_CONFIG_DIR, { recursive: true, mode: 0o700 });
    const path = mcpConfigPath(sessionId);
    writeFileSync(path, JSON.stringify(mcpConfigBody(agentToken), null, 2), { mode: 0o600 });
    // writeFileSync's mode is masked by umask and ignored entirely if the file
    // already existed, so set it explicitly: this file holds a live credential.
    chmodSync(path, 0o600);
    return path;
  } catch (err) {
    console.error(`Could not write the MCP config for session ${sessionId}:`, err.message);
    return null;
  }
}

// The --settings that routes a Claude Code worker's permission dialogs to
// Agent007 (server/approvals.js): a PermissionRequest hook running
// server/permission-hook.js with this session's MCP config. Codex gets the
// same hook as two -c flags (codexApprovalArgs below).
const PERMISSION_HOOK = fileURLToPath(new URL('./permission-hook.js', import.meta.url));
// The two board tools the job prompt tells a worker on Agent007's card to use:
// finishing its card, and asking Agent007. Asking permission for those would
// only send Agent007 (or the owner) a request to approve its own instructions.
export const WORKER_BOARD_TOOLS = ['finish_job', 'send_message'];
const shellQuote = (s) => `"${String(s).replace(/(["\\$`])/g, '\\$1')}"`;
// Forward slashes on Windows, which node takes as well: a backslash means
// something different to each shell a hook might run under (doubled by the
// quoting above, cmd.exe would read two), so the paths carry none.
export const hookPath = (p, platform = process.platform) => (platform === 'win32' ? String(p).replace(/\\/g, '/') : String(p));
// Claude Code's channel plugins run an MCP server that polls a chat service
// (Telegram's getUpdates, Discord's gateway) from whatever folder they are
// enabled in, and a worker's worktree inherits a "local" install made for its
// repo. A board worker's copy would compete with the owner's own session for
// the bot's messages, so it gets them turned off. Flag settings outrank local
// ones (claude 2.1.283's enabledPlugins docs; checked with `claude --settings
// ... plugin list`); a false entry for a plugin that is not installed is
// ignored. There is no switch for "every channel plugin": channelsEnabled is
// managed-policy only and gates the notifications, not the polling server.
// ponytail: the official channel plugins by name; a third-party one needs adding here.
export const CHANNEL_PLUGINS = ['telegram', 'discord', 'imessage', 'fakechat'].map(p => `${p}@claude-plugins-official`);
const noChannelPlugins = () => Object.fromEntries(CHANNEL_PLUGINS.map(id => [id, false]));

// The --settings every Claude Code board worker gets; withApprovalHook adds to it.
// A board worker never changes gh's signed-in account: that is machine-wide,
// and it already has its repo's account in GH_TOKEN (server/jobs.js,
// ghEnvForRepo). Deny rules hold in every permission mode, bypass included.
export const GH_AUTH_DENY = ['switch', 'login', 'logout'].flatMap(sub => [`Bash(gh auth ${sub})`, `Bash(gh auth ${sub}:*)`]);
// Agent007's hooks' folder (server/billion-hook.js): the config holding the
// hooks' token, and the spool the server takes payloads in from. A worker
// neither reads the token nor writes a payload Agent007 never sent. Keyed by
// port, like the MCP configs, so two servers keep apart.
export const BILLION_HOOK_DIR = process.env.AGENT007_HOOK_DIR || join(CONFIG_DIR, 'agent007-hook', String(PORT));
// Claude Code's form for an absolute path in a rule: a leading //.
export const hookDirDeny = (dir = BILLION_HOOK_DIR) => {
  const path = `//${hookPath(dir, 'win32').replace(/^\/+/, '')}`;
  return ['Read', 'Edit', 'Write'].map(tool => `${tool}(${path}/**)`);
};
const workerDeny = () => [...GH_AUTH_DENY, ...hookDirDeny()];

// A Claude Code board worker's Notification and Stop hooks
// (server/notice-hook.js): Claude Code's word that it waits on a question,
// and that its turn ended (server/asks.js). They carry this session's MCP
// config, so they report as this worker and no other. Codex has no
// Notification hook, so a Codex worker gets none.
export function noticeHooks(configPath) {
  if (!configPath) return {};
  const entry = [{ hooks: [{ type: 'command', command: [process.execPath, NOTICE_HOOK, configPath].map(p => shellQuote(hookPath(p))).join(' '), timeout: NOTICE_HOOK_TIMEOUT_S }] }];
  return { Notification: entry, Stop: entry };
}

export function withBoardWorkerSettings(file, args, configPath = null) {
  if (agentName(file) !== 'claude' || args.includes('--settings')) return args;
  const hooks = noticeHooks(configPath);
  return ['--settings', JSON.stringify({
    enabledPlugins: noChannelPlugins(), permissions: { deny: workerDeny() }, ...(Object.keys(hooks).length ? { hooks } : {}),
  }), ...args];
}

export function withApprovalHook(file, args, configPath) {
  if (configPath && agentName(file) === 'codex') return codexHookHash ? [...codexApprovalArgs(codexHookHash), ...args] : args;
  if (!configPath || agentName(file) !== 'claude' || args.includes('--settings')) return args;
  const settings = {
    enabledPlugins: noChannelPlugins(),
    permissions: { allow: WORKER_BOARD_TOOLS.map(tool => `mcp__${MCP_SERVER_NAME}__${tool}`), deny: workerDeny() },
    hooks: {
      PermissionRequest: [{
        matcher: '*',
        hooks: [{ type: 'command', command: [process.execPath, PERMISSION_HOOK, configPath].map(p => shellQuote(hookPath(p))).join(' '), timeout: HOOK_TIMEOUT_S }],
      }],
      ...noticeHooks(configPath),
    },
  };
  return ['--settings', JSON.stringify(settings), ...args];
}

// Codex's side of the hook (docs/AGENT007.md, "Codex hook trust"). Codex runs a
// hook only once its hash is trusted, and both the hook and its trust entry go
// in as -c flags, so nothing is written to ~/.codex/config.toml. The hash covers
// the command, timeout and statusMessage, so the command is the same for every
// worker: this session's MCP config reaches the hook through
// CODEX_HOOK_CONFIG_ENV (pty.js) instead of as an argument. The key holds the
// entry's position, so this must stay the only PermissionRequest hook we pass.
export const CODEX_HOOK_KEY = '/<session-flags>/config.toml:permission_request:0:0';
export const CODEX_HOOK_CONFIG_ENV = 'AGENT007_HOOK_CONFIG';
export const codexHookCommand = () => [process.execPath, PERMISSION_HOOK].map(p => shellQuote(hookPath(p))).join(' ');
const codexHookFlag = () => `hooks.PermissionRequest=[{matcher="*",hooks=[{type="command",command=${JSON.stringify(codexHookCommand())},timeout=${HOOK_TIMEOUT_S}}]}]`;
export const codexApprovalArgs = (hash) => [
  '-c', codexHookFlag(),
  '-c', `hooks.state={${JSON.stringify(CODEX_HOOK_KEY)}={trusted_hash=${JSON.stringify(hash)}}}`,
];

// The hook's hash, as Codex itself computes it: `codex app-server` with the
// hook passed, asked for hooks/list. Looked up once at server start and never
// hardcoded or recomputed here, since the command holds absolute paths and a
// Codex update could hash differently. Null (no Codex worker hooked; they ask
// the owner) when codex is missing or the answer is not exactly our hook.
// ponytail: looked up once; a Codex upgraded under a running server hashes
// anew, and its workers then hold the hook for review until a restart.
let codexHookHash = null;
export const setCodexHookHash = (hash) => { codexHookHash = hash; };

export function pickCodexHookHash(listResult) {
  const list = (a) => (Array.isArray(a) ? a : []);
  const hooks = list(listResult?.data).flatMap(entry => list(entry?.hooks));
  const ours = hooks.filter(h => h?.source === 'sessionFlags' && h.eventName === 'permissionRequest');
  const [hook] = ours;
  if (ours.length !== 1 || hook.key !== CODEX_HOOK_KEY || hook.command !== codexHookCommand()
    || hook.timeoutSec !== HOOK_TIMEOUT_S || hook.statusMessage != null) return null;
  return /^sha256:[0-9a-f]{64}$/.test(hook.currentHash) ? hook.currentHash : null;
}

export function lookupCodexHookHash(opts = {}) {
  return codexHooksList(['-c', codexHookFlag()], opts).then(pickCodexHookHash);
}

// `codex app-server` started with `flags` (-c hook overrides), asked for
// hooks/list: its result, or null when codex is missing, fails or is slow.
// Agent007's Codex hooks are looked up the same way (server/billion-codex-hooks.js).
export function codexHooksList(flags, { env = process.env, timeoutMs = 10_000, cwd = homedir() } = {}) {
  return new Promise((resolve) => {
    if (!commandExists('codex', env)) return resolve(null);
    let child;
    try {
      child = spawn(resolveExecutable('codex', env) ?? 'codex', ['app-server', ...flags], { env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch { return resolve(null); }
    const done = (result) => { clearTimeout(timer); child.kill(); resolve(result); };
    const timer = setTimeout(() => done(null), timeoutMs);
    child.on('error', () => done(null));
    child.on('exit', () => done(null));
    let buf = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) !== -1; buf = buf.slice(i + 1)) {
        let msg;
        try { msg = JSON.parse(buf.slice(0, i)); } catch { continue; }
        if (msg.id === 2) return done(msg.result ?? null);
      }
    });
    const send = (m) => child.stdin.write(`${JSON.stringify(m)}\n`);
    child.stdin.on('error', () => done(null));
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-007', version: '0' } } });
    send({ method: 'initialized' });
    send({ id: 2, method: 'hooks/list', params: { cwds: [cwd] } });
  });
}

export async function startCodexHookLookup(opts) {
  codexHookHash = await lookupCodexHookHash(opts);
  // Nothing to say about Codex workers on a machine without Codex.
  if (!codexHookHash && !commandExists('codex', opts?.env)) return;
  console.log(`  Codex approvals: ${codexHookHash ? 'workers on Agent007\'s cards ask Agent007 first' : 'not hooked, Codex workers ask the owner'}`);
}

// The Codex side of the same pre-allow: per-run -c overrides, one separate argv
// element each, so ~/.codex/config.toml is never touched. Only these tools;
// everything else on the server keeps Codex's default (ask). Must come after
// withMcpConfig's server table on the command line, which replaces the table.
export function withCodexWorkerTools(file, args, configPath) {
  if (!configPath || agentName(file) !== 'codex') return args;
  return [
    ...WORKER_BOARD_TOOLS.flatMap(tool => ['-c', `mcp_servers.${MCP_SERVER_NAME}.tools.${tool}.approval_mode="approve"`]),
    ...args,
  ];
}

export function removeMcpConfig(sessionId) {
  try {
    rmSync(mcpConfigPath(sessionId), { force: true });
  } catch (err) {
    console.error(`Could not remove the MCP config for session ${sessionId}:`, err.message);
  }
}

// Called once at boot. Files are normally removed when their PTY exits, but a
// crash or a plain restart kills every agent without that handler running, so
// each previous run leaves its credentials behind and they accumulate for ever.
// They are dead credentials — resolveAgentToken only honours a token belonging
// to a live session — but a directory of files that LOOK like live tokens is
// not something to leave lying around.
//
// Safe because no session exists yet at boot, and because the directory is
// per-port: it cannot contain a file belonging to another running instance.
export function sweepMcpConfigs() {
  try {
    rmSync(MCP_CONFIG_DIR, { recursive: true, force: true });
  } catch (err) {
    console.error('Could not clear stale MCP configs:', err.message);
  }
}

// Claude reads the JSON config directly; Codex launches a stdio bridge with
// per-invocation TOML overrides. Neither changes the user's persistent config.
const WINDOWS_EXEC_EXT = /\.(cmd|exe|bat|ps1)$/i;

function agentName(file) {
  return basename(String(file || '')).replace(WINDOWS_EXEC_EXT, '');
}

export function takesMcpConfig(file) {
  return ['claude', 'codex'].includes(agentName(file));
}

const CODEX_BRIDGE = fileURLToPath(new URL('./agent-mcp-bridge.js', import.meta.url));

/**
 * Insert the agent-specific board MCP options into an already-parsed argv.
 *
 * Works on argv rather than on the command string: the string is what the user
 * typed and what the UI displays, and threading a path through quoting rules
 * that parseCommand then has to unpick is a bug waiting to happen.
 *
 * Placed immediately after the binary rather than appended, so it cannot end up
 * trailing a positional prompt argument. (Claude Code does accept flags after a
 * positional, but this way the question never arises.)
 */
export function withMcpConfig(file, args, configPath) {
  if (!configPath || !takesMcpConfig(file)) return args;
  if (agentName(file) === 'codex') {
    // JSON strings/arrays are also valid TOML here, including Windows paths.
    // Only this server's table is overridden; other MCP servers remain intact.
    const server = `mcp_servers.${MCP_SERVER_NAME}`;
    return [
      '-c', `${server}={command=${JSON.stringify(process.execPath)},args=${JSON.stringify([CODEX_BRIDGE, configPath])},enabled=true}`,
      ...args,
    ];
  }
  // The user may have passed their own. The flag is variadic (`<configs...>`),
  // so a second occurrence is ambiguous — extend theirs instead of adding one.
  const existing = args.indexOf('--mcp-config');
  if (existing !== -1) {
    return [...args.slice(0, existing + 1), configPath, ...args.slice(existing + 1)];
  }
  return ['--mcp-config', configPath, ...args];
}
