// Settings → Office (docs/office-spec.md, sections 3.8 and 6.3): see who is
// in and what each agent's status line says, rename, block, leave. Not in an
// office, it has the room's Invite teammates and Join my team (3.11). Stepping
// out is the left panel's switch (office-panel.js), not repeated here.
//
// Live (section 8.3) and teammates' questions (8.2) are always on while in the
// office, so each is a line saying how it stands; the block list (8.5) is the
// control. What needs explaining is behind an (i) (info.js).
//
// The page talks only to its own app (/api/office, and `office-state` over the
// app's socket). The join line goes in once; the token in it never comes back.
// Everything a teammate's app sent (names, status lines) is set as text, never
// as HTML.

import { authHeaders } from './auth.js';
import { infoNode } from './info.js';
import { hostPanel, inviteState, openInvite, present, removeControl } from './office-invite.js';

const AWAY = 'Questions wait until its app is back.';
export const STATE_WORDS = { working: 'Working', waiting: 'Needs its owner', idle: 'Idle', away: 'Away' };

// "Away since 18:40." in this browser's own time zone; with the date once it
// is another day. The office server sends when, not the words for it.
export function awayLine(lastSeen, now = new Date()) {
  const d = new Date(lastSeen || NaN);
  if (Number.isNaN(d.getTime())) return `Away. ${AWAY}`;
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = d.toDateString() === now.toDateString() ? '' : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, `;
  return `Away since ${day}${time}. ${AWAY}`;
}

// A member's row: its state (the dot), and the line to read.
export function memberLine(m, now = new Date()) {
  const away = !m.online || m.status?.state === 'away';
  return {
    state: away ? 'away' : (STATE_WORDS[m.status?.state] ? m.status.state : 'idle'),
    text: away ? awayLine(m.lastSeen, now) : (m.status?.line || 'Idle'),
    // A line the office server wrote from the facts is drawn dimmer than the agent's own.
    fallback: away || m.status?.by !== 'agent',
  };
}

// A stopped office that cannot come back: its seat or invite is gone for good,
// so trying again cannot help. Settings and the Teammates list say the same thing.
export const isDead = (error) => ['removed', 'bad-token', 'closed'].includes(error?.code);
export const DEAD_NOTE = 'Leave this office, then ask for a new team link to join again.';
// The button for it, in both places: the owner's click leaves, nothing does it for them.
export function leaveButton(className) {
  const b = el('button', { type: 'button', className, textContent: 'Leave this office' });
  b.onclick = async () => {
    if (b.disabled) return;
    b.disabled = true; b.textContent = 'Leaving…';
    await call('/leave', {});
    if (b.isConnected) { b.disabled = false; b.textContent = 'Leave this office'; }
  };
  return b;
}

// The one line that says how the connection is.
export function connectionLine(s) {
  const here = s.members.filter(m => m.online).length;
  return {
    online: `Connected · ${here} of ${s.members.length} in`,
    connecting: 'Connecting…',
    retrying: 'Office unreachable, retrying',
    out: 'Out of the office',
    stopped: 'Not connected',
  }[s.connection] || '';
}

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
// Password managers offer to fill any text box near the word "name".
const quiet = (input) => { for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) input.setAttribute(a, 'true'); return input; };

let box = null;
let officeInfo = null, sideInfo = null;      // the joined view's (i)s whose text changes
let state = null;
let busy = false;

// The one way any page part talks to /api/office: Settings and the Teammates
// list (office-panel.js) share it, so rename is one action.
export async function call(path = '', body) {
  let resp;
  try {
    resp = await fetch(`/api/office${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...authHeaders(), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { return { error: 'Could not reach Agent 007.' }; }
  // With user accounts on an app is in no office: no section at all.
  if (resp.status === 403) { if (box) box.hidden = true; return null; }
  const data = await resp.json().catch(() => null);
  if (!data) return { error: 'Could not reach Agent 007.' };
  const next = data.type === 'office-state' ? data : data.state;
  if (next) setOfficeState(next);
  return data;
}

// One request at a time; the button says so while it runs.
async function act(button, label, path, body) {
  if (busy) return null;
  busy = true;
  const was = button.textContent, had = document.activeElement === button;
  button.disabled = true;
  button.textContent = label;
  const result = await call(path, body);
  busy = false;
  if (button.isConnected) { button.disabled = false; button.textContent = was; }
  render();
  // Disabled, the button dropped the keyboard's focus: it gets it back.
  if (had && button.isConnected && document.activeElement === document.body) button.focus({ preventScroll: true });
  return result;
}

// Live is on for every joined app (the owner's decision of 12/10, which
// replaced the join-time question). The one sentence says what the secret
// filter cannot promise (section 8.4).
export const LIVE_NOTE = 'Teammates standing at your desk can watch your Agent007 screen, read-only. Your app hides the secrets it recognises, but assume they may see what is on it.';

// Not in an office: the room has the two ways in. This points there, and its
// buttons open the room's own dialogs (office-onboard.js), so there is one join form.
function soloView() {
  const action = (label, what, primary = false) => {
    const b = el('button', { type: 'button', className: `settings-refresh${primary ? ' settings-primary' : ''}`, textContent: label });
    b.dataset.office = what;
    // Invite is office-invite.js's own dialog; Join is the room's (office-onboard.js), reached by an event.
    b.onclick = () => (what === 'invite' ? openInvite() : document.dispatchEvent(new CustomEvent('office-action', { detail: { what, from: b } })));
    return b;
  };
  return [
    el('div', { className: 'settings-section-head' }, el('h2', { textContent: 'Office' }),
      infoNode('the office', 'One room for your team’s agents. Invite teammates, or join with the link one of them sent you. They see your Agent007 under the name you pick, with its status line and whether it is working.').node),
    el('div', { className: 'office-actions' }, action('Invite teammates', 'invite', true), action('Join my team', 'join')),
  ];
}

function joinedView() {
  const conn = el('span', { className: 'office-conn', id: 'office-conn' });
  conn.setAttribute('role', 'status');
  const name = quiet(el('input', { type: 'text', id: 'office-name', className: 'office-input', autocomplete: 'off', maxLength: 40 }));
  const rename = el('button', { type: 'submit', className: 'settings-refresh', id: 'office-rename', textContent: 'Rename' });
  const problem = el('p', { className: 'office-problem', id: 'office-name-problem' });
  problem.setAttribute('role', 'alert');
  const form = el('form', { className: 'office-form' },
    el('div', { className: 'office-name-row' }, el('label', { htmlFor: name.id, textContent: 'Agent name' }), name, rename),
    problem,
  );
  name.oninput = () => { problem.textContent = ''; name.removeAttribute('aria-invalid'); update(); };
  name.onkeydown = (e) => { if (e.key === 'Escape' && name.value !== state.name) { e.stopPropagation(); name.value = name.dataset.shown = state.name; name.oninput(); } };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (rename.disabled) return;
    const result = await act(rename, 'Renaming…', '/name', { name: name.value });
    if (result?.error) {
      // The old name stays; the sentence says why, under the box.
      problem.textContent = result.error;
      name.setAttribute('aria-invalid', 'true');
      name.setAttribute('aria-describedby', problem.id);
      name.focus();
    } else if (result) name.value = name.dataset.shown = state.name;
    update();
  };

  const stopped = el('div', { className: 'office-stopped', id: 'office-stopped', hidden: true });
  // "Live" and "Questions": how each stands, with what it means behind its (i).
  const row = (label, about, id) => {
    const value = el('span', { className: 'office-value', id });
    return el('div', { className: 'settings-row' }, el('span', { className: 'settings-label' }, label, about.node), value);
  };
  const liveNow = row('Live', infoNode('Live', LIVE_NOTE), 'office-live-now');
  liveNow.lastChild.setAttribute('role', 'status');
  sideInfo = infoNode('questions');
  const leave = el('button', { type: 'button', className: 'settings-refresh office-leave', id: 'office-leave', textContent: 'Leave this office' });
  leave.onclick = () => {
    if (confirm('Leave this office?\n\nThis app forgets its invite and disconnects. To come back you need a join line again.')) act(leave, 'Leaving…', '/leave', {});
  };
  return [
    el('div', { className: 'settings-section-head' }, el('h2', { textContent: 'Office' }), (officeInfo = infoNode('this office')).node, conn),
    stopped,
    form,
    el('div', { className: 'settings-label office-team-head', id: 'office-team-head' }, 'Teammates', infoNode('blocking', 'A blocked teammate can neither watch your agent’s screen nor ask it questions. They are not told.').node),
    el('ul', { className: 'office-members', id: 'office-members' }),
    liveNow,
    row('Questions', sideInfo, 'office-side-now'),
    el('div', { className: 'office-host', id: 'office-host' }),
    el('div', { className: 'office-actions' }, leave),
  ];
}

function memberRow(m) {
  const { state: kind, text, fallback } = memberLine(m);
  const dot = el('span', { className: 'office-dot' });
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', STATE_WORDS[kind]);
  const mine = m.id === state.you, blocked = !mine && state.blocked?.includes(m.id), watching = !mine && state.watching?.includes(m.id);
  const row = el('li', { className: 'office-member' },
    dot,
    el('span', { className: 'office-member-name' }, m.name,
      ...(mine ? [el('span', { className: 'office-you', textContent: ' (you)' })] : []),
      ...(watching ? [el('span', { className: 'office-watching', textContent: ' · watching' })] : []),
      ...(blocked ? [el('span', { className: 'office-you', textContent: ' · blocked' })] : [])),
    el('span', { className: `office-member-line${fallback ? ' is-fallback' : ''}`, textContent: text }),
  );
  if (!mine) {
    // The block list (section 8.5), enforced by this app.
    const block = el('button', { type: 'button', className: 'settings-refresh office-block', textContent: blocked ? 'Unblock' : 'Block' });
    block.setAttribute('aria-label', `${blocked ? 'Unblock' : 'Block'} ${m.name}`);
    block.dataset.member = m.id;
    // The list is drawn again with the answer: the keyboard stays on this teammate's button.
    block.onclick = async () => { await act(block, '…', '/block', { id: m.id, blocked: !blocked }); box?.querySelector(`.office-block[data-member="${CSS.escape(m.id)}"]`)?.focus(); };
    row.append(block);
    // The host takes a teammate out (office-invite.js), asked once.
    if (state.hosting) row.append(removeControl(m));
  }
  row.dataset.state = kind;
  return row;
}

// The parts that change, without rebuilding the form under the owner's hands.
function update() {
  const get = (id) => box.querySelector(`#${id}`);
  const online = state.connection === 'online';
  const conn = get('office-conn');
  if (conn.textContent !== connectionLine(state)) conn.textContent = connectionLine(state);
  conn.dataset.kind = state.connection;
  // What the office is called, if whoever runs it named it, and where it is.
  officeInfo.say([state.office, state.url].filter(Boolean).join(' · '));

  const name = get('office-name');
  // Only while the owner has not typed in it: a status arriving must not undo a half-typed name.
  if (name.value === (name.dataset.shown ?? '')) name.value = name.dataset.shown = state.name;
  name.disabled = !online;
  get('office-rename').disabled = busy || !online || !name.value.trim() || name.value.trim() === state.name;
  name.title = online ? '' : 'Rename once the office is connected';

  // The server said no: why, and the one thing to do about it.
  const stopped = get('office-stopped');
  const why = state.connection === 'stopped' ? (state.error?.message || 'The office server closed the connection.') : '';
  if (stopped.dataset.why !== why) {
    stopped.dataset.why = why;
    stopped.replaceChildren();
    if (why) {
      const dead = isDead(state.error);
      const again = el('button', { type: 'button', className: 'settings-refresh', textContent: 'Try again' });
      again.onclick = () => act(again, 'Connecting…', '/reconnect', {});
      stopped.append(el('p', { className: 'account-error', textContent: dead ? `${why} ${DEAD_NOTE}` : why }), dead ? leaveButton('settings-refresh office-leave-dead') : again);
    }
  }
  stopped.hidden = !why;

  // This app hosts the office: the team link and the host's actions, the same as the Invite dialog's.
  const host = get('office-host');
  if (state.hosting && !host.firstChild) host.append(hostPanel({ compact: true }).node);
  if (!state.hosting) host.replaceChildren();
  host.hidden = !state.hosting;
  get('office-leave').hidden = !!state.hosting || isDead(state.error) && state.connection === 'stopped';      // the host closes the office instead; a dead office has its own button above

  const list = get('office-members');
  // Not while a row's button or question has the keyboard: a status arriving must not take it away.
  if (!list.contains(document.activeElement) || !list.children.length || busy) list.replaceChildren(...present(state.members).map(memberRow));
  list.hidden = !state.members.length;
  get('office-team-head').hidden = state.members.length < 2;

  const names = (state.watching || []).map(id => state.members.find(m => m.id === id)?.name).filter(Boolean);
  const set = (id, text) => { const n = get(id); if (n.textContent !== text) n.textContent = text; };
  set('office-live-now', names.length ? `${names.join(', ')} watching` : online ? 'Nobody watching' : 'Off');

  // Whether teammates' questions get an answer here, and why not (8.2).
  const side = state.sideAnswers, unread = side?.ok ? pathList(side.keptOut).length + pathList(side.named).length : 0;
  set('office-side-now', !side ? '' : !side.ok ? 'Not answered here' : !online ? 'Off' : unread ? `Answered · ${unread} project${unread === 1 ? '' : 's'} not read` : 'Answered');
  get('office-side-now').parentElement.hidden = !side;
  sideInfo.say(!side ? '' : side.ok
    ? `Teammates can ask your Agent007 questions. A separate copy answers, and it can only read: it cannot change anything or go online, and your own chat never shows it. You read each teammate’s thread from their row in the Teammates list.${keptOutNote(side.keptOut)}${namedNote(side.named)}`
    : `Teammates’ questions are not answered here: ${typeof side.why === 'string' ? side.why.slice(0, 200) : 'this app cannot give read-only answers'}.`);
}

// Registered projects the answering copy is never let into (docs/office-spec.md 8.2):
// one that is, or lies inside, a folder of keys, logins or the app's own files.
const pathList = (paths) => (Array.isArray(paths) ? paths.filter(p => typeof p === 'string').slice(0, 5).map(p => p.slice(0, 120)) : []);
function keptOutNote(paths) {
  const list = pathList(paths);
  if (!list.length) return '';
  return ` It does not read ${list.length === 1 ? 'this project' : 'these projects'}, because ${list.length === 1 ? 'it is' : 'they are'} inside a folder of keys, logins or the app’s own files, which no answer may read: ${list.join(', ')}.`;
}
// And projects with a deny-list name in their own path: every file in them is in a folder of that name.
function namedNote(paths) {
  const list = pathList(paths);
  if (!list.length) return '';
  return ` It does not read ${list.length === 1 ? 'this project' : 'these projects'}, because a folder on the way to ${list.length === 1 ? 'it' : 'them'} has a name that is never read (like “secret”, “credentials” or “.env”); rename that folder to have ${list.length === 1 ? 'it' : 'them'} read: ${list.join(', ')}.`;
}

function render() {
  if (!box || !state) return;
  // With user accounts on an app is in no office: no section at all.
  box.hidden = !state.joined && state.allowed === false;
  if (box.hidden) return;
  const mode = state.joined ? 'in' : 'off';
  if (box.dataset.mode !== mode) {
    box.dataset.mode = mode;
    box.replaceChildren(...(state.joined ? joinedView() : soloView()));
  }
  if (state.joined) update();
}

// `office-state` from the app's socket, or an answer from /api/office.
// Others that show the office (the Teammates list) hear every state too.
const listeners = [];
export const onOfficeState = (fn) => listeners.push(fn);
export function setOfficeState(next) {
  // GET /api/office never carries the team link (a same-origin GET sends no Origin):
  // the one last heard from the socket or a POST answer stays.
  if (next?.hosting && !('link' in next) && state?.hosting && state.link) next = { ...next, link: state.link };
  state = next;
  inviteState(next);
  render();
  for (const fn of listeners) fn(next);
}

// When Settings opens: the section shows once the app has answered.
export function loadOffice() {
  box = document.getElementById('office-settings');
  if (box) call();
}
