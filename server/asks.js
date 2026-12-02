// Claude Code's own word that an agent waits on a question: its Notification
// hook (docs/AGENT007.md, "Questions from Claude Code's Notification hook").
// Agent007's comes through its turn hooks (server/billion-hook.js), a board
// worker's through server/notice-hook.js. The screen patterns (lib/helpers.js
// MESSAGE_PATTERNS) still read every dialog they know; this is what holds when
// they miss one, a new Claude Code wording, so the card and Agent007's status
// line say it is waiting even then. It is answered in the agent's terminal.
//
// Claude Code says when a question shows and never when it goes, so a wait
// ends on what shows it is over:
//   - a turn event: Stop, and for Agent007 UserPromptSubmit and PostToolUse;
//   - a later notice that it is at its prompt (idle_prompt) or that the
//     question is done (elicitation_complete, elicitation_response);
//   - the screen showing it working again ("esc to interrupt") after a look
//     without it. The turn that asked can leave its footer on the screen when
//     the notice lands, so a working look counts only after a quiet one; and a
//     quiet look counts only once the screen held still for QUIET_MS and had
//     something on it, so a blank repaint or one frame between spinner ticks
//     does not.
//
// Codex has no Notification hook (0.172), so a Codex agent never has a wait:
// its dialogs are read off its screen as before.

// Claude Code 2.1.333's notification_type values (its hooks reference, and the
// list in the binary). A permission_prompt comes 6 s after the dialog opens,
// and not at all once it was answered sooner.
export const ASK_TYPES = [
  'permission_prompt',        // its permission dialog
  'elicitation_dialog',       // an MCP server asks a question
  'elicitation_url_dialog',   // an MCP server wants a web page opened
  'worker_permission_prompt', // one of its own background workers needs permission
  'agent_needs_input',        // one of its own background agents needs an answer
];
export const SETTLE_TYPES = ['idle_prompt', 'elicitation_complete', 'elicitation_response'];
// Known, and nothing to show: a desktop notice about something else.
export const QUIET_TYPES = [
  'auth_success', 'auth_storage_failure', 'agent_completed', 'push_notification', 'plugin_notification',
  'computer_use_enter', 'computer_use_exit', 'model_refusal_fallback',
  'quota_auto_resume_fired', 'quota_auto_resume_stale', 'quota_auto_resume_disabled',
];
const WORDS = {
  permission_prompt: 'Claude Code needs permission to go on.',
  elicitation_dialog: 'One of its tools is asking a question.',
  elicitation_url_dialog: 'One of its tools wants a web page opened.',
  worker_permission_prompt: 'One of its background workers needs permission.',
  agent_needs_input: 'One of its background agents needs an answer.',
};
export const MESSAGE_CHARS = 300;

// Claude Code shows this under its spinner for as long as a turn runs, and
// Codex on its status row ("Working (12s • esc to interrupt)"). Codex's frame
// is painted as a diff, so its text can lose a space or a letter ("escto
// intrrupt"): the mark allows for that.
export const WORKING_MARK = /esc\s*to\s*in?t\w{0,6}pt/i;
export const QUIET_MS = 1000;

// What JSON leaves as it is but a page shows differently or not at all, shown
// as a space: the message is Claude Code's, but it can quote a tool's name or
// an MCP server's, which an agent chose.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export function noticeMessage(text, type) {
  const flat = String(text ?? '').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim();
  if (!flat) return WORDS[type] || 'Claude Code is waiting on a question.';
  return flat.length > MESSAGE_CHARS ? `${flat.slice(0, MESSAGE_CHARS - 1)}…` : flat;
}

// One line per unknown type for the server's life, whichever agent sent it.
const LOGGED = new Set();

// One agent's wait. who: its name, for the log.
export function createWaiting({ who = 'An agent', log = console, logged = LOGGED } = {}) {
  let w = null;
  const waiting = {
    // { type, message, since } or null
    get current() { return w && { type: w.type, message: w.message, since: w.since }; },
    // A Notification payload ({ notification_type, message }). Returns
    // whether the wait changed.
    notify(p = {}, now = Date.now()) {
      const type = String(p?.notification_type ?? '');
      if (ASK_TYPES.includes(type)) {
        const message = noticeMessage(p.message, type);
        if (w?.type === type && w.message === message) return false;
        w = { type, message, since: now, quietSince: 0, sawQuiet: false };
        return true;
      }
      if (SETTLE_TYPES.includes(type)) return waiting.clear();
      if (!QUIET_TYPES.includes(type) && !logged.has(type)) {
        logged.add(type);
        log.warn(`${who}'s Claude Code sent a notification Agent 007 does not handle (type ${JSON.stringify(type.slice(0, 64))}); ignored.`);
      }
      return false;
    },
    clear() { const had = !!w; w = null; return had; },
    // The end of its screen (screenTail's text), and when it last printed
    // real output (pty.js lastOutputAt). Returns whether the wait ended.
    // A working look ends it after a quiet one, or once output came at least
    // QUIET_MS after the notice: a footer left over from the turn that asked
    // prints nothing, a working spinner does, and a person who answered
    // before the screen was seen quiet is not left waiting all turn.
    look(tail, now = Date.now(), outputAt = 0) {
      if (!w) return false;
      const text = String(tail ?? '');
      if (!text.trim()) return false;
      if (!WORKING_MARK.test(text)) {
        if (!w.quietSince) w.quietSince = now;
        if (now - w.quietSince >= QUIET_MS) w.sawQuiet = true;
        return false;
      }
      if (w.sawQuiet || outputAt >= w.since + QUIET_MS) return waiting.clear();
      w.quietSince = 0;
      return false;
    },
  };
  return waiting;
}

// A session's wait, made the first time it is needed.
export function asksOf(session) {
  if (!session.asks) session.asks = createWaiting({ who: session.name || 'An agent' });
  return session.asks;
}
export const waitingOn = (session) => (session && !session.exited && session.asks?.current) || null;

// A worker's notice hook payload (server/notice-hook.js): a Notification
// starts or ends its wait, its own Stop (not a subagent's) ends it. Returns
// whether the wait changed.
export function noteNotice(session, p = {}, now = Date.now()) {
  if (p.hook_event_name === 'Notification') return asksOf(session).notify(p, now);
  if (p.hook_event_name === 'Stop' && !p.agent_id) return !!session.asks?.clear();
  return false;
}

// For the tests.
export const _resetLogged = () => LOGGED.clear();
