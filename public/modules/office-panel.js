// The left panel's Teammates list (docs/office-spec.md 3.4, 3.8, 3.9): while
// this app is in an office, the Projects panel's header becomes a switch,
// Teammates | Projects, and the Teammates side lists every member with its
// state, worker count and full status line. Own row first, with Rename.
// Clicking a row walks my agent to that desk, as clicking the desk does (4).
// At the bottom, on both sides, the step-out switch.
//
// Not in an office, none of this exists: everything here is added to the
// panel on joining and taken away again on leaving, so the panel is today's
// Projects panel exactly (rule 1). Projects is untouched, so diffs open as now.
//
// Rename and step out are the same calls Settings → Office makes (call() in
// office-settings.js). Names and status lines come from teammates' apps: they
// are set as text, never as HTML.

import { call, DEAD_NOTE, isDead, leaveButton, memberLine, onOfficeState, STATE_WORDS } from './office-settings.js';
import { setExplorerVisible } from './explorer.js';
import { walkTo, openAsked } from './office-room.js';
import { countText } from './office-chat.js';
import { repos } from './state.js';

const SIDE_KEY = 'agent007-left-panel';
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const quiet = (input) => { for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) input.setAttribute(a, 'true'); return input; };
const loadSide = () => { try { return localStorage.getItem(SIDE_KEY) === 'projects' ? 'projects' : 'team'; } catch { return 'team'; } };

let state = null;
let side = loadSide();
let parts = null;                 // the nodes added to the panel while in an office
let editing = null;               // { input, problem, refused, saving } while renaming in place
let visiting = null;              // the teammate whose panel is out (office-room.js says)
let reading = null;               // the teammate whose questions to my agent are open

// What the office is called: the name whoever runs it gave it (`office serve
// --name`), else its address's host. Another machine's text either way.
export function officeTitle(url, name = '') {
  if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 40);
  try { return new URL(url).hostname || 'Office'; } catch { return 'Office'; }
}

const workersText = (m) => {
  const n = m.online && m.status?.state !== 'away' ? Number(m.status?.workers) || 0 : 0;
  return n ? `${n} worker${n === 1 ? '' : 's'}` : '';
};
// Whose desk a member's agent is standing at, when not its own (3.4, 3.7).
// This line is the whole notice of a visitor: no toast, no sound.
const whereText = (m) => {
  const desk = m.online ? m.position?.desk : null;
  if (!desk || desk === m.id) return '';
  // "watching": this teammate has Live open on my agent's screen (3.7).
  if (desk === state.you) return state.watching?.includes(m.id) ? 'at your desk · watching' : 'at your desk';
  const host = state.members.find(x => x.id === desk);
  return host ? `at ${host.name}’s desk` : '';
};

function build(panel) {
  const tab = (key, label) => {
    const b = el('button', { type: 'button', className: 'team-tab', textContent: label });
    b.setAttribute('role', 'tab');
    b.dataset.side = key;
    b.onclick = () => { side = key; try { localStorage.setItem(SIDE_KEY, key); } catch {} render(); };
    return b;
  };
  const tabs = el('div', { className: 'team-switch' }, tab('team', 'Teammates'), tab('projects', 'Projects'));
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Left panel');
  // A tablist: the arrows move between the two, Tab leaves it.
  tabs.onkeydown = (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const next = [...tabs.children].find(b => !b.hidden && b.getAttribute('aria-selected') !== 'true');
    if (next) { e.preventDefault(); next.click(); next.focus(); }
  };

  const office = el('div', { className: 'team-office' });
  office.setAttribute('role', 'status');
  const list = el('ul', { className: 'team-list' });
  list.setAttribute('aria-label', 'Teammates');
  const note = el('p', { className: 'team-note' });

  const out = el('input', { type: 'checkbox', className: 'team-out' });
  out.setAttribute('role', 'switch');
  out.onchange = async () => {
    out.disabled = true;
    const result = await call('/out', { out: out.checked });
    out.disabled = false;
    render();
    // It did not take: the switch is back where it was, and this says why.
    if (result?.error && parts) parts.foot.querySelector('.team-out-note').textContent = result.error;
  };
  const foot = el('div', { className: 'team-foot' },
    el('label', { className: 'team-stepout' }, out, el('span', { className: 'team-switch-track' }), el('span', { textContent: 'Step out of the office' })),
    el('p', { className: 'team-out-note' }));

  const header = panel.querySelector('.explorer-header');
  header.prepend(tabs);
  header.after(office, list, note);
  panel.append(foot);
  // Unread questions to my agent, wherever the list itself is out of sight (3.7):
  // the Teammates tab while Projects shows, the reopen strip, the phone's Team button.
  const badges = [() => tabs.firstChild, () => document.getElementById('btn-reopen-explorer'),
    // The phone's button is the room's to relabel (office-room.js): only while it says Team.
    () => (document.body.classList.contains('in-office') ? document.querySelector('#mobile-nav [data-view="files"]') : null)]
    .map(host => Object.assign(el('b', { className: 'asked-count', hidden: true }), { host }));
  return { panel, tabs, office, list, note, out, foot, badges, opened: false };
}

function teardown() {
  if (!parts) return;
  for (const node of [parts.tabs, parts.office, parts.list, parts.note, parts.foot, ...parts.badges]) node.remove();
  delete parts.panel.dataset.office;
  delete parts.panel.dataset.left;
  // Opened only for the list: with still no projects, back to today's hidden panel.
  if (parts.opened && !repos.size && !parts.panel.classList.contains('collapsed')) setExplorerVisible(false);
  parts = null;
  editing = null;
}

// ---- Renaming in place: Enter or clicking away saves, Esc cancels (6.3) ----
function startRename() {
  const input = quiet(el('input', { type: 'text', className: 'team-rename-input', value: state.name, maxLength: 40, autocomplete: 'off', spellcheck: false }));
  input.setAttribute('aria-label', 'Your agent’s name in the office');
  const problem = el('p', { className: 'team-rename-problem', id: 'team-rename-problem' });
  problem.setAttribute('role', 'alert');
  editing = { input, problem, refused: null, saving: false };
  input.onkeydown = (e) => {
    if (e.key === 'Enter') { e.preventDefault(); save(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopRename(); }
  };
  input.oninput = () => { problem.textContent = ''; input.removeAttribute('aria-invalid'); };
  // Clicking away saves; away again from a refused name, unchanged, lets it go.
  // Leaving the window (Cmd+Tab to copy a name) is not clicking away: keep the box.
  input.onblur = () => {
    if (editing?.input !== input || editing.saving || !document.hasFocus()) return;
    if (input.value === editing.refused) stopRename(); else save(false);
  };
  render();
  input.focus();
  input.select();
}

function stopRename() {
  // Back to Rename only from the keyboard: a click away keeps focus where it went.
  const had = !!editing && document.activeElement === editing.input;
  editing = null;
  render();
  if (had) parts?.list.querySelector('.team-rename')?.focus();
}

async function save(fromKey) {
  const e = editing;
  if (!e || e.saving) return;        // a second Enter while the first is on its way
  const name = e.input.value.trim();
  if (!name || name === state.name) return stopRename();
  e.saving = true;
  e.input.readOnly = true;
  const result = await call('/name', { name });
  e.saving = false;
  e.input.readOnly = false;
  if (editing !== e) return;
  if (result && !result.error) return stopRename();
  // Refused: the old name stays, and the sentence says why, under the box.
  e.refused = e.input.value;
  e.problem.textContent = result?.error || 'Could not rename.';
  e.input.setAttribute('aria-invalid', 'true');
  e.input.setAttribute('aria-describedby', e.problem.id);
  // Back into the box only for Enter: a click away has put the owner somewhere else.
  if (fromKey && document.activeElement !== e.input) e.input.focus();
}

// ---- Rows: kept by member id and updated in place, so a status arriving
// while the owner types in the rename box never takes the box away ----
function row(m) {
  let li = parts.list.querySelector(`:scope > [data-id="${CSS.escape(m.id)}"]`);
  if (!li) {
    const dot = el('span', { className: 'office-dot' });
    dot.setAttribute('role', 'img');
    const go = el('button', { type: 'button', className: 'team-go' },
      dot,
      el('span', { className: 'team-name' }),
      el('span', { className: 'team-meta' }),
      el('span', { className: 'team-status' }));
    go.onclick = () => walkTo(li.dataset.id, go);
    li = el('li', { className: 'team-row' }, go, el('div', { className: 'team-edit' }));
    li.dataset.id = m.id;
  }
  const mine = m.id === state.you;
  const { state: kind, text, fallback } = memberLine(m);
  li.dataset.state = kind;
  li.classList.toggle('is-fallback', fallback);
  li.querySelector('.office-dot').setAttribute('aria-label', STATE_WORDS[kind]);
  const name = li.querySelector('.team-name');
  name.replaceChildren(m.name, ...(mine ? [el('small', { textContent: 'you' })] : []));
  li.classList.toggle('is-active', m.id === visiting);
  if (m.id === visiting) li.querySelector('.team-go').setAttribute('aria-current', 'true'); else li.querySelector('.team-go').removeAttribute('aria-current');
  li.querySelector('.team-go').title = mine ? 'Your desk' : `Go to ${m.name}’s desk`;
  li.querySelector('.team-meta').textContent = whereText(m) || workersText(m);
  li.querySelector('.team-status').textContent = text;

  const edit = li.querySelector('.team-edit');
  // What this teammate asked my agent: a second button, never mixed into my own chat (3.7).
  const asked = mine ? null : askedOf(m.id);
  if (asked) {
    let b = edit.querySelector('.team-asked');
    if (!b) {
      b = el('button', { type: 'button', className: 'team-asked' });
      b.onclick = () => openAsked(li.dataset.id);
      edit.replaceChildren(b);
    }
    b.replaceChildren(...(asked.unread ? [el('b', { textContent: countText(asked.unread) }), 'new, asked your agent'] : [`asked your agent · ${asked.asked}`]));
    b.classList.toggle('is-unread', asked.unread > 0);
    b.setAttribute('aria-pressed', String(reading === m.id));
    b.setAttribute('aria-label', `${m.name} asked your agent ${asked.asked} question${asked.asked === 1 ? '' : 's'}${asked.unread ? `, ${asked.unread} unread` : ''}. Open the thread`);
  }
  const want = asked ? [...edit.children] : !mine ? [] : editing ? [editing.input, editing.problem] : null;
  if (want === null) {
    if (!edit.querySelector('.team-rename')) {
      const b = el('button', { type: 'button', className: 'team-rename', textContent: 'Rename', title: 'Change your agent’s name in the office' });
      b.onclick = startRename;
      edit.replaceChildren(b);
    }
  } else if (edit.children.length !== want.length || want.some((n, i) => edit.children[i] !== n)) edit.replaceChildren(...want);
  edit.hidden = !edit.children.length;
  return li;
}

// The counts my own app keeps, checked again: { asked, unread } for one teammate.
function askedOf(id) {
  const c = state.asks && Object.hasOwn(state.asks, id) ? state.asks[id] : null;
  const asked = Number.isInteger(c?.asked) && c.asked > 0 ? Math.min(c.asked, 999) : 0;
  return asked ? { asked, unread: Number.isInteger(c.unread) && c.unread > 0 ? Math.min(c.unread, asked) : 0 } : null;
}

function render() {
  const panel = document.getElementById('explorer-panel');
  if (!panel) return;
  if (!state?.joined) return teardown();
  if (!parts) {
    parts = build(panel);
    // Today the panel starts hidden when there are no projects. In an office it
    // holds the Teammates list too, so that reason no longer applies.
    if (!repos.size && panel.classList.contains('collapsed')) { setExplorerVisible(true); parts.opened = true; }
  }

  const out = state.connection === 'out';
  const online = state.connection === 'online';
  // Stepped out, the panel keeps one line and the switch (3.8): Projects shows.
  const left = out ? 'projects' : side;
  panel.dataset.office = state.connection;
  panel.dataset.left = left;
  for (const b of parts.tabs.children) {
    b.setAttribute('aria-selected', String(b.dataset.side === left));
    b.tabIndex = b.dataset.side === left ? 0 : -1;
  }
  parts.tabs.querySelector('[data-side="team"]').hidden = out;

  // The office line: its name and who is in, or why there is no list.
  const here = state.members.filter(m => m.online).length;
  const line = online
    ? [el('b', { textContent: officeTitle(state.url, state.office), title: state.url || '' }), el('span', { className: 'team-count', textContent: `${here} of ${state.members.length} in` })]
    : [el('b', { textContent: {
      out: 'Out of the office',
      connecting: 'Connecting…',
      retrying: 'Office unreachable, retrying',
      stopped: 'Not connected',
    }[state.connection] || 'Not connected' })];
  parts.office.replaceChildren(el('i', { className: 'office-dot' }), ...line);
  parts.office.dataset.kind = state.connection;

  // A stale list is never shown (3.9): rows only while connected.
  if (!online && editing) editing = null;
  const rows = online ? state.members.map(row) : [];
  rows.forEach((li, i) => { if (parts.list.children[i] !== li) parts.list.insertBefore(li, parts.list.children[i] || null); });
  while (parts.list.children.length > rows.length) parts.list.lastElementChild.remove();

  // Why there are no rows, and the way back. A seat that is gone for good (removed, refused, closed) is left from here.
  const dead = state.connection === 'stopped' && isDead(state.error);
  const text = state.connection === 'stopped'
    ? `${state.error?.message || 'The office server closed the connection.'} ${dead ? DEAD_NOTE : 'Settings → Office can try again.'}`
    : state.connection === 'retrying' ? 'The list comes back when the office server answers.' : '';
  if (parts.note.textContent !== text || !!parts.note.querySelector('button') !== dead) {
    parts.note.replaceChildren(text, ...(dead ? [leaveButton('team-leave')] : []));
  }
  parts.note.dataset.kind = state.connection;

  // The total, small. Nothing at zero; and none on the tab whose list is showing.
  const unread = online ? state.members.reduce((n, m) => n + (m.id !== state.you && askedOf(m.id)?.unread || 0), 0) : 0;
  for (const b of parts.badges) {
    const host = b.host();
    if (!host) b.remove(); else if (b.parentNode !== host) host.append(b);
    b.textContent = unread ? countText(unread) : '';
    b.hidden = !unread || (host === parts.tabs.firstChild && left === 'team');
    if (unread) b.setAttribute('aria-label', `${unread} unread question${unread === 1 ? '' : 's'} to your agent`);
  }

  if (!parts.out.disabled) parts.out.checked = out;
  parts.foot.querySelector('.team-out-note').textContent = out
    ? 'You are out: nothing is shared, and teammates see your agent as Away.'
    : '';
}

export function setupOfficePanel() {
  onOfficeState((next) => { state = next; render(); });
  document.addEventListener('office-visit', (e) => { visiting = e.detail || null; if (state?.joined) render(); });
  document.addEventListener('office-asked', (e) => { reading = e.detail || null; if (state?.joined) render(); });
}
