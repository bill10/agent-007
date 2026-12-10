// Questions in the team office (docs/office-spec.md 3.6, 3.7): one page, used
// two ways in the pull-out panel.
//
//   ask     at a teammate's desk: my thread with their agent, with a box to
//           ask in. It looks like my own Agent007 chat (the same classes),
//           but it can only ask.
//   asked   what one teammate asked MY agent, opened from that teammate's row
//           in the Teammates list: read-only, no box, never in my own chat.
//
// The threads are kept by my own app (server/office-ask.js) and come from it:
// GET /api/office/thread when a page opens, `office-thread` over the socket
// when one changes. Every question and answer here was written on another
// machine or by another machine's agent: it is set as text, never as HTML, and
// its type and size are checked again here.

import { call } from './office-settings.js';
import { say } from './office-say.js';

const ASK_MAX = 1000, ANSWER_MAX = 4000, SHOWN_MAX = 200;
const HIDDEN = '[hidden]';      // the secret filter's mark (server/secret-filter.js)
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

// One item as the page draws it, whatever arrived.
export function cleanItem(it) {
  if (!it || typeof it.id !== 'string' || typeof it.q !== 'string') return null;
  const state = ['waiting', 'pending', 'answered', 'refused'].includes(it.state) ? it.state : 'answered';
  return {
    id: it.id.slice(0, 40), q: str(it.q, ASK_MAX), at: str(it.at, 40), state,
    a: str(it.a, ANSWER_MAX), aAt: str(it.aAt, 40), message: str(it.message, 300),
    sent: Number.isFinite(it.sentAt),
  };
}

export function timeText(iso, now = new Date()) {
  const d = new Date(iso || NaN);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

// An answer's text, with what the host's app hid shown as a mark (8.4).
function answerText(text, host) {
  const p = el('p', 'chat-text');
  text.split(HIDDEN).forEach((part, i) => {
    if (i) p.append(el('span', 'ask-hidden', `hidden by ${host}’s app`));
    if (part) p.append(part);
  });
  return p;
}

const drafts = new Map();        // member id -> what I had typed, kept while I walk away and back
let view = null;                 // { mode, member: { id, name, online }, items }
let dom = null;
let asking = false;

function build() {
  const dir = el('div', 'ask-dir');
  const list = el('div', 'waiting-list');
  // A log that is not read out by itself: it is drawn whole each time, which a
  // screen reader would read whole each time. What arrives is said once (heard()).
  list.setAttribute('role', 'log');
  list.setAttribute('aria-live', 'off');
  list.tabIndex = 0;      // it scrolls, so the keyboard reaches it
  const body = el('div', 'chat-body');
  body.append(list);

  const input = el('textarea', 'chat-control ask-input');
  input.rows = 1;
  input.maxLength = ASK_MAX;
  const send = el('button', 'waiting-send chat-control', 'Ask');
  send.type = 'submit';
  const row = el('div', 'chat-compose-row');
  row.append(input, send);
  const problem = el('p', 'ask-problem');
  problem.setAttribute('role', 'alert');
  const form = el('form', 'chat-compose ask-compose');
  form.append(problem, row);
  const fit = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`; };
  input.oninput = () => { problem.textContent = ''; fit(); if (view) drafts.set(view.member.id, input.value); };
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); }
    // Out of the box, so the arrow keys walk again and the next Esc closes the panel.
    // To the panel itself, not to nowhere: Tab still goes on from here.
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); (input.closest('.office-visit') || input).focus?.({ preventScroll: true }); if (document.activeElement === input) input.blur(); }
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value.trim(), to = view?.member.id;
    if (!text || !to || asking) return;
    asking = true;
    send.disabled = true;
    const result = await call('/ask', { member: to, text });
    asking = false;
    send.disabled = false;
    if (view?.member.id !== to) return;
    if (result?.error || !result) { problem.textContent = result?.error || 'Could not ask.'; return; }
    input.value = '';
    drafts.delete(to);
    fit();
    load();      // the socket brings it too; this is for a page whose socket is slow
  };

  const page = el('div', 'ask-page');
  page.append(dir, body, form);
  return { page, dir, list, form, input, send, problem, fit };
}

function bubble(side, text, meta, who) {
  const row = el('div', `chat-msg ${side}`);
  const box = el('div', 'chat-bubble');
  if (who) box.append(el('span', 'ask-who', who));
  box.append(typeof text === 'string' ? el('p', 'chat-text', text) : text);
  if (meta) {
    const line = el('span', 'chat-meta');
    line.append(...[].concat(meta));
    box.append(line);
  }
  row.append(box);
  return row;
}

function render({ toBottom = false } = {}) {
  if (!view || !dom) return;
  const { mode, member, items } = view, name = member.name;
  const asked = mode === 'asked';
  const { list } = dom;
  const pinned = toBottom || list.scrollHeight - list.scrollTop - list.clientHeight < 40;

  // Whose questions these are, said in words on every thread.
  dom.dir.replaceChildren(el('b', '', asked ? `${name} asks your agent.` : `You ask ${name}’s agent.`),
    asked ? ` Read-only: ${name}’s questions and your Agent007’s answers. None of this is in your own chat.`
      : ` Your questions, its answers. ${name} can read this thread.`);
  list.setAttribute('aria-label', asked ? `${name}’s questions to your agent` : `Your questions to ${name}’s agent`);

  const rows = [];
  if (!asked) {
    rows.push(el('p', 'ask-note', member.online
      ? `You can ask, not instruct. ${name}’s agent answers on the side, reading only, whether or not ${name} is around.`
      : `${name}’s app is not connected. You can still ask: a question waits here and is answered when the app is back.`));
  } else if (!items.length) rows.push(el('p', 'waiting-empty', `${name} has not asked your agent anything.`));

  for (const it of items) {
    const waiting = it.state === 'waiting' || it.state === 'pending';
    const meta = [timeText(it.at)];
    if (!asked && waiting && !(it.sent && member.online)) {
      // Held at my end until their app is there (6.5), and mine to take back.
      meta.push(` · waiting for ${name}’s app · `);
      const back = el('button', 'ask-withdraw', 'Withdraw');
      back.type = 'button';
      back.setAttribute('aria-label', `Withdraw this question: ${it.q.slice(0, 80)}`);
      // The button goes with its question: the keyboard moves to the box.
      back.onclick = async () => { back.disabled = true; await call('/withdraw', { member: member.id, id: it.id }); await load(); if (view?.mode === 'ask') { dom.input.focus({ preventScroll: true }); say('Question withdrawn.'); } };
      meta.push(back);
    }
    rows.push(bubble(asked ? 'theirs' : 'mine', it.q, meta, asked ? name : ''));
    const by = asked ? 'Your agent' : '';
    if (it.state === 'answered') rows.push(bubble(asked ? 'mine' : 'theirs', answerText(it.a, asked ? 'your' : name), timeText(it.aAt), by));
    else if (it.state === 'refused') {
      const no = bubble(asked ? 'mine' : 'theirs', it.message || 'It was not answered.', timeText(it.aAt), by);
      no.classList.add('ask-refused');
      rows.push(no);
    } else if (asked || (it.sent && member.online)) {
      const dots = el('span', 'chat-text ask-pending');
      dots.append(el('i', 'ask-pending-dot'), 'Looking it up');
      rows.push(bubble(asked ? 'mine' : 'theirs', dots, '', by));
    }
  }
  list.replaceChildren(...rows);
  if (pinned) list.scrollTop = list.scrollHeight;

  dom.form.hidden = asked;
  if (!asked) {
    const hint = member.online ? `Ask ${name}’s agent a question` : `Ask ${name}’s agent; it answers when its app is back`;
    dom.input.placeholder = hint;
    dom.input.setAttribute('aria-label', hint);
  }
}

async function load() {
  const v = view;
  if (!v) return;
  const got = await call(`/thread?dir=${v.mode === 'asked' ? 'in' : 'out'}&member=${encodeURIComponent(v.member.id)}`);
  if (view !== v || !Array.isArray(got?.items)) return;
  v.items = got.items.slice(-SHOWN_MAX).map(cleanItem).filter(Boolean);
  render({ toBottom: !v.loaded });
  v.loaded = true;
}

// The page's one node; the panel puts it where it shows.
export function askPage() {
  dom ||= build();
  return dom.page;
}

// Show a thread: `ask` (mine with that member's agent) or `asked` (theirs with
// mine). Called again for the same thread, it only takes the member's new name
// and whether its app is there.
export function showThread(mode, member) {
  askPage();
  const m = { id: member.id, name: str(member.name, 40) || '?', online: member.online === true };
  if (view && view.mode === mode && view.member.id === m.id) {
    view.member = m;
    return render();
  }
  view = { mode, member: m, items: [], loaded: false };
  dom.problem.textContent = '';
  dom.input.value = mode === 'ask' ? drafts.get(m.id) || '' : '';
  render();
  dom.fit();
  load();
  // Opening what a teammate asked my agent reads it (3.7).
  if (mode === 'asked') call('/read', { member: m.id });
}

export function hideThread() { view = null; }

// `office-thread` from the app's socket: a thread changed.
export function setOfficeThread(msg) {
  if (!view || !msg || msg.member !== view.member.id || (msg.dir === 'in') !== (view.mode === 'asked') || !Array.isArray(msg.items)) return;
  const before = view.items;
  view.items = msg.items.slice(-SHOWN_MAX).map(cleanItem).filter(Boolean);
  if (view.loaded) heard(before, view.items);
  view.loaded = true;
  render();
  // Read as it arrives, while its thread is the one on screen.
  if (view.mode === 'asked' && !document.hidden) call('/read', { member: view.member.id });
}

// What arrived in the thread on screen, said once for a screen reader: an
// answer or a refusal to my question, or a teammate's new question to my agent.
function heard(before, items) {
  const name = view.member.name, was = new Map(before.map(it => [it.id, it.state]));
  for (const it of items) {
    const old = was.get(it.id);
    if (view.mode === 'asked') { if (!old) say(`${name} asked your agent: ${it.q.slice(0, 300)}`); continue; }
    if (old === it.state || !['answered', 'refused'].includes(it.state)) continue;
    say(it.state === 'answered' ? `${name}’s agent answered: ${it.a.split(HIDDEN).join(' hidden ').slice(0, 400)}` : `${name}’s agent did not answer: ${it.message || 'it was not answered.'}`);
  }
}

export function focusAsk() { if (view?.mode === 'ask') dom.input.focus({ preventScroll: true }); }

// The unread total as the small badges show it: a number, "9+" past nine.
export const countText = (n) => (n > 9 ? '9+' : String(n));
