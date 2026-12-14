// Job board — a pinned tab in the terminal panel. Renders three columns
// (To do / In progress / Review), an archive of finished jobs behind a toolbar
// toggle, and drives the dispatcher settings.
//
// Two kinds of card share those columns. A one-time job crosses them once and
// stops in Review, its agent kept until the card is done. A schedule stays in
// To do and posts a one-time run card each time it comes due; the runs are
// what cross the board.
//
// Card *state* comes from the server (durable, persisted). The "needs you"
// badge is computed here from the live agent map, because it describes a PTY
// as it is right now — a value the server persisted would be stale the moment
// it was written.

import { agents, jobs, boardSettings, setBoardSettings, boardActive, setBoardActive, boardBehind, setBoardBehind, waitingActive, activeSessionId, repos, canControlAgent } from './state.js';
// Circular with waiting.js, which is fine: each calls the other only at event time.
import { hideWaiting } from './waiting.js';
import { send } from './ws.js';
import { escapeHtml, getToken } from './auth.js';
import { switchToSession, viewSwitched, updateTopbarAgent } from './terminal.js';
import { toggleView } from './office-room.js';
import { patchChildren, rev } from './dom-patch.js';
import { openReview } from './review.js';
import { renderScheduleStatus } from './schedule-status.js';

// The columns, in board order. `done` deliberately has none: a job whose PR
// merged is finished work, and a Review column that accumulates it stops
// meaning "needs your review". Those jobs are kept and reachable through the
// Finished jobs view below.
export const COLUMNS = [
  { state: 'todo', label: 'To do' },
  { state: 'in-progress', label: 'In progress' },
  { state: 'review', label: 'Review' },
];

// The one mode that leaves a dispatched agent unreviewed. Named here rather
// than compared inline in three places, and marked wherever it is shown so it
// never reads as just another entry in a list of six. Kept in step with
// PERMISSION_MODES in lib/jobs.js by a test — public/ cannot import it.
const DANGEROUS_MODE = 'bypassPermissions';

function markDangerousMode(el) {
  if (!el) return;
  // An empty value is "whatever the board decides" (the toolbar's .env entry,
  // a card's Board default): dangerous when that decision is bypass for
  // either CLI — a picked board mode, or with none picked, a .env default.
  const board = boardSettings.permissionModeChosen
    ? [boardSettings.permissionMode]
    : [boardSettings.permissionMode, ...Object.values(boardSettings.envModes || {})];
  el.classList.toggle('job-mode-danger', el.value === DANGEROUS_MODE || (el.value === '' && board.includes(DANGEROUS_MODE)));
}

// Mirrors STALLED_AFTER_MS in lib/jobs.js.
const STALLED_AFTER_MS = 3 * 60 * 1000;

let editingJobId = null;
// Files waiting in the form: { name } for one the card already has, { name,
// data } (base64) for a new one, `reading` while the FileReader is still busy.
let pendingAttachments = [];
// Which of the two views the board is showing. The columns and the finished
// list share the same space rather than stacking, so the finished archive can
// never push the live work off the screen.
let showingFinished = false;
const openScheduleEvidence = new Set();

// --- Helpers ---

function relativeTime(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

// relativeTime only looks backwards. A scheduled card's whole point is the run
// that has not happened yet, so it needs the other direction too.
function untilTime(iso) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.round((then - Date.now()) / 1000);
  // Due, but the board only acts on a scan — saying "0s" would imply a
  // precision the dispatcher does not have.
  if (secs <= 0) return 'due';
  if (secs < 60) return 'in <1m';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

// The absolute time as well, in the browser's locale, because "in 14h" alone
// does not tell you whether that lands at a sensible hour.
function clockTime(iso) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  // Past ~6 days the weekday alone no longer says which date is meant (a
  // monthly cron's "next Sat" could be either of two Saturdays), so add it.
  const far = then - Date.now() > 6 * 24 * 60 * 60 * 1000;
  return new Date(then).toLocaleString([], {
    weekday: 'short', ...(far ? { month: 'short', day: 'numeric' } : {}),
    hour: 'numeric', minute: '2-digit',
  });
}

// "Sat Oct 3, 9:00 AM": a scheduled card's start time, always with the date.
function dateTime(iso) {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  return then.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function isScheduled(job) {
  return job.type === 'scheduled';
}

// A one-time card waiting in To do for its start time (runAt).
function startsLater(job) {
  return !isScheduled(job) && job.state === 'todo' && !!job.runAt && Date.parse(job.runAt) > Date.now();
}

function repoSlug(repoPath) {
  const repo = repos.get(repoPath);
  if (repo) return repo.slug;
  return String(repoPath || '').split('/').filter(Boolean).pop() || repoPath;
}

// Live status for an in-progress card. Deliberately mirrors deriveJobStatus in
// lib/jobs.js, but reads the client's agent map so the badge reacts the instant
// a state-change arrives rather than on the next board broadcast.
function liveStatus(job) {
  if (job.state !== 'in-progress') return null;
  const agent = job.agentSessionId ? agents.get(job.agentSessionId) : null;
  if (!agent || agent.state === 'DISCONNECTED') return 'gone';
  if (agent.state === 'SETUP') return 'setting-up';
  if (agent.state === 'MESSAGE') return 'needs-input';
  if (agent.state === 'WAITING' && (Date.now() - (agent.lastOutputAt || 0)) > STALLED_AFTER_MS) return 'stalled';
  return 'running';
}

const STATUS_TEXT = {
  'setting-up': 'setting up',
  'running': 'running',
  'needs-input': 'needs you',
  'stalled': 'quiet — may need you',
  'gone': 'agent gone',
};


// --- Rendering ---

export function renderBoard() {
  const container = document.getElementById('job-columns');
  if (!container || !boardActive) return;

  const finished = [...jobs.values()].filter(j => j.state === 'done');
  const panel = document.getElementById('job-finished');
  // A page served from cache after an upgrade can have the old markup and the
  // new module — nothing busts the cache on app.js. Falling back to the columns
  // beats hiding them to show an archive whose container does not exist.
  if (!panel) showingFinished = false;
  renderFinishedToggle(finished.length);
  if (panel) panel.style.display = showingFinished ? 'flex' : 'none';
  container.style.display = showingFinished ? 'none' : '';
  if (showingFinished) return renderFinishedList(finished);

  const byState = new Map(COLUMNS.map(c => [c.state, []]));
  for (const job of jobs.values()) {
    if (byState.has(job.state)) byState.get(job.state).push(job);
  }
  // Newest first within To do would bury the next thing to be dispatched, so
  // To do stays in the dispatcher's own order (urgent cards and schedule runs,
  // then oldest first). The other columns show most-recent activity first.
  byState.get('todo').sort(dispatchOrder);
  byState.get('in-progress').sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
  byState.get('review').sort((a, b) => String(b.reviewAt || '').localeCompare(String(a.reviewAt || '')));

  // Updated in place, never emptied: emptying a scroller drops its scroll to
  // the top, and this runs on every broadcast and every 30s tick. On a wide
  // screen each column's cards scroll; on a phone the stacked columns do.
  for (const child of [...container.children]) if (!child.classList.contains('job-column')) child.remove();
  for (const child of [...container.childNodes]) if (child.nodeType !== 1) child.remove();
  for (const col of COLUMNS) {
    const list = byState.get(col.state);
    let colEl = container.querySelector(`:scope > .job-column[data-state="${col.state}"]`);
    if (!colEl) {
      colEl = document.createElement('div');
      colEl.className = 'job-column';
      colEl.dataset.state = col.state;
      const header = document.createElement('div');
      header.className = 'job-column-header';
      header.innerHTML = `<span class="job-column-label">${escapeHtml(col.label)}</span><span class="job-column-count"></span>`;
      const cards = document.createElement('div');
      cards.className = 'job-cards';
      colEl.append(header, cards);
      container.appendChild(colEl);
    }
    colEl.querySelector('.job-column-count').textContent = String(list.length);
    const cards = colEl.querySelector('.job-cards');

    // A stopped board holds every card in To do with nothing on the card saying
    // why; the toolbar's Start is easy to miss, so the column says it.
    colEl.querySelector(':scope > .job-board-stopped')?.remove();
    if (col.state === 'todo' && list.length && !boardSettings.running) {
      const stopped = document.createElement('div');
      stopped.className = 'job-board-stopped';
      stopped.textContent = 'The board is stopped: cards wait here until you press Start';
      const start = document.createElement('button');
      start.className = 'job-run-toggle';
      start.textContent = 'Start';
      start.onclick = () => send({ type: 'job-settings', running: true });
      stopped.appendChild(start);
      colEl.insertBefore(stopped, cards);
    }
    // The board-wide limit or the memory gate holding the queue: why, once,
    // at the top of To do (the server's words, lib/memory.js dispatchGate).
    colEl.querySelector(':scope > .job-board-gate')?.remove();
    const gate = boardSettings.gate;
    if (col.state === 'todo' && boardSettings.running && gate?.reason && list.some(j => !isScheduled(j) && !j.paused)) {
      const held = document.createElement('div');
      held.className = `job-board-gate${gate.level === 'ok' ? '' : ' memory'}`;
      held.setAttribute('role', 'status');
      held.textContent = gate.reason;
      colEl.insertBefore(held, cards);
    }

    const nodes = list.map(renderCard);
    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'job-column-empty';
      empty.dataset.key = 'empty';
      empty.textContent = col.state === 'todo' ? 'No jobs queued' : '—';
      nodes.push(empty);
    }
    patchChildren(cards, nodes);
  }
  // In board order; only moved when they are not, since a move resets scroll.
  COLUMNS.forEach((col, i) => {
    const colEl = container.querySelector(`:scope > .job-column[data-state="${col.state}"]`);
    if (container.children[i] !== colEl) container.insertBefore(colEl, container.children[i] || null);
  });
}

// Newest first: the thing that just merged is the one you are most likely to be
// looking for.
function renderFinishedList(finished) {
  const cards = document.getElementById('job-finished-cards');
  const count = document.getElementById('job-finished-count');
  if (!cards) return;
  const sorted = [...finished].sort((a, b) =>
    String(b.doneAt || b.prMergedAt || '').localeCompare(String(a.doneAt || a.prMergedAt || '')));
  if (count) count.textContent = String(sorted.length);
  if (sorted.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'job-column-empty';
    empty.dataset.key = 'empty';
    empty.textContent = 'No finished jobs yet — a card lands here once its pull request merges or is closed, its local branch is merged, or you mark it done.';
    patchChildren(cards, [empty]);
    return;
  }
  patchChildren(cards, sorted.map(renderCard));
}

// The title and aria-pressed move with the label: a tooltip still describing the
// view you just left is worse than no tooltip, and the accent border is the only
// other thing saying which view you are in — which reaches nobody using a screen
// reader.
function renderFinishedToggle(count) {
  const btn = document.getElementById('btn-finished-jobs');
  if (!btn) return;
  btn.textContent = showingFinished
    ? '\u2190 Back to board'
    : `View finished jobs${count ? ` (${count})` : ''}`;
  btn.title = showingFinished
    ? 'Back to the To do / In progress / Review columns'
    : 'Jobs whose pull request or local branch merged, whose pull request was closed, or that were marked done. They leave the board but are kept here.';
  btn.setAttribute('aria-pressed', String(showingFinished));
  btn.classList.toggle('showing', showingFinished);
}

// What each column's card says first, agreed with the owner: a To do card is
// about where and when it will run and who asked; an In progress card about
// how its agent is doing, where; a Review card about its PR, and for a card
// with no PR, the agent's summary. The chips row always opens with the
// agent·model pill; no PR and a permission mode come after it. The type
// pill (recurring, scheduled, run) is on the title line.
const ORDER = {
  todo: ['title', 'state', 'where', 'run', 'sched', 'meta', 'chips', 'errors', 'detail', 'files', 'agent', 'result', 'notes', 'actions'],
  'in-progress': ['title', 'state', 'where', 'agent', 'errors', 'chips', 'meta', 'detail', 'files', 'result', 'notes', 'run', 'sched', 'actions'],
  // The chips follow the agent line here, so "Falcon · started 2h ago" reads
  // straight on into the pill saying what it ran on.
  review: ['title', 'state', 'where', 'agent', 'chips', 'result', 'notes', 'errors', 'meta', 'detail', 'files', 'run', 'sched', 'actions'],
};
ORDER.done = ORDER.review;

// Why a job is local, for the Local tag's tooltip (server/jobs.js isLocalRepo).
const LOCAL_REASON = {
  'no-remote': 'This repo has no remote',
  'not-github': 'This repo\'s remote is not on GitHub',
  'gh-signed-out': 'gh is not signed in on this machine',
};

// Review changes (review.js): in Review, and in progress once the branch has
// commits (or its agent, which counts them, is gone). The server checks who may.
function canReview(job) {
  if (job.folder || !job.branchName) return false;
  const agent = agents.get(job.agentSessionId);
  if (!canControlAgent(agent || job)) return false;
  return job.state === 'review' || (job.state === 'in-progress' && (!agent || agent.commitsAhead > 0));
}

function renderCard(job) {
  const card = document.createElement('div');
  const slots = {};
  const put = (slot, el) => { (slots[slot] ||= []).push(el); };
  const status = liveStatus(job);
  card.className = 'job-card' + (status ? ` status-${status}` : '');
  card.dataset.jobId = job.id;
  // patchChildren keeps a card whose markup is unchanged, handlers and all; the
  // record's fingerprint makes sure that only happens when the job is unchanged.
  card.dataset.key = job.id;
  card.dataset.rev = rev(job);

  // A card whose agent is still around is a jump target — In progress, and
  // Review, where the agent is kept until the card is done. The badge below
  // stays clickable, but the whole card is a far bigger hit area than a
  // one-line pill, and "click the job to see the agent" is what the columns
  // already imply.
  const liveAgentId = (job.state === 'in-progress' || job.state === 'review') && job.agentSessionId && agents.has(job.agentSessionId)
    ? job.agentSessionId
    : null;

  const title = document.createElement('div');
  title.className = 'job-card-title';
  // The text gets its own box so the chips below can wrap as one row under
  // it rather than trailing off the title's last word.
  const titleText = document.createElement('span');
  titleText.className = 'job-card-title-text';
  titleText.textContent = job.title;
  title.appendChild(titleText);
  // The lower chip row: the agent·model pill, then no PR / PR runs and a
  // permission mode, placed per column below (ORDER), smaller than the facts
  // a glance is for. The job's type pill is on the title line instead.
  const chips = document.createElement('div');
  chips.className = 'job-card-chips';
  // First and on every card: what runs it, CLI and model in one pill
  // ("claude · opus-5-5", "codex · gpt-5.5", "claude · default" on the
  // CLI's default model). Only the non-default CLI used to get a chip, so a Claude
  // card showed a bare model id and a Codex card two pills. The "claude-"
  // prefix is dropped from the label as redundant; the tooltip keeps the id.
  const cli = job.agent === 'codex' ? 'codex' : 'claude';
  const runsOn = document.createElement('span');
  runsOn.className = 'job-card-runs-on';
  // No model set reads "claude · default": a bare "claude" looked as if
  // something were missing.
  runsOn.textContent = `${cli} · ${job.model ? (cli === 'claude' ? job.model.replace(/^claude-/, '') : job.model) : 'default'}`;
  runsOn.title = job.model
    ? `Runs on ${cli === 'codex' ? 'Codex' : 'Claude Code'}, model ${job.model}`
    : "Runs the CLI's default model";
  chips.appendChild(runsOn);
  // The job's type (recurring, scheduled, a schedule's run) rides inline on
  // the title line, so the card says what kind of job it is at the very top.
  if (isScheduled(job)) {
    // A chip rather than a whole second column: a scheduled card is still an
    // ordinary card in the same queue, and splitting the board would hide it
    // from the glance that the three columns exist to give.
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    // job.once: an old once schedule, archived after it fired (#178-#188).
    chip.textContent = job.once ? 'scheduled' : 'recurring';
    chip.title = job.once ? 'Ran once at its date' : 'Posts a run card each time it comes due; the runs are the cards that move';
    title.appendChild(chip);
  }
  // Only while it waits: once started it is an ordinary one-time card.
  if (startsLater(job)) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = 'scheduled';
    chip.title = 'Waits in To do and starts at this time; this card is the job';
    title.appendChild(chip);
  }
  if (job.scheduleId) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = 'run';
    chip.title = 'Posted by its schedule';
    title.appendChild(chip);
  }
  // A chip marks the setting that differs from its type's default: no PR on a
  // one-time card, PR runs on a schedule.
  // A plain folder (no git): no branch, so no PR or merge; one agent at a time.
  if (job.folder) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = 'folder';
    chip.title = 'Plain folder, no git: its agent works in the folder itself, one at a time, and finishes with a summary (no branch or pull request)';
    chips.appendChild(chip);
  }
  if (isScheduled(job) && job.requiresPr === true && !job.folder) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = 'PR runs';
    chip.title = 'Each run opens a pull request';
    chips.appendChild(chip);
  }
  if (!isScheduled(job) && job.requiresPr === false && !job.folder) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = 'no PR';
    chip.title = 'Finishes with a summary from its agent instead of a pull request';
    chips.appendChild(chip);
  }
  // A local job: its repo has no GitHub (no remote, a remote elsewhere, or gh
  // signed out), so nothing is pushed and a code change merges on this machine.
  if (job.local) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type job-card-local';
    chip.textContent = 'Local';
    chip.title = `${LOCAL_REASON[job.localReason] || 'No GitHub for this repo'}, so nothing is pushed`
      + (job.requiresPr === false ? '.' : ` and no pull request is opened: its branch is reviewed and merged into ${job.baseBranch || 'the base branch'} on this machine.`);
    chips.appendChild(chip);
  }
  // Skill families the card switches on for its worker (README, "Skill families").
  if (Array.isArray(job.skills) && job.skills.length) {
    const chip = document.createElement('span');
    chip.className = 'job-card-type';
    chip.textContent = `skills: ${job.skills.join(', ')}`;
    chip.title = 'Skill families its agent gets fully listed (its other skills show by name only), and plugins it gets switched on';
    chips.appendChild(chip);
  }
  if (job.permissionMode) {
    // Only when the card overrides the board. The mode decides how much its
    // agent may do unasked, so a card carrying its own must say so on its face
    // rather than only inside the edit form.
    const chip = document.createElement('span');
    // bypassPermissions gets the danger colour rather than the routine gold:
    // it is the one mode with nothing reviewing the agent, and a card already
    // on the board is exactly where that has to be readable at a glance.
    chip.className = `job-card-type${job.permissionMode === DANGEROUS_MODE ? ' job-mode-danger' : ''}`;
    chip.textContent = job.permissionMode;
    chip.title = job.agent === 'codex'
      ? `This job runs on Codex in ${job.permissionMode}, mapped onto Codex's sandbox and approval flags, instead of the board's setting`
      : `This job runs with --permission-mode ${job.permissionMode} instead of the board's setting`;
    chips.appendChild(chip);
  }
  put('title', title);

  // Status second, straight under the title: whether the agent needs you, or
  // where the pull request is, is what a glance at a card is for. The
  // metadata and the chrome come after.
  const stateRow = document.createElement('div');
  stateRow.className = 'job-card-state';
  if (status) {
    const badge = document.createElement('button');
    badge.className = `job-card-status job-status-${status}`;
    badge.innerHTML = `<span class="job-status-dot"></span>${escapeHtml((STATUS_TEXT[status] || status))}`;
    const canJump = !!liveAgentId;
    badge.title = canJump
      ? `Open ${job.agentName}'s terminal`
      : 'This agent is no longer running';
    badge.onclick = (e) => {
      e.stopPropagation();
      if (canJump) switchToSession(liveAgentId);
    };
    if (!canJump) badge.disabled = true;
    stateRow.appendChild(badge);
  }

  // The URL comes from `gh pr list`, but it still ends up in an href, and a
  // non-http scheme there (javascript:, data:) executes on click. Cheap guard.
  const prHref = /^https?:\/\//i.test(String(job.prUrl || '')) ? job.prUrl : null;
  if (prHref) {
    const pr = document.createElement('a');
    pr.className = 'job-card-pr';
    pr.href = prHref;
    pr.target = '_blank';
    pr.rel = 'noopener noreferrer';
    pr.textContent = job.prNumber ? `PR #${job.prNumber}` : 'View PR';
    stateRow.appendChild(pr);
  }

  // A local job's answer to the PR link: what its branch adds to the base.
  // Read off git when the job finished; read_job and git diff have the rest.
  if (job.local && !prHref && job.branchName && job.requiresPr !== false && (job.state === 'review' || job.state === 'in-progress')) {
    const d = job.localDiff;
    const branch = document.createElement('span');
    branch.className = 'job-card-branch-diff';
    const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    branch.textContent = d
      ? [plural(d.ahead, 'commit'), d.files ? `+${d.insertions} \u2212${d.deletions}` : null, d.files ? plural(d.files, 'file') : null].filter(Boolean).join(' \u00b7 ')
      : `on ${job.baseBranch || 'its base'}`;
    branch.title = `Local branch ${job.branchName}${job.baseBranch ? `, to be merged into ${job.baseBranch}` : ''}. Its diff: git diff ${job.baseBranch || '<base>'}...${job.branchName}`;
    if (d) stateRow.appendChild(branch);
  }

  if (canReview(job)) {
    const review = document.createElement('button');
    review.type = 'button';
    review.className = 'job-card-review';
    review.textContent = job.draftNotes ? `Review changes \u00b7 ${job.draftNotes} note${job.draftNotes === 1 ? '' : 's'}` : 'Review changes';
    review.title = `Everything ${job.branchName} changes, to read and note`;
    review.onclick = (e) => { e.stopPropagation(); openReview(job); };
    stateRow.appendChild(review);
  }

  if (stateRow.childElementCount) put('state', stateRow);

  // What Claude Code said its worker waits on (its Notification hook,
  // server/asks.js), straight under the badge: the question, and where to
  // answer it. Claude Code's words, so textContent.
  if (job.state === 'in-progress' && job.ask?.message) {
    const ask = document.createElement('div');
    ask.className = 'job-card-ask';
    ask.setAttribute('role', 'status');
    const q = document.createElement('span');
    q.className = 'job-card-ask-text';
    q.textContent = job.ask.message;
    const where = document.createElement('span');
    where.className = 'job-card-ask-where';
    where.textContent = 'Answer it in its terminal';
    ask.append(q, where);
    ask.title = `${job.agentName || 'Its agent'} is waiting on this in its terminal`;
    put('state', ask);
  }

  const meta = document.createElement('div');
  meta.className = 'job-card-meta';
  // "Who posted it" is up to three facts: the person it belongs to, the agent
  // that typed it (when one did — see the board's MCP tool), and when. Any of
  // the first two can be absent. Said in words ("posted by Agent007"), since a
  // bare "bill · via Agent007" left the owner guessing which was the author.
  const by = job.postedByName && job.postedByAgent
    ? `${escapeHtml(job.postedByName)} <span class="job-card-via">via ${escapeHtml(job.postedByAgent)}</span>`
    : job.postedByAgent
      ? `<span class="job-card-via">${escapeHtml(job.postedByAgent)}</span>`
      : job.postedByName ? escapeHtml(job.postedByName) : null;
  const posted = [
    by ? `posted by ${by}` : null,
    by ? relativeTime(job.postedAt) : `posted ${relativeTime(job.postedAt)}`,
    // An agent can rewrite a To do card through the board's edit_job tool, and
    // that text becomes the next agent's prompt. The card would otherwise still
    // read as the work of whoever queued it, so the rewrite says so on the card
    // and not only in the toast that has already scrolled away.
    job.editedByAgent
      ? `<span class="job-card-via">edited by ${escapeHtml(job.editedByAgent)} ${relativeTime(job.editedAt)}</span>`
      : null,
  ].filter(Boolean).join(' · ');
  // Where the work happens, as one pair: the repo the card is about and, once
  // there is one, the branch the work is on. They used to sit on separate
  // rows (repo in the posted line, branch on the agent's) and read as two
  // unrelated facts.
  const where = document.createElement('div');
  where.className = 'job-card-where';
  const slug = escapeHtml(repoSlug(job.repoPath));
  where.innerHTML = (job.folder
    ? `<span class="job-card-repo" title="Plain folder (no git): its agent works in the folder itself, one at a time, with no branch or pull request">${slug}</span>`
    : `<span class="job-card-repo" title="Repository: ${slug}">${slug}</span>`)
    + (job.branchName ? `<span class="job-card-branch" title="Branch: ${escapeHtml(job.branchName)}">${escapeHtml(job.branchName)}</span>` : '');
  put('where', where);

  // Which agent is doing the work, and since when, straight under the repo and
  // branch it works in. The branch itself is on the repo line, not here: it is
  // a fact about the job, not about the agent, and gating it on the name left
  // a finished card showing nothing at all once the name was lost.
  if (job.agentName || job.startedAt) {
    const agentEl = document.createElement('div');
    agentEl.className = 'job-card-agent';
    const parts = [];
    if (job.agentName) parts.push(`<span class="job-card-agent-name">${escapeHtml(job.agentName)}</span>`);
    if (job.startedAt) parts.push(`<span class="job-card-since">started ${relativeTime(job.startedAt)}</span>`);
    agentEl.innerHTML = parts.join(' ');
    put('agent', agentEl);
  }

  meta.innerHTML = `<span class="job-card-posted">${posted}</span>`;
  put('meta', meta);

  const run = renderRunLine(job);
  if (run) put('run', run);

  if (isScheduled(job)) {
    const sched = document.createElement('div');
    sched.className = 'job-card-schedule';
    // Its schedule in words, with the cron kept in the tooltip.
    // When it next fires is the run line above (renderRunLine).
    const bits = [`<span class="job-card-cron" title="${escapeHtml(job.schedule || '')}">${escapeHtml(job.scheduleWords || job.schedule || '')}</span>`];
    // Coerced, not trusted: this lands in innerHTML, and job records come from
    // config.json, which a person can edit by hand.
    const runs = Number(job.runCount) || 0;
    if (runs) bits.push(`<span class="job-card-runs">ran ${runs}\u00d7${job.lastRunAt ? `, last ${escapeHtml(relativeTime(job.lastRunAt))}` : ''}</span>`);
    // Where its latest run is, so the schedule points at the card to look at.
    const latest = job.lastRunJobId ? jobs.get(job.lastRunJobId) : null;
    const column = latest && (COLUMNS.find(c => c.state === latest.state)?.label || (latest.state === 'done' ? 'Finished' : null));
    sched.innerHTML = bits.join(' ');
    put('sched', sched);
    // The way to the card to look at: its agent when it has a live one,
    // otherwise the card itself on the board.
    if (column) {
      const link = document.createElement('button');
      link.className = 'job-card-lastrun';
      link.textContent = `latest run: ${column}`;
      link.title = latest.agentSessionId && agents.has(latest.agentSessionId) ? 'Open its agent' : 'Show the run';
      link.onclick = (e) => {
        e.stopPropagation();
        if (latest.agentSessionId && agents.has(latest.agentSessionId)) return switchToSession(latest.agentSessionId);
        if (latest.state === 'done' && !showingFinished) { showingFinished = true; renderBoard(); }
        document.querySelector(`[data-job-id="${CSS.escape(latest.id)}"]`)?.scrollIntoView({ block: 'nearest' });
      };
      put('sched', link);
    }

    const status = renderScheduleStatus(job.scheduleStatus, (id) => {
      const run = jobs.get(id);
      if (!run) return;
      if (run.agentSessionId && agents.has(run.agentSessionId)) return switchToSession(run.agentSessionId);
      if (run.state === 'done' && !showingFinished) { showingFinished = true; renderBoard(); }
      document.querySelector(`[data-job-id="${CSS.escape(run.id)}"]`)?.scrollIntoView({ block: 'nearest' });
    }, {
      expanded: openScheduleEvidence.has(job.id),
      onToggle: open => open ? openScheduleEvidence.add(job.id) : openScheduleEvidence.delete(job.id),
    });
    if (status) put('sched', status);

    // A firing it held off (see scheduleHold), said out loud: a schedule that
    // quietly stops posting runs is the failure this is here to prevent.
    if (job.lastSkipReason && !job.paused && !job.scheduleStatus?.observedAt) {
      const skip = document.createElement('div');
      skip.className = 'job-card-held';
      skip.textContent = `held off ${relativeTime(job.lastSkipAt)}: ${job.lastSkipReason}`;
      put('sched', skip);
    }
  }

  if (job.detail) {
    const detail = document.createElement('div');
    detail.className = 'job-card-detail';
    detail.textContent = job.detail;
    put('detail', detail);
  }

  if (Array.isArray(job.attachments) && job.attachments.length) {
    const files = document.createElement('div');
    files.className = 'job-card-attachments';
    for (const a of job.attachments) {
      const link = document.createElement('a');
      link.className = 'job-card-attachment';
      link.href = attachmentUrl(job.id, a.name);
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = a.name;
      files.appendChild(link);
    }
    put('files', files);
  }

  // What the agent reported through finish_job. On a card that opens no PR
  // this is the result itself, so it is shown in full rather than clipped.
  if (job.resultSummary) {
    const result = document.createElement('div');
    result.className = 'job-card-result';
    result.textContent = job.resultSummary;
    // It scrolls, so it must take focus for keyboard users to reach the rest.
    result.tabIndex = 0;
    result.setAttribute('role', 'region');
    result.setAttribute('aria-label', 'Agent summary');
    result.title = '';   // the card's "open terminal" tooltip does not apply here
    put('result', result);
  }

  // How many runs of the same schedule this one replaced in Review, and on an
  // archived run, that it was replaced — so the archive does not read as if
  // nobody ever looked at a result that was simply overtaken.
  if (job.supersededRuns || job.supersededBy) {
    const note = document.createElement('div');
    note.className = 'job-card-retired';
    note.textContent = job.supersededBy
      ? 'superseded by a newer run'
      : `filed ${job.supersededRuns} earlier run${job.supersededRuns === 1 ? '' : 's'} to Finished`;
    put('notes', note);
  }

  // A Review card keeps its agent until it is done, so a missing one went with
  // a restart or was closed by hand — say so rather than leaving a bare name.
  if (job.state === 'review' && job.agentName && !agents.has(job.agentSessionId)) {
    const note = document.createElement('div');
    note.className = 'job-card-retired';
    note.textContent = 'agent closed';
    put('notes', note);
  }

  if (job.state === 'done' && job.archivedAt) {
    const fin = document.createElement('div');
    fin.className = 'job-card-finished';
    fin.textContent = `archived ${relativeTime(job.archivedAt)}${job.archivedBy ? ` by ${job.archivedBy}` : ''}`
      + `${job.archivedReason ? `: ${job.archivedReason}` : ''}`;
    put('notes', fin);
  } else if (job.state === 'done') {
    const fin = document.createElement('div');
    fin.className = 'job-card-finished';
    fin.textContent = job.mergeCommit
      ? `merged into ${job.baseBranch || 'its base'} as ${job.mergeCommit} \u00b7 ${relativeTime(job.localMergedAt || job.doneAt)}`
      : job.prMergedAt
      ? `merged ${relativeTime(job.prMergedAt)}`
      : job.prClosedAt
        ? `PR closed without merging ${relativeTime(job.prClosedAt)}`
        : `finished ${relativeTime(job.doneAt)}`;
    put('notes', fin);
  }

  // Not a problem to fix: the worker is told to open its PR with gh instead
  // of /ship (lib/jobs.js ghFinish), so it reads as a note, not an error.
  if (job.noShipSkill && !prHref) {
    const note = document.createElement('div');
    note.className = 'job-card-note';
    note.textContent = 'opens its PR with gh';
    note.title = `${job.noShipSkill === 'codex' ? 'Codex' : 'Claude Code'} has no ship skill here, so the worker reviews its own diff, pushes and runs gh pr create itself. Install gstack to have it use ship instead.`;
    put('notes', note);
  }

  if (job.pluginNote) {
    const err = document.createElement('div');
    err.className = 'job-card-error';
    err.textContent = job.pluginNote;
    put('errors', err);
  }

  // Its agent runs all the same and was told; the output is in its terminal.
  if (job.setupFailed && job.state === 'in-progress') {
    const err = document.createElement('div');
    err.className = 'job-card-error';
    err.textContent = `Setup failed: ${job.setupFailed}`;
    put('errors', err);
  }

  if (job.lastError) {
    const err = document.createElement('div');
    err.className = 'job-card-error';
    err.textContent = job.lastError;
    put('errors', err);
  }

  // Shown alongside lastError, never instead of it: "the agent is gone" and
  // "the board cannot see this repo's pull requests" are both worth knowing,
  // and together they explain why a card is stuck.
  if (job.prCheckError) {
    const err = document.createElement('div');
    err.className = 'job-card-error';
    err.textContent = job.prCheckError;
    put('errors', err);
  }

  if (chips.childElementCount) put('chips', chips);
  put('actions', renderCardActions(job));
  for (const slot of ORDER[job.state] || ORDER.todo) for (const el of slots[slot] || []) card.appendChild(el);

  if (liveAgentId) {
    // Pointer affordance only. The card holds buttons and a link, so giving it
    // role="button" would flatten them out of the accessibility tree, and a
    // second tab stop would just duplicate the status badge — which is already
    // a real button that jumps to the same place.
    card.classList.add('job-card-live');
    card.title = `Open ${job.agentName || 'this agent'}'s terminal`;
    card.onclick = (e) => {
      // The buttons and the PR link own their own clicks, and a click that ends
      // a selection inside this card is someone reading it, not asking to leave.
      // So is a click in the agent's summary, which scrolls.
      if (e.target.closest && e.target.closest('button, a, .job-card-result')) return;
      const sel = window.getSelection?.();
      if (sel && !sel.isCollapsed && card.contains(sel.anchorNode)) return;
      switchToSession(liveAgentId);
    };
  }

  return card;
}

// When a To do card goes out, in words, on every To do card: its time for a
// scheduled or recurring one, and for an ordinary queued one where it stands
// in its repo's queue. Mirrors selectDispatchableJobs in lib/jobs.js (oldest
// first, per-repo cap, live agents only), which public/ cannot import.
function renderRunLine(job) {
  if (job.state !== 'todo') return null;
  const line = document.createElement('div');
  line.className = 'job-card-run';
  const say = (text, waiting = false, title = '') => {
    line.innerHTML = `<span class="job-card-next${waiting ? ' job-card-paused' : ''}">${escapeHtml(text)}</span>`;
    if (title) line.title = title;
  };
  if (job.paused) {
    // The stored due time is not shown: resuming re-arms from that moment
    // instead of running it, so a countdown would be a promise not kept.
    say('paused', true);
  } else if (isScheduled(job)) {
    if (job.nextRunAt) say(`runs ${clockTime(job.nextRunAt)} · ${untilTime(job.nextRunAt)}`);
    // nextCronIso returned nothing: a valid expression that matches no date
    // that will ever come round, such as 30 February.
    else say('never fires again', true);
  } else if (isHeld(job)) {
    // Sent back to To do: held a minute so it can be edited before re-dispatch.
    const tick = () => {
      const secs = Math.ceil((Date.parse(job.holdUntil) - Date.now()) / 1000);
      say(secs > 0 ? `runs in ${secs}s · held so it can be edited` : 'runs next');
      if (secs > 0) setTimeout(() => { if (line.isConnected) tick(); }, 1000);
    };
    tick();
  } else if (startsLater(job)) {
    say(`runs ${dateTime(job.runAt)} · ${untilTime(job.runAt)}`);
  } else if (!boardSettings.running) {
    say('queued · board stopped', true, 'Nothing is dispatched until the board is started');
  } else if (job.delayedByMemoryAt && boardSettings.gate?.room === 0 && boardSettings.gate.level !== 'ok') {
    // Kept in its place, never skipped: it goes out as soon as memory allows.
    say(`delayed by memory · since ${clockTime(job.delayedByMemoryAt)}`, true, boardSettings.gate.reason || '');
  } else if (boardSettings.gate?.room === 0) {
    say('runs when a slot frees', true, boardSettings.gate.reason || '');
  } else {
    const queue = [...jobs.values()]
      .filter(j => j.state === 'todo' && !isScheduled(j) && !j.paused && !isHeld(j) && !startsLater(j) && j.repoPath === job.repoPath)
      .sort(dispatchOrder);
    const inFlight = [...jobs.values()]
      .filter(j => j.state === 'in-progress' && j.repoPath === job.repoPath && agents.has(j.agentSessionId)).length;
    // A plain folder (no git) takes one agent at a time, a hand-started one too.
    const folderAgent = job.folder ? [...agents.values()].find(a => a.folder && a.repoPath === job.repoPath && a.state !== 'DISCONNECTED') : null;
    const cap = job.folder ? 1 : (Number(boardSettings.maxPerRepo) || 1);
    const free = Math.max(0, cap - Math.max(inFlight, folderAgent ? 1 : 0));
    const ahead = queue.indexOf(job) - free;
    if (ahead < 0) say('runs next', false, 'Goes out on the board\'s next scan');
    else if (job.folder) say(`waits for the folder${ahead ? ` (${ahead} ahead)` : ''}`, true,
      `A plain folder (no git) takes one agent at a time${folderAgent ? `; ${folderAgent.name} is working in it` : ''}`);
    else say(`runs when a slot frees${ahead ? ` (${ahead} ahead)` : ''}`, true,
      `This repo is at its limit of ${boardSettings.maxPerRepo} agent${boardSettings.maxPerRepo === 1 ? '' : 's'} at once`);
  }
  return line;
}

// Mirrors compareDispatchOrder in lib/jobs.js, which public/ cannot import:
// Agent007's urgent cards and the runs of a schedule first, then oldest first.
function dispatchOrder(a, b) {
  const tier = (j) => ((j.urgent === true && j.postedByBillion === true) || j.scheduleId ? 0 : 1);
  return tier(a) - tier(b) || String(a.postedAt).localeCompare(String(b.postedAt));
}

function isHeld(job) {
  return job.state === 'todo' && job.holdUntil && Date.parse(job.holdUntil) > Date.now();
}

function renderCardActions(job) {
  const actions = document.createElement('div');
  actions.className = 'job-card-actions';

  const mk = (label, title, onClick, cls = '') => {
    const b = document.createElement('button');
    b.className = `job-card-btn ${cls}`.trim();
    b.textContent = label;
    b.title = title;
    b.onclick = (e) => { e.stopPropagation(); onClick(); };
    return b;
  };

  // Manual moves in both directions: the automatic transitions are best-effort
  // (gh may be unavailable, an agent may finish without a PR), so the user
  // always keeps the final say over where a card sits.
  if (job.state === 'todo') {
    actions.appendChild(mk('Edit', 'Edit this job', () => openForm(job.id)));
    if (isHeld(job)) {
      actions.appendChild(mk('Dispatch now', 'Skip the wait and hand this card to a new agent now',
        () => send({ type: 'job-release-hold', jobId: job.id })));
    }
    if (startsLater(job)) {
      actions.appendChild(mk('Run now', 'Start this job now instead of at its scheduled time',
        () => send({ type: 'job-release-hold', jobId: job.id })));
    }
  }
  // Pause holds the schedule's next firing; a run already posted is its own
  // card and is left alone. Not on a one-time card, unless old data left it
  // paused, so it cannot get stuck.
  if (job.state === 'todo' && (isScheduled(job) || job.paused)) {
    actions.appendChild(job.paused
      ? mk('Resume', 'Resume this schedule. The next run is set from now, so a firing missed while paused is not replayed.',
        () => send({ type: 'job-pause', jobId: job.id, paused: false }))
      : mk('Pause', 'Hold this schedule. The card stays in To do and no further runs go out until you resume; a run already under way is left alone.',
        () => send({ type: 'job-pause', jobId: job.id, paused: true })));
  }
  // A schedule never moves (the server refuses it too); its runs do.
  if (job.state === 'in-progress' && !isScheduled(job)) {
    actions.appendChild(mk('→ Review', 'Mark as ready for review (use when the agent finished without calling finish_job). The agent is kept.', () => send({ type: 'job-move', jobId: job.id, state: 'review' })));
    actions.appendChild(mk('← To do', 'Requeue this job and close its agent. Uncommitted or unpushed work is kept as an orphan.', () => {
      if (confirm(job.folder
        ? `Return "${job.title}" to To do?\n\n${job.agentName || 'The agent'} is closed, then the board dispatches a fresh agent for this job. What it changed in the folder stays as it is.`
        : `Return "${job.title}" to To do?\n\n${job.agentName || 'The agent'} is closed and its worktree released, then the board dispatches a fresh agent for this job. Any uncommitted or unpushed work is kept as an orphan.`)) {
        send({ type: 'job-move', jobId: job.id, state: 'todo' });
      }
    }));
  }
  // A local job has no pull request to merge on GitHub: the board squashes its
  // branch onto the base in the repo's own checkout. The server refuses, and
  // changes nothing, on a conflict or anything uncommitted in the way.
  if (job.state === 'review' && job.local && job.requiresPr !== false && !job.prUrl) {
    const base = job.baseBranch || 'the base branch';
    actions.appendChild(mk(`Merge into ${base}`, `Squash ${job.branchName || 'its branch'} onto ${base} in the repo's own checkout, as one commit titled like the card, and file the job as done`, () => {
      if (confirm(`Merge "${job.title}" into ${base}?\n\nIts branch is squashed onto ${base} in the repo's own checkout, as one commit titled "${job.title}", and the card moves to Finished jobs. Nothing is merged if the branch conflicts, or if either checkout has uncommitted changes.`)) {
        send({ type: 'job-merge', jobId: job.id });
      }
    }, 'primary'));
  }
  if (job.state === 'review' && !isScheduled(job)) {
    actions.appendChild(mk('← In progress', 'Send back to In progress', () => send({ type: 'job-move', jobId: job.id, state: 'in-progress' })));
    // The board files a card away by itself once its PR merges; this is the
    // same move by hand, for a PR the board cannot see or work that landed
    // some other way. It is one-way — done is the end of a card's life on the
    // board — so it asks first, the way Delete does.
    actions.appendChild(mk('✓ Done', 'File this job away as finished. This is final: the card leaves the board for Finished jobs and cannot be brought back.', () => {
      // Names the agent for the same reason Delete does: this move retires it,
      // and a Review agent is one someone may still be talking to.
      const agentNote = job.agentSessionId
        ? `${job.agentName || 'Its agent'} is closed and its worktree released. `
        : '';
      if (confirm(`File "${job.title}" away as finished?\n\n${agentNote}The card leaves the board for Finished jobs and cannot be moved back — follow-up work needs a new job.`)) {
        send({ type: 'job-move', jobId: job.id, state: 'done' });
      }
    }));
  }
  // Filed to Finished without running, with a note; unlike Delete, the card and
  // its history are kept. For a one-date schedule whose day has passed, or a
  // card nobody needs any more.
  if (job.state === 'todo') {
    actions.appendChild(mk('Archive', 'Move this card to Finished jobs without running it. It is kept there, not deleted.', () => {
      const what = isScheduled(job) ? 'The schedule posts no more runs; runs it already posted are left alone.' : 'It will not be dispatched.';
      if (confirm(`Archive "${job.title}"?\n\n${what} The card moves to Finished jobs and cannot be moved back.`)) {
        send({ type: 'job-archive', jobId: job.id, reason: 'Archived from the Jobs tab' });
      }
    }));
  }
  actions.appendChild(mk('Delete', 'Delete this job from the board', () => {
    if (confirm(`Delete "${job.title}"?\n\n${job.agentSessionId ? 'Its agent is closed and the worktree released. Uncommitted or unpushed work is kept as an orphan.' : 'This removes the card.'}`)) {
      send({ type: 'job-delete', jobId: job.id });
    }
  }, 'danger'));

  return actions;
}

// --- Toolbar ---

function renderToolbar() {
  const toggle = document.getElementById('btn-dispatcher-toggle');
  const status = document.getElementById('job-dispatcher-status');
  const cap = document.getElementById('job-max-per-repo');
  const total = document.getElementById('job-max-workers');
  const perm = document.getElementById('job-permission-mode');
  if (!toggle) return;

  const running = boardSettings.running;
  toggle.textContent = running ? 'Stop' : 'Start';
  toggle.classList.toggle('running', running);
  const mins = Math.round((boardSettings.intervalMs || 300000) / 60000);
  // Workers running against the limit as it stands now: lower than the one
  // set while memory is short, and the reason in the tooltip.
  const gate = boardSettings.gate;
  const workers = gate ? ` · ${gate.running}/${gate.cap} workers${gate.cap < gate.maxWorkers ? ' (memory)' : ''}` : '';
  status.textContent = running
    ? `scanning every ${mins}m${workers}`
    : 'dispatcher stopped';
  status.classList.toggle('running', running);
  status.classList.toggle('memory', !!gate && gate.level !== 'ok');
  status.title = gate?.reason || (gate && gate.level !== 'ok' ? `Memory: ${gate.reasons.join(', ')}` : '');
  if (document.activeElement !== cap) cap.value = boardSettings.maxPerRepo;
  if (total && document.activeElement !== total) total.value = gate?.maxWorkers ?? boardSettings.maxWorkers ?? '';
  // The mode a card falls back to when it does not name one of its own. With
  // none picked here and a .env default in play, that default is what workers
  // start in, so the dropdown says so (an entry of its own, so that picking
  // any mode, the built-in one included, still counts as picking it).
  if (perm && document.activeElement !== perm) {
    const env = boardSettings.envModes || {};
    const fromEnv = !boardSettings.permissionModeChosen && (env.claude || env.codex);
    let entry = perm.querySelector('option[value=""]');
    if (fromEnv) {
      if (!entry) { entry = document.createElement('option'); entry.value = ''; perm.prepend(entry); }
      const base = boardSettings.permissionMode || 'auto';
      entry.textContent = `.env: claude ${env.claude || base}, codex ${env.codex || base}`;
    } else if (entry) {
      entry.remove();
    }
    perm.value = fromEnv ? '' : (boardSettings.permissionMode || 'auto');
  }
  markDangerousMode(perm);
}

// --- Attachments ---

// Mirrors the server's limits in server/jobs.js (public/ cannot import it).
// The Agent007 chat's box (waiting.js) shares them, as the server does.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
// Pasted screenshots carry a MIME type, not a name.
const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' };

// A plain link cannot send a bearer header, so the token rides in the query,
// which the server accepts for exactly this case.
function attachmentUrl(jobId, name) {
  const token = getToken();
  return `/api/jobs/${encodeURIComponent(jobId)}/attachments/${encodeURIComponent(name)}${token ? `?token=${encodeURIComponent(token)}` : ''}`;
}

function renderAttachments() {
  const box = document.getElementById('job-attachments');
  if (!box) return;
  box.innerHTML = '';
  for (const a of pendingAttachments) {
    const chip = document.createElement('span');
    chip.className = 'job-attachment';
    chip.textContent = a.name;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'job-attachment-remove';
    rm.textContent = '\u00d7';
    rm.title = `Remove ${a.name}`;
    rm.onclick = () => { pendingAttachments = pendingAttachments.filter(x => x !== a); renderAttachments(); };
    chip.appendChild(rm);
    box.appendChild(chip);
  }
}

// A pasted screenshot arrives as "image.png" every time; a timestamp keeps
// the second one from replacing the first.
export function attachmentName(file, fallbackName) {
  return fallbackName && /^image\.\w+$/i.test(file.name || 'image.png')
    ? `${fallbackName}-${Date.now()}.${IMAGE_EXT[file.type] || file.type.split('/')[1] || 'png'}`
    : file.name;
}

function addAttachments(files, fallbackName) {
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) { showFormError(`${file.name} is too large (max 10MB)`); continue; }
    const name = attachmentName(file, fallbackName);
    const others = pendingAttachments.filter(a => a.name !== name);
    // The same limits the server enforces, caught here while the file picker
    // is still open rather than as a toast after the form has closed.
    if (others.length >= MAX_ATTACHMENTS) { showFormError(`At most ${MAX_ATTACHMENTS} files per job`); continue; }
    if (others.reduce((n, a) => n + (a.size || 0), 0) + file.size > MAX_ATTACHMENT_TOTAL_BYTES) { showFormError('Attachments add up to more than 50MB'); continue; }
    const entry = { name, size: file.size, reading: true };
    pendingAttachments = [...others, entry];
    const reader = new FileReader();
    reader.onload = () => { entry.data = String(reader.result).split(',')[1]; delete entry.reading; };
    // A file that vanished or cannot be read must not leave a chip that
    // blocks every save with "still reading".
    reader.onerror = reader.onabort = () => {
      pendingAttachments = pendingAttachments.filter(a => a !== entry);
      showFormError(`Could not read ${name}`);
      renderAttachments();
    };
    reader.readAsDataURL(file);
  }
  renderAttachments();
}

// --- Form ---

// The cron box only means anything for a scheduled job, so it is hidden rather
// than left sitting there inert next to a one-time card.
// The pull-request choice applies to both: on a schedule it is what its runs
// get. Its default follows the type (see jobRequiresPr in lib/jobs.js), so a
// new card switched to scheduled flips to Not required unless picked by hand.
function syncScheduleField() {
  const type = document.getElementById('job-type').value;
  document.getElementById('job-schedule-field').style.display = type === 'scheduled' ? 'flex' : 'none';
  document.getElementById('job-run-at-field').style.display = type === 'once' ? 'flex' : 'none';
  if (type === 'once') {
    // The browser's own picker enforces these bounds; saveForm checks them again.
    const runAt = document.getElementById('job-run-at');
    runAt.min = localInputValue(new Date());
    runAt.max = localInputValue(new Date(Date.now() + MAX_RUN_AT_MS));
  }
}

// <input type="datetime-local"> speaks local time as "YYYY-MM-DDTHH:mm".
const MAX_RUN_AT_MS = 365 * 24 * 60 * 60 * 1000;   // matches lib/jobs.js
function localInputValue(d) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

let initialRunAt = '';   // the run-at a card opened with, so a retitle does not re-validate it
let prPicked = false;   // the user touched the PR select on this form
function syncPrDefault() {
  if (prPicked) return;
  document.getElementById('job-requires-pr').value = document.getElementById('job-type').value === 'scheduled' ? 'no' : 'yes';  // Now and Once at… default to a PR
}

// A Codex card is offered "board default", auto and bypassPermissions, so the
// Claude-only modes are hidden for it — except one the card already holds.
// The server maps every mode onto a Codex flag, so a stored plan or manual is
// a real, stricter setting; resetting it to board default on open would let
// an unrelated edit (a typo fixed in the title) quietly widen the card.
function syncAgentField() {
  const codex = document.getElementById('job-agent')?.value === 'codex';
  const permEl = document.getElementById('job-permission-mode-field');
  if (!permEl) return;
  // Both flags: Safari does not hide a hidden <option> in a native select,
  // so it is disabled as well and refuses the pick there instead.
  for (const opt of permEl.querySelectorAll('option[data-claude-only]')) {
    const off = codex && !opt.selected;
    opt.hidden = off;
    opt.disabled = off;
  }
  // The two modes both CLIs share mean different things under each, and the
  // visible gloss has to say which — a title tooltip never reaches keyboard
  // or touch users.
  for (const opt of permEl.querySelectorAll('option[data-codex-label]')) {
    if (!opt.dataset.claudeLabel) opt.dataset.claudeLabel = opt.textContent;
    opt.textContent = codex ? opt.dataset.codexLabel : opt.dataset.claudeLabel;
  }
  markDangerousMode(permEl);
  syncModelField();
}

// The discovered models for the chosen CLI (server/models.js), plus the one
// the card already holds if discovery no longer lists it, so opening the form
// never silently changes it.
let models = { claude: [], codex: [] };
let formModel = '';
let formAgent = 'claude';
function syncModelField() {
  const el = document.getElementById('job-model');
  if (!el) return;
  const agent = document.getElementById('job-agent')?.value === 'codex' ? 'codex' : 'claude';
  const list = [...(models[agent] || [])];
  if (formModel && agent === formAgent && !list.includes(formModel)) list.push(formModel);
  // The card's own value on open; after that, whatever is picked.
  const keep = el.dataset.filled ? el.value : formModel;
  el.dataset.filled = '1';
  el.innerHTML = '<option value="">CLI default</option>';
  for (const m of list) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    el.appendChild(opt);
  }
  el.value = list.includes(keep) ? keep : '';
}

// A shape check only — five whitespace-separated fields, or a known @shorthand.
// The real parser is lib/cron.js on the server, and it stays the authority; this
// exists so the commonest typo (too few fields) is caught while the form is
// still open and the user's text is still in it, rather than coming back as a
// toast after the form has closed. Keep the @-list in sync with CRON_MACROS in
// lib/cron.js — public/ cannot import server modules, so this is a copy.
const CRON_MACROS = ['@yearly', '@annually', '@monthly', '@weekly', '@daily', '@midnight', '@hourly'];

function looksLikeCron(text) {
  const raw = text.trim();
  if (raw.startsWith('@')) return CRON_MACROS.includes(raw.toLowerCase());
  return raw.split(/\s+/).length === 5;
}

function openForm(jobId) {
  // The agent spawn form is an overlay anchored below the 36px header strip,
  // and it sizes to its own content rather than covering the viewport, so the
  // board's toolbar and cards stay clickable underneath it. Every door into
  // this form goes through here, so this is the one place that has to dismiss
  // it — otherwise the form opens behind the overlay and focuses a title input
  // the user cannot see, swallowing whatever they type next.
  const spawn = document.getElementById('spawn-form');
  if (spawn) spawn.style.display = 'none';
  editingJobId = jobId || null;
  // A new job lands in To do, which the archive is covering. Posting one from
  // there would look like nothing happened, so the form takes you back to the
  // columns first — the same move showJobBoard makes. Repainted immediately
  // rather than waiting for the server's next broadcast, so the form never
  // opens over a view its result will not appear in.
  if (showingFinished) {
    showingFinished = false;
    renderBoard();
  }
  const form = document.getElementById('job-form');
  const titleEl = document.getElementById('job-title');
  const detailEl = document.getElementById('job-detail');
  const repoEl = document.getElementById('job-repo');
  const typeEl = document.getElementById('job-type');
  const scheduleEl = document.getElementById('job-schedule');
  const permEl = document.getElementById('job-permission-mode-field');
  const agentEl = document.getElementById('job-agent');
  const prEl = document.getElementById('job-requires-pr');
  const saveBtn = document.getElementById('btn-job-save');

  repoEl.innerHTML = '';
  for (const [path, repo] of repos) {
    const opt = document.createElement('option');
    opt.value = path;
    opt.textContent = repo.slug;
    repoEl.appendChild(opt);
  }
  if (repos.size === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No repositories — add one in the explorer first';
    repoEl.appendChild(opt);
  }

  const job = jobId ? jobs.get(jobId) : null;
  titleEl.value = job ? job.title : '';
  detailEl.value = job ? job.detail : '';
  if (job) repoEl.value = job.repoPath;
  typeEl.value = job && isScheduled(job) ? 'scheduled' : job && job.runAt ? 'once' : 'one-time';
  const runAtEl = document.getElementById('job-run-at');
  runAtEl.value = job && !isScheduled(job) && job.runAt ? localInputValue(new Date(job.runAt)) : '';
  initialRunAt = runAtEl.value;
  scheduleEl.value = job && job.schedule ? job.schedule : '';
  // '' is the "Board default" option, and it is what a card with no mode of
  // its own goes back to — never pre-filled with the board's current value,
  // which would silently freeze the card onto today's setting.
  if (permEl) permEl.value = job && job.permissionMode ? job.permissionMode : '';
  if (agentEl) agentEl.value = job && job.agent === 'codex' ? 'codex' : 'claude';
  formModel = job && job.model ? job.model : '';
  formAgent = agentEl ? agentEl.value : 'claude';
  const modelEl = document.getElementById('job-model');
  if (modelEl) delete modelEl.dataset.filled;
  // The server looks again if its list is over 10 minutes old.
  send({ type: 'models-refresh' });
  const skillsEl = document.getElementById('job-skills');
  if (skillsEl) skillsEl.value = job && Array.isArray(job.skills) ? job.skills.join(', ') : '';
  prPicked = false;
  prEl.value = job ? (job.requiresPr === false || (isScheduled(job) && job.requiresPr !== true) ? 'no' : 'yes') : 'yes';
  syncAgentField();   // also marks the danger colour on the permission select
  pendingAttachments = job && Array.isArray(job.attachments) ? job.attachments.map(a => ({ name: a.name })) : [];
  renderAttachments();
  syncScheduleField();
  saveBtn.textContent = job ? 'Save' : 'Post job';
  clearFormError();
  form.style.display = 'flex';
  titleEl.focus();
}

function closeForm() {
  editingJobId = null;
  document.getElementById('job-form').style.display = 'none';
  clearFormError();
}

function showFormError(text) {
  const el = document.getElementById('job-form-error');
  el.textContent = text;
  el.style.display = 'block';
}
function clearFormError() {
  const el = document.getElementById('job-form-error');
  el.textContent = '';
  el.style.display = 'none';
}

function saveForm() {
  const title = document.getElementById('job-title').value.trim();
  const detail = document.getElementById('job-detail').value;
  const repoPath = document.getElementById('job-repo').value;
  const jobType = document.getElementById('job-type').value;
  const schedule = document.getElementById('job-schedule').value.trim();
  const permissionMode = document.getElementById('job-permission-mode-field')?.value || '';
  const agent = document.getElementById('job-agent')?.value || 'claude';
  const requiresPr = document.getElementById('job-requires-pr').value !== 'no';
  if (!title) return showFormError('Give the job a title.');
  if (!repoPath) return showFormError('Add a repository in the explorer first — a job needs one to run in.');
  if (jobType === 'scheduled' && !schedule) return showFormError('A scheduled job needs a cron schedule, for example "0 9 * * 1-5".');
  if (jobType === 'scheduled' && !looksLikeCron(schedule)) {
    return showFormError('That does not look like a cron schedule — five fields (minute hour day month weekday), or @daily / @hourly / @weekly.');
  }
  const runAtText = document.getElementById('job-run-at').value;
  let timing = {};
  if (jobType === 'once') {
    if (!runAtText) return showFormError('Pick the date and time this job should run.');
    if (editingJobId && runAtText === initialRunAt) {
      // Unchanged: runAt left out keeps the stored time, so saving a card
      // whose time has just gone by is still possible.
      timing = { jobType: 'one-time' };
    } else {
      const at = new Date(runAtText);
      if (at.getTime() <= Date.now()) return showFormError('Pick a time in the future.');
      if (at.getTime() - Date.now() > MAX_RUN_AT_MS) return showFormError('Pick a time within the next year.');
      // An absolute instant: one card that starts then.
      timing = { jobType: 'one-time', runAt: at.toISOString() };
    }
  } else if (jobType === 'one-time') timing = { runAt: null };   // Now: clears a start time
  if (pendingAttachments.some(a => a.reading)) return showFormError('Still reading an attached file — try again in a moment.');
  // The form always holds the complete list; an empty one on an edit means
  // "none left".
  const attachments = pendingAttachments.map(a => ({ name: a.name, data: a.data }));
  const model = document.getElementById('job-model')?.value || '';
  // Comma-separated family names; empty goes back to the defaults.
  const skills = (document.getElementById('job-skills')?.value || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  const fields = { title, detail, repoPath, jobType, schedule, permissionMode, agent, requiresPr, skills, attachments, ...timing };
  // An edit that leaves the model alone does not send it, so a card whose
  // model discovery no longer lists can still be retitled.
  if (!editingJobId || model !== formModel) fields.model = model;
  if (editingJobId) send({ type: 'job-update', jobId: editingJobId, ...fields });
  else send({ type: 'job-create', ...fields });
  closeForm();
}

// Opening the form from outside the board — the top bar's "+ Job" button. The
// board may not be the visible tab, so bring it up first; otherwise the form
// opens where nobody can see it. The tab strip repaints itself: showJobBoard()
// fires the board-visibility hook, which app.js wires to updateTabs(), and
// openForm() clears the spawn overlay. app.js closes this form on the way in
// the other direction.
export function openJobForm() {
  showJobBoard();
  openForm(null);
}

export function closeJobForm() {
  closeForm();
}

// --- Show / hide ---

// `from`: the phone's view the board is opened from, when it is the top bar's
// button that opens it (office-room.js toggleView).
export function showJobBoard({ from = null } = {}) {
  setBoardBehind({
    chat: boardActive ? boardBehind.chat : waitingActive,
    view: from || (boardActive ? boardBehind.view : 'terminal'),
  });
  hideWaiting();
  viewSwitched();
  // Always open on the columns. Opening the board is the user asking for the
  // live work; the archive is somewhere you go on purpose, not somewhere the
  // Job Board button can strand you.
  showingFinished = false;
  const agent = activeSessionId ? agents.get(activeSessionId) : null;
  if (agent) agent.termEl.style.display = 'none';
  document.getElementById('terminal-empty').style.display = 'none';
  document.getElementById('job-board').style.display = 'flex';
  setBoardActive(true);
  updateTopbarAgent();
  renderToolbar();
  renderBoard();
  if (window._onBoardVisibilityChanged) window._onBoardVisibilityChanged();
}

export function hideJobBoard() {
  document.getElementById('job-board').style.display = 'none';
  setBoardActive(false);
}

// --- Messages ---

export function handleJobsList(msg) {
  jobs.clear();
  for (const job of msg.jobs || []) jobs.set(job.id, job);
  if (msg.settings) setBoardSettings(msg.settings);
  if (msg.models) { models = msg.models; syncModelField(); }
  if (Array.isArray(msg.skillFamilies)) {
    const list = document.getElementById('job-skill-families');
    if (list) list.replaceChildren(...msg.skillFamilies.map(name => Object.assign(document.createElement('option'), { value: name })));
  }
  renderToolbar();
  renderBoard();
  if (window._onBoardVisibilityChanged) window._onBoardVisibilityChanged();
}

// --- Setup ---

export function setupJobBoard() {
  document.getElementById('btn-new-job').onclick = () => openForm(null);
  document.getElementById('btn-new-job-shortcut').onclick = openJobForm;
  const boardBtn = document.getElementById('btn-job-board');
  if (boardBtn) boardBtn.onclick = () => toggleView('board');
  document.getElementById('btn-job-cancel').onclick = closeForm;
  document.getElementById('btn-job-save').onclick = saveForm;
  document.getElementById('job-title').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveForm(); }
    if (e.key === 'Escape') closeForm();
  });
  document.getElementById('job-type').onchange = () => { syncScheduleField(); syncPrDefault(); };
  const prSelect = document.getElementById('job-requires-pr');
  if (prSelect) prSelect.onchange = () => { prPicked = true; };
  document.getElementById('job-schedule').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveForm(); }
    if (e.key === 'Escape') closeForm();
  });
  document.getElementById('job-detail').addEventListener('keydown', (e) => {
    // Cmd/Ctrl+Enter submits; a bare Enter has to stay available for newlines.
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveForm(); }
    if (e.key === 'Escape') closeForm();
  });
  document.getElementById('job-detail').addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (!files.length) return;
    e.preventDefault();
    addAttachments(files, 'screenshot');
  });
  const attachBtn = document.getElementById('btn-job-attach');
  const attachInput = document.getElementById('job-attach-input');
  if (attachBtn && attachInput) {
    attachBtn.onclick = () => attachInput.click();
    attachInput.onchange = () => { addAttachments(attachInput.files); attachInput.value = ''; };
  }

  document.getElementById('btn-dispatcher-toggle').onclick = () => {
    send({ type: 'job-settings', running: !boardSettings.running });
  };
  document.getElementById('btn-dispatch-now').onclick = () => {
    send({ type: 'job-dispatch-now' });
  };
  const finishedBtn = document.getElementById('btn-finished-jobs');
  if (finishedBtn) finishedBtn.onclick = () => { showingFinished = !showingFinished; renderBoard(); };
  document.getElementById('job-max-per-repo').onchange = (e) => {
    const value = parseInt(e.target.value, 10);
    if (Number.isFinite(value)) send({ type: 'job-settings', maxPerRepo: value });
  };
  const totalEl = document.getElementById('job-max-workers');
  if (totalEl) totalEl.onchange = (e) => {
    const value = parseInt(e.target.value, 10);
    if (Number.isFinite(value)) send({ type: 'job-settings', maxWorkers: value });
  };
  const permEl = document.getElementById('job-permission-mode');
  // Sending this is what records the mode as CHOSEN on the server, which is
  // how a stored value is told apart from one a default wrote (see
  // boardSettings in server/jobs.js) — so it must only fire on a real change.
  if (permEl) permEl.onchange = (e) => {
    markDangerousMode(e.target);
    send({ type: 'job-settings', permissionMode: e.target.value });
  };
  // The form's own select is marked as it changes too, not only when the form
  // opens — the warning has to be on screen while the choice is being made.
  const formPermEl = document.getElementById('job-permission-mode-field');
  if (formPermEl) formPermEl.onchange = () => markDangerousMode(formPermEl);
  const agentEl = document.getElementById('job-agent');
  if (agentEl) agentEl.onchange = syncAgentField;

  // Relative timestamps and the "quiet" threshold both drift with the clock, so
  // the board re-renders on a slow tick while it is visible. Cheap: it only
  // touches the DOM when the board is the active tab.
  setInterval(() => { if (boardActive) renderBoard(); }, 30_000);
}
