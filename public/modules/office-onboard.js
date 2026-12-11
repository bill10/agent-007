// Getting into a team office from the solo room (docs/office-spec.md 3.11):
// the "Join my team" dialog, the "Invite teammates" dialog, and the link a
// team link's page hands over in this page's address (#office-join=<link>).
//
// Join is the one join form there is: Settings → Office opens this same
// dialog. It sends { line, name } to the app's own /api/office/join and shows
// a refusal under the box it is about. A link from the address only fills the
// box: nothing joins until the owner presses Join, so a stranger's link cannot
// seat this agent in the stranger's office.

import { call, LIVE_NOTE } from './office-settings.js';

const HAND_OFF = /^#office-join=(.*)$/s;

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
// Password managers offer to fill any text box near the word "name".
const quiet = (input) => { for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) input.setAttribute(a, 'true'); return input; };

// The link from this page's address, once: the fragment is taken out of the
// address bar (and so out of history) at once, so the token does not stay
// there. null when there is none; '' when it cannot be decoded.
export function takeJoinLink(loc = location, hist = history) {
  const m = HAND_OFF.exec(loc.hash || '');
  if (!m) return null;
  hist.replaceState(hist.state, '', `${loc.pathname}${loc.search}`);
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}

// Where a link goes, as the owner reads it: its host. The app's own parser
// decides whether it is a link at all; this is only what to show before Join.
export function officeAddress(link) {
  try { return new URL(String(link).trim()).host; } catch { return ''; }
}

// One dialog open at a time, built for the occasion and gone when closed. The
// keyboard goes into it, Esc closes it (the browser's own <dialog>), and on
// closing the keyboard goes back to what opened it.
let open = null;
function modal(title, kids, from) {
  open?.close();
  const heading = el('h2', { id: 'office-dialog-title', textContent: title });
  const dlg = el('dialog', { className: 'office-dialog' }, el('div', { className: 'office-dialog-box' }, heading, ...kids));
  dlg.setAttribute('aria-labelledby', heading.id);
  const back = from || document.activeElement;
  dlg.addEventListener('close', () => {
    dlg.remove();
    if (open === dlg) open = null;
    if (back?.isConnected && typeof back.focus === 'function') back.focus({ preventScroll: true });
  });
  document.body.append(dlg);
  open = dlg;
  if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  return dlg;
}
const closer = (dlg, label = 'Cancel') => {
  const b = el('button', { type: 'button', className: 'settings-refresh', textContent: label });
  b.onclick = () => dlg.close();
  return b;
};

// "Invite teammates". Card 3 of the onboarding replaces this function with the
// real dialog (hosting the office in this app and handing out its link).
export function openInvite(from = null) {
  const foot = el('div', { className: 'office-dialog-foot' });
  const dlg = modal('Invite teammates', [
    el('p', { className: 'office-dialog-intro', textContent: 'Coming next: this app will open your team’s office itself and give you one link to send your teammates. Whoever opens it joins your office.' }),
    el('p', { className: 'office-dialog-intro', textContent: 'Until then, if a teammate already runs an office, ask them for its link and use Join my team.' }),
    foot,
  ], from);
  foot.append(closer(dlg, 'Close'));
  foot.lastChild.focus();
  return dlg;
}

// "Join my team". `state` is the last office-state: an app already in an
// office is told so and offered nothing that would leave it. `link` fills the
// box (from the address); `done(state)` gets the joined state.
export function openJoin(state, { link = '', from = null, done = () => {} } = {}) {
  if (state?.joined) {
    const foot = el('div', { className: 'office-dialog-foot' });
    const where = officeAddress(state.url) || state.url || '';
    const dlg = modal('You are in an office already', [
      el('p', { className: 'office-dialog-intro' }, 'This app is in ', el('b', { textContent: state.office || where || 'an office' }), where && state.office ? ` (${where})` : '', '. An app is in one office at a time: to join another, leave this one first in Settings → Office.'),
      foot,
    ], from);
    foot.append(closer(dlg, 'Close'));
    foot.lastChild.focus();
    return dlg;
  }

  const line = quiet(el('input', { type: 'text', id: 'office-join-line', className: 'office-input', autocomplete: 'off', spellcheck: false, value: link, placeholder: 'https://…/office/join#…' }));
  const name = quiet(el('input', { type: 'text', id: 'office-join-name', className: 'office-input', autocomplete: 'off', maxLength: 40, placeholder: 'What teammates will call it' }));
  const where = el('p', { className: 'office-where', id: 'office-join-where' });
  const lineProblem = el('p', { className: 'office-problem', id: 'office-join-line-problem' });
  const nameProblem = el('p', { className: 'office-problem', id: 'office-join-name-problem' });
  for (const p of [lineProblem, nameProblem]) p.setAttribute('role', 'alert');
  line.setAttribute('aria-describedby', where.id);
  const join = el('button', { type: 'submit', className: 'settings-refresh settings-primary', textContent: 'Join' });
  const foot = el('div', { className: 'office-dialog-foot' });
  const form = el('form', { className: 'office-form' },
    el('label', { className: 'office-field', htmlFor: line.id }, el('span', { textContent: 'Team link' }), line),
    where, lineProblem,
    el('label', { className: 'office-field', htmlFor: name.id }, el('span', { textContent: 'Your agent’s name' }), name),
    nameProblem,
    el('p', { className: 'office-note', textContent: LIVE_NOTE }),
    foot,
  );
  const dlg = modal('Join your team’s office', [
    el('p', { className: 'office-dialog-intro', textContent: 'Paste the link a teammate sent you, and pick the name your agent goes by there.' }),
    form,
  ], from);
  foot.append(closer(dlg), join);

  const clear = (input, problem) => { problem.textContent = ''; input.removeAttribute('aria-invalid'); };
  // Before Join, where the link goes, so the owner sees whose office it is.
  const showWhere = () => {
    const host = officeAddress(line.value);
    where.replaceChildren(...(host ? ['Office at ', el('b', { textContent: host })] : []));
  };
  line.oninput = () => { clear(line, lineProblem); showWhere(); };
  name.oninput = () => clear(name, nameProblem);
  showWhere();

  let busy = false;
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (busy) return;
    clear(line, lineProblem); clear(name, nameProblem);
    const refuse = (input, problem, text) => {
      problem.textContent = text;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', `${input === line ? `${where.id} ` : ''}${problem.id}`);
      input.focus();
    };
    if (!line.value.trim()) return refuse(line, lineProblem, 'Paste the team link you were sent.');
    busy = true;
    join.disabled = true;
    join.textContent = 'Joining…';
    const result = await call('/join', { line: line.value, name: name.value });
    busy = false;
    join.disabled = false;
    join.textContent = 'Join';
    if (!result) return dlg.close();               // user accounts: no office here at all
    if (!result.error) { if (dlg.open) dlg.close(); return done(result.state); }
    if (!dlg.open) return;
    // The box the sentence is about.
    if (String(result.code).startsWith('name-')) refuse(name, nameProblem, result.error);
    else refuse(line, lineProblem, result.error);
  };
  (link ? name : line).focus();
  return dlg;
}
