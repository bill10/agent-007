#!/usr/bin/env node
// Billion's Claude Code hooks (docs/BILLION.md, "Turns from Claude Code's hooks"): UserPromptSubmit,
// PreToolUse, PostToolUse and Stop all run this script, which reads the hook's
// JSON on stdin, keeps the few fields the server uses (trimPayload), and POSTs
// them to the server's /billion-hook. server/billion-turns.js makes turns,
// steps and the reply out of them.
//
//   node server/billion-hook.js --config <dir>/hook.json --spool <dir>/spool
//
// It must never get in the way of Billion's turn: it prints nothing (what a
// UserPromptSubmit hook prints joins the prompt), always exits 0, and gives
// the server POST_TIMEOUT_MS. When the server cannot be reached (it is
// restarting), the payload goes into the spool folder instead, one file each,
// and the server takes the spool in on its next start (readSpool), so a reply
// written while it was down still reaches the Billion tab.
//
// The config file ({ url, token }, 0600) is read here rather than passed on
// the command line, where any process could read the token in `ps`. The token
// is the hooks' own: it can only report Billion's turns, never call a board
// tool. Board workers' file tools are denied the folder (server/agent-mcp.js,
// hookDirDeny); their shells run as the same user, so that is a guard rail,
// as it is for every agent's MCP config, not a wall.
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const HOOK_SCRIPT = fileURLToPath(import.meta.url);
export const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
export const POST_TIMEOUT_MS = 2000;
export const SPOOL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Claude Code's own limit for a hook; well past POST_TIMEOUT_MS.
const HOOK_TIMEOUT_S = 5;
const MAX_STDIN = 4 * 1024 * 1024;
// Enough of the prompt to tell an owner's message from a cycle prompt and
// match it to the message it came from (server/billion-turns.js).
export const PROMPT_HEAD = 300;
// A closing text past this is cut (the Billion tab is not a document viewer).
export const MAX_REPLY_CHARS = 100_000;
const INPUT_MAX = 300;

// The tool-input keys a step's line may come from, in order: the first one
// present as text is the only input value that leaves Billion's machine
// process. Bash looks at its description first, then its command.
export const STEP_KEYS = ['action_summary', 'description', 'file_path', 'path', 'pattern', 'query', 'url', 'command', 'title', 'name'];
const BASH_KEYS = ['description', 'command'];

// { key, value } of the one input value a step shows, or null.
export function stepInput(tool, input) {
  if (!input || typeof input !== 'object') return null;
  for (const key of tool === 'Bash' ? BASH_KEYS : STEP_KEYS) {
    const v = input[key];
    if (typeof v === 'string' && v.trim()) return { key, value: v.trim().slice(0, INPUT_MAX) };
  }
  return null;
}

// What goes to the server: whose turn and which hook, the tool and its one
// shown input value, the head of the prompt, and Stop's closing text. Never a
// tool's result, the rest of its input, or the rest of the prompt.
export function trimPayload(p = {}) {
  const keep = ['hook_event_name', 'session_id', 'prompt_id', 'agent_id', 'stop_hook_active', 'tool_name', 'tool_use_id'];
  const out = Object.fromEntries(keep.filter(k => p[k] !== undefined && p[k] !== null).map(k => [k, p[k]]));
  if (typeof p.prompt === 'string') out.prompt = p.prompt.slice(0, PROMPT_HEAD);
  if (typeof p.tool_name === 'string') {
    const shown = stepInput(p.tool_name, p.tool_input);
    if (shown) out.tool_input = { [shown.key]: shown.value };
  }
  if (p.hook_event_name === 'Stop' && typeof p.last_assistant_message === 'string') {
    out.last_assistant_message = p.last_assistant_message.slice(0, MAX_REPLY_CHARS);
  }
  return out;
}

// Billion's --settings entry for the hooks (server/billion.js billionCommand
// puts it on Claude Code's command line). Paths are single-quoted for the
// shell Claude Code runs the hook in; nothing secret is in them.
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// Forward slashes on Windows, which node takes as well: a backslash means
// something different to each shell a hook may run under. The same rule as
// server/agent-mcp.js hookPath, kept here so this script, which runs on every
// tool call, loads none of the server's modules.
export const hookArgPath = (p, platform = process.platform) => (platform === 'win32' ? String(p).replace(/\\/g, '/') : String(p));
export function billionHookSettings({ config, spool, node = process.execPath, script = HOOK_SCRIPT, platform = process.platform }) {
  const command = [node, script, '--config', resolve(config), '--spool', resolve(spool)]
    .map(p => (p.startsWith('--') ? p : hookArgPath(p, platform))).map(sq).join(' ');
  const entry = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }];
  return { hooks: { UserPromptSubmit: entry(), PreToolUse: entry('*'), PostToolUse: entry('*'), Stop: entry() } };
}

// The hook config, written by the server before Billion starts: 0600, since
// it holds a live token, with the folder 0700.
export function writeHookConfig(file, { url, token }) {
  mkdirSync(resolve(file, '..'), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify({ url, token }), { mode: 0o600 });
  chmodSync(file, 0o600);
}

// One payload into the spool: a file of its own, named to sort in the order
// they came, written whole (a .tmp renamed in) so the server never reads half.
export function spoolPayload(dir, payload, now = Date.now()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { chmodSync(dir, 0o700); } catch {}
  const name = `${String(now).padStart(15, '0')}-${process.pid}-${randomBytes(4).toString('hex')}.json`;
  writeFileSync(join(dir, `${name}.tmp`), JSON.stringify(payload), { mode: 0o600 });
  renameSync(join(dir, `${name}.tmp`), join(dir, name));
}

// The server's side, at start: each spooled payload, oldest first, handed to
// take(payload) and then removed. One older than maxAge, or one that cannot
// be read, is removed without being taken. Returns how many were taken.
export async function readSpool(dir, take, { now = Date.now(), maxAge = SPOOL_MAX_AGE_MS, log = console } = {}) {
  let names;
  try { names = readdirSync(dir).filter(n => n.endsWith('.json')).sort(); } catch { return 0; }
  let taken = 0;
  for (const name of names) {
    const file = join(dir, name);
    try {
      if (now - statSync(file).mtimeMs <= maxAge) {
        const payload = JSON.parse(readFileSync(file, 'utf8'));
        rmSync(file, { force: true });
        await take(payload);
        taken++;
      }
    } catch (err) {
      log.error(`Billion: a spooled hook could not be taken in (${name}): ${err.message}`);
    }
    rmSync(file, { force: true });
  }
  return taken;
}

// True when the server took the payload or turned it down (a 4xx: a wrong
// token, nothing a retry would fix); false when it could not be reached, so
// the payload is spooled.
export async function postPayload(url, token, payload, timeoutMs = POST_TIMEOUT_MS) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

export async function runHook(argv, stdin) {
  const arg = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
  let payload;
  try {
    payload = trimPayload(JSON.parse(stdin.subarray(0, MAX_STDIN).toString('utf8')));
  } catch { return 'unreadable'; }
  if (!HOOK_EVENTS.includes(payload.hook_event_name)) return 'ignored';
  let config = null;
  try { config = JSON.parse(readFileSync(arg('--config'), 'utf8')); } catch {}
  if (config?.url && config?.token && await postPayload(config.url, config.token, payload)) return 'posted';
  const spool = arg('--spool');
  if (!spool) return 'dropped';
  try { spoolPayload(spool, payload); return 'spooled'; } catch { return 'dropped'; }
}

if (process.argv[1] && resolve(process.argv[1]) === HOOK_SCRIPT) {
  let stdin = Buffer.alloc(0);
  try { stdin = readFileSync(0); } catch {}
  runHook(process.argv.slice(2), stdin).catch(() => {}).finally(() => process.exit(0));
}
