// The rename of the main agent from Billion to Agent007: the one-time
// move of what an older install saved under the old name, and the old names
// still read as a fallback for one release. Remove the fallbacks, and this
// note, a release after that.
//
// On every start, before anything reads them (server.js), migrateRename moves
// in the config dir:
//
//   billion/             -> agent007/            the agent's folder and git repo
//   billion-agent.json   -> agent007-agent.json  the CLI it runs on
//   billion-tools.json   -> agent007-tools.json  its board tools, last seen
//   billion-charter.md   -> agent007-charter.md  its charter, last seen
//   billion-turn.json    -> agent007-turn.json   the turn it has open
//   billion-hook/        -> agent007-hook/       its hooks' token and spool
//
// and rewrites the saved data that names it: chat.json's from: "billion"
// becomes "agent007", skill-families.json's "billion" key "agent007". In the
// agent's folder its marker .billion becomes .agent007 and CLAUDE.md's
// "# Billion" heading "# Agent007", in one commit of the agent's repo.
//
// Each step happens only when the old name is there and the new one is not,
// so a second start does nothing, and a step that fails is logged and tried
// again next start. Nothing is ever deleted: where both names exist the old
// one is left alone and the new one is used.
//
// Moving the folder would end the conversation the agent's CLI was in:
// Claude Code and Codex find a conversation by its folder. So the migration
// carries that conversation over (carryConversation) and the next start
// resumes it, told its new name and folder:
//
//   Claude Code  keeps transcripts in ~/.claude/projects/<folder, every
//                character not a letter or digit a dash>. The old folder's
//                project dir is copied (never moved) into the new folder's,
//                the session the agent was in made the newest there, and the
//                next start resumes it by id (--resume); later starts'
//                --continue picks it as the newest.
//   Codex        keeps one rollout per session under ~/.codex/sessions, its
//                first line naming the folder it began in, and resumes any
//                session by id. Nothing is copied: the session's id is
//                recorded here and resumed with tui.resume_cwd="current", so
//                Codex runs it in the new folder without asking which one.
//                Starts keep resuming it until a session begins in the new
//                folder or a CLI switch starts a new one (endCarriedSession);
//                a switch away hands it over from its rollout.
//
// Gemini is not a CLI the agent runs on, so it has nothing to carry.
// Only when there is no conversation to carry (or carrying it fails) is the
// end of it written to HANDOVER.md instead, as a switch between CLIs does
// (server/billion-handover.js), for a new conversation that reads it
// (takeRenameStart). An agent folder moved with AGENT007_DIR (or BILLION_DIR)
// stays where it is, and its conversation resumes as always.

import { existsSync, readFileSync, renameSync, writeFileSync, unlinkSync, rmSync, readdirSync, statSync, cpSync, utimesSync, realpathSync } from 'fs';
import { execFileSync } from 'child_process';
import { homedir } from 'os';
import { join, dirname, basename } from 'path';
import { codexSessionIdFor } from './agent-transcripts.js';
import { isCodexSessionId } from '../lib/jobs.js';
import { CONFIG_DIR } from './state.js';

export const OLD_NAME = 'Billion';
export const NEW_NAME = 'Agent007';

// [new, old]: the env vars, and the CLI's help, under both names.
export const ENV_ALIASES = [
  ['AGENT007', 'BILLION'],
  ['AGENT007_DIR', 'BILLION_DIR'],
  ['AGENT007_AGENT', 'BILLION_AGENT'],
  ['AGENT007_AUTO_SWITCH', 'BILLION_AUTO_SWITCH'],
];
const OLD_ENV = Object.fromEntries(ENV_ALIASES);

// A setting by its new name, else by its old one. The new name wins when both
// are set, wherever each was set (the shell or a .env file).
export function envValue(env, name) {
  if (env[name] !== undefined) return env[name];
  return OLD_ENV[name] ? env[OLD_ENV[name]] : undefined;
}

// One line per old name still set, for the start's output.
export function deprecatedEnvNotices(env = process.env) {
  return ENV_ALIASES.filter(([, old]) => env[old] !== undefined).map(([name, old]) => (env[name] !== undefined
    ? `${old} is the old name of ${name}, which is also set and wins; remove ${old} from your settings.`
    : `${old} is now ${name}; it still works for this release, but rename it in your settings.`));
}

// Config-dir entries, [new, old].
export const RENAMED_FILES = [
  ['agent007-agent.json', 'billion-agent.json'],
  ['agent007-tools.json', 'billion-tools.json'],
  ['agent007-charter.md', 'billion-charter.md'],
  ['agent007-turn.json', 'billion-turn.json'],
  ['agent007-hook', 'billion-hook'],
];
export const AGENT_FOLDER = 'agent007';
export const OLD_AGENT_FOLDER = 'billion';
// The marker that makes a folder the agent's (server/billion.js).
export const MARKER = { name: '.agent007', text: 'This folder is Agent007\'s, set up by Agent 007.\n' };
export const OLD_MARKER = { name: '.billion', text: 'This folder is Billion\'s, set up by Agent 007.\n' };
// What chat.json's from says for the agent's own messages.
export const AGENT_FROM = 'agent007';
export const OLD_AGENT_FROM = 'billion';
// The file that says what the migration did, and what the next start owes.
export const RENAME_STATE_FILE = 'agent007-rename.json';

// A config-dir path under its new name, or the old one when only that exists
// (a migration that could not move it). For files that are only ever written,
// never deleted (the CLI choice): a file deleted under its new name would
// otherwise bring back a stale copy under the old one.
export function readablePath(dir, name) {
  const pair = RENAMED_FILES.find(([n]) => n === name);
  const path = join(dir, name);
  if (!pair || existsSync(path)) return path;
  const old = join(dir, pair[1]);
  return existsSync(old) ? old : path;
}

// The agent's folder when AGENT007_DIR does not move it: agent007/, or
// billion/ while only that exists.
export function defaultAgentDir(dir = CONFIG_DIR) {
  const path = join(dir, AGENT_FOLDER);
  const old = join(dir, OLD_AGENT_FOLDER);
  return !existsSync(path) && existsSync(old) ? old : path;
}

const normLines = (text) => text?.replace(/\r\n/g, '\n');
// Whether a marker file's text is the agent's, under either name.
export function isAgentMarker(text) {
  const t = normLines(text);
  return t === MARKER.text || t === OLD_MARKER.text;
}

// chat.json's messages with the agent's old from value replaced. Returns the
// same array when nothing needed it.
export function renameChatMessages(messages) {
  if (!Array.isArray(messages) || !messages.some(m => m?.from === OLD_AGENT_FROM)) return messages;
  return messages.map(m => (m?.from === OLD_AGENT_FROM ? { ...m, from: AGENT_FROM } : m));
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const GIT_TIMEOUT_MS = 15_000;
const defaultGit = (cwd, args) => execFileSync('git', args, { cwd, stdio: 'ignore', timeout: GIT_TIMEOUT_MS });

// The agent's own folder: marker and CLAUDE.md heading, one commit. Returns
// what changed, [] when it already had the new names. A failed commit puts the
// files back as they were, so the next start tries again. CLAUDE.md's heading
// is left alone while the file has changes of its own not yet committed: the
// commit would carry them under the rename's message.
export function renameInAgentFolder(folder, { git = defaultGit } = {}) {
  const done = [];
  if (!existsSync(join(folder, '.git'))) return done;
  const quiet = (args) => { try { git(folder, args); return true; } catch { return false; } };
  const oldMarker = join(folder, OLD_MARKER.name);
  const newMarker = join(folder, MARKER.name);
  const claudeMd = join(folder, 'CLAUDE.md');
  const undo = [];
  const paths = [];
  let oldText = null;
  try { oldText = readFileSync(oldMarker, 'utf8'); } catch {}
  if (oldText !== null && isAgentMarker(oldText) && !existsSync(newMarker)) {
    writeFileSync(newMarker, MARKER.text);
    unlinkSync(oldMarker);
    undo.push(() => { writeFileSync(oldMarker, oldText); rmSync(newMarker, { force: true }); });
    // The old marker only when git knew it: a pathspec that matches nothing fails the commit.
    if (quiet(['ls-files', '--error-unmatch', '--', OLD_MARKER.name])) paths.push(OLD_MARKER.name);
    paths.push(MARKER.name);
    done.push(`its marker ${OLD_MARKER.name} is now ${MARKER.name}`);
  }
  let owner = null;
  try { owner = readFileSync(claudeMd, 'utf8'); } catch {}
  if (owner !== null && /^# Billion[ \t]*(\r?\n|$)/.test(owner)
    && quiet(['diff', '--quiet', 'HEAD', '--', 'CLAUDE.md'])) {
    writeFileSync(claudeMd, owner.replace(/^# Billion/, `# ${NEW_NAME}`));
    undo.push(() => writeFileSync(claudeMd, owner));
    paths.push('CLAUDE.md');
    done.push('CLAUDE.md\'s heading names Agent007');
  }
  if (paths.length) {
    try {
      git(folder, ['add', '-A', '--', ...paths]);
      git(folder, ['-c', 'user.name=Agent 007', '-c', 'user.email=agent-007@agent-007.local',
        '-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', 'Agent 007: rename Billion to Agent007', '--', ...paths]);
    } catch (err) {
      for (const u of undo.reverse()) { try { u(); } catch {} }
      quiet(['reset', '-q', '--', ...paths]);
      throw err;
    }
  }
  return done;
}

// Written beside and renamed over, as owner.js saves the chat: a crash midway
// leaves the old file, never half of one.
function writeAtomic(path, text) {
  writeFileSync(`${path}.tmp`, text);
  renameSync(`${path}.tmp`, path);
}

const claudeHome = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const codexHome = () => process.env.CODEX_HOME || join(homedir(), '.codex');
// A folder as the CLIs record it (getcwd, symlinks resolved: /tmp is
// /private/tmp on macOS), from its parent, so it works for a folder that has
// moved away or not arrived yet. Both forms when they differ.
// The native realpath, because that is what Claude Code uses: it files a
// project under realpathSync(process.cwd()), and under Bun that call resolves
// through the OS (GetFinalPathNameByHandle on Windows), so an 8.3 short name
// such as C:\Users\RUNNER~1 comes out long. Node's JS realpathSync keeps it
// short, so the copy goes to the folder as given too (copyClaudeProject).
function physical(path) {
  try { return join(realpathSync.native(dirname(path)), basename(path)); } catch { return path; }
}
const pathForms = (path) => [...new Set([path, physical(path)])];
const claudeProjectDir = (home, folder) => join(home, 'projects', folder.replace(/[^A-Za-z0-9]/g, '-'));

// Claude Code's conversations in a folder: [{ id, path, m }], newest first.
// Only top-level <uuid>.jsonl files with something in them: a subagent's
// agent-*.jsonl is not a conversation of its own.
function claudeSessions(home, folder) {
  const out = [];
  for (const form of pathForms(folder)) {
    const dir = claudeProjectDir(home, form);
    let names = [];
    try { names = readdirSync(dir); } catch {}
    for (const name of names) {
      const id = name.endsWith('.jsonl') ? name.slice(0, -6) : null;
      if (!isCodexSessionId(id) || out.some(s => s.id === id)) continue;
      const path = join(dir, name);
      try {
        const st = statSync(path);
        if (st.isFile() && st.size > 0) out.push({ id, path, m: st.mtimeMs });
      } catch {}
    }
  }
  return out.sort((a, b) => b.m - a.m);
}

// The conversation `agent` was last in, in `folder`: { agent, sessionId }, or
// null when it has none on disk. What the folder's next start would resume.
function lastConversation(agent, folder, homes) {
  if (agent === 'codex') {
    for (const form of pathForms(folder)) {
      const id = codexSessionIdFor(form, { codex: homes.codex });
      if (id) return { agent, sessionId: id };
    }
    return null;
  }
  const newest = claudeSessions(homes.claude, folder)[0];
  return newest ? { agent: 'claude', sessionId: newest.id } : null;
}

// Copies Claude Code's project dir for `from` into the one for `to`: every
// file, timestamps kept; nothing is moved or deleted. A file already there is
// replaced only by a newer one: a copy left by a start whose folder move then
// failed is refreshed with what the conversation added since.
// Then the session `sessionId` is made the newest there, so --continue picks
// it too.
function copyClaudeProject(home, from, to, sessionId, now) {
  // Into every form of the new folder: Claude Code under Bun files a project
  // under the native realpath (8.3 names expanded on Windows), a Node build of
  // it under the JS one, which keeps the form it was started in.
  const dests = [...new Set(pathForms(to).map(f => claudeProjectDir(home, f)))];
  for (const dest of dests) {
    for (const form of pathForms(from)) {
      const src = claudeProjectDir(home, form);
      if (dests.includes(src) || !existsSync(src)) continue;
      cpSync(src, dest, { recursive: true, force: true, preserveTimestamps: true, filter: (s, d) => {
        let there;
        try { there = statSync(d); } catch { return true; }
        return there.isDirectory() || statSync(s).mtimeMs > there.mtimeMs;
      } });
    }
    if (sessionId) {
      const file = join(dest, `${sessionId}.jsonl`);
      if (!existsSync(file)) throw new Error(`the conversation ${sessionId} did not copy to ${dest}`);
      const t = now();
      utimesSync(file, t, t);
    }
  }
}

// Carries the conversation `agent` was in from `from` to `to` (see the note at
// the top): { agent, sessionId } to resume, or null when there was none.
// Claude Code's transcripts are copied whichever CLI it runs on now, so a
// later switch back finds them.
export function carryConversation({ agent, from, to, homes = {}, now = () => new Date() }) {
  const h = { claude: homes.claude || claudeHome(), codex: homes.codex || codexHome() };
  const last = lastConversation(agent, from, h);
  if (agent === 'claude') copyClaudeProject(h.claude, from, to, last?.sessionId, now);
  else {
    // Best effort: a Codex agent's conversation needs no copy.
    try { copyClaudeProject(h.claude, from, to, null, now); } catch {}
  }
  return last;
}

// The migration. `carry(oldFolder, newFolder)` carries the CLI's conversation
// over before the folder moves, returning { agent, sessionId } or null
// (server.js passes carryConversation); `writeHandover(oldFolder)` writes
// HANDOVER.md from it instead when there is none to carry.
// Returns { moved: [...], notes: [...], handover, carried } where each moved
// entry is "old -> new"; empty when there was nothing to do.
export function migrateRename({ dir = CONFIG_DIR, env = process.env, log = console.log, carry = null, writeHandover = null, git = defaultGit, now = () => new Date() } = {}) {
  const moved = [];
  const notes = [];
  let handover = false;
  let carried = null;
  const fail = (what, err) => log(`  Rename to Agent007: could not ${what}: ${err.message}. It is tried again at the next start; meanwhile the old name is read.`);

  // The agent's folder first: its handover reads the CLI's choice under either name.
  const customDir = envValue(env, 'AGENT007_DIR');
  const oldFolder = join(dir, OLD_AGENT_FOLDER);
  const newFolder = join(dir, AGENT_FOLDER);
  let folderMoved = false;
  if (!customDir && existsSync(oldFolder) && !existsSync(newFolder)) {
    // The HANDOVER.md a CLI switch left, put back if the move then fails.
    const handoverFile = join(oldFolder, 'HANDOVER.md');
    let previous = null;
    try { previous = readFileSync(handoverFile); } catch {}
    if (carry) {
      try { carried = carry(oldFolder, newFolder); } catch (err) {
        log(`  Rename to Agent007: could not carry its conversation over to the new folder (${err.message}); it hands over instead.`);
      }
    }
    if (!carried && writeHandover) {
      try { writeHandover(oldFolder); handover = true; } catch (err) {
        log(`  Rename to Agent007: could not write HANDOVER.md before moving the folder (${err.message}); its new conversation starts from STATE.md alone.`);
      }
    }
    try {
      renameSync(oldFolder, newFolder);
      folderMoved = true;
      moved.push(`${OLD_AGENT_FOLDER}/ -> ${AGENT_FOLDER}/`);
    } catch (err) {
      if (handover) {
        try { if (previous === null) rmSync(handoverFile, { force: true }); else writeFileSync(handoverFile, previous); } catch {}
      }
      handover = false;
      carried = null;
      fail(`move ${oldFolder} to ${newFolder}`, err);
    }
  }
  const agentFolder = customDir || defaultAgentDir(dir);
  try { notes.push(...renameInAgentFolder(agentFolder, { git })); } catch (err) { fail(`rename the marker in ${agentFolder}`, err); }

  for (const [name, old] of RENAMED_FILES) {
    const from = join(dir, old), to = join(dir, name);
    if (!existsSync(from) || existsSync(to)) continue;
    try { renameSync(from, to); moved.push(`${old} -> ${name}`); } catch (err) { fail(`move ${from} to ${to}`, err); }
  }

  const chat = join(dir, 'chat.json');
  if (existsSync(chat)) {
    try {
      const messages = readJson(chat);
      const renamed = renameChatMessages(messages);
      if (renamed !== messages) {
        writeAtomic(chat, JSON.stringify(renamed));
        notes.push(`chat.json: ${renamed.filter((m, i) => m !== messages[i]).length} message(s) now from Agent007`);
      }
    } catch (err) { fail('rewrite chat.json (the old name is still read)', err); }
  }

  const families = join(dir, 'skill-families.json');
  if (existsSync(families)) {
    try {
      const map = readJson(families);
      if (map && typeof map === 'object' && !Array.isArray(map) && OLD_AGENT_FROM in map && !(AGENT_FROM in map)) {
        const out = {};
        for (const [k, v] of Object.entries(map)) out[k === OLD_AGENT_FROM ? AGENT_FROM : k] = v;
        writeAtomic(families, `${JSON.stringify(out, null, 2)}\n`);
        notes.push('skill-families.json: "billion" is now "agent007"');
      }
    } catch (err) { fail('rewrite skill-families.json (the old key is still read)', err); }
  }

  if (moved.length || notes.length) {
    const statePath = join(dir, RENAME_STATE_FILE);
    let state = {};
    try { state = readJson(statePath); } catch {}
    const at = now().toISOString();
    // A moved folder owes its next start either the carried conversation or a
    // new one.
    const owed = !folderMoved ? {}
      : carried ? { carried: { ...carried, at }, resumePending: true }
        : { renamePending: true, handover };
    const record = { ...state, at, moved: [...(state.moved || []), ...moved], notes: [...(state.notes || []), ...notes], ...owed };
    try { writeFileSync(statePath, `${JSON.stringify(record, null, 2)}\n`); } catch (err) { fail(`write ${statePath}`, err); }
    const next = !folderMoved ? ''
      : carried ? `. Its next start resumes the same conversation (${carried.agent} session ${carried.sessionId})`
        : `. Its next start is a new conversation${handover ? ' that reads HANDOVER.md' : ''}`;
    log(`  Renamed Billion to Agent007 in ${dir}: ${[...moved, ...notes].join('; ')}${next}`);
  }
  return { moved, notes, handover, carried };
}

// What the agent's next start owes it after the folder moved: null when
// nothing, { resume: { agent, sessionId } } when it resumes the conversation
// carried over, else { handover } (whether HANDOVER.md was written before the
// move) for a new one. Cleared as it is read, so only one start gets it;
// server.js takes it on any start that launches the CLI, a switch's included.
export function takeRenameStart(dir = CONFIG_DIR) {
  const statePath = join(dir, RENAME_STATE_FILE);
  let state;
  try { state = readJson(statePath); } catch { return null; }
  if (!state?.renamePending && !state?.resumePending) return null;
  const owed = state.resumePending && state.carried
    ? { resume: { agent: state.carried.agent, sessionId: state.carried.sessionId } }
    : state.renamePending ? { handover: state.handover === true } : null;
  delete state.renamePending;
  delete state.handover;
  delete state.resumePending;
  try { writeAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`); } catch {}
  return owed;
}

// The Codex session carried over from the old folder, for every start until
// one begun in the new folder is newer: { id, since } (since: ms, when it was
// carried), or null.
const atMs = (iso) => { const t = Date.parse(iso); return Number.isNaN(t) ? null : t; };
export function carriedCodexSession(dir = CONFIG_DIR) {
  let state;
  try { state = readJson(join(dir, RENAME_STATE_FILE)); } catch { return null; }
  const c = state?.carried;
  if (c?.agent !== 'codex' || c.ended || !isCodexSessionId(c.sessionId)) return null;
  return { id: c.sessionId, since: atMs(c.at) ?? -Infinity };
}

// The carried conversation is over: a conversation of its own began in the
// new folder, or a switch between CLIs started a new one. Kept on record,
// never resumed again.
export function endCarriedSession(dir = CONFIG_DIR, now = () => new Date()) {
  const statePath = join(dir, RENAME_STATE_FILE);
  let state;
  try { state = readJson(statePath); } catch { return false; }
  if (!state?.carried || state.carried.ended) return false;
  state.carried = { ...state.carried, ended: now().toISOString() };
  try { writeAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`); return true; } catch { return false; }
}
