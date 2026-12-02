#!/usr/bin/env node
// Agent007's hooks (docs/AGENT007.md, "Turns from the CLI's hooks"), on Claude
// Code and on Codex alike: UserPromptSubmit, PreToolUse, PostToolUse and Stop
// all run this script, and on Claude Code Notification too (a question it
// waits on, server/asks.js; Codex has no such hook). It reads the hook's
// JSON on stdin, keeps the few fields the server uses (trimPayload), and POSTs
// them to the server's /billion-hook. server/billion-turns.js makes turns,
// steps and the reply out of them.
//
//   node server/billion-hook.js --config <dir>/hook.json --spool <dir>/spool [--cli codex]
//
// Codex's payloads (test/fixtures/codex-hooks/) name the turn turn_id, not
// prompt_id; its shell tool is "Bash" with only a command, apply_patch holds
// the whole patch in tool_input.command, and an MCP tool is
// mcp__<server, - as _>__<tool>. --cli codex reads them that way (trimPayload).
//
// It must never get in the way of Agent007's turn: it prints nothing (what a
// UserPromptSubmit hook prints joins the prompt), always exits 0, and gives
// the server POST_TIMEOUT_MS. When the server cannot be reached (it is
// restarting), the payload goes into the spool folder instead, one file each,
// and the server takes the spool in on its next start (readSpool), so a reply
// written while it was down still reaches the Agent007 tab.
//
// The config file ({ url, token }, 0600) is read here rather than passed on
// the command line, where any process could read the token in `ps`. The token
// is the hooks' own: it can only report Agent007's turns, never call a board
// tool. Board workers' file tools are denied the folder (server/agent-mcp.js,
// hookDirDeny); their shells run as the same user, so that is a guard rail,
// as it is for every agent's MCP config, not a wall.
import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { randomBytes } from 'crypto';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';

export const HOOK_SCRIPT = fileURLToPath(import.meta.url);
export const HOOK_EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'Notification'];
export const POST_TIMEOUT_MS = 2000;
export const SPOOL_MAX_AGE_MS = 24 * 60 * 60 * 1000;
// Claude Code's own limit for a hook; well past POST_TIMEOUT_MS.
export const HOOK_TIMEOUT_S = 5;
const MAX_STDIN = 4 * 1024 * 1024;
// Enough of the prompt to tell an owner's message from a cycle prompt and
// match it to the message it came from (server/billion-turns.js).
export const PROMPT_HEAD = 300;
// A closing text past this is cut (the Agent007 tab is not a document viewer).
export const MAX_REPLY_CHARS = 100_000;
const INPUT_MAX = 300;
// A Notification's message ("Claude needs your permission to use Bash").
export const NOTICE_CHARS = 300;

// The tool-input keys a step's line may come from, in order: the first one
// present as text is the only input value that leaves Agent007's machine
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

// Codex's apply_patch: the files a patch adds, updates, deletes or moves to,
// read off its "*** Update File: <path>" lines. Only the paths leave; never
// the patch's lines.
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;
export const MAX_PATCH_FILES = 20;
export function patchFiles(patch) {
  if (typeof patch !== 'string') return [];
  const files = [...patch.matchAll(PATCH_FILE)].map(m => m[1].trim().slice(0, INPUT_MAX)).filter(Boolean);
  return [...new Set(files)].slice(0, MAX_PATCH_FILES);
}

// Codex's one shown input value: a shell call's command (it has no
// description), apply_patch's file names ({ files }), and for an MCP tool with
// none of STEP_KEYS its first text input ({ input }), so a step says more than
// the tool's name. Shaped as stepInput's { key, value }.
export function codexStepInput(tool, input) {
  if (!input || typeof input !== 'object') return null;
  if (tool === 'apply_patch') {
    const files = patchFiles(input.command ?? input.patch ?? input.input);
    return files.length ? { key: 'files', value: files } : null;
  }
  if (tool === 'Bash' && Array.isArray(input.command)) {
    const command = input.command.filter(a => typeof a === 'string').join(' ').trim();
    return command ? { key: 'command', value: command.slice(0, INPUT_MAX) } : null;
  }
  const shown = stepInput(tool, input);
  if (shown || !String(tool).startsWith('mcp__')) return shown;
  const first = Object.values(input).find(v => typeof v === 'string' && v.trim());
  return first ? { key: 'input', value: first.trim().slice(0, INPUT_MAX) } : null;
}

// What goes to the server: whose turn and which hook, the tool and its one
// shown input value, the head of the prompt, Stop's closing text, and a
// Notification's type and message. Never a
// tool's result, the rest of its input, or the rest of the prompt. Codex's
// turn_id goes as prompt_id, its one id for a turn, and the payload says cli.
export function trimPayload(p = {}, { cli } = {}) {
  const keep = ['hook_event_name', 'session_id', 'prompt_id', 'agent_id', 'stop_hook_active', 'tool_name', 'tool_use_id'];
  const out = Object.fromEntries(keep.filter(k => p[k] !== undefined && p[k] !== null).map(k => [k, p[k]]));
  const codex = cli === 'codex';
  if (codex) {
    out.cli = 'codex';
    if (out.prompt_id === undefined && typeof p.turn_id === 'string') out.prompt_id = p.turn_id;
  }
  if (typeof p.prompt === 'string') out.prompt = p.prompt.slice(0, PROMPT_HEAD);
  if (typeof p.tool_name === 'string') {
    const shown = codex ? codexStepInput(p.tool_name, p.tool_input) : stepInput(p.tool_name, p.tool_input);
    if (shown) out.tool_input = { [shown.key]: shown.value };
  }
  if (p.hook_event_name === 'Stop' && typeof p.last_assistant_message === 'string') {
    out.last_assistant_message = p.last_assistant_message.slice(0, MAX_REPLY_CHARS);
  }
  if (p.hook_event_name === 'Notification') {
    if (typeof p.notification_type === 'string') out.notification_type = p.notification_type.slice(0, 64);
    if (typeof p.message === 'string') out.message = p.message.slice(0, NOTICE_CHARS);
  }
  return out;
}

// Agent007's --settings entry for the hooks (server/billion.js billionCommand
// puts it on Claude Code's command line). Paths are single-quoted for the
// shell Claude Code runs the hook in; nothing secret is in them.
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
// Forward slashes on Windows, which node takes as well: a backslash means
// something different to each shell a hook may run under. The same rule as
// server/agent-mcp.js hookPath, kept here so this script, which runs on every
// tool call, loads none of the server's modules.
export const hookArgPath = (p, platform = process.platform) => (platform === 'win32' ? String(p).replace(/\\/g, '/') : String(p));
// The hook's command line. The same for every start on one port (a Codex
// hook's trust hash covers it, server/billion-codex-hooks.js).
export function billionHookCommand({ config, spool, node = process.execPath, script = HOOK_SCRIPT, platform = process.platform, cli = null }) {
  return [node, script, '--config', resolve(config), '--spool', resolve(spool), ...(cli ? ['--cli', cli] : [])]
    .map(p => (p.startsWith('--') ? p : hookArgPath(p, platform))).map(sq).join(' ');
}
export function billionHookSettings(opts) {
  const command = billionHookCommand(opts);
  const entry = (matcher) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] }];
  return { hooks: { UserPromptSubmit: entry(), PreToolUse: entry('*'), PostToolUse: entry('*'), Stop: entry(), Notification: entry() } };
}

// The hook config, written by the server before Agent007 starts: 0600, since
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
      log.error(`Agent007: a spooled hook could not be taken in (${name}): ${err.message}`);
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
    payload = trimPayload(JSON.parse(stdin.subarray(0, MAX_STDIN).toString('utf8')), { cli: arg('--cli') });
  } catch { return 'unreadable'; }
  if (!HOOK_EVENTS.includes(payload.hook_event_name)) return 'ignored';
  let config = null;
  try { config = JSON.parse(readFileSync(arg('--config'), 'utf8')); } catch {}
  if (config?.url && config?.token && await postPayload(config.url, config.token, payload)) return 'posted';
  const spool = arg('--spool');
  if (!spool) return 'dropped';
  // When it was spooled: a question or its end from before this Agent007
  // started is stale; one spooled in a busy moment is not (billion-turns.js).
  try { spoolPayload(spool, { ...payload, spooled_at: Date.now() }); return 'spooled'; } catch { return 'dropped'; }
}

if (process.argv[1] && resolve(process.argv[1]) === HOOK_SCRIPT) {
  let stdin = Buffer.alloc(0);
  try { stdin = readFileSync(0); } catch {}
  runHook(process.argv.slice(2), stdin).catch(() => {}).finally(() => process.exit(0));
}
