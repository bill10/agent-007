// @vitest-environment happy-dom
// Review changes in the diff drawer (public/modules/review.js): the files, the
// notes on their lines, and sending them. The server is played by `reply`.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../public/modules/ws.js', () => ({ send: vi.fn(() => true) }));

import { send } from '../public/modules/ws.js';
import { agents, jobs } from '../public/modules/state.js';
import { diffRows, handleFileDiff, closeDiffViewer } from '../public/modules/explorer.js';
import { openReview, handleReview, reviewJobsChanged, reviewReconnected, reviewBranchMoved } from '../public/modules/review.js';

const html = readFileSync('public/index.html', 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const DIFF = '@@ -1,3 +1,3 @@\n one\n-two\n+2\n three';
const B = '@@ -0,0 +1 @@\n+<img src=x onerror=alert(1)>';
const f = (path, over = {}) => ({ path, oldPath: null, status: 'M', additions: 1, deletions: 1, binary: false, generated: false, large: false, uncommitted: false, ...over });
const changes = (over = {}) => ({ base: 'main', branch: 'b', total: 2, additions: 2, deletions: 1, worker: 'Viper', notes: [], files: [f('a.js', { diff: DIFF }), f('b<b>.txt', { diff: B, uncommitted: true })], ...over });
const note = (over = {}) => ({ id: 'n1', path: 'a.js', oldPath: null, side: 'new', line: 2, text: '2', note: 'Why 2?', state: 'draft', outdated: false, ...over });

let n = 0, job;
const reply = (type, over = {}) => handleReview({ type, jobId: job.id, ...over });
const start = (over) => { openReview(job); reply('job-review', changes(over)); };
const last = () => send.mock.calls.at(-1)[0];
const gutter = (label) => $(`#review [aria-label="${label}"]`);
const write = (label, text) => {
  gutter(label).click();
  const t = $('#review textarea');
  t.value = text;
  t.dispatchEvent(new Event('input'));
  return t;
};
const submit = () => $('.review-editor').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));

beforeEach(() => {
  document.body.innerHTML = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>'));
  document.body.dataset.view = 'terminal';
  document.body.className = '';
  send.mockClear();
  send.mockReturnValue(true);
  agents.clear();
  jobs.clear();
  job = { id: `j${++n}`, title: 'Add the feature', state: 'review', agentSessionId: 's1', agentAlive: true };
  jobs.set(job.id, job);
});

describe('diff lines', () => {
  it('are numbered on each side, and "--" inside a hunk is a removed line', () => {
    expect(diffRows('@@ -5,2 +7,2 @@ fn\n a\n--- x\n+++ y\n\\ No newline at end of file')).toEqual([
      { kind: 'hunk', text: '@@ -5,2 +7,2 @@ fn' },
      { kind: '', text: ' a', old: 5, new: 7 },
      { kind: 'del', text: '--- x', old: 6 },
      { kind: 'add', text: '+++ y', new: 8 },
      { kind: '', text: '\\ No newline at end of file' },
    ]);
  });
});

describe('the change', () => {
  it('lists every file with its counts, then each diff, and marks what is not committed', () => {
    start();
    expect(last()).toEqual({ type: 'job-review', jobId: job.id });
    expect($('.review-summary').textContent).toContain('2 files +2 −1 from main · 1 uncommitted');
    expect($$('.review-item').map(b => b.textContent)).toEqual(['a.js+1 −1', 'b<b>.txt+1 −1']);
    expect($$('.review-file').map(s => s.querySelector('.review-tag')?.textContent)).toEqual([undefined, 'uncommitted']);
    expect($$('.review-file')[0].querySelectorAll('.review-line')).toHaveLength(5);
  });

  it('puts in names, code and notes as text', () => {
    start({ notes: [note({ note: '<script>x</script>' })] });
    expect($('#review img, #review b, #review script')).toBeNull();
    expect($('#review').textContent).toContain('<img src=x onerror=alert(1)>');
    expect($('#review').textContent).toContain('<script>x</script>');
  });

  it('reads a collapsed file when it is opened, and says when it is cut', () => {
    start({ files: [f('lock.json', { generated: true }), f('x.png', { binary: true })] });
    const [lock] = $$('.review-toggle');
    expect(lock.getAttribute('aria-expanded')).toBe('false');
    lock.click();
    expect(last()).toMatchObject({ type: 'job-review-file', path: 'lock.json' });
    reply('job-review-file', { path: 'lock.json', diff: DIFF, cut: 'lines' });
    expect($('#review .review-cut').textContent).toBe('Cut here, after 5 lines');
    $$('.review-toggle')[1].click();
    expect($('#review').textContent).toContain('Binary file');
  });

  it('says when there is nothing, and why when it cannot be read', () => {
    start({ files: [], total: 0 });
    expect($('#review').textContent).toContain('No changes from main');
    openReview(job);
    reply('job-review', { error: 'The branch b is gone.', notes: [note({ outdated: true })] });
    expect($('#review').textContent).toContain('The branch b is gone.');
    expect($('.review-note').textContent).toContain('Why 2?');
  });

  it('asks again after a dropped link for what was on its way, and notices a branch that moved', () => {
    start({ tip: 'a1', files: [f('lock.json', { generated: true })] });
    $('.review-toggle').click();
    send.mockClear();
    reviewReconnected();
    expect(send).toHaveBeenCalledWith({ type: 'job-review-file', jobId: job.id, path: 'lock.json', oldPath: null });
    reply('job-notes', { notes: [], worker: 'Viper', tip: 'a1' });
    expect($('.review-reload').textContent).toBe('Reload');
    reply('job-notes', { notes: [], worker: 'Viper', tip: 'b2' });
    expect($('.review-reload').textContent).toBe('Newer changes');
  });

  it('says what it leaves out', () => {
    start({ away: 'fix-2', nested: ['fx/'] });
    expect($('.review-summary').textContent).toContain('The worktree is on fix-2 now');
    expect($('.review-summary').textContent).toContain('a git repo of its own: fx/');
  });

  it('offers newer commits instead of swapping them in, and gives the drawer back to a file\'s diff', () => {
    start();
    send.mockClear();
    reviewBranchMoved('s1');
    expect(send).not.toHaveBeenCalled();
    expect($('.review-reload').textContent).toBe('Newer changes');
    handleFileDiff({ sessionId: 's1', filePath: 'c.js', diff: '+c' });
    expect($('#review').hidden).toBe(true);
    reply('job-notes', { notes: [note()], worker: 'Viper' });
    expect($('#review-send').hidden).toBe(true);
    closeDiffViewer();
  });
});

describe('notes', () => {
  it('are written on a line, shown under it and counted on the file', () => {
    start();
    write('Note on line 2', 'Why 2?');
    submit();
    expect(last()).toMatchObject({ type: 'job-note-save', jobId: job.id, path: 'a.js', side: 'new', line: 2, text: '2', note: 'Why 2?' });
    reply('job-note-save', { ref: last().ref, notes: [note()], worker: 'Viper' });
    expect($('.review-editor')).toBeNull();
    expect($('.diff-add').nextElementSibling.textContent).toContain('Why 2?');
    expect($('.review-item .review-count').textContent).toBe('1 note');
    expect($('#review-send').textContent).toBe('Send 1 note');
  });

  it('go on the old side for a removed line', () => {
    start();
    write('Note on removed line 2', 'Keep it');
    submit();
    expect(last()).toMatchObject({ side: 'old', line: 2, text: 'two' });
  });

  it('can be edited and deleted until sent', () => {
    start({ notes: [note(), note({ id: 'n2', line: 1, text: 'one', state: 'sent' })] });
    const [sent, draft] = $$('.review-note');
    expect(sent.textContent).toContain('sent');
    expect([...sent.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Delete']);
    const [edit, del] = draft.querySelectorAll('button');
    del.click();
    expect(last()).toEqual({ type: 'job-note-delete', jobId: job.id, noteId: 'n1' });
    edit.click();
    const t = $('#review textarea');
    expect(t.value).toBe('Why 2?');
    t.value = 'Better'; t.dispatchEvent(new Event('input'));
    submit();
    expect(last()).toMatchObject({ type: 'job-note-save', noteId: 'n1', note: 'Better' });
  });

  it('come back after a reload, and one on an older version keeps its own line above the diff', () => {
    start({ notes: [note({ outdated: true, text: 'was 2' })] });
    const box = $('.review-note');
    expect(box.previousElementSibling).toBeNull();
    expect(box.textContent).toContain('was 2');
    expect(box.textContent).toContain('on an older version');
    expect($('.diff-add').nextElementSibling.classList.contains('review-note')).toBe(false);
  });

  it('on a file no longer changed are still shown', () => {
    start({ notes: [note({ path: 'gone.js' })] });
    expect($('.review-stray').textContent).toContain('gone.js');
    expect($('.review-stray').textContent).toContain('Why 2?');
  });

  it('keep their words when a save fails, the link drops or the drawer is closed', () => {
    start();
    write('Note on line 2', 'Half a thought');
    send.mockReturnValue(false);
    submit();
    expect($('.review-editor').textContent).toContain('Not connected');
    expect($('#review textarea').value).toBe('Half a thought');
    send.mockReturnValue(true);
    submit();
    expect($('.review-editor [type=submit]').disabled).toBe(true);
    reply('job-note-save', { ref: last().ref, error: 'The note is empty.' });
    expect($('[role=alert]').textContent).toBe('The note is empty.');
    submit();
    reviewReconnected();
    reply('job-notes', { notes: [], worker: 'Viper' });
    expect($('.review-editor [type=submit]').disabled).toBe(false);
    closeDiffViewer();
    start();
    expect($('#review textarea').value).toBe('Half a thought');
  });

  it('are not stuck saving when the answer comes after the view was closed or changed', () => {
    start();
    write('Note on line 2', 'Saved');
    submit();
    const { ref } = last();
    openReview(job);
    reply('job-note-save', { ref, notes: [note()], worker: 'Viper' });
    send.mockClear();
    reply('job-review', changes());
    expect($('.review-editor')).toBeNull();
    expect(send).toHaveBeenCalledWith({ type: 'job-notes', jobId: job.id });
  });

  it('keep the box and caret of who is typing when the notes come in again', () => {
    start({ files: [f('a.js', { diff: DIFF }), f('c.js', { diff: DIFF })] });
    const t = write('Note on line 2', 'Half a thought');
    t.focus();
    t.setSelectionRange(4, 4);
    reply('job-notes', { notes: [note({ path: 'c.js' })], worker: 'Viper' });
    expect(document.activeElement).toBe(t);
    reply('job-notes', { notes: [note({ path: 'a.js', line: 1 })], worker: 'Viper' });
    expect(document.activeElement.value).toBe('Half a thought');
    expect(document.activeElement.selectionStart).toBe(4);
  });

  it('take the keyboard: arrows walk the lines, Esc leaves the note and not the review', () => {
    start();
    const all = $$('.review-file')[0].querySelectorAll('button.review-gutter');
    expect([...all].map(g => g.tabIndex)).toEqual([0, -1, -1, -1]);
    all[0].focus();
    all[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(all[1]);
    const t = write('Note on line 2', 'x');
    const esc = (over) => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...over }));
    // Words are not dropped unasked, nor by the Esc that closes an input method's list.
    window.confirm = vi.fn(() => false);
    esc({ isComposing: true });
    expect(window.confirm).not.toHaveBeenCalled();
    esc();
    expect(window.confirm).toHaveBeenCalledOnce();
    expect($('.review-editor')).toBeTruthy();
    window.confirm = () => true;
    esc();
    expect($('.review-editor')).toBeNull();
    expect(document.body.classList.contains('diff-open')).toBe(true);
  });
});

describe('sending', () => {
  it('sends them to the worker and shows them sent', () => {
    start({ notes: [note(), note({ id: 'n2', path: 'b<b>.txt', line: 1 })] });
    $('#review-send').click();
    expect(last()).toEqual({ type: 'job-notes-send', jobId: job.id, to: 'worker' });
    expect($('#review-send').disabled).toBe(true);
    reply('job-notes-send', { sent: 2, worker: 'Viper', notes: [note({ state: 'queued' }), note({ id: 'n2', path: 'b<b>.txt', line: 1, state: 'sent' })] });
    expect($('#review-send').hidden).toBe(true);
    expect($$('.review-note').map(b => b.querySelector('.review-tag').textContent)).toEqual(['waiting for Viper', 'sent']);
  });

  it('keeps them when it fails, and offers the card once the worker is gone', () => {
    start({ notes: [note()] });
    $('#review-send').click();
    reply('job-notes-send', { error: 'Its worker has closed.', worker: null, notes: [note()] });
    expect($('.review-status').textContent).toBe('Not sent. Its worker has closed.');
    expect($('#review-send').textContent).toBe('Send back with 1 note');
    window.confirm = vi.fn(() => false);
    send.mockClear();
    $('#review-send').click();
    expect(send).not.toHaveBeenCalled();
    window.confirm = () => true;
    $('#review-send').click();
    expect(last()).toMatchObject({ to: 'card' });
    reply('job-notes-send', { sent: 1, sentBack: true });
    expect(document.body.classList.contains('diff-open')).toBe(false);
  });

  it('says so when there is no connection', () => {
    start({ notes: [note()] });
    send.mockReturnValue(false);
    $('#review-send').click();
    expect($('.review-status').textContent).toBe('Not sent. Not connected');
    expect($('#review-send').disabled).toBe(false);
  });

  it('asks for the notes again when the board says they or the worker changed', () => {
    start({ notes: [note()] });
    send.mockClear();
    reviewJobsChanged();
    expect(send).not.toHaveBeenCalled();
    jobs.set(job.id, { ...job, agentAlive: false });
    reviewJobsChanged();
    expect(send).toHaveBeenCalledWith({ type: 'job-notes', jobId: job.id });
    jobs.set(job.id, { ...job, state: 'done' });
    reviewJobsChanged();
    expect($('.review-status').textContent).toBe('This job has left Review');
  });
});
