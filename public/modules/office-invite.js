// Invite teammates (docs/office-spec.md 6.6): this app hosts the team office.
//
// One dialog. On an app that hosts nothing it asks for the agent's name and
// starts the office (POST /api/office/host). On an app that hosts, it holds the
// team link, who is in, and Remove, Reset link and Close office, each asked
// once, inline. Settings → Office shows the same host part (hostPanel).
//
// The team link is a secret: it is the value of the read-only field and of the
// clipboard on Copy, and nowhere else (no URL, title, aria-label or log).
// Names come from teammates' apps: text nodes only.

import { call, setOfficeState } from './office-settings.js';
import { infoNode } from './info.js';

const DOCS = 'https://github.com/bill10/agent-007/blob/main/docs/REMOTE.md#the-quick-way-your-app-hosts-it';

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const quiet = (input) => { for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) input.setAttribute(a, 'true'); return input; };
const live = (node, role = 'status') => { node.setAttribute('role', role); return node; };

let state = null;
// Removed here, still listed by the state in the answer for a moment (the next push drops them).
const removed = new Set();
const panels = new Set();      // every host part on the page: the dialog's and Settings'
let dlg = null, opener = null;
let asking = null;      // the one question open on the page: a second one puts it away

// The members to draw: without anyone just removed here.
export const present = (list) => (list || []).filter(m => !removed.has(m.id));

// The notices under the link, each only when it is true: [kind, text, linkWords?].
export function notices(s) {
  const out = [];
  if (!s?.hosting || !s.link) return out;
  if (s.localOnly) out.push(['local', 'This link only works on this machine. For teammates elsewhere, set up remote access: ', null, 'agent007 start --remote']);
  else if (/^http:\/\//i.test(s.link)) out.push(['plain', 'This link is not encrypted: anyone on the network between you and a teammate can read it. Use it only inside a private network, such as your tailnet.']);
  if (!s.localOnly && s.lock) {
    const who = (s.lock.owners || []).filter(o => typeof o === 'string').slice(0, 5).map(o => o.slice(0, 80));
    const tail = s.lock.remoteClosed || !who.length ? 'from no other machine' : `from another machine only for ${who.join(', ')}`;
    out.push(['lock', `While this app hosts, other machines can open only the join page and the office connection; the app itself opens ${tail}. `, 'How the lock works']);
  }
  return out;
}

// An inline "are you sure", in place of the button that asked. Esc or Cancel puts it away.
function ask(anchor, { text, extra = [], yes, said = '', onYes }) {
  const home = anchor.closest('.oi-host, .office-settings');
  const cancel = el('button', { type: 'button', className: 'settings-refresh', textContent: 'Cancel' });
  const go = el('button', { type: 'button', className: 'settings-refresh oi-danger', textContent: yes });
  const sentence = el('p', { className: 'oi-confirm-text', textContent: text });
  const problem = live(el('p', { className: 'office-problem' }), 'alert');
  const box = el('div', { className: 'oi-confirm' }, sentence, ...extra, problem, el('div', { className: 'office-actions' }, cancel, go));
  box.setAttribute('role', 'group');
  sentence.id = `oi-q-${Math.random().toString(36).slice(2)}`;
  box.setAttribute('aria-labelledby', sentence.id);
  const done = (focus = true) => {
    if (asking === done) asking = null;
    if (!box.isConnected) return;
    box.replaceWith(anchor);
    if (focus) anchor.focus();
  };
  asking?.(false);
  asking = done;
  cancel.onclick = () => done();
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } });
  go.onclick = async () => {
    go.disabled = cancel.disabled = true;
    const result = await onYes();
    if (result && !result.error) {
      // The state that came with the answer draws the panel again, now that nothing is open in it.
      if (!box.isConnected) return;
      done(false);
      if (state) setOfficeState(state);      // everything that shows the office draws it again
      (anchor.isConnected ? anchor : home?.querySelector('.oi-copy'))?.focus();
      const status = home?.querySelector('.oi-copied');
      if (status && said) status.textContent = said;
      return;
    }
    go.disabled = cancel.disabled = false;
    problem.textContent = result?.error || 'Could not reach Agent 007.';
  };
  anchor.replaceWith(box);
  cancel.focus();
  return box;
}

// Remove, for a member's row here and in Settings → Office's list: asks once,
// with "also reset the link" on by default.
export function removeControl(m) {
  const remove = el('button', { type: 'button', className: 'settings-refresh oi-remove', textContent: 'Remove' });
  remove.dataset.member = m.id;
  remove.setAttribute('aria-label', `Remove ${m.name}`);
  remove.onclick = () => {
    const again = el('input', { type: 'checkbox', checked: true });
    ask(remove, {
      text: `Remove ${m.name}? Their app is disconnected and their seat is freed.`,
      extra: [el('label', { className: 'rotation-toggle oi-also' }, again, el('span', { textContent: 'Also reset the link, or they could come back with the old one.' }))],
      yes: 'Remove',
      said: `${m.name} removed.`,
      onYes: async () => {
        const r = await call('/remove', { id: m.id, resetLink: again.checked });
        if (r && !r.error) removed.add(m.id);
        return r;
      },
    });
  };
  return remove;
}

// The host part: the link, the notices, who is in, Reset link and Close office.
// `compact` is Settings → Office's: the members are its own list, and the
// sentences sit behind an (i), with a word in view for a link to be careful with.
const SEND = 'Send it to your teammates. Anyone with it can join, so send it only to them.';
const WORDS = { local: 'Works on this machine only', plain: 'Not encrypted' };
export function hostPanel({ compact = false } = {}) {
  const about = compact ? infoNode('the team link', SEND) : null;
  const field = quiet(el('input', { type: 'text', className: 'office-input oi-link', readOnly: true, autocomplete: 'off', spellcheck: false }));
  field.id = `oi-link-${Math.random().toString(36).slice(2)}`;
  field.onfocus = () => field.select();
  const copy = el('button', { type: 'button', className: 'settings-refresh settings-primary oi-copy', textContent: 'Copy' });
  const copied = live(el('span', { className: 'oi-copied' }));
  copy.onclick = async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(field.value); ok = true; } catch {
      // Not a secure context (plain http from another address): the old way.
      field.focus(); field.select();
      try { ok = document.execCommand('copy'); } catch {}
    }
    copied.textContent = ok ? 'Copied' : 'Select the link and copy it.';
    clearTimeout(copy.timer);
    copy.timer = setTimeout(() => { copied.textContent = ''; }, 4000);
  };
  const notes = el('div', { className: 'oi-notices' });
  const seats = el('span', { className: 'oi-seats' });
  const list = el('ul', { className: 'oi-members' });
  const reset = el('button', { type: 'button', className: 'settings-refresh', textContent: 'Reset link' });
  const close = el('button', { type: 'button', className: 'settings-refresh oi-danger', textContent: 'Close office' });
  reset.onclick = () => ask(reset, {
    text: 'Reset the link? The old link stops working for new people. Everyone already in stays.',
    yes: 'Reset link',
    said: 'New link ready. The old one lets nobody new in.',
    onYes: () => call('/link/reset', {}),
  });
  close.onclick = () => ask(close, {
    text: 'Close the office? Everyone is disconnected, and the members and the link are forgotten. To open it again you start a new office and send a new link.',
    yes: 'Close office',
    onYes: async () => { const r = await call('/close', {}); if (r && !r.error && dlg?.open) dlg.close(); return r; },
  });
  const node = el('div', { className: 'oi-host' },
    el('div', { className: 'settings-label' }, el('label', { className: 'office-field', htmlFor: field.id }, el('span', { textContent: 'Team link' })), ...(compact ? [about.node, seats] : [])),
    el('div', { className: 'office-name-row' }, field, copy),
    copied,
    ...(compact ? [] : [el('p', { className: 'office-note oi-send', textContent: SEND })]),
    notes,
    ...(compact ? [] : [el('div', { className: 'oi-members-head' }, el('h3', { textContent: 'Who is in' }), seats), list]),
    el('div', { className: 'office-actions oi-actions' }, reset, close),
  );

  function row(m) {
    const mine = m.id === state.you;
    const away = !m.online;
    const li = el('li', { className: 'oi-member' },
      el('span', { className: 'office-dot' }),
      el('span', { className: 'office-member-name' }, m.name, ...(mine ? [el('span', { className: 'office-you', textContent: ' (you, the host)' })] : [])),
      el('span', { className: 'oi-presence', textContent: away ? 'Away' : 'Online' }));
    li.dataset.state = away ? 'away' : 'waiting';
    if (!mine) li.append(removeControl(m));
    return li;
  }

  function update(s) {
    if (!s?.hosting) return;
    if (s.link && field.value !== s.link) field.value = s.link;
    const said = notices(s);
    if (compact) {
      about.say([SEND, ...said.map(([, text, , code]) => `${text}${code || ''}`.trim())].join(' '));
      notes.replaceChildren(...said.filter(([kind]) => WORDS[kind]).map(([kind]) => el('p', { className: `oi-notice is-${kind}`, textContent: WORDS[kind] })));
    } else notes.replaceChildren(...said.map(([kind, text, words, code]) => {
      const p = el('p', { className: `oi-notice is-${kind}` }, text);
      if (code) p.append(el('code', { textContent: code }));
      if (words) p.append(el('a', { href: DOCS, target: '_blank', rel: 'noopener noreferrer', textContent: words }));
      return p;
    }));
    const who = present(s.members);
    seats.textContent = s.seats ? `${s.seats.taken} of ${s.seats.limit} seats` : '';
    // Not while a question is open in the list: its answer redraws it.
    if (compact || list.querySelector('.oi-confirm')) return;
    const had = list.contains(document.activeElement) ? document.activeElement.dataset.member : null;
    list.replaceChildren(...who.map(row));
    if (had) (list.querySelector(`[data-member="${CSS.escape(had)}"]`) || copy).focus();
  }
  const panel = { node, update, copy };
  panels.add(panel);
  update(state);
  return panel;
}

function redraw() { for (const p of panels) if (p.node.isConnected) p.update(state); else panels.delete(p); }

// The dialog: start the office, or the host part once it is open.
function body() {
  const box = dlg.querySelector('.confirm-body');
  const mode = state?.hosting ? 'host' : state?.joined ? 'member' : 'start';
  if (box.dataset.mode === mode) return;
  const was = box.dataset.mode;
  box.dataset.mode = mode;
  dlg.querySelector('.confirm-foot button').textContent = mode === 'start' ? 'Cancel' : 'Done';
  if (mode === 'host') {
    const panel = hostPanel();
    box.replaceChildren(panel.node);
    // Just started: the keyboard goes where the next step is, and a screen reader hears it.
    if (was === 'start') { panel.copy.focus(); dlg.querySelector('.oi-said').textContent = 'The office is open. Copy the link and send it to your teammates.'; }
    return;
  }
  if (mode === 'member') {
    box.replaceChildren(el('p', { textContent: 'This app is in someone else’s office. Whoever hosts it invites teammates.' }));
    return;
  }
  const name = quiet(el('input', { type: 'text', id: 'oi-name', className: 'office-input', autocomplete: 'off', maxLength: 40, placeholder: 'What teammates call your agent' }));
  const nameProblem = live(el('p', { className: 'office-problem', id: 'oi-name-problem' }), 'alert');
  const problem = live(el('p', { className: 'office-problem', id: 'oi-problem' }), 'alert');
  const start = el('button', { type: 'submit', className: 'settings-refresh settings-primary', textContent: 'Start the office' });
  const form = el('form', { className: 'office-form' },
    el('p', { className: 'oi-intro', textContent: 'This app becomes your team’s office, so keep it running on a machine that is always on. Teammates join with one link that you send them.' }),
    el('label', { className: 'office-field' }, el('span', { textContent: 'Your agent’s name' }), name),
    nameProblem,
    problem,
    el('div', { className: 'office-actions' }, start));
  name.oninput = () => { nameProblem.textContent = ''; name.removeAttribute('aria-invalid'); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (start.disabled) return;
    nameProblem.textContent = problem.textContent = '';
    name.removeAttribute('aria-invalid');
    start.disabled = true;
    start.textContent = 'Starting…';
    const result = await call('/host', { name: name.value });
    if (!start.isConnected) return;      // started: the dialog moved on to the link
    start.disabled = false;
    start.textContent = 'Start the office';
    if (!result?.error) return;
    if (result.code === 'name-invalid') {
      nameProblem.textContent = result.error;
      name.setAttribute('aria-invalid', 'true');
      name.setAttribute('aria-describedby', nameProblem.id);
      name.focus();
    } else problem.textContent = result.error;
  };
  box.replaceChildren(form);
}

function build() {
  const title = el('h2', { id: 'oi-title', textContent: 'Invite teammates' });
  const shut = el('button', { type: 'button', className: 'confirm-btn', textContent: 'Done' });
  const said = live(el('p', { className: 'sr-only oi-said' }));
  const d = el('dialog', { className: 'confirm-dialog office-invite', id: 'office-invite' },
    el('div', { className: 'confirm-box' }, title, said, el('div', { className: 'confirm-body' }), el('div', { className: 'confirm-foot' }, shut)));
  d.setAttribute('aria-labelledby', title.id);
  shut.onclick = () => d.close();
  // Esc closes this dialog only, not Settings under it.
  d.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  let downOnBackdrop = false;
  d.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === d; });
  d.addEventListener('click', (e) => { if (e.target === d && downOnBackdrop) d.close(); });
  d.addEventListener('close', () => {
    d.querySelector('.confirm-body').replaceChildren();
    delete d.querySelector('.confirm-body').dataset.mode;
    d.querySelector('.oi-said').textContent = '';
    if (opener?.isConnected) opener.focus();
    opener = null;
  });
  document.body.append(d);
  return d;
}

// "Invite teammates", from the room or Settings → Office.
export function openInvite() {
  dlg ||= build();
  if (dlg.open) return;
  opener = document.activeElement;
  // Opened from Settings, it lives in the panel, so a click in it is not a click outside Settings.
  (opener?.closest?.('.settings-panel') || document.body).append(dlg);
  body();
  dlg.showModal();
  dlg.querySelector('#oi-name, .oi-copy, .confirm-foot button')?.focus();
}

// Every `office-state` (office-settings.js setOfficeState).
export function inviteState(next) {
  state = next;
  for (const id of removed) if (!next.members?.some(m => m.id === id)) removed.delete(id);
  if (dlg?.open) body();
  redraw();
}
