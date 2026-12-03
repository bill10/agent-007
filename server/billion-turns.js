// Agent007's turns, from its CLI's own hooks, Claude Code's or Codex's
// (server/billion-hook.js sends each payload to POST /billion-hook): what it
// is doing, and what it said at the end. docs/AGENT007.md, "Turns from the
// CLI's hooks", has the owner's side.
//
// - A turn opens on UserPromptSubmit and closes on Stop. Claude Code gives one
//   turn's hooks one prompt_id (Codex a turn_id, sent as prompt_id), so a hook naming another is from an earlier
//   turn (a spooled copy, a late Stop) and changes nothing.
// - The turn is the owner's when its prompt is one of their messages typed in
//   by the server ("[Owner via app] …", "[Owner via Telegram …] …") that still
//   waits for a reply (openingMessage), a typed answer to a question among
//   them. Every other turn (a cycle, a board notice, a choice tapped on a
//   question) is a background turn.
// - Each step is a PreToolUse and its PostToolUse. Its line is the tool's own
//   short description (stepLine), redacted. In the owner's turn it goes into
//   the step log under their message; in any turn it is the status line's text
//   until the next step or set_status. The turn's end (Stop or the idle close)
//   clears both, so an idle Agent007 shows no stale line.
// - On Stop of the owner's turn, last_assistant_message (the text Agent007
//   ended the turn with) is the reply to the message that opened it
//   (owner.js turnReply has the one rule for a tell_owner in the same turn).
// - A turn that opened and got no Stop (Esc, an API error, a crash) is closed
//   once Agent007's screen shows it resting at its prompt (noteIdle). Nothing is
//   posted then; the message stays waiting, as it does today, marked
//   noReply so the tab drops its placeholder reply (owner.js markNoReply)
//   until a turn on it opens again or its Stop still comes.
//
// The open turn is kept in agent007-turn.json in the config dir, so a Stop the
// hook spooled while the server was down still finds its turn when the server
// takes the spool in at its next start.
//
// A Codex Agent007 too old for hooks (server/billion-codex-hooks.js) reports no
// turns: its steps are still read off its screen and its replies are its
// tell_owner calls (billion-status.js). A session's turnHooks
// says which (reportsTurns).
import { readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { timingSafeEqual } from 'crypto';
import { CONFIG_DIR } from './state.js';
import { redact, pendingOwnerMessages, updateOwnerProgress, turnReply, markNoReply, withQuote } from './owner.js';
import { toolPhrase, MAX_STATUS_CHARS, clearSaid } from './billion-status.js';
import { screenTail } from './messages.js';
import { stepInput, readSpool } from './billion-hook.js';
import { BILLION_HOOK_DIR } from './agent-mcp.js';
import { WORKING_MARK, asksOf } from './asks.js';
import { liveBillion } from './billion.js';

export const TURN_FILE = 'agent007-turn.json';
const turnPath = () => join(CONFIG_DIR, TURN_FILE);

// --- The step line ---

// Board tools that say their own words (set_status, tell_owner) and Claude
// Code loading a tool's definition (ToolSearch) are plumbing, not steps.
const SILENT = new Set(['set_status', 'tell_owner', 'toolsearch']);
// Codex's own tools with no input worth showing.
const CODEX_PHRASES = { update_plan: 'Planning the steps', view_image: 'Looking at an image', web_search: 'Searching the web' };
const bare = (tool) => String(tool || '').replace(/^mcp__[\w-]+?__/, '');
// The key's value says what the step is on its own; any other is an argument
// that needs the tool's verb before it.
const SAYS_ITSELF = new Set(['action_summary', 'description']);
const VERBS = {
  Read: 'Reading', Edit: 'Editing', MultiEdit: 'Editing', Write: 'Writing', NotebookEdit: 'Editing',
  Grep: 'Searching for', Glob: 'Looking for', WebFetch: 'Opening', WebSearch: 'Searching the web for', Bash: 'Running',
};
const MASK = '•••';
// Anything that looks like a credential, on top of redact()'s Telegram token:
// a bearer header, key=value for a secret-sounding key, a URL's user:password,
// and a long run of letters and digits.
const SECRET_VALUE = /(\bauthorization\s*[:=]\s*(?:bearer\s+|basic\s+|token\s+)?|\bbearer\s+|\b(?:[a-z0-9]+[_-])*(?:token|password|passwd|api[_-]?key|secret)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^\s"']+)/gi;
const URL_LOGIN = /(:\/\/)[^\s/?#@]+@/g;
// curl -u user:pass, --user user:pass, --password pw, sshpass -p pw.
const FLAG_SECRET = /((?:^|\s)(?:-u|--user|--password|--pass|sshpass\s+-p)\s*[= ]\s*)\S+/gi;
const LONG_RUN = /[A-Za-z0-9+/_=-]{32,}/g;
export function maskSecrets(text) {
  return String(text)
    .replace(URL_LOGIN, `$1${MASK}@`)
    .replace(FLAG_SECRET, (_, head) => head + MASK)
    .replace(SECRET_VALUE, (_, head) => head + MASK)
    .replace(LONG_RUN, run => (/[A-Za-z]/.test(run) && /\d/.test(run) && !run.includes('/') ? MASK : run));
}

// Whitespace collapsed, cut at a word to `max` with "…".
export function cutLine(text, max = MAX_STATUS_CHARS) {
  const flat = String(text).replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const head = flat.slice(0, max - 1);
  const at = head.lastIndexOf(' ');
  return `${(at > max / 2 ? head.slice(0, at) : head).replace(/[\s,;:]+$/, '')}…`;
}

// A path as a step shows it: under the home folder as ~/…, and a long one by
// its last folders and file name ("…/billion/STATE.md"), which say more than
// where it starts.
const PATH_KEYS = new Set(['file_path', 'path']);
export const PATH_CHARS = 60;
export function shortPath(path, home = homedir()) {
  let p = home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  if (p.length <= PATH_CHARS) return p;
  const parts = p.split(/(?<=[\\/])/);
  let tail = '';
  while (parts.length && (tail.length + parts.at(-1).length <= PATH_CHARS - 2 || !tail)) tail = parts.pop() + tail;
  return `…/${tail.replace(/^[\\/]+/, '')}`;
}

// A shell command as a step shows it: a `sh -c '…'` wrapper taken off, its
// first line, cut short (the rest of the line is masked and cut again).
export const COMMAND_CHARS = 80;
const SHELL_WRAP = /^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/;
export function shortCommand(command) {
  let c = String(command).trim();
  const wrapped = c.match(SHELL_WRAP);
  if (wrapped) c = wrapped[2].trim();
  const lines = c.split('\n');
  const first = lines[0].trim();
  return cutLine(lines.length > 1 && first ? `${first} …` : first, COMMAND_CHARS);
}

// apply_patch's files: "a.js, b.js and 3 more", each by shortPath.
const SHOWN_FILES = 3;
function filesLine(files, home) {
  const names = files.slice(0, SHOWN_FILES).map(f => shortPath(String(f), home).split(/[\\/]/).slice(-2).join('/'));
  const more = files.length - names.length;
  return `${names.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

// A step's line for a tool call (the hook's trimmed tool_input: one key), or
// null for a silent tool. A Codex payload (cli: 'codex') also has apply_patch's
// { files }, an MCP tool's first text { input }, and a command with no
// description, shown short. A description says itself ("Run the tests"); a path,
// pattern or URL follows the tool's verb ("Reading ~/notes/STATE.md"); a tool
// with neither gets its fixed phrase ("Checking the job board"), else its name.
export function stepLine(tool, input = {}, home = homedir(), { cli } = {}) {
  const name = String(tool || '');
  if (!name || SILENT.has(bare(name).toLowerCase())) return null;
  const codex = cli === 'codex';
  if (codex && name === 'apply_patch') {
    const files = Array.isArray(input?.files) ? input.files.filter(f => typeof f === 'string' && f) : [];
    return cutLine(maskSecrets(redact(files.length ? `Editing ${filesLine(files, home)}` : 'Editing files'))) || null;
  }
  const extra = codex && typeof input?.input === 'string' && input.input.trim() ? { key: 'input', value: input.input.trim() } : null;
  const { key, value: raw } = stepInput(name, input) || extra || {};
  let line;
  if (key && SAYS_ITSELF.has(key)) line = raw;
  else if (key === 'command' && codex && name === 'Bash') {
    // Masked whole before it is cut: a credential cut short would no longer
    // look like one.
    const cmd = shortCommand(maskSecrets(redact(home ? raw.split(`${home}/`).join('~/') : raw)));
    line = `Running ${cmd}`;
  }
  else if (key) {
    const value = PATH_KEYS.has(key) ? shortPath(raw, home) : home ? raw.split(`${home}/`).join('~/') : raw;
    const verb = VERBS[name] || toolPhrase(name) || bare(name).replace(/[_-]+/g, ' ');
    line = `${verb}${VERBS[name] ? ' ' : ': '}${value}`;
  } else {
    line = toolPhrase(name) || (codex && CODEX_PHRASES[name]) || bare(name).replace(/[_-]+/g, ' ');
  }
  return cutLine(maskSecrets(redact(line))) || null;
}

// --- The turn ---

// { promptId, at, replyTo, told: [chat ids] } or null. replyTo: the
// owner's message the turn answers (null: a background turn). told: the
// tell_owner bubbles posted during it (owner.js turnReply). step: the newest
// step's { text, at, id, doneAt }, in memory only.
let turn = null;
let step = null;
// The last turn the idle check closed, so its Stop, if it still comes, still
// delivers the reply (a slow Stop, or one taken from the spool). Kept on disk
// too, marked closedIdle, until the next turn opens.
let closedIdle = null;
let idleSince = 0;
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const t = JSON.parse(readFileSync(turnPath(), 'utf8'));
    if (!t || typeof t !== 'object' || typeof t.at !== 'number') return;
    const { closedIdle: idle, ...rest } = t;
    const read = { told: [], replyTo: null, promptId: null, ...rest };
    if (idle) closedIdle = read; else turn = read;
  } catch {}
}

function keep() {
  try {
    const kept = turn || (closedIdle && { ...closedIdle, closedIdle: true });
    if (!kept) { rmSync(turnPath(), { force: true }); return; }
    writeFileSync(`${turnPath()}.tmp`, JSON.stringify(kept), { mode: 0o600 });
    renameSync(`${turnPath()}.tmp`, turnPath());
  } catch (err) {
    console.error(`Agent007: could not keep its turn: ${err.message}`);
  }
}

export function currentTurn() {
  load();
  return turn ? { ...turn, told: [...turn.told] } : null;
}

// The newest step of the open turn, for the status line, or null.
export function currentStep() {
  load();
  return turn && step ? { ...step } : null;
}

// The owner's message the open turn answers, or null (owner.js tellOwner).
export function ownerTurnMessage() {
  load();
  return turn?.replyTo || null;
}

// A tell_owner posted during the owner's turn (owner.js tellOwner).
export function noteTold(id) {
  load();
  if (!turn?.replyTo) return;
  turn.told.push(id);
  keep();
}

const OWNER_PROMPT = /^\s*\[Owner via (?:app|Telegram)\b(?:[^\][]|\[[^\]]*\])*\]/;
const VOICE_ID = /\[Owner via app, voice #([0-9a-f]{8})/;
const words = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// The owner's message a prompt was typed from: one that waits for a reply and
// was given to Agent007 (not still queued). Its voice #id when it has one; else
// one whose words open the prompt after the prefix (a typed answer's words
// after its "Q3: "); else the newest one given, within a minute of the prompt.
// null for a prompt that is not an owner's, or that answers no waiting message
// (a choice tapped on a question, an Undo).
export function openingMessage(prompt, now = Date.now(), pending = pendingOwnerMessages()) {
  if (typeof prompt !== 'string' || !OWNER_PROMPT.test(prompt)) return null;
  const given = pending.filter(m => !m.queued && !m.cancelled);
  const voice = prompt.match(VOICE_ID)?.[1];
  if (voice) return given.find(m => m.id.startsWith(voice))?.id ?? null;
  const said = words(prompt.replace(OWNER_PROMPT, ''));
  const byWords = [...given].reverse().find(m => {
    // A typed answer to a question reaches Agent007 as "Q3: <answer> (re: …)",
    // a message quoting another as "(re: "<quoted>")" then its words.
    // The quote's line whole (it can be longer than the 120 compared), so two
    // messages quoting the same one still differ by their own words.
    const head = m.quoted && !m.re ? words(withQuote(m.quoted, words(m.text).slice(0, 120)))
      : words(m.re ? `Q${m.re}: ${m.text || ''}` : m.text).slice(0, 120);
    return head ? said.startsWith(head) : said === '' || said.startsWith('(attached:');
  });
  if (byWords) return byWords.id;
  // Not a typed answer: it always matches by its words above, and an Undo
  // ("Q3: undo my answer …") within the minute is no turn of its.
  const recent = given.filter(m => !m.re && m.deliveredAt && now - Date.parse(m.deliveredAt) < 60_000);
  return recent.at(-1)?.id ?? null;
}

// Strict: once a turn has a prompt_id, a hook without the same one (a stale
// copy, or a file someone else dropped into the spool) is not this turn's.
const samePrompt = (t, p) => !t?.promptId || t.promptId === p.prompt_id;
const otherTurn = (p) => !samePrompt(turn, p);

// A spooled payload from before the live Agent007 started (a server restart
// starts a new one) is about an Agent007 that is gone. One the hook spooled
// in a busy moment (billion-hook.js stamps spooled_at) is the live one's.
function staleFor(billion, p, spooled) {
  if (!spooled) return false;
  return !(typeof p?.spooled_at === 'number' && billion && p.spooled_at >= (billion.createdAt || 0));
}

// A question Agent007 waits on (server/asks.js) is over: a turn event of its
// own shows it moving again.
function endWait(p, spooled) {
  const billion = liveBillion();
  if (billion && !staleFor(billion, p, spooled)) billion.asks?.clear();
}

// One hook payload (billion-hook.js's trimPayload of it). Returns what it did,
// for the route and the tests. Async only for the reply's Telegram send.
// spooled: taken from the spool (receiveHook); see staleFor.
export async function billionHookEvent(p = {}, { broadcast, now = Date.now(), env = process.env, spooled = false } = {}) {
  load();
  const event = p?.hook_event_name;
  // Claude Code's word that Agent007 waits on a question (server/asks.js): the
  // status line says so until the wait ends. One spooled before this Agent007
  // started is stale.
  if (event === 'Notification') {
    const billion = liveBillion();
    if (!billion || billion.exited) return { ignored: 'no Agent007' };
    if (staleFor(billion, p, spooled)) return { ignored: 'stale notice' };
    const asks = asksOf(billion);
    const changed = asks.notify(p, now);
    return { notice: String(p.notification_type ?? ''), waiting: !!asks.current, changed };
  }
  if (event === 'UserPromptSubmit') {
    endWait(p, spooled);
    const replyTo = openingMessage(p.prompt, now);
    // The same message again (typed in after a restart cut its turn short):
    // the bubbles already shown in the cut turn still count (turnReply).
    const told = replyTo && turn?.replyTo === replyTo ? turn.told : [];
    // A new prompt means the turn before it ended. One on another owner
    // message with no Stop (an API error, Esc, before the idle check saw it)
    // answered nothing: marked as the idle close marks it.
    const cut = turn?.replyTo && turn.replyTo !== replyTo ? turn.replyTo : null;
    if (cut && pendingOwnerMessages().some(m => m.id === cut)) markNoReply(cut, true, broadcast);
    turn = { promptId: p.prompt_id ?? null, at: now, replyTo, told };
    step = null;
    closedIdle = null;
    idleSince = 0;
    keep();
    if (replyTo) markNoReply(replyTo, false, broadcast);
    return { turn: turn.replyTo ? 'owner' : 'background' };
  }
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    // The idle check closed a turn that was still going (a dialog in it):
    // its own tool calls open it again.
    if (!turn && closedIdle?.promptId && closedIdle.promptId === p.prompt_id) {
      turn = closedIdle;
      closedIdle = null;
      keep();
      if (turn.replyTo) markNoReply(turn.replyTo, false, broadcast);
    }
    if (!turn) return { ignored: 'no turn' };
    if (otherTurn(p)) return { ignored: 'another turn' };
    if (event === 'PostToolUse') {
      // Past the tool's permission dialog, if it had one. Not PreToolUse,
      // which comes before the dialog does, nor a subagent's tool, which
      // can finish while the main agent's dialog is still open.
      if (!p.agent_id) endWait(p, spooled);
      if (step && p.tool_use_id && step.id === p.tool_use_id) step.doneAt = now;
      return { done: true };
    }
    const text = stepLine(p.tool_name, p.tool_input, homedir(), { cli: p.cli });
    if (!text) return { step: null };
    step = { text, at: now, ...(p.tool_use_id ? { id: p.tool_use_id } : {}) };
    if (turn.replyTo) updateOwnerProgress(turn.replyTo, { text, at: new Date(now).toISOString(), kind: 'tool' });
    return { step: text };
  }
  if (event === 'Stop') {
    if (p.agent_id) return { ignored: 'subagent' };
    endWait(p, spooled);
    let t = turn;
    if (!t && closedIdle && closedIdle.promptId && closedIdle.promptId === p.prompt_id) t = closedIdle;
    if (!t) return { ignored: 'no turn' };
    if (!samePrompt(t, p)) return { ignored: 'another turn' };
    if (t === turn) { turn = null; step = null; clearSaid(); }
    closedIdle = null;
    keep();
    if (!t.replyTo) return { reply: null };
    const result = await turnReply(p.last_assistant_message, { replyTo: t.replyTo, told: t.told, broadcast, env });
    // Answered: no longer marked. Ended with nothing to post: it answered
    // nothing, so the tab drops its placeholder (owner.js markNoReply).
    if (result.id) markNoReply(t.replyTo, false, broadcast);
    else if (result.missing) markNoReply(t.replyTo, true, broadcast);
    return { reply: result.id ?? null, ...(result.skipped ? { skipped: result.skipped } : {}) };
  }
  return { ignored: event || 'unknown' };
}

// --- Taking hooks in, in the order they were sent ---

export const hookConfigPath = (dir = BILLION_HOOK_DIR) => join(dir, 'hook.json');
export const hookSpoolDir = (dir = BILLION_HOOK_DIR) => join(dir, 'spool');

// One at a time, and the spool first: whatever the hook spooled while the
// server could not be reached was sent before the payload in hand. Used by
// the route, at start (no payload: the spool alone) and on the step tick.
let chain = Promise.resolve();
export function receiveHook(payload, { broadcast, spool = hookSpoolDir(), now } = {}) {
  const run = chain.then(async () => {
    const took = await readSpool(spool, p => billionHookEvent(p, { broadcast, spooled: true }));
    const result = payload ? await billionHookEvent(payload, { broadcast, ...(now ? { now } : {}) }) : {};
    return took ? { ...result, spooled: took } : result;
  });
  chain = run.catch(() => {});
  return run;
}

// Whether an Agent007 session reports its turns through hooks: Claude Code
// always, a Codex one when it was started with them (server.js turnHooks).
export const reportsTurns = (billion) => !!billion && (billion.agent === 'claude' || !!billion.turnHooks);

// --- The turn with no Stop ---

// "esc to interrupt" under Claude Code's spinner or on Codex's status row
// (server/asks.js, which also reads it to end a wait).
export { WORKING_MARK };
export const IDLE_CLOSE_MS = 8000;
const SCREEN_LINES = 12;

// Called on the step tick with the live Agent007: an open turn is closed once
// Agent007 has been resting at its prompt for IDLE_CLOSE_MS (no output, and the
// end of its screen without Claude Code's "esc to interrupt"). The screen is
// read for that and nothing else. An Agent007 that is gone leaves the turn open
// for the spool (a restart). True when it closed one.
// broadcast: the owner's message the closed turn was on is marked noReply.
export function noteIdle(billion, now = Date.now(), { broadcast } = {}) {
  load();
  if (!turn) { idleSince = 0; return false; }
  if (!billion || billion.exited) { idleSince = 0; return false; }
  if (!reportsTurns(billion)) { closeTurn(); return true; }
  // Codex repaints its pane in place inside synchronized frames, so its raw
  // output's last lines can still hold a status row it has since cleared: its
  // last frame (pty.js lastFrame) is the screen as it is now.
  // Only while no whole line was printed outside a frame since (as
  // owner.js screenText and detectState read it).
  const frame = billion.agent === 'codex' && typeof billion.lastFrame === 'string' && billion.lastFrame
    && (billion.lastFrameAt || 0) >= (billion.lastLineAt || 0) ? billion.lastFrame : null;
  const tail = frame ? screenTail(frame, SCREEN_LINES) : screenTail(billion.ringBuffer?.getAll?.().join('') || '', SCREEN_LINES);
  // WAITING or IDLE at the prompt; never MESSAGE, a dialog inside the turn.
  const resting = (billion.state === 'WAITING' || billion.state === 'IDLE') && !WORKING_MARK.test(tail);
  if (!resting) { idleSince = 0; return false; }
  if (!idleSince) idleSince = now;
  if (now - idleSince < IDLE_CLOSE_MS || now - turn.at < IDLE_CLOSE_MS) return false;
  const replyTo = turn.replyTo;
  closeTurn();
  if (replyTo && pendingOwnerMessages().some(m => m.id === replyTo)) markNoReply(replyTo, true, broadcast);
  return true;
}

function closeTurn() {
  closedIdle = turn;
  turn = null;
  step = null;
  clearSaid();
  idleSince = 0;
  keep();
}

// A new Agent007: one without hooks (a Codex too old for them) never reports
// turns, so an open turn left from the last one is closed. One with hooks
// keeps it for the spool.
export function billionStarted(agent, { hooks = agent === 'claude' } = {}) {
  load();
  step = null;
  if (!hooks && turn) closeTurn();
}

// --- The hooks' token ---

let hookToken = null;
export const setHookToken = (token) => { hookToken = token || null; };
export function hookTokenMatches(presented) {
  if (!hookToken || typeof presented !== 'string') return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(hookToken, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

// For the tests: a fresh run.
export function _resetTurns() {
  turn = null;
  step = null;
  closedIdle = null;
  idleSince = 0;
  loaded = false;
  hookToken = null;
  chain = Promise.resolve();
}
