// Agent007's turns on Codex: the same four hooks as on Claude Code
// (server/billion-hook.js, docs/AGENT007.md "Turns from the CLI's hooks"),
// passed on Agent007's codex command line as -c flags, the way a Codex worker's
// PermissionRequest hook is (server/agent-mcp.js, docs/AGENT007.md "Codex hook
// trust"). Codex runs a hook only once its hash is trusted, so each hook's
// hash is read from `codex app-server` hooks/list with the same flags and
// passed back as hooks.state: nothing is written to ~/.codex.
//
// A Codex too old for hooks (before MIN_CODEX_HOOKS), one with the hooks
// feature off, or one whose hooks/list does not show exactly our four hooks
// gets none: Agent007 then runs as before, its steps read off its screen and
// its replies its tell_owner calls (server/billion-status.js).
import { execFile } from 'child_process';
import { billionHookCommand, HOOK_TIMEOUT_S } from './billion-hook.js';
import { join } from 'path';
import { codexHooksList, BILLION_HOOK_DIR } from './agent-mcp.js';
import { commandExists, resolveExecutable } from './command-path.js';

// Codex's hooks went stable in 0.172 (`codex features list`: hooks stable true).
export const MIN_CODEX_HOOKS = '0.172.0';

// [Codex's -c table name, its key's snake-case event, hooks/list's eventName, matcher].
export const CODEX_EVENTS = [
  ['UserPromptSubmit', 'user_prompt_submit', 'userPromptSubmit', null],
  ['PreToolUse', 'pre_tool_use', 'preToolUse', '*'],
  ['PostToolUse', 'post_tool_use', 'postToolUse', '*'],
  ['Stop', 'stop', 'stop', null],
];
// Each hook's trust key holds its position (group 0, hook 0 of its event), so
// these must stay the only hooks of these events on Agent007's command line.
export const codexHookKey = (snake) => `/<session-flags>/config.toml:${snake}:0:0`;

export const codexBillionCommand = ({ config, spool, ...rest }) => billionHookCommand({ config, spool, cli: 'codex', ...rest });

// The four -c hook flags (no trust): what hooks/list is asked about.
export function codexHookFlags(command) {
  return CODEX_EVENTS.flatMap(([event, , , matcher]) => ['-c',
    `hooks.${event}=[{${matcher ? `matcher=${JSON.stringify(matcher)},` : ''}hooks=[{type="command",command=${JSON.stringify(command)},timeout=${HOOK_TIMEOUT_S}}]}]`]);
}

// The flags with each hook's trusted hash: Agent007's codex command line.
export function codexHookArgs(command, hashes) {
  const state = CODEX_EVENTS.map(([, snake]) => `${JSON.stringify(codexHookKey(snake))}={trusted_hash=${JSON.stringify(hashes[snake])}}`).join(',');
  return [...codexHookFlags(command), '-c', `hooks.state={${state}}`];
}

// { <snake event>: hash } when hooks/list shows exactly one session-flags hook
// per event, with our key, command, timeout and no statusMessage; else null.
export function pickBillionHashes(listResult, command) {
  const list = (a) => (Array.isArray(a) ? a : []);
  const hooks = list(listResult?.data).flatMap(entry => list(entry?.hooks)).filter(h => h?.source === 'sessionFlags');
  const hashes = {};
  for (const [, snake, eventName] of CODEX_EVENTS) {
    const ours = hooks.filter(h => h.eventName === eventName);
    const [hook] = ours;
    if (ours.length !== 1 || hook.key !== codexHookKey(snake) || hook.command !== command
      || hook.timeoutSec !== HOOK_TIMEOUT_S || hook.statusMessage != null) return null;
    if (!/^sha256:[0-9a-f]{64}$/.test(hook.currentHash || '')) return null;
    hashes[snake] = hook.currentHash;
  }
  return hashes;
}

const run = (env, args, timeoutMs) => new Promise((done) => {
  if (!commandExists('codex', env)) return done(null);
  execFile(resolveExecutable('codex', env) ?? 'codex', args, { env, timeout: timeoutMs, encoding: 'utf8', windowsHide: true },
    (err, out) => done(err ? null : String(out)));
});

// "0.172.0" off `codex --version` ("codex-cli 0.172.0"), or null.
export const codexVersionOf = (out) => String(out || '').match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;
// true / false off `codex features list` (a "hooks  stable  true" row), or
// null when the list has no hooks row (a Codex from before the feature).
export function hooksFeatureOn(out) {
  const row = String(out || '').split('\n').map(l => l.trim().split(/\s+/)).find(cols => cols[0] === 'hooks');
  return row ? row.at(-1) === 'true' : null;
}

const atLeast = (have, want) => {
  const a = have.split('.').map(Number); const b = want.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
};

// Whether this Codex takes Agent007's hooks, from its version and its hooks
// feature: { ok: true, version } or { ok: false, version, why }. Doctor and
// the start both ask it.
export async function codexHooksSupport({ env = process.env, timeoutMs = 10_000, exec = run } = {}) {
  // Both at once: a start waits on them.
  const [versionOut, featuresOut] = await Promise.all([exec(env, ['--version'], timeoutMs), exec(env, ['features', 'list'], timeoutMs)]);
  const version = codexVersionOf(versionOut);
  if (!version) return { ok: false, version: null, why: 'its version could not be read' };
  if (!atLeast(version, MIN_CODEX_HOOKS)) return { ok: false, version, why: `Codex ${version} is older than ${MIN_CODEX_HOOKS}, which has hooks` };
  const on = hooksFeatureOn(featuresOut);
  if (on === false) return { ok: false, version, why: 'Codex\'s hooks feature is turned off' };
  if (on === null) return { ok: false, version, why: 'Codex lists no hooks feature' };
  return { ok: true, version };
}

// At a Codex Agent007's start, and for doctor: { args } (the hook flags with their trust, for
// billionCommand) or { why } (no hooks, Agent007 runs as before).
export async function billionCodexHooks({ config = join(BILLION_HOOK_DIR, 'hook.json'), spool = join(BILLION_HOOK_DIR, 'spool'), env = process.env, support = codexHooksSupport, list = codexHooksList } = {}) {
  const can = await support({ env });
  if (!can.ok) return { version: can.version, why: can.why };
  const command = codexBillionCommand({ config, spool });
  const hashes = pickBillionHashes(await list(codexHookFlags(command), { env }), command);
  if (!hashes) return { version: can.version, why: 'Codex did not list its hooks as expected' };
  return { version: can.version, args: codexHookArgs(command, hashes) };
}
