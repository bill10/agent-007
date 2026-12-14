// Review changes: a job's whole change in the diff drawer (explorer.js), every
// file in one list, with notes on its lines that go back to its worker.
//
// The server (server/review.js) reads git, keeps the notes on the card and
// sends them; this draws what it says. Diff text, file names and notes are
// other people's words: everything here goes in as textContent.
import { agents, jobs } from './state.js';
import { send } from './ws.js';
import { diffRows, openDiffDrawer, closeDiffViewer, statusColor, statusLabel } from './explorer.js';

let open = null;   // the job on screen: { id, data, loaded: Map(path -> {diff, cut, error}), shown: Set(path), status, newer, alive, rev }
// Notes being written, by job and then by line or note: kept while the drawer
// is closed, so a glance at the terminal does not lose a half-written one.
const editing = new Map();
const editorsOf = (id) => { if (!editing.has(id)) editing.set(id, new Map()); return editing.get(id); };

const $ = (id) => document.getElementById(id);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const lineKey = (path, side, line) => `${side}\0${line}\0${path}`;
const onScreen = () => !!open && !$('review')?.hidden && document.body.classList.contains('diff-open');

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(cls, text, onclick, title) {
  const b = el('button', cls, text);
  b.type = 'button';
  if (title) b.title = title;
  b.onclick = onclick;
  return b;
}

export function openReview(job) {
  open = { id: job.id, title: job.title, data: null, loaded: new Map(), shown: new Set(), status: '', newer: false };
  openDiffDrawer({
    title: job.title, review: true, back: document.body.dataset.view,
    // Back to the card it was opened from, for who got here by keyboard.
    onClose: () => document.querySelector(`[data-job-id="${CSS.escape(job.id)}"] .job-card-review`)?.focus({ preventScroll: true }),
  });
  render();
  $('review').scrollTop = 0;
  $('review').focus({ preventScroll: true });
  load();
}

function load() {
  open.loading = send({ type: 'job-review', jobId: open.id });
  if (!open.loading) say('Not connected');
}

function say(text) {
  open.status = text || '';
  const s = $('review').querySelector('.review-status');
  if (s) { s.textContent = open.status; s.hidden = !open.status; }
}

// --- What the server says ---

export function handleReview(msg) {
  // Saved or not, the box being written in hears of it, whatever is on screen.
  const editor = msg.ref != null ? editing.get(msg.jobId)?.get(msg.ref) : null;
  if (editor) {
    editor.saving = false;
    if (msg.error) editor.error = msg.error; else editing.get(msg.jobId).delete(msg.ref);
  }
  if (!open || msg.jobId !== open.id) return;
  if (msg.type === 'job-review') {
    const first = !open.data;
    open.loading = false;
    open.data = { files: [], notes: [], ...msg };
    open.loaded = new Map(open.data.files.filter(f => f.diff != null || f.error).map(f => [f.path, f]));
    // A reload keeps what was folded and unfolded, and reads unfolded files again.
    if (first) open.shown = new Set(open.loaded.keys());
    open.newer = false;
    open.status = '';
    seen();
    render();
    for (const f of open.data.files) if (open.shown.has(f.path)) want(f);
    // A note saved while this was being read may not be in it.
    if (open.missed) { open.missed = false; send({ type: 'job-notes', jobId: open.id }); }
    return;
  }
  if (!open.data) { open.missed = true; return; }
  if (msg.type === 'job-review-file') {
    open.loaded.set(msg.path, { diff: msg.diff ?? '', cut: msg.cut, error: msg.error });
    renderFile(msg.path);
    return;
  }
  if (msg.notes) Object.assign(open.data, { notes: msg.notes, worker: msg.worker });
  if (msg.tip && open.data.tip && msg.tip !== open.data.tip && !open.newer) { open.newer = true; renderSummary(); }
  if (msg.type === 'job-notes-send') open.sending = false;
  seen();
  // The card is back in To do with the notes on it: there is nothing here now.
  if (msg.sentBack) { if (onScreen()) closeDiffViewer(); open = null; return; }
  renderNotes();
  if (msg.type === 'job-notes-send') say(msg.error ? `Not sent. ${msg.error}` : '');
  else if (!editor) say(msg.error || '');
}

// The board came in again: another window's note, one that was delivered, or a
// worker that closed all show on the card, so ask for the notes again.
const seen = () => { const job = jobs.get(open.id); open.rev = job?.notesRev; open.alive = !!job?.agentAlive; };
export function reviewJobsChanged() {
  if (!onScreen() || !open.data || open.sending) return;
  const job = jobs.get(open.id);
  if (!job || (job.state !== 'review' && job.state !== 'in-progress')) { say('This job has left Review'); $('review-send').hidden = true; return; }
  if (job.notesRev === open.rev && !!job.agentAlive === open.alive) return;
  seen();
  send({ type: 'job-notes', jobId: open.id });
}

// New commits while this is open: offered, not swapped in under the reader.
export function reviewBranchMoved(sessionId) {
  if (!onScreen() || !open.data || jobs.get(open.id)?.agentSessionId !== sessionId) return;
  open.newer = true;
  renderSummary();
}

// Whatever was in flight when the link dropped is not coming back.
export function reviewReconnected() {
  for (const editors of editing.values()) for (const e of editors.values()) e.saving = false;
  if (!onScreen()) return;
  open.sending = false;
  if (!open.data || open.loading) load();
  if (!open.data) return;
  // The reply also says whether the branch moved on meanwhile.
  send({ type: 'job-notes', jobId: open.id });
  for (const f of open.data.files) if (open.shown.has(f.path)) want(f);
}

function want(f) {
  if (f.binary || open.loaded.has(f.path)) return;
  if (!send({ type: 'job-review-file', jobId: open.id, path: f.path, oldPath: f.oldPath })) say('Not connected');
}

// --- Drawing ---

// Redrawing must not take the note being written out from under its writer:
// the same box gets the focus back, with the caret where it was.
function keepFocus(draw) {
  const at = document.activeElement;
  const key = at?.closest?.('#review [data-note-key]')?.dataset.noteKey;
  const caret = at?.tagName === 'TEXTAREA' ? [at.selectionStart, at.selectionEnd, at.selectionDirection, at.scrollTop] : null;
  draw();
  if (!key || at.isConnected) return;
  const to = boxOf(key)?.querySelector('textarea, button');
  to?.focus({ preventScroll: true });
  if (caret && to?.tagName === 'TEXTAREA') { to.setSelectionRange(caret[0], caret[1], caret[2]); to.scrollTop = caret[3]; }
}

const render = () => keepFocus(drawAll);
function drawAll() {
  const root = $('review');
  const status = el('p', 'review-status', open.status);
  status.setAttribute('role', 'status');
  status.hidden = !open.status;
  const { data } = open;
  if (!data) { root.replaceChildren(status, el('p', 'review-empty explorer-diff-loading', 'Loading changes…')); renderSend(); return; }
  if (data.error) { root.replaceChildren(el('p', 'review-empty', data.error), status, ...strays()); renderSend(); return; }
  const summary = el('div', 'review-summary');
  const list = el('ul', 'review-list');
  root.replaceChildren(summary, status, list, ...data.files.map(f => fileSection(f)), ...strays());
  renderSummary();
  renderList();
  renderSend();
}

function renderSummary() {
  const { data } = open;
  const box = $('review').querySelector('.review-summary');
  if (!box) return;
  const dirty = data.files.filter(f => f.uncommitted).length;
  const text = el('span', 'review-total');
  if (!data.total) text.textContent = `No changes from ${data.base}`;
  else text.append(`${plural(data.total, 'file')} `, ...counts(data), ` from ${data.base}${dirty ? ` · ${dirty} uncommitted` : ''}`);
  const reload = button(`review-reload${open.newer ? ' is-newer' : ''}`, open.newer ? 'Newer changes' : 'Reload', load, 'Read the branch again');
  box.replaceChildren(text, reload);
  const notes = [];
  if (data.total > data.files.length) notes.push(`Only the first ${data.files.length} files are listed`);
  if (data.newFilesMissing) notes.push('New files not yet committed could not be read');
  if (data.nested?.length) notes.push(`Not shown, a git repo of its own: ${data.nested.join(', ')}`);
  if (data.away != null) notes.push(`The worktree is on ${data.away || 'no branch'} now; what it has there is not shown`);
  for (const n of notes) box.append(el('span', 'review-cut', n));
}

const counts = (f) => [el('span', 'review-plus', `+${f.additions}`), ' ', el('span', 'review-minus', `−${f.deletions}`)];

// Which file a note belongs under: an old-side note on a file renamed since
// was written under the old name.
const fileOf = (n) => open.data.files.find(f => f.path === n.path) || (n.side === 'old' && open.data.files.find(f => f.oldPath === n.path)) || null;
const notesOn = (f) => open.data.notes.filter(n => fileOf(n) === f);

function renderList() {
  const list = $('review').querySelector('.review-list');
  if (!list) return;
  list.hidden = open.data.files.length < 2;
  list.replaceChildren(...open.data.files.map((f) => {
    const li = el('li');
    const b = button('review-item', null, () => {
      if (!open.shown.has(f.path)) toggle(f);
      sectionOf(f.path)?.scrollIntoView({ block: 'start' });
      sectionOf(f.path)?.querySelector('.review-toggle')?.focus({ preventScroll: true });
    });
    const n = notesOn(f).length;
    b.append(...fileLabel(f));
    if (n) b.append(el('span', 'review-count', plural(n, 'note')));
    b.append(fileCounts(f));
    li.append(b);
    return li;
  }));
}

function fileLabel(f) {
  const dot = el('span', 'explorer-status-dot');
  dot.style.background = statusColor(f.status);
  dot.setAttribute('role', 'img');
  dot.setAttribute('aria-label', statusLabel(f.status));
  dot.title = statusLabel(f.status);
  const name = el('span', 'review-name', f.oldPath ? `${f.oldPath} → ${f.path}` : f.path);
  name.title = name.textContent;
  return [dot, name];
}
function fileCounts(f) {
  const c = el('span', 'review-counts');
  if (f.binary) c.textContent = 'binary';
  else if (f.oldPath && !f.additions && !f.deletions) c.textContent = 'renamed';
  else c.append(...counts(f));
  return c;
}

const sectionOf = (path) => [...$('review').querySelectorAll('.review-file')].find(s => s.dataset.path === path);

function renderFile(path) {
  const f = open.data.files.find(x => x.path === path);
  const old = sectionOf(path);
  if (f && old) keepFocus(() => old.replaceWith(fileSection(f)));
}

function toggle(f) {
  if (open.shown.has(f.path)) open.shown.delete(f.path);
  else { open.shown.add(f.path); want(f); }
  renderFile(f.path);
}

// All that a file's section shows of its notes and the boxes open on it.
const notesSeen = (f) => JSON.stringify([open.data.worker, notesOn(f), [...editorsOf(open.id)].filter(([, e]) => fileOf(e) === f).map(([key, e]) => [key, e.saving, e.error])]);

function fileSection(f) {
  const section = el('section', 'review-file');
  section.notesSeen = notesSeen(f);
  section.dataset.path = f.path;
  section.setAttribute('aria-label', f.path);
  const shown = open.shown.has(f.path);
  const head = button('review-toggle', null, () => { toggle(f); sectionOf(f.path)?.querySelector('.review-toggle').focus({ preventScroll: true }); });
  head.setAttribute('aria-expanded', String(shown));
  head.append(el('span', 'explorer-toggle-arrow', shown ? '▾' : '▸'), ...fileLabel(f));
  for (const tag of [f.uncommitted && 'uncommitted', f.generated && 'generated', f.large && 'large']) if (tag) head.append(el('span', 'review-tag', tag));
  const n = notesOn(f).length;
  if (n) head.append(el('span', 'review-count', plural(n, 'note')));
  head.append(fileCounts(f));
  section.append(head);
  if (shown) section.append(fileBody(f));
  return section;
}

function fileBody(f) {
  const body = el('div', 'review-body');
  const got = open.loaded.get(f.path);
  const notes = notesOn(f);
  const editors = [...editorsOf(open.id)].filter(([, e]) => !e.noteId && e.path === f.path);
  const atLine = new Map();      // line key -> what goes under that line
  const under = (key, node) => atLine.set(key, [...(atLine.get(key) || []), node]);
  const rows = got?.diff ? diffRows(got.diff) : [];
  const keys = new Set(rows.flatMap(r => keysOf(f, r)));
  const loose = [];
  for (const n of notes) {
    // Its own line as it was, or a place of its own above the diff: a note is
    // never put under a line it was not written on.
    const key = lineKey(f.path, n.side, n.line);
    if (!n.outdated && keys.has(key)) under(key, noteBox(n)); else loose.push(noteBox(n, { quote: true }));
  }
  for (const [key, e] of editors) if (keys.has(key) && rowText(rows, e) === e.text) under(key, editorBox(key, e)); else loose.push(editorBox(key, e, { quote: true }));
  body.append(...loose);

  if (f.binary) body.append(el('p', 'review-empty', 'Binary file'));
  else if (!got) body.append(el('p', 'review-empty explorer-diff-loading', 'Loading…'));
  else if (got.error) body.append(el('p', 'review-empty', got.error));
  else if (!rows.length) body.append(el('p', 'review-empty', f.oldPath ? 'Renamed, no other change' : f.additions + f.deletions ? 'Too long to show' : 'No lines changed'));
  let first = true;
  for (const r of rows) {
    const line = el('div', `review-line${r.kind ? ` diff-${r.kind}` : ''}`);
    const at = r.new ?? r.old;
    if (at == null) line.append(el('span', 'review-gutter'));
    else {
      const side = r.new == null ? 'old' : 'new';
      const g = button('review-gutter', String(at), () => edit(f, r, side, at));
      g.setAttribute('aria-label', `Note on ${side === 'old' ? 'removed ' : ''}line ${at}`);
      // One Tab stop a file; the arrow keys walk its lines.
      g.tabIndex = first ? 0 : -1;
      first = false;
      line.append(g);
    }
    line.append(el('span', 'review-code', r.text.replace(/\r$/, '')));
    body.append(line);
    for (const key of keysOf(f, r)) body.append(...(atLine.get(key) || []));
  }
  if (got?.cut) body.append(el('p', 'review-cut', got.cut === 'lines' ? `Cut here, after ${plural(rows.length, 'line')}` : 'Long lines are cut'));
  body.onkeydown = walkLines;
  body.onclick = tapLine;
  return body;
}

// A context line is on both sides; its notes go on the new one.
const keysOf = (f, r) => [r.old != null && lineKey(f.path, 'old', r.old), r.new != null && lineKey(f.path, 'new', r.new)].filter(Boolean);
const rowText = (rows, e) => textOf(rows.find(r => r[e.side] === e.line));
const textOf = (r) => r?.text.slice(1).replace(/\r$/, '');

function walkLines(e) {
  if (!e.target.classList.contains('review-gutter') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll('button.review-gutter')];
  const i = all.indexOf(e.target);
  const to = e.key === 'Home' ? all[0] : e.key === 'End' ? all.at(-1) : all[i + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!to) return;
  e.target.tabIndex = -1;
  to.tabIndex = 0;
  to.focus();
}

// On a phone the number is too small to hit: the whole line takes the tap.
function tapLine(e) {
  if (!window.matchMedia?.('(hover: none), (max-width: 700px)').matches || !e.target.classList.contains('review-code')) return;
  if (!window.getSelection()?.isCollapsed) return;
  e.target.previousElementSibling?.click();
}

// Notes on files this change no longer has, or with no diff to put them in.
function strays() {
  const notes = open.data.notes.filter(n => !fileOf(n));
  const editors = [...editorsOf(open.id)].filter(([, e]) => !e.noteId && !open.data.files.some(f => f.path === e.path));
  const paths = [...new Set([...notes, ...editors.map(([, e]) => e)].map(n => n.path))];
  return paths.map((path) => {
    const section = el('section', 'review-file review-stray');
    const head = el('div', 'review-toggle');
    head.append(el('span', 'review-name', path), el('span', 'review-tag', 'not in this change'));
    section.append(head, ...notes.filter(n => n.path === path).map(n => noteBox(n, { quote: true })),
      ...editors.filter(([, e]) => e.path === path).map(([key, e]) => editorBox(key, e, { quote: true })));
    return section;
  });
}

// The notes changed: only the files where that shows are drawn again, so a box
// someone types in elsewhere keeps its undo.
function renderNotes() {
  if (onScreen()) keepFocus(drawNotes);
}
function drawNotes() {
  const root = $('review');
  if (open.data.error) return render();
  for (const s of [...root.querySelectorAll('.review-file:not(.review-stray)')]) {
    const f = open.data.files.find(x => x.path === s.dataset.path);
    if (s.notesSeen !== notesSeen(f)) s.replaceWith(fileSection(f));
  }
  for (const s of root.querySelectorAll('.review-stray')) s.remove();
  root.append(...strays());
  renderList();
  renderSend();
}

// --- One note, and the box to write one ---

function quoted(n) {
  return el('div', 'review-quote', `${n.side === 'old' ? '−' : ''}${n.line}  ${n.text}`);
}

function noteBox(n, { quote = false } = {}) {
  const e = editorsOf(open.id).get(n.id);
  if (e && n.state === 'draft') return editorBox(n.id, e, { quote });
  const box = el('div', `review-note is-${n.state}`);
  box.dataset.noteKey = n.id;
  if (quote) box.append(quoted(n));
  box.append(el('div', 'review-note-text', n.note));
  const foot = el('div', 'review-note-foot');
  if (n.state !== 'draft') foot.append(el('span', 'review-tag', n.state === 'sent' ? 'sent' : `waiting for ${open.data.worker || 'its worker'}`));
  if (n.outdated) foot.append(el('span', 'review-tag is-old', 'on an older version'));
  if (n.state === 'draft') {
    foot.append(button('review-btn', 'Edit', () => {
      editorsOf(open.id).set(n.id, { noteId: n.id, path: n.path, oldPath: n.oldPath, side: n.side, line: n.line, text: n.text, value: n.note, was: n.note });
      renderNotes();
      focusEditor(n.id);
    }));
  }
  if (n.state !== 'queued') foot.append(button('review-btn', 'Delete', () => { if (!send({ type: 'job-note-delete', jobId: open.id, noteId: n.id })) say('Not connected'); }));
  if (foot.childElementCount) box.append(foot);
  return box;
}

function edit(f, row, side, line) {
  const key = lineKey(f.path, side, line);
  if (!editorsOf(open.id).has(key)) {
    editorsOf(open.id).set(key, { path: f.path, oldPath: f.oldPath, side, line, text: textOf(row), value: '' });
    renderFile(f.path);
  }
  focusEditor(key);
}
const boxOf = (key) => [...$('review').querySelectorAll('[data-note-key]')].find(b => b.dataset.noteKey === key);
const focusEditor = (key) => boxOf(key)?.querySelector('textarea')?.focus();

function editorBox(key, e, { quote = false } = {}) {
  const box = el('form', 'review-note review-editor');
  box.dataset.noteKey = key;
  if (quote) box.append(quoted(e));
  const input = el('textarea');
  input.value = e.value;
  input.rows = 3;
  input.maxLength = 2000;
  input.setAttribute('aria-label', `Note on line ${e.line}`);
  input.oninput = () => { e.value = input.value; };
  input.readOnly = !!e.saving;
  const close = () => {
    editorsOf(open.id).delete(key);
    renderNotes();
    // A new note's line is where the keyboard was.
    if (!e.noteId) [...(sectionOf(e.path)?.querySelectorAll('button.review-gutter') || [])].find(g => g.textContent === String(e.line) && (g.parentElement.classList.contains('diff-del') === (e.side === 'old')))?.focus({ preventScroll: true });
  };
  const save = () => {
    if (e.saving) return;
    if (!input.value.trim()) return input.focus();
    e.error = '';
    e.saving = send({ type: 'job-note-save', jobId: open.id, ref: key, noteId: e.noteId, path: e.path, oldPath: e.oldPath, side: e.side, line: e.line, text: e.text, note: input.value });
    if (!e.saving) e.error = 'Not connected';
    renderNotes();
  };
  // Esc leaves the note, not the whole review.
  input.onkeydown = (ev) => {
    if (ev.key === 'Escape') {
      ev.stopPropagation();
      // That one closes the input method's list, not the note.
      if (ev.isComposing || ev.keyCode === 229) return;
      const words = input.value.trim();
      if (!words || words === (e.was || '') || confirm('Discard what you wrote?')) close();
    } else if (ev.isComposing) return;
    else if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save(); }
  };
  box.onsubmit = (ev) => { ev.preventDefault(); save(); };
  const foot = el('div', 'review-note-foot');
  const ok = el('button', 'review-btn is-primary', e.saving ? 'Saving…' : 'Save note');
  ok.type = 'submit';
  ok.disabled = !!e.saving;
  foot.append(ok, button('review-btn', 'Cancel', close));
  if (e.error) { const err = el('span', 'review-error', e.error); err.setAttribute('role', 'alert'); foot.append(err); }
  box.append(input, foot);
  return box;
}

// --- Sending ---

function renderSend() {
  if (!onScreen()) return;
  const b = $('review-send');
  const n = open.data?.notes.filter(x => x.state === 'draft').length || 0;
  b.hidden = !n;
  if (!n) return;
  const { worker } = open.data;
  b.disabled = !!open.sending;
  b.textContent = open.sending ? 'Sending…' : worker ? `Send ${plural(n, 'note')}` : `Send back with ${plural(n, 'note')}`;
  b.title = worker ? `One message to ${worker}. The card stays where it is` : 'Its worker has closed. The card goes back to To do with the notes on it';
  b.onclick = () => {
    if (!worker && !confirm(`Send "${open.title}" back to To do?\n\nIts worker has closed, so the notes go on the card and the board starts a fresh worker on it.`)) return;
    open.sending = send({ type: 'job-notes-send', jobId: open.id, to: worker ? 'worker' : 'card' });
    say(open.sending ? '' : 'Not sent. Not connected');
    renderSend();
  };
}
