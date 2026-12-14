// Reviewing a job's changes in the app: its whole diff (server/git.js openRange)
// and the owner's notes on its lines.
//
// Notes live on the card (job.reviewNotes in config.json), so they survive a
// reload and stay with the job. They quote its code: they go only to who may
// control the job (server/ws.js), never out with the board.

import { randomUUID } from 'crypto';
import { sessions } from './state.js';
import { openRange, rangeFiles, rangeFileDiff, rangeLines, uncommittedFiles } from './git.js';
import { allJobs, noteState, persist, sendJobBack } from './jobs.js';
import { sendText, oneLine, quoteLines } from './messages.js';
import { isLocalJob } from '../lib/jobs.js';

export const MAX_NOTES = 200;
export const MAX_NOTE_CHARS = 2000;
// All of a review's notes as one message; a card's detail holds as much.
export const MAX_REVIEW_CHARS = 20000;
const QUOTE_CHARS = 300;

// One stopped for an account switch comes back under its id, its queue with it.
const worker = (job) => {
  const s = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
  return s && (!s.exited || s.accountRotating) ? s : null;
};

const find = (id) => allJobs().find(j => j.id === id);
function reviewable(job) {
  if (!job) return 'That job is gone.';
  if (job.folder === true) return 'A plain folder has no git, so there are no changes to show.';
  if (job.state !== 'review' && job.state !== 'in-progress') return 'Only a job in progress or in Review has changes to show.';
  return job.branchName ? null : 'This job has no branch.';
}
const rangeOf = (job) => openRange({
  repoPath: job.repoPath, branch: job.branchName, worktreePath: job.worktreePath,
  local: isLocalJob(job), baseBranch: job.baseBranch,
});

// The line a note is on still reads as it did, and so does a line beside it: a
// lone "}" that other lines were added above is not the same one.
function stillThere(note, lines) {
  const i = note.line - 1;
  if (!lines || !note.near || lines[i] !== note.text) return false;
  return (lines[i - 1] ?? null) === note.near[0] || (lines[i + 1] ?? null) === note.near[1];
}
const sidePath = (n) => (n.side === 'old' && n.oldPath) || n.path;

async function notesView(job, range) {
  const files = new Map();
  const read = (n) => {
    const key = `${n.side}\0${sidePath(n)}`;
    if (!files.has(key)) files.set(key, rangeLines(range, n.side, sidePath(n)));
    return files.get(key);
  };
  return Promise.all((job.reviewNotes || []).map(async (n) => ({
    id: n.id, path: n.path, oldPath: n.oldPath, side: n.side, line: n.line, text: n.text, note: n.note,
    state: noteState(n), sentAt: n.sentAt || null,
    outdated: range.error ? true : !stillThere(n, await read(n)),
  })));
}

// What sending would do now: typed into this worker, or back on the card.
const target = (job) => ({ worker: worker(job)?.name || null });

export async function jobReview(id) {
  const job = find(id);
  const no = reviewable(job);
  if (no) return { error: no };
  const range = await rangeOf(job);
  if (range.error) return { error: range.error, notes: await notesView(job, range), ...target(job) };
  const changes = await rangeFiles(range);
  return {
    title: job.title, base: range.base, branch: job.branchName, ahead: range.ahead, live: range.live, away: range.away, tip: range.tip,
    ...changes, notes: await notesView(job, range), ...target(job),
  };
}

const isPath = (p) => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.includes('\0');

export async function jobReviewFile(id, { path, oldPath }) {
  const job = find(id);
  const no = reviewable(job) || (isPath(path) && (oldPath == null || isPath(oldPath)) ? null : 'No such file.');
  if (no) return { error: no };
  const range = await rangeOf(job);
  return range.error ? range : rangeFileDiff(range, { path, oldPath });
}

export async function jobNotes(id) {
  const job = find(id);
  const no = reviewable(job);
  if (no) return { error: no };
  const range = await rangeOf(job);
  return { notes: await notesView(job, range), tip: range.tip || null, ...target(job) };
}

// A new note, or with the id of one the new words for it.
export async function saveNote(id, { noteId, path, oldPath, side, line, text, note }, broadcast) {
  const job = find(id);
  const no = reviewable(job);
  if (no) return { error: no };
  const body = typeof note === 'string' ? note.trim() : '';
  if (!body) return { error: 'The note is empty.' };
  if (body.length > MAX_NOTE_CHARS) return { error: `The note is ${body.length} characters; the limit is ${MAX_NOTE_CHARS}.` };
  if (noteId) {
    const old = job.reviewNotes?.find(n => n.id === noteId);
    if (!old) return { error: 'That note is gone.' };
    if (noteState(old) !== 'draft') return { error: 'That note has been sent.' };
    old.note = body;
  } else {
    if (!isPath(path) || (oldPath != null && !isPath(oldPath)) || !['old', 'new'].includes(side)
      || !Number.isInteger(line) || line < 1 || typeof text !== 'string') return { error: 'A note goes on a line.' };
    if ((job.reviewNotes?.length || 0) >= MAX_NOTES) return { error: `This job has ${MAX_NOTES} notes, which is the limit.` };
    const added = { id: randomUUID(), path, oldPath: oldPath || null, side, line, text: text.slice(0, 2100), near: null, note: body };
    // What stands beside the line now. The page may be older than the branch:
    // then the note keeps the line it was written on, as an older version's.
    const range = await rangeOf(job);
    const lines = range.error ? null : await rangeLines(range, side, sidePath(added));
    if (lines?.[line - 1] === added.text) added.near = [lines[line - 2] ?? null, lines[line] ?? null];
    if (!allJobs().includes(job)) return { error: 'That job is gone.' };
    (job.reviewNotes ||= []).push(added);
  }
  touched(job, broadcast);
  return jobNotes(id);
}

export async function deleteNote(id, noteId, broadcast) {
  const job = find(id);
  const no = reviewable(job);
  if (no) return { error: no };
  const at = (job.reviewNotes || []).findIndex(n => n.id === noteId);
  if (at !== -1) {
    if (noteState(job.reviewNotes[at]) === 'queued') return { error: 'That note is on its way to the worker.' };
    job.reviewNotes.splice(at, 1);
    touched(job, broadcast);
  }
  return jobNotes(id);
}

// Other windows with this review open ask again when the number moves.
function touched(job, broadcast) {
  job.notesRev = (job.notesRev || 0) + 1;
  persist(broadcast);
}

// The file name and the line are the repo's text and stay on quoted or single
// lines; the note is the owner's.
export function formatNotes(notes) {
  return notes.map((n, i) => {
    const where = `${oneLine(sidePath(n))}, line ${n.line}${n.side === 'old' ? ' of the old version' : ''}${n.outdated ? ' (on an older version)' : ''}`;
    const text = n.text.length > QUOTE_CHARS ? `${n.text.slice(0, QUOTE_CHARS)}…` : n.text;
    return `${i + 1}. ${where}\n${quoteLines(oneLine(text)).join('\n')}\n${n.note}`;
  }).join('\n\n');
}

// What the next worker would not find on the branch: work the last one never
// committed, or has on another branch. Its worktree is kept while it has any.
async function leftBehind(job, range) {
  if (range.error || (!range.live && range.away == null)) return '';
  const files = await uncommittedFiles(job.worktreePath);
  if (range.live && files && !files.length) return '';
  return `, but not all of it: ${range.live ? 'changes never committed are' : 'the last worker left another branch out'} in its worktree, ${oneLine(job.worktreePath)}`;
}

// Every unsent note as one message. `to` is what the page offered: 'worker'
// (typed into the job's own, which stays where it is on the board) or 'card'
// (its worker is gone: back to To do with the notes on it). If that changed
// meanwhile nothing is sent, and the page offers the other.
const sending = new Set();
export async function sendNotes(id, to, broadcast, { killSession } = {}) {
  const job = find(id);
  const no = reviewable(job);
  if (no) return { error: no };
  if (sending.has(id)) return { error: 'The notes are being sent.' };
  sending.add(id);
  try {
    const range = await rangeOf(job);
    const left = worker(job) ? '' : await leftBehind(job, range);
    const view = (await notesView(job, range)).filter(n => n.state === 'draft');
    const ids = new Set(view.map(n => n.id));
    const drafts = (job.reviewNotes || []).filter(n => ids.has(n.id));
    const refuse = async (error) => ({ ...await jobNotes(id), error });
    if (!drafts.length) return refuse('There are no notes to send.');
    const agent = worker(job);
    if (to === 'worker' && !agent) return refuse('Its worker has closed. The notes can go back with the card instead.');
    if (to !== 'worker' && agent) return refuse(`${agent.name} is running, so the notes can go to it.`);
    const about = `Review notes on "${oneLine(job.title)}" (branch ${oneLine(job.branchName)}${job.prUrl ? `, ${oneLine(job.prUrl)}` : ''})`;
    const body = formatNotes(view);
    if (body.length > MAX_REVIEW_CHARS) return refuse(`The notes are ${body.length - MAX_REVIEW_CHARS} characters too long for one message. Shorten them.`);

    if (agent) {
      const key = `notes-${randomUUID()}`;
      for (const n of drafts) n.queuedKey = key;
      const onDeliver = () => {
        const sentAt = new Date().toISOString();
        for (const n of job.reviewNotes || []) if (n.queuedKey === key) { n.sentAt = sentAt; delete n.queuedKey; }
        touched(job, broadcast);
      };
      const text = `${about}:\n\n${body}\n\nMake these changes on your branch. When they are done, call finish_job again with an updated summary.`;
      if (!sendText(agent, text, Date.now(), { owner: true, key, onDeliver })) {
        for (const n of drafts) delete n.queuedKey;
        return refuse(`${agent.name} could not take the message.`);
      }
      touched(job, broadcast);
      return { ...await jobNotes(id), sent: drafts.length };
    }

    const result = await sendJobBack(job, { closer: 'the owner', reason: `${about}. That branch has the work reviewed${left}.\n\n${body}`, whole: true }, broadcast, { killSession });
    if (result.error) return refuse(result.error);
    const sentAt = new Date().toISOString();
    for (const n of drafts) n.sentAt = sentAt;
    touched(job, broadcast);
    return { sent: drafts.length, sentBack: true };
  } finally {
    sending.delete(id);
  }
}
