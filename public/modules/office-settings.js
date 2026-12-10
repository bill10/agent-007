// Settings → Office (docs/office-spec.md, sections 3.8 and 6.3): join a team
// office with the line its host sent, pick the name teammates see, see who is
// in and what each agent's status line says, rename, step out, leave.
//
// Live (sections 8.3 to 8.5) is here too: the question asked once on joining,
// with no answer picked for the owner, then the same switch, Pause Live, who
// is watching, and the block list.
//
// The page talks only to its own app (/api/office, and `office-state` over the
// app's socket). The join line goes in once; the token in it never comes back.
// Everything a teammate's app sent (names, status lines) is set as text, never
// as HTML.

import { authHeaders } from './auth.js';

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
let state = null;
let busy = false;

// The one way any page part talks to /api/office: Settings and the Teammates
// list (office-panel.js) share it, so rename and step out are one action.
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

// "Let teammates at your desk watch your Agent007 screen?" (open question 2):
// yes or no, and neither is picked until the owner picks. The words under it
// say what the secret filter cannot promise (section 8.4).
export const LIVE_QUESTION = 'Let teammates at your desk watch your Agent007 screen?';
export const LIVE_TERMS = 'Live shows a teammate standing at your desk what is on your Agent007 terminal right now: one screen, read-only, never its history. '
  + 'Your app hides the secrets it knows and the shapes it recognises before anything leaves, but that filter is a net, not a wall: it cannot promise to catch every secret. '
  + 'Assume a teammate may see what is on that screen. You see who is watching, and you can pause it or turn it off here at any time.';
function liveQuestion(group) {
  const radio = (value, text) => {
    const input = el('input', { type: 'radio', name: group, value });
    return el('label', { className: 'office-choice' }, input, el('span', { textContent: text }));
  };
  const node = el('fieldset', { className: 'office-live' },
    el('legend', { textContent: LIVE_QUESTION }),
    el('div', { className: 'office-choices' }, radio('on', 'Yes, they can watch'), radio('off', 'No')),
    el('p', { className: 'office-note', textContent: LIVE_TERMS }));
  const inputs = [...node.querySelectorAll('input')];
  return {
    node, inputs,
    // true, false, or null while neither is picked.
    get value() { const picked = inputs.find(i => i.checked); return picked ? picked.value === 'on' : null; },
    set value(v) { for (const i of inputs) i.checked = v !== null && (i.value === 'on') === v; },
  };
}

function joinForm() {
  const line = quiet(el('input', { type: 'text', id: 'office-line', className: 'office-input', autocomplete: 'off', spellcheck: false, placeholder: 'wss://office.example.ts.net#a007o_…' }));
  const name = quiet(el('input', { type: 'text', id: 'office-join-name', className: 'office-input', autocomplete: 'off', maxLength: 40, placeholder: 'The name on your invite' }));
  const problem = el('p', { className: 'office-problem', id: 'office-join-problem' });
  problem.setAttribute('role', 'alert');
  const join = el('button', { type: 'submit', className: 'settings-refresh settings-primary', textContent: 'Join' });
  const live = liveQuestion('office-join-live');
  const form = el('form', { className: 'office-form' },
    el('label', { className: 'office-field' }, el('span', { textContent: 'Join line' }), line),
    el('label', { className: 'office-field' }, el('span', { textContent: 'Your agent’s name' }), name),
    live.node,
    problem,
    el('div', { className: 'office-actions' }, join),
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    problem.textContent = '';
    for (const input of [line, name]) input.removeAttribute('aria-invalid');
    if (!line.value.trim()) { problem.textContent = 'Paste the join line you were sent.'; line.setAttribute('aria-invalid', 'true'); line.focus(); return; }
    // Asked once, here, and not answered for the owner.
    if (live.value === null) { problem.textContent = 'Answer the question about your Agent007 screen: yes or no.'; live.inputs[0].focus(); return; }
    const result = await act(join, 'Joining…', '/join', { line: line.value, name: name.value, live: live.value });
    if (!result?.error || !problem.isConnected) return;
    problem.textContent = result.error;
    // The box the sentence is about.
    const at = String(result.code).startsWith('name-') ? name : line;
    at.setAttribute('aria-invalid', 'true');
    at.setAttribute('aria-describedby', problem.id);
    at.focus();
  };
  return [
    el('div', { className: 'settings-section-head' }, el('h2', { textContent: 'Office' })),
    el('p', { className: 'account-intro', textContent: 'Join your team’s office with the join line whoever runs it sent you. Teammates then see your Agent007 under the name you pick: its status line, whether it is working, and how many workers and open questions it has. Its screen is shared only if you say yes below. Nothing else leaves this app.' }),
    form,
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
    el('label', { className: 'office-field' }, el('span', { textContent: 'Your agent’s name' }),
      el('span', { className: 'office-name-row' }, name, rename)),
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

  // Live: the owner's answer, Pause, and who is watching now.
  const live = liveQuestion('office-live');
  live.node.id = 'office-live';
  for (const input of live.inputs) input.onchange = async () => { await call('/live', { live: live.value }); render(); };
  const pause = el('input', { type: 'checkbox', id: 'office-live-pause' });
  pause.onchange = () => hold(pause, '/live', () => ({ paused: pause.checked }));
  const liveNow = el('p', { className: 'office-note', id: 'office-live-now' });
  liveNow.setAttribute('role', 'status');
  live.node.querySelector('.office-choices').after(el('label', { className: 'rotation-toggle' }, pause, el('span', { textContent: 'Pause Live' })), liveNow);

  const stopped = el('div', { className: 'office-stopped', id: 'office-stopped', hidden: true });
  const out = el('input', { type: 'checkbox', id: 'office-out' });
  out.onchange = () => hold(out, '/out', () => ({ out: out.checked }));
  const pauseAsks = el('input', { type: 'checkbox', id: 'office-pause-asks' });
  pauseAsks.onchange = () => hold(pauseAsks, '/pause-asks', () => ({ on: pauseAsks.checked }));
  const leave = el('button', { type: 'button', className: 'settings-refresh office-leave', textContent: 'Leave this office' });
  leave.onclick = () => {
    if (confirm('Leave this office?\n\nThis app forgets its invite and disconnects. To come back you need a join line again.')) act(leave, 'Leaving…', '/leave', {});
  };
  return [
    el('div', { className: 'settings-section-head' }, el('h2', { textContent: 'Office' }), conn),
    el('p', { className: 'settings-path office-url', id: 'office-url' }),
    stopped,
    form,
    el('ul', { className: 'office-members', id: 'office-members' }),
    el('p', { className: 'office-note', id: 'office-block-note', textContent: 'A blocked teammate can neither watch your agent’s screen nor ask it questions. They are not told.' }),
    live.node,
    el('label', { className: 'rotation-toggle' }, out, el('span', { textContent: 'Step out of the office' })),
    el('p', { className: 'office-note', id: 'office-out-note' }),
    el('label', { className: 'rotation-toggle' }, pauseAsks, el('span', { textContent: 'Pause questions' })),
    el('p', { className: 'office-note', id: 'office-side-note' }),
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
  get('office-url').replaceChildren(...(state.office ? [el('b', { textContent: state.office }), ' · '] : []), state.url || '');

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
      // A token that is gone for good: trying again cannot help, a new join line can.
      const dead = ['removed', 'bad-token'].includes(state.error?.code);
      const again = el('button', { type: 'button', className: 'settings-refresh', textContent: 'Try again' });
      again.onclick = () => act(again, 'Connecting…', '/reconnect', {});
      stopped.append(el('p', { className: 'account-error', textContent: dead ? `${why} Leave this office; to come back, ask for a new join line.` : why }), ...(dead ? [] : [again]));
    }
  }
  stopped.hidden = !why;

  const list = get('office-members');
  // Not while a row's button has the keyboard: a status arriving must not take it away.
  if (!list.contains(document.activeElement) || !list.children.length || busy) list.replaceChildren(...state.members.map(memberRow));
  list.hidden = !state.members.length;
  get('office-block-note').hidden = state.members.length < 2;

  const live = get('office-live'), radios = [...live.querySelectorAll('input[type="radio"]')];
  for (const r of radios) r.checked = state.live !== null && (r.value === 'on') === state.live;
  const pause = get('office-live-pause');
  if (!pause.disabled || state.live !== true) pause.checked = !!state.livePaused;
  pause.disabled = state.live !== true;
  const names = (state.watching || []).map(id => state.members.find(m => m.id === id)?.name).filter(Boolean);
  get('office-live-now').textContent = state.live === null ? 'Not answered yet, so it is off: nothing about your agent’s screen leaves this app.'
    : !state.live ? 'Off: nothing about your agent’s screen leaves this app.'
    : state.livePaused ? 'Paused: teammates see no screen until you turn this off.'
    : names.length ? `Watching now: ${names.join(', ')}.` : 'On. Nobody is watching right now.';
  live.dataset.live = state.live === null ? 'ask' : state.live ? (state.livePaused ? 'paused' : 'on') : 'off';

  const out = get('office-out');
  if (!out.disabled) out.checked = state.out;
  get('office-out-note').textContent = state.out
    ? 'You are out: nothing is shared, and teammates see your agent as Away. Turn this off to go back in.'
    : 'Out means disconnected: nothing is shared, and teammates see your agent as Away.';
  // Whether teammates' questions get an answer here, and why not (8.2).
  const side = state.sideAnswers;
  const pauseAsks = get('office-pause-asks');
  if (!pauseAsks.disabled) pauseAsks.checked = !!state.pauseAsks;
  get('office-side-note').textContent = !side ? '' : state.pauseAsks
    ? 'Paused: a teammate who asks your agent is told it is not taking questions, and nothing runs. Your own questions to others still go.'
    : side.ok
    ? `Teammates can ask your Agent007 questions. A separate copy answers, and it can only read: it cannot change anything or go online, and your own chat never shows it. You read each teammate’s thread from their row in the Teammates list.${keptOutNote(side.keptOut)}${namedNote(side.named)}`
    : `Teammates’ questions are not answered here: ${typeof side.why === 'string' ? side.why.slice(0, 200) : 'this app cannot give read-only answers'}.`;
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

// A switch waiting for its answer takes no second change, and keeps the keyboard's
// focus: a disabled control would drop it to the page.
async function hold(input, path, body) {
  if (input.dataset.busy) { input.checked = !input.checked; return; }
  input.dataset.busy = '1';
  input.setAttribute('aria-busy', 'true');
  await call(path, body());
  delete input.dataset.busy;
  input.removeAttribute('aria-busy');
  render();
}

function render() {
  if (!box || !state) return;
  box.hidden = false;
  const mode = state.joined ? 'in' : 'off';
  if (box.dataset.mode !== mode) {
    box.dataset.mode = mode;
    box.replaceChildren(...(state.joined ? joinedView() : joinForm()));
  }
  if (state.joined) update();
}

// `office-state` from the app's socket, or an answer from /api/office.
// Others that show the office (the Teammates list) hear every state too.
const listeners = [];
export const onOfficeState = (fn) => listeners.push(fn);
export function setOfficeState(next) {
  state = next;
  render();
  for (const fn of listeners) fn(next);
}

// When Settings opens: the section shows once the app has answered.
export function loadOffice() {
  box = document.getElementById('office-settings');
  if (box) call();
}
