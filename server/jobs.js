// Job board — persistence, dispatcher loop, PR watching.
//
// The pure logic (schema, dispatch selection, PR parsing, status derivation)
// lives in lib/jobs.js. This module owns the timers, the git/gh calls, and the
// job list inside config.json.
//
// Dependency direction matches the rest of the server: `broadcast` and
// `createSession` are passed in rather than imported, so this module never
// forms a cycle with ws.js or server.js.

import { execFile } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'fs';
import { basename, dirname, join, resolve, sep } from 'path';
import { config, sessions, orphans, adoptingOrphans, codenamePool, CONFIG_DIR } from './state.js';
import { saveConfig, syncOrphansToConfig } from './config.js';
import { gitExec, isFolderProject, folderBusy, removeWorktree, localBaseBranch, localBranchDiff, mergeLocalBranch, uncommittedFiles, currentBranch } from './git.js';
import { transcriptsFor, codexSessionIdFor } from './agent-transcripts.js';
import { safeFilename, expandHome } from '../lib/helpers.js';
import { sendNotice, isQueuedKey } from './messages.js';
import { autoContinueTick } from './auto-continue.js';
import { liveBillion } from './billion.js';
import { waitingOn } from './asks.js';
import { redact } from './owner.js';
import { approvalPendingFor } from './approvals.js';
import {
  createJob, selectDispatchableJobs, countInFlightByRepo, countInFlight, buildJobCommand, buildJobPrompt, deriveJobStatus,
  parsePrList, parseMergedPr, openPrListArgs, mergedPrListArgs, closedPrViewArgs, parseClosedPr, prCiViewArgs, parsePrCi,
  branchSlugFromTitle, isValidPermissionMode, resolveJobPermissionMode, dispatchPermissionMode,
  JOB_STATES,
  DISPATCH_INTERVAL_MS, MAX_AGENTS_PER_REPO, DEFAULT_PERMISSION_MODE,
  MAX_TITLE_LEN, MAX_DETAIL_LEN, isScheduled, jobType, resolveJobType, jobRequiresPr, resolveJobSkills,
  scheduleHold, supersededRuns, createRunJob, runsToPrune, defaultRequiresPr, isJobDue, STATE_LABELS,
  jobAgent, jobAgentFromCommand, resolveJobAgent, resumeCommand, isValidJobAgent, recordedPermissionFlags,
  BILLION_NAME, envPermissionMode, resolveJobModel, REQUEUE_HOLD_MS,
  spentOneDateSchedules, isPendingOnceSchedule, parseRunAt, isLocalJob, isLocalMerge, prFinishSteps,
} from '../lib/jobs.js';
import { availableModels } from './models.js';
import { nextCronIso, describeCron, parseCron } from '../lib/cron.js';
import { scheduleStatus } from '../lib/schedule-status.js';
import { commandExists, missingCommandMessage } from './command-path.js';
import { skillHomes, skillDir } from './skills.js';
import { jobSkillFamilies, knownFamilies, missingPlugins, missingPluginsNote } from './skill-families.js';
import { dispatchGate, maxWorkersSetting, MAX_WORKERS_LIMIT } from '../lib/memory.js';
import { memoryStatus, lastMemoryStatus } from './memory.js';

// --- Board settings ---

function defaultSettings() {
  return {
    // On for a new install: a first card that sits in To do with nothing
    // saying why loses a new user. Only a config with no jobBoard at all gets
    // this; an install that has one keeps its saved value, since the spread in
    // boardSettings() puts the stored object over these defaults.
    running: true,
    maxPerRepo: MAX_AGENTS_PER_REPO,
    // Workers at once across every repo; null is DEFAULT_MAX_WORKERS
    // (lib/memory.js). Lowered further while the machine is short of memory.
    maxWorkers: null,
    intervalMs: DISPATCH_INTERVAL_MS,
    permissionMode: DEFAULT_PERMISSION_MODE,
    // Whether a human ever picked that mode in the toolbar. Written only by
    // updateSettings; see boardSettings() for why the flag has to exist.
    permissionModeChosen: false,
    // Whether the legacy-value migration in boardSettings() has already run.
    // Separate from `permissionModeChosen` on purpose: that one means a person
    // decided, and setting it here would be a lie that also stops any future
    // default from ever reaching this board.
    permissionModeMigrated: false,
  };
}

// The board's mode for a card on this CLI, before the card's own mode: one
// picked in the board's dropdown wins; with none picked, the CLI's .env
// default (CLAUDE_PERMISSION_MODE / CODEX_PERMISSION_MODE); then the board's
// built-in default.
export function boardModeFor(agent) {
  const settings = boardSettings();
  if (settings.permissionModeChosen) return settings.permissionMode;
  return envPermissionMode(agent) || settings.permissionMode;
}

export function boardSettings() {
  if (!config.jobBoard || typeof config.jobBoard !== 'object') config.jobBoard = defaultSettings();
  else config.jobBoard = { ...defaultSettings(), ...config.jobBoard };
  // Migrate the legacy value ONCE. Until the toolbar got a permission-mode
  // control there was no way to choose one, so every mode sitting in
  // ~/.agent-007/config.json today was written by the first dispatcher start
  // out of whatever DEFAULT_PERMISSION_MODE was then. The stored object is
  // spread OVER the defaults, so without this a changed default reaches
  // nobody. Unchosen therefore reads as unset, and the current default wins.
  //
  // The `permissionModeMigrated` guard is what makes "once" true. Keying the
  // reset on `permissionModeChosen` alone re-ran it on EVERY call, so a mode
  // hand-edited into config.json was silently overwritten on the next read,
  // for ever — and hand-editing that file is what every doc said to do before
  // this release, and is still the only route on a box with no browser. The
  // symptom was the worst kind: the file says one thing and the board
  // dispatches another, with nothing logged.
  if (!config.jobBoard.permissionModeMigrated) {
    if (!config.jobBoard.permissionModeChosen) config.jobBoard.permissionMode = DEFAULT_PERMISSION_MODE;
    config.jobBoard.permissionModeMigrated = true;
    // Written through immediately, and this is the only place boardSettings()
    // is allowed to write. A marker that lives only in memory is not a marker:
    // a board with no queued cards never reaches the dispatcher's persist, so
    // the flag would die with the process and the migration would run again on
    // the next boot -- reverting exactly the hand-edit it is meant to respect.
    // saveConfig only serialises `config`, so there is no recursion back here,
    // and the branch cannot be taken twice.
    saveConfig();
  }
  // Always, whenever it arrived: an unknown mode would show up as a blank
  // select, and buildJobCommand would fall back to the default anyway.
  if (!isValidPermissionMode(config.jobBoard.permissionMode)) {
    config.jobBoard.permissionMode = DEFAULT_PERMISSION_MODE;
  }
  return config.jobBoard;
}

export function allJobs() {
  if (!Array.isArray(config.jobs)) config.jobs = [];
  return config.jobs;
}

// --- Broadcast ---

// The question its card shows (server/asks.js): what Claude Code said its
// worker waits on, answered in the worker's terminal. A permission ask that
// Agent007 holds (server/approvals.js) shows once, as Agent007's: the notice
// for the same dialog adds nothing. { type, message, since } or null.
export function cardAsk(session) {
  const q = waitingOn(session);
  if (!q || (q.type === 'permission_prompt' && approvalPendingFor(session))) return null;
  return { ...q, message: redact(q.message) };
}
// Sends the board again when the question a session's card shows changed
// since it was last sent. True when it did.
export function noteCardAsk(session, broadcast) {
  if (!session?.jobId) return false;
  const ask = cardAsk(session);
  const key = ask ? `${ask.type}\n${ask.message}\n${ask.since}` : '';
  if (key === (session.cardAskKey || '')) return false;
  session.cardAskKey = key;
  broadcastJobs(broadcast);
  return true;
}

// A review note (server/review.js) is sent once it is typed into the worker or
// written on the card. Waiting in the worker's queue it is 'queued', and if the
// worker goes first the queue goes with it, so the note is a draft again.
export const noteState = (n) => (n.sentAt ? 'sent' : n.queuedKey && isQueuedKey(n.queuedKey) ? 'queued' : 'draft');
const draftCount = (notes) => (notes || []).filter(n => noteState(n) === 'draft').length;

// The wire shape adds `status` (running / needs-input / stalled / gone) and the
// live agent state, both derived fresh on every send. They are never persisted:
// they describe a PTY that exists right now, so a stored copy would go stale
// the moment the server restarts.
// Whose job it is: its agent's owner (running, stopped, or an orphan since a
// restart), else whoever posted it, who would own the next one.
export function jobOwnerId(job) {
  const agent = sessions.get(job.agentSessionId)
    || (job.worktreePath && [...orphans.values()].find(o => o.worktreePath === job.worktreePath));
  return agent?.ownerId || job.postedBy || null;
}

export function jobsPayload() {
  const jobs = allJobs().map((job) => {
    const session = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
    // Review notes quote the job's code, so only who may control it is sent
    // them (server/review.js); everyone else gets how many wait to be sent.
    const { reviewNotes, ...card } = job;
    return {
      ...card,
      draftNotes: draftCount(reviewNotes),
      ownerId: jobOwnerId(job),
      // Resolved rather than raw: cards written before scheduled jobs existed
      // carry no type at all, and the client should not have to know that.
      type: jobType(job),
      status: deriveJobStatus(job, session),
      scheduleStatus: scheduleStatus(job, allJobs(), sessions, boardSettings()),
      // The schedule in words for the card; null falls back to the raw cron.
      scheduleWords: job.schedule ? describeCron(job.schedule) : null,
      agentState: session ? session.state : null,
      ask: job.state === 'in-progress' ? cardAsk(session) : null,
      agentAlive: !!(session && !session.exited),
      // A local job (no GitHub: isLocalRepo), resolved as the card's Local tag reads it.
      local: isLocalJob(job),
      // In a plain folder (no git): no branch, diff, merge or PR.
      folder: job.folder === true,
      // The CLI that has no ship skill, so its worker opens the PR with gh
      // (the card notes it). A local job opens none, so it never needs one.
      noShipSkill: job.noShipSkill && jobRequiresPr(job) && !isLocalJob(job) ? jobAgent(job) : null,
    };
  });
  // The .env defaults ride along, so the toolbar can show the mode workers
  // really start in while no mode has been picked there.
  const envModes = { claude: envPermissionMode('claude'), codex: envPermissionMode('codex') };
  // The models each CLI's dropdown offers (server/models.js).
  // The family names the form's Skills field suggests (server/skill-families.js).
  return { type: 'jobs-list', jobs, settings: { ...boardSettings(), envModes, gate: boardGate() }, models: availableModels(), skillFamilies: knownFamilies() };
}

export function broadcastJobs(broadcast) {
  if (broadcast) broadcast(jobsPayload());
}

export function persist(broadcast) {
  saveConfig(broadcast);
  broadcastJobs(broadcast);
}

// --- PR-check notes ---

// Why the board cannot see this job's pull request, written onto the card.
// Shared by both sweeps: they ask GitHub different questions but report the
// answer the same way, under the same rule — write only when the text changes,
// so a permanent failure does not rewrite config.json every scan. Each returns
// whether it actually changed anything, so a caller can decide to persist.
function notePrCheckError(job, message) {
  if (job.prCheckError === message) return false;
  job.prCheckError = message;
  job.prCheckErrorAt = new Date().toISOString();
  return true;
}

function clearPrCheckError(job) {
  if (!job.prCheckError) return false;
  job.prCheckError = null;
  job.prCheckErrorAt = null;
  return true;
}

// --- Attachments ---

// Files posted with a card live under the config dir, never in the repo, so
// the agent reads them by absolute path and nothing can end up committed. They
// arrive inline on the job message as base64, the same shape as the terminal's
// upload-file, so the id is known before anything touches the disk.
// The Agent007 chat's attachments (server/owner.js) share these limits.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;
// Per save, not per card: one message is one WebSocket frame, and ws drops
// the socket (not the message) past its 100MiB default. Bounded well under
// that, base64 included, so the failure a user sees is a form error rather
// than a vanished card.
export const MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
const ATTACHMENTS_DIR = resolve(CONFIG_DIR, 'attachments');

function attachmentDir(jobId) {
  return join(ATTACHMENTS_DIR, jobId);
}

// Stored paths and ids come from config.json, which a person (or an agent
// running as the same user) can edit by hand, so nothing is served or deleted
// through one unless it resolves inside the attachments dir.
function insideAttachments(path) {
  return resolve(String(path || '')).startsWith(ATTACHMENTS_DIR + sep);
}

// A client's file name as it will be stored, or why it cannot be. No
// separator survives the sanitiser and a name with no letter or digit is
// refused, so join() cannot climb out of the folder. taken: the files already
// planned, compared case-insensitively since macOS and Windows would store
// Shot.png and shot.png as one file that two records then fight over.
export function uploadName(raw, taken) {
  const name = safeFilename(raw).slice(0, 120);
  if (!/[a-zA-Z0-9]/.test(name)) return { error: `Unusable file name "${String(raw || '')}"` };
  if (taken.some(a => a.name.toLowerCase() === name.toLowerCase())) return { error: `Two files would be stored as "${name}"` };
  return { name };
}

// The full list the card should have: { name } keeps an existing file, { name,
// data } writes a new one, and anything on disk that is not named is removed.
// Split in two so updateJob can refuse before it has touched the job: plan
// decodes and validates without side effects, apply writes. Returns null when
// the message did not mention attachments at all.
function planAttachments(job, list) {
  if (!Array.isArray(list)) return null;
  if (list.length > MAX_ATTACHMENTS) return { error: `At most ${MAX_ATTACHMENTS} files per job` };
  const dir = attachmentDir(job.id);
  if (!insideAttachments(dir)) return { error: 'Job id cannot hold attachments' };
  const stored = job.attachments || [];
  const kept = [];
  const writes = [];
  let total = 0;
  for (const item of list) {
    // Every refusal is an error, not a silent drop: the user attached the
    // file on purpose.
    const checked = uploadName(item?.name, kept);
    if (checked.error) return checked;
    const { name } = checked;
    const path = join(dir, name);
    if (typeof item.data === 'string') {
      const buf = Buffer.from(item.data, 'base64');
      if (buf.length > MAX_ATTACHMENT_BYTES) return { error: `${name} is too large (max 10MB)` };
      total += buf.length;
      if (total > MAX_ATTACHMENT_TOTAL_BYTES) return { error: 'Attachments add up to more than 50MB' };
      writes.push({ path, buf });
      kept.push({ name, path });
      continue;
    }
    // A { name } keeps what the card already has, record and all: a file
    // that has gone missing from disk stays listed (its link 404s, which
    // says so) rather than being dropped from the card by an unrelated edit.
    const old = stored.find(a => a.name === name);
    if (old) kept.push(old);
  }
  return { dir, kept, writes };
}

function applyAttachments(job, plan) {
  // Written beside the final name and renamed into place only once every
  // write has succeeded, so a write that fails (disk full) leaves the files
  // the card already had as they were. The suffix holds a character the
  // sanitiser strips, so it can never be a real attachment's name.
  // ponytail: the rename loop itself is not atomic as a set; a rename that
  // fails mid-loop (Windows EPERM on an open file) leaves earlier ones done.
  const parts = plan.writes.map(w => ({ ...w, part: `${w.path}~part` }));
  try {
    if (parts.length) mkdirSync(plan.dir, { recursive: true });
    for (const w of parts) writeFileSync(w.part, w.buf);
    for (const w of parts) renameSync(w.part, w.path);
  } catch (err) {
    for (const w of parts) rmSync(w.part, { force: true });
    return { error: `Could not save attachments: ${err.message}` };
  }
  for (const old of job.attachments || []) {
    if (!plan.kept.some(a => a.name === old.name) && insideAttachments(old.path)) rmSync(old.path, { force: true });
  }
  return { attachments: plan.kept };
}

// For the download route: the stored path, or null if the card has no such file.
export function attachmentPath(jobId, name) {
  const job = allJobs().find(j => j.id === jobId);
  const hit = job && (job.attachments || []).find(a => a.name === name);
  return hit && insideAttachments(hit.path) ? hit.path : null;
}

// A card is a few lines of JSON and stays forever; its files can be megabytes
// and were inputs to a run that is now over. Done is terminal, so the moment a
// card gets there — by hand or by the merge sweep — the disk comes back. The
// records go with the files: an archive card full of 404 links says less than
// none. On a failure (or a path the containment check refuses) the list is
// kept, so the files stay owned by the card and still go when it is deleted.
// Returns whether anything changed, so callers know to persist.
function clearAttachments(job) {
  delete job.reviewNotes;     // finished: nothing opens its review again
  if (!(job.attachments || []).length) return false;
  const dir = attachmentDir(job.id);
  if (!insideAttachments(dir)) return false;
  try {
    rmSync(dir, { recursive: true, force: true });
    job.attachments = [];
    return true;
  } catch (err) {
    console.error(`Failed to remove attachments for finished job "${job.title}":`, err.message);
    return false;
  }
}

// True while a live agent may still be reading this card's files: its prompt
// named their absolute paths at dispatch — the same hazard updateJob's To-do
// gate exists for — and a Review agent is kept until its card is done, so a
// kill that failed at Done leaves it holding the files until it exits.
function attachmentsInUse(job) {
  const session = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
  return !!session && !session.exited;
}

// Done cards whose files are still on disk: a clear the OS refused (a file
// open in a browser tab on Windows), or one deferred while the card's agent
// was still alive. Done is terminal, so without this per-sweep retry a single
// failure would leak the directory for as long as the archive keeps the card.
function clearFinishedAttachments() {
  let cleared = false;
  for (const job of allJobs()) {
    if (job.state === 'done' && (job.attachments || []).length && !attachmentsInUse(job)) {
      if (clearAttachments(job)) cleared = true;
    }
  }
  return cleared;
}

// --- CRUD ---

export function addJob({ title, detail, repoPath, type, schedule, runAt, permissionMode, agent, model, skills, requiresPr, urgent, postedBy, postedByName, postedByAgent, postedByBillion, postedById, attachments }, broadcast) {
  const result = createJob({ title, detail, repoPath, type, schedule, runAt, permissionMode, agent, model, skills, availableModels: availableModels(), requiresPr, urgent, postedBy, postedByName, postedByAgent, postedByBillion, postedById });
  if (result.error) return result;
  const plan = planAttachments(result.job, attachments);
  if (plan?.error) return plan;
  const written = plan ? applyAttachments(result.job, plan) : null;
  if (written?.error) return written;
  if (written) result.job.attachments = written.attachments;
  allJobs().push(result.job);
  persist(broadcast);
  requestDispatch();
  noteGithubRemote(result.job, broadcast);
  return { job: result.job };
}

// Written on the card when it is posted and again when it is dispatched, so a
// PR job whose CLI has no ship skill to open the pull request with says so up
// front rather than stalling at its last step. The job still runs.
//
// While the card waits in To do it also says whether it will be a local job
// (isLocalRepo), so the Local tag shows from the start. Dispatch decides it
// again for real (dispatchOnce) and the card keeps that answer from then on.
// Returns the promise for tests; callers don't wait on it.
export async function noteGithubRemote(job, broadcast, { homes = skillHomes(), detect = isLocalRepo } = {}) {
  if (noteShipSkill(job, homes)) persist(broadcast);
  if (job.state !== 'todo') return;
  if (noteFolder(job)) persist(broadcast);
  if (job.folder || isScheduled(job)) return;
  const mode = await detect(job.repoPath);
  if (!mode || !allJobs().includes(job) || job.state !== 'todo') return;
  if (job.local === mode.local && (job.localReason || null) === (mode.reason || null)) return;
  job.local = mode.local;
  job.localReason = mode.reason || null;
  persist(broadcast);
}

// Whether the card's project is a plain folder (no git), kept on the card
// (job.folder): it then needs no PR, is never local, and its worker works in
// the folder itself (lib/jobs.js folderPromptSuffix). Returns whether it changed.
export function noteFolder(job) {
  const folder = isFolderProject(job.repoPath);
  if (!!job.folder === folder) return false;
  job.folder = folder;
  if (folder) { job.local = false; job.localReason = null; job.baseBranch = null; }
  return true;
}

// Whether the card's CLI has a ship skill, kept on the card (noShipSkill): the
// worker's prompt and finish_job's refusals name the gh steps in its place
// (lib/jobs.js ghFinish). Returns whether it changed.
export function noteShipSkill(job, homes = skillHomes()) {
  const noShip = !skillDir(homes, jobAgent(job), 'ship');
  if (!!job.noShipSkill === noShip) return false;
  job.noShipSkill = noShip;
  return true;
}

// --- Repo references ---

// The board's own form picks a repo from a dropdown of exact paths. An agent
// calling the MCP tool types whatever it knows — "~/code/app", a relative path,
// or just the folder name. Resolve all of those against the configured repos,
// and refuse anything that doesn't match rather than queueing a job into a repo
// the dispatcher will silently skip forever.
export function resolveRepoRef(ref) {
  const repos = Array.isArray(config.repos) ? config.repos : [];
  const known = repos.map(r => r.path);
  if (repos.length === 0) return { error: 'No repositories are configured in Agent 007 — add one in the explorer first' };
  const raw = String(ref || '').trim();
  if (!raw) return { error: `Which repository? Pass repo with one of: ${known.map(p => basename(p)).join(', ')}` };
  const expanded = expandHome(raw);
  const abs = resolve(expanded);
  const byPath = known.find(p => p === raw || p === abs);
  if (byPath) return { path: byPath };
  // Folder name, case-insensitively. Ambiguity is possible (two repos sharing a
  // basename), so say so instead of guessing.
  const lower = raw.toLowerCase();
  const byName = known.filter(p => basename(p).toLowerCase() === lower);
  if (byName.length === 1) return { path: byName[0] };
  if (byName.length > 1) {
    // Enough to tell them apart (the parent folder), not the absolute path:
    // every other branch here reports basenames only, and this reply goes out
    // to whatever called the tool.
    const hints = byName.map(p => join(basename(dirname(p)), basename(p)));
    return { error: `"${raw}" matches more than one repository (${hints.join(', ')}) — pass the full path` };
  }
  return { error: `Unknown repository "${raw}" — known repositories: ${known.map(p => basename(p)).join(', ')}` };
}

// --- Posting on an agent's behalf ---
//
// The one place a card gets created for an agent, shared by the MCP tool and by
// POST /api/jobs. Both doors must resolve the repo, attribute the card and
// report dispatcher state identically; a second copy of this would drift.
//
// Not ownership-gated, matching the WebSocket `job-create` handler: the board is
// shared workspace state, and postedBy/postedByAgent are attribution rather than
// access control.
// Said the same way at both doors: an agent that passed a JSON number or an
// object meant to schedule something, and deserves the same answer either way.
function scheduleTypeError(schedule) {
  return schedule != null && typeof schedule !== 'string'
    ? 'schedule must be a string — a five-field cron expression or an @shorthand'
    : null;
}

// run_at, and once with a schedule (from before a scheduled job was one card),
// the two ways to say "a single time on a date". Both come out as a one-time
// job with runAt. Shared by post_job and edit_job. Returns { schedule, runAt }
// to apply (either can be undefined: left alone), or { error }.
function onceFields({ schedule, once, runAt }) {
  if (once != null && typeof once !== 'boolean') return { error: 'once must be true or false' };
  if (runAt != null) {
    if (schedule != null && String(schedule).trim()) {
      return { error: 'Pass schedule or run_at, not both: a job with run_at runs once, at that time.' };
    }
    if (once === false) return { error: 'run_at always runs once; leave once out, or pass a schedule instead.' };
    return { schedule: '', runAt };
  }
  if (once !== true) return { schedule, runAt };
  const text = typeof schedule === 'string' ? schedule.trim() : '';
  if (!text) return { error: 'once needs a schedule (or run_at): a card with no schedule already runs once' };
  const parsed = parseCron(text);
  if (parsed.error) return { error: parsed.error };
  const next = nextCronIso(text);
  if (!next) return { error: `"${text}" never comes round, so there is no time to run it at` };
  return { schedule: '', runAt: next };
}

// Who posted a card, as postedById stores it: the person's token, else the
// agent session's, else "anonymous" — only on a board with auth off, where any
// caller already has the owner's run of /api.
export function posterId({ user, session, anonymous = false }) {
  if (user) return `user:${user.id}`;
  if (session) return `agent:${session.id}`;
  return anonymous ? 'anonymous' : null;
}

export function postJobForAgent({ title, detail, repo, schedule, once, runAt, type, agent, model, skills, requiresPr, urgent, session, user, poster }, broadcast) {
  // The repo the calling agent is working in is the overwhelmingly likely
  // answer, so an agent only names one when it means a different repo.
  const resolved = resolveRepoRef(repo || (session && session.repoPath) || '');
  if (resolved.error) return { error: resolved.error };

  // A non-string schedule (a JSON number, an object) must come back as an
  // error, not a silent one-time card: the plain HTTP door has no schema in
  // front of it, the caller asked for a scheduled job, and every other bad
  // input here is answered with a message the caller can act on.
  const badSchedule = scheduleTypeError(schedule);
  if (badSchedule) return { error: badSchedule };
  const single = onceFields({ schedule, once, runAt });
  if (single.error) return { error: single.error };
  schedule = single.schedule;
  // run_at makes a one-time job, whatever type was named alongside it.
  if (single.runAt != null) type = 'one-time';
  if (type != null && typeof type !== 'string') {
    return { error: 'type must be a string — "one-time" or "scheduled"' };
  }
  if (agent != null && typeof agent !== 'string') {
    return { error: 'agent must be a string — "claude" or "codex"' };
  }
  if (requiresPr != null && typeof requiresPr !== 'boolean') {
    return { error: 'requires_pr must be true or false' };
  }
  if (urgent != null && typeof urgent !== 'boolean') {
    return { error: 'urgent must be true or false' };
  }

  const result = addJob({
    // Typed explicitly: this comes off the wire, and a non-string would be
    // stringified into the card ("[object Object]") rather than rejected.
    // createJob still owns the length and emptiness rules.
    title: typeof title === 'string' ? title : '',
    detail: typeof detail === 'string' ? detail : '',
    repoPath: resolved.path,
    // A schedule alone makes it a scheduled job — createJob owns that rule, and
    // the cron validation with it, so a bad expression comes back as a message
    // the calling agent can act on rather than a card that never fires.
    type: typeof type === 'string' ? type : undefined,
    schedule: typeof schedule === 'string' ? schedule : '',
    runAt: single.runAt,
    // Unnamed, the card runs on the same CLI as the agent posting it; a person
    // at the HTTP door with no session gets the board default.
    agent: agent || (session ? jobAgentFromCommand(session.command) : undefined),
    // Checked against the discovered list by createJob, and put on the argv
    // as one token by buildJobCommand.
    model,
    skills,
    requiresPr,
    // Honoured on Agent007's cards only (createJob).
    urgent,
    // No permissionMode: an agent posting a card must not be able to pick the
    // mode the board will spawn with, which would be a way around every gate
    // its own session runs under. A card an agent files inherits the board's.
    postedBy: user ? user.id : null,
    postedByName: user ? user.displayName : null,
    postedByAgent: session ? session.name : null,
    postedByBillion: !!session?.isBillion,
    postedById: poster ?? posterId({ session }),
  }, broadcast);
  if (result.error) return { error: result.error };

  // A card an agent posted while the user was looking at a terminal would
  // otherwise land silently on a tab they cannot see. The board's own form
  // needs no toast — the user is looking straight at the column it lands in.
  if (session && broadcast) {
    broadcast({
      type: 'notification', level: 'info',
      message: `${session.name} posted a job: "${result.job.title}"`,
    });
  }
  return {
    job: result.job,
    repoName: basename(resolved.path),
    // Whether the board will actually act on it. Reported out loud, because a
    // stopped dispatcher means the card just sits in To do — and an agent
    // telling its user "queued" would imply work is under way when none is.
    dispatcherRunning: !!boardSettings().running,
  };
}

// --- The read side of the same door ---
//
// An agent asked by its user to look at the board, rather than write to it. The
// board is one shared wall — jobsPayload sends every card to every connected
// client — so there is nothing per-agent to filter out here, and these read the
// same store the browser does.

// The row an agent gets per card: enough to say what the card is and to name it
// in a follow-up call, without the detail body, which is the long part.
function jobSummary(job) {
  const session = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
  return {
    id: job.id,
    title: job.title,
    state: job.state,
    type: jobType(job),
    agent: jobAgent(job),
    model: job.model || null,
    skills: job.skills || null,
    requiresPr: jobRequiresPr(job),
    schedule: job.schedule || null,
    nextRunAt: job.nextRunAt || null,
    runAt: job.runAt || null,
    scheduleId: job.scheduleId || null,
    archivedReason: job.archivedReason || null,
    lastSkipReason: job.lastSkipReason || null,
    repo: basename(job.repoPath || ''),
    editedByAgent: job.editedByAgent || null,
    // Derived fresh, never stored: it describes a PTY that exists right now.
    status: deriveJobStatus(job, session),
    scheduleStatus: scheduleStatus(job, allJobs(), sessions, boardSettings()),
    agentName: job.agentName || null,
    prUrl: job.prUrl || null,
    // A local job ends in a merge on this machine (merge_job), not a PR.
    local: isLocalJob(job),
    baseBranch: isLocalJob(job) ? job.baseBranch || null : null,
    // In a plain folder (no git): no branch, diff, merge or PR.
    folder: job.folder === true,
    postedByName: job.postedByName || null,
    postedByAgent: job.postedByAgent || null,
    postedAt: job.postedAt || null,
  };
}

export function listJobsForAgent({ state, repo } = {}) {
  const wanted = typeof state === 'string' && state.trim() ? state.trim() : null;
  if (wanted && !JOB_STATES.includes(wanted)) {
    return { error: `Unknown state "${wanted}" — expected one of: ${JOB_STATES.join(', ')}` };
  }
  // Narrowing arguments must narrow or refuse, never widen: a non-string repo
  // used to fall through to "every repository", which is the opposite of what
  // the caller asked for. postJobForAgent refuses the same shape.
  if (repo != null && typeof repo !== 'string') {
    return { error: 'repo must be a string — a full path or a folder name' };
  }
  let repoPath = null;
  if (typeof repo === 'string' && repo.trim()) {
    const resolved = resolveRepoRef(repo);
    if (resolved.error) return { error: resolved.error };
    repoPath = resolved.path;
  }
  // Finished cards are the archive behind the board's toolbar, not a column, so
  // an unfiltered list answers with the board — asking for `done` reaches them.
  const jobs = allJobs().filter(job => (wanted ? job.state === wanted : job.state !== 'done')
    && (!repoPath || job.repoPath === repoPath))
    // Oldest first, the order the board's own columns are sorted in, so an
    // agent describes the board the user is looking at rather than a shuffle.
    .sort((a, b) => String(a.postedAt || '').localeCompare(String(b.postedAt || '')));
  return {
    jobs: jobs.map(jobSummary),
    state: wanted,
    repoName: repoPath ? basename(repoPath) : null,
    // Said out loud by the caller: a board that looks empty because the archive
    // is hidden is different from a board with nothing on it.
    archived: wanted ? 0 : allJobs().filter(job => job.state === 'done').length,
  };
}

// A local job's branch against its base, read off git each time so the
// reviewer sees the branch as it is now: { base, branch, ahead, commits, stat,
// files, insertions, deletions }, or null for any other card.
export async function localDiffForJob(jobId) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job || !isLocalMerge(job) || !job.branchName || !job.baseBranch || job.state === 'done' || job.state === 'todo') return null;
  return localBranchDiff({ repoPath: job.repoPath, base: job.baseBranch, branch: job.branchName });
}

// read_job's card. Sync; a local job's live diff is added by readJobWithDiff.
export function readJobForAgent(jobId) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: `No job with id "${jobId}" — list the board to see the ids.` };
  return {
    job: {
      ...jobSummary(job),
      detail: job.detail || '',
      // Basename only, deliberately — resolveRepoRef reports repos the same
      // way. An absolute repo or worktree path is the layout of the user's
      // disk, and this reply goes to whatever agent called the tool, about
      // every card on the board including other people's.
      branchName: job.branchName || null,
      startedAt: job.startedAt || null,
      prMergedAt: job.prMergedAt || null,
      prClosedAt: job.prClosedAt || null,
      localDiff: null,
      localReason: isLocalJob(job) ? job.localReason || null : null,
      mergeCommit: job.mergeCommit || null,
      localMergedAt: job.localMergedAt || null,
      resultSummary: job.resultSummary || null,
      editedAt: job.editedAt || null,
      lastRunAt: job.lastRunAt || null,
      runCount: job.runCount || 0,
      // Both, and separately: the board keeps them apart because a card can be
      // failing to dispatch AND failing its PR check at once.
      lastError: job.lastError || null,
      prCheckError: job.prCheckError || null,
      pluginNote: job.pluginNote || null,
      // server/auto-continue.js: each "continue" the board typed after a transient API error.
      autoContinues: job.autoContinue?.log || [],
      attachments: (Array.isArray(job.attachments) ? job.attachments : []).map(a => a && a.name).filter(Boolean),
    },
  };
}

// The same edit, asked for by an agent. It refuses ahead of updateJob rather
// than after it so a no-op edit to a dispatched card answers with the rule that
// actually stopped it, not "nothing to change".
//
// Two guards here that the board's own form does not need. A To do card's
// detail IS the next agent's prompt — buildJobPrompt hands it over verbatim to
// an unattended `claude --permission-mode auto` — and every board-dispatched
// agent holds one of these tokens, so an agent working a hostile repo could
// otherwise rewrite a card queued for a different repo and have the board run
// its text. So: an agent may not touch a card another person queued, matching
// the ownership rule ws.js already applies to terminals; and an edit that does
// land says so out loud and leaves its name on the card, because the whole
// hazard is an edit nobody sees. Reading stays board-wide — every browser
// already sees every card — but writing does not.
export function editJobForAgent({ id, title, detail, repo, schedule, once, runAt, model, skills, requiresPr, session, user }, broadcast) {
  const job = allJobs().find(j => j.id === id);
  if (!job) return { error: `No job with id "${id}" — list the board to see the ids.` };
  const gate = editableInPlace(job);
  if (gate) return gate;
  // Null on a single-player board (no users file), on both sides, so this only
  // ever bites once identities exist.
  const asker = user ? user.id : null;
  if (job.postedBy && job.postedBy !== asker) {
    return {
      error: `"${job.title}" was queued by ${job.postedByName || 'someone else'}, so this agent cannot edit it. `
        + 'Ask them, or post a new card.',
    };
  }
  // Agent007's cards carry its trust — its worker asks Agent007, not a person,
  // for permission — and belong to no user, so the check above never fires on
  // them. Only Agent007 rewrites them; a person still can, from the board.
  if (job.postedByBillion && !session?.isBillion) {
    return { error: `"${job.title}" is ${BILLION_NAME}'s card, so only ${BILLION_NAME} can edit it. Ask it with send_message, or post a new card.` };
  }

  const fields = {};
  const changed = [];
  // once: true alone means this card's own schedule, run once.
  const single = onceFields({ schedule: schedule ?? (once === true ? job.schedule : undefined), once, runAt });
  if (single.error) return { error: single.error };
  schedule = single.schedule;
  if (title !== undefined) {
    if (typeof title !== 'string' || !title.trim()) {
      return { error: 'Title must be a non-empty string — omit it to leave the title alone.' };
    }
    if (title.trim() !== job.title) { fields.title = title; changed.push('title'); }
  }
  if (detail !== undefined) {
    if (typeof detail !== 'string') return { error: 'detail must be a string' };
    if (detail.trim() !== (job.detail || '')) { fields.detail = detail; changed.push('detail'); }
  }
  if (repo !== undefined) {
    const resolved = resolveRepoRef(repo);
    if (resolved.error) return { error: resolved.error };
    if (resolved.path !== job.repoPath) { fields.repoPath = resolved.path; changed.push('repo'); }
  }
  if (schedule !== undefined) {
    const bad = scheduleTypeError(schedule);
    if (bad) return { error: bad };
    const text = String(schedule || '').trim();
    // An empty schedule is the way back to a one-time card: without naming the
    // type too, resolveJobType would read "scheduled with no cron" and refuse.
    // The tool exposes no `type` of its own — the schedule is the whole of what
    // a card IS, and two fields that can disagree is a bug waiting to be filed.
    fields.schedule = text;
    fields.type = text ? 'scheduled' : 'one-time';
    if (text !== (job.schedule || '')) changed.push('schedule');
  }
  if (single.runAt !== undefined) {
    fields.runAt = single.runAt;
    changed.push('run_at');
  }
  if (model !== undefined && (model || null) !== (job.model || null)) {
    // updateJob validates it against the card's agent.
    fields.model = model;
    changed.push('model');
  }
  if (skills !== undefined) {
    const families = resolveJobSkills(skills);
    if (families.error) return { error: families.error };
    if (JSON.stringify(families.skills) !== JSON.stringify(job.skills || null)) { fields.skills = families.skills; changed.push('skills'); }
  }
  if (requiresPr !== undefined) {
    if (typeof requiresPr !== 'boolean') return { error: 'requires_pr must be true or false' };
    // Always passed on, so a type change in the same call cannot swap it for
    // the new type's default; only reported when it changes what the card does.
    fields.requiresPr = requiresPr;
    if (requiresPr !== jobRequiresPr(job)) changed.push('requires_pr');
  }

  if (!changed.length) {
    return { error: 'Nothing to change — pass a new title, detail, repo, schedule, run_at, model, skills or requires_pr.' };
  }
  const result = updateJob(job.id, fields, broadcast);
  if (result.error) return result;
  // Stamped before the repaint that carries it to every open board.
  job.editedByAgent = session ? session.name : null;
  job.editedAt = new Date().toISOString();
  if (session && broadcast) {
    broadcast({
      type: 'notification', level: 'info',
      message: `${session.name} edited a job: "${result.job.title}"`,
    });
  }
  return { job: jobSummary(result.job), changed };
}

// The agent's own "I am done". A one-time card moves to Review on this call,
// with its agent and worktree kept. Only the agent the card is linked to may
// finish it, so an agent cannot close out someone else's work.
//
// A card that requires a PR must name one, and it must be the open PR on this
// card's own branch: the link lands on the card, so a made-up or unrelated URL
// would send the reviewer to the wrong place. A card that requires none must
// carry a summary, since that is the whole of what Review has to show.
export async function finishJobForAgent({ session, summary, prUrl }, broadcast, { findPr = findPrForBranch } = {}) {
  const job = session ? allJobs().find(j => j.agentSessionId === session.id) : null;
  if (!job) return { error: 'This agent is not working a job on the board, so there is nothing to finish.' };
  if (summary != null && typeof summary !== 'string') return { error: 'summary must be a string' };
  // Already in Review: someone moved the card by hand, or this is a second
  // finish_job. The agent is right that it is done, so this is a success, and
  // a summary it brings still lands.
  if (job.state === 'review') {
    const note = String(summary || '').trim().slice(0, MAX_DETAIL_LEN);
    let changed = false;
    if (note) { job.resultSummary = note; changed = true; }
    // A local job's worker may have committed review fixes since: the card's
    // diff line follows its branch.
    if (isLocalMerge(job) && job.branchName) {
      const d = await localBranchDiff({ repoPath: job.repoPath, base: job.baseBranch, branch: job.branchName });
      if (d && job.state === 'review') { job.localDiff = { ahead: d.ahead, files: d.files, insertions: d.insertions, deletions: d.deletions }; changed = true; }
    }
    // A PR link that is not the card's: the agent reworked and opened a new
    // PR on the same branch. It is the card's PR of record if it is that
    // branch's open PR, checked the same way as a first finish.
    const norm = u => String(u).trim().replace(/\/+$/, '').toLowerCase();
    if (jobRequiresPr(job) && !isLocalMerge(job) && typeof prUrl === 'string' && prUrl.trim() && (!job.prUrl || norm(prUrl) !== norm(job.prUrl))) {
      const askedBranch = job.branchName;
      const found = await findPr(job.repoPath, askedBranch);
      if (found.pr && norm(found.pr.url) === norm(prUrl) && job.state === 'review' && job.branchName === askedBranch) {
        job.prUrl = found.pr.url;
        job.prNumber = found.pr.number;
        job.prClosedSeenAt = null;
        changed = true;
      }
    }
    if (changed) persist(broadcast);
    return { job: jobSummary(job) };
  }
  if (job.state !== 'in-progress') {
    return { error: `"${job.title}" is in ${STATE_LABELS[job.state] || job.state} already, so there is nothing to finish.` };
  }
  if (prUrl != null && typeof prUrl !== 'string') return { error: 'pr_url must be a string' };
  if (isLocalMerge(job)) return finishLocalJob(job, { session, summary, prUrl }, broadcast);
  const text = String(summary || '').trim().slice(0, MAX_DETAIL_LEN);
  const requiresPr = jobRequiresPr(job);
  // As the prompt names it: the ship skill in the CLI's spelling, or gh.
  const steps = prFinishSteps(job);
  let pr = null;
  if (requiresPr) {
    if (!prUrl || !prUrl.trim()) {
      return { error: `This job requires a pull request — ${steps}, then call finish_job with its URL as pr_url.` };
    }
    const askedBranch = job.branchName;
    const found = await findPr(job.repoPath, askedBranch);
    if (found.error) return { error: `Could not check the pull request — ${found.error}` };
    // Re-validate after the network call, as every other PR path does.
    // A second finish_job (or a move by hand) can put the card in Review during
    // this very lookup; that is the same finish, so it takes the success above.
    if (allJobs().includes(job) && job.state === 'review' && job.branchName === askedBranch) {
      return finishJobForAgent({ session, summary }, broadcast, { findPr });
    }
    if (!allJobs().includes(job) || job.state !== 'in-progress' || job.branchName !== askedBranch) {
      return { error: `"${job.title}" moved while its pull request was being checked, so it was left as it is now.` };
    }
    if (!found.pr) return { error: `There is no open pull request on ${askedBranch} yet — ${steps} first.` };
    const norm = u => String(u).trim().replace(/\/+$/, '').toLowerCase();
    if (norm(prUrl) !== norm(found.pr.url)) {
      return { error: `${prUrl} is not this job's pull request — the open one on ${askedBranch} is ${found.pr.url}.` };
    }
    pr = found.pr;
  } else if (!text) {
    return { error: 'This job needs no pull request, so the summary is its result — pass what you did or found as summary.' };
  }

  job.state = 'review';
  job.reviewAt = new Date().toISOString();
  job.resultSummary = text || null;
  if (pr) {
    job.prUrl = pr.url;
    job.prNumber = pr.number;
  }
  job.lastError = null;
  job.lastErrorAt = null;
  clearPrCheckError(job);
  persist(broadcast);
  requestDispatch();
  if (broadcast) {
    broadcast({
      type: 'notification', level: 'info',
      message: `Job "${job.title}" moved to Review — ${pr ? `PR #${pr.number}` : `${session.name} finished`}`,
    });
  }
  notifyBillion(job);
  return { job: jobSummary(job) };
}

// read_job with a local job's branch read live (localDiffForJob).
export async function readJobWithDiff(jobId) {
  const result = readJobForAgent(jobId);
  if (result.job) result.job.localDiff = await localDiffForJob(jobId);
  return result;
}

// A local job reaches Review with a summary and everything committed on its
// branch: nothing pushed, no PR. Refused, with the card left in In progress,
// while its worktree has changes not committed (new files included: only
// committed work is merged) or its HEAD is off the job's branch.
const listPaths = (files) => (files.length > 5 ? `${files.slice(0, 5).join(', ')} and ${files.length - 5} more` : files.join(', '));
async function finishLocalJob(job, { session, summary, prUrl }, broadcast) {
  if (typeof prUrl === 'string' && prUrl.trim()) {
    return { error: 'This job is local: no pull request and no push. Call finish_job with a summary only.' };
  }
  const text = String(summary || '').trim().slice(0, MAX_DETAIL_LEN);
  if (!text) {
    return { error: 'This job is local, so the summary is what is read before your branch is merged: pass what you changed, the commits, what your review found and fixed, and how you tested it as summary.' };
  }
  const { worktreePath, branchName } = job;
  if (worktreePath && existsSync(worktreePath)) {
    const dirty = await uncommittedFiles(worktreePath);
    if (dirty === null) return { error: 'Not moved to Review: git could not read your worktree. Check `git status`, then call finish_job again.' };
    if (dirty.length) {
      return { error: `Not moved to Review: your worktree has changes that are not committed (${listPaths(dirty)}), and only committed work is merged. Commit the ones the change needs with their tests; delete scratch files, or add build output to .gitignore. Then re-run the fast tests and call finish_job again.` };
    }
    const on = await currentBranch(worktreePath);
    if (branchName && on !== branchName) {
      return { error: `Not moved to Review: you are ${on ? `on ${on}` : 'not on a branch (a detached HEAD, or a rebase under way)'}, not this job's branch ${branchName}, which is the one that is merged. Put your commits on ${branchName}, then call finish_job again.` };
    }
  }
  const diff = await localBranchDiff({ repoPath: job.repoPath, base: job.baseBranch, branch: branchName });
  if (!allJobs().includes(job) || job.state !== 'in-progress' || job.branchName !== branchName) {
    return { error: `"${job.title}" moved while it was being checked, so it was left as it is now.` };
  }
  job.state = 'review';
  job.reviewAt = new Date().toISOString();
  job.resultSummary = text;
  // The card's diff line; read_job reads the branch afresh.
  job.localDiff = diff ? { ahead: diff.ahead, files: diff.files, insertions: diff.insertions, deletions: diff.deletions } : null;
  job.lastError = null;
  job.lastErrorAt = null;
  clearPrCheckError(job);
  persist(broadcast);
  requestDispatch();
  if (broadcast) {
    broadcast({ type: 'notification', level: 'info', message: `Job "${job.title}" moved to Review — ${session.name} finished (local)` });
  }
  notifyBillion(job);
  return { job: jobSummary(job) };
}

// "Branch b, 2 commits ahead of main (+10 −2 in 3 files)", for a local job.
function localDiffText(job) {
  const d = job.localDiff;
  const n = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;
  return `Branch ${job.branchName}${d ? `, ${n(d.ahead, 'commit')} ahead of ${job.baseBranch}${d.files ? ` (+${d.insertions} −${d.deletions} in ${n(d.files, 'file')})` : ''}` : ''}`;
}

// A card Agent007 posted tells Agent007 the moment it lands in Review, so a
// finished result is picked up now rather than at its next wake-up. Agent007
// only: any other agent that posted a card may be mid-conversation with a
// person, and a notice typed into that terminal would be an interruption
// nobody asked for. The summary is a worker's text, so it goes in quoted and
// trimmed; read_job has the whole of it.
const NOTICE_SUMMARY_CHARS = 1500;
export function notifyBillion(job) {
  if (!job.postedByBillion) return false;
  const billion = liveBillion();
  if (!billion) return false;
  const summary = job.resultSummary || '';
  const lines = [
    job.prUrl ? `Pull request: ${job.prUrl}` : null,
    isLocalMerge(job) ? `Local: no pull request. ${localDiffText(job)}. read_job shows its commits and diff stat; merge_job merges it into ${job.baseBranch || 'its base'} here, or close_job sends it back.` : null,
    summary ? `Summary: ${summary.length > NOTICE_SUMMARY_CHARS ? `${summary.slice(0, NOTICE_SUMMARY_CHARS)}… (read_job for the rest)` : summary}` : null,
  ].filter(Boolean);
  return sendNotice(billion, `"${job.title}" (card ${job.id}, ${basename(job.repoPath || '')}) is in Review.`, lines);
}

// Agent007's verdict on one of its own cards in Review (docs/AGENT007.md, part 3),
// and the same verdict from whoever posted a card over HTTP (POST
// /api/jobs/:id/close, `poster` being its posterId and `by` its name).
// Accept files it as Done and retires its agent; send it back returns it to To
// do with the reason added to its detail, so the next worker knows what to fix.
// On one of its own To do cards it drops the card unrun: archived to Finished
// jobs with the note as the reason, as the owner's Archive does.
//
// Only Agent007 or the poster, only its own cards, only from Review: this is
// the owner's "Done" button handed to the one caller that asked for the work,
// not to every agent on the board. A card with a pull request is not accepted
// here — merging it is what files it as Done, and a Done card whose PR never
// merged would claim work shipped that did not.
//
// A refusal on ownership carries forbidden: true, which HTTP answers with 403.
const SENT_BACK_CHARS = 2000;
export async function closeJobForAgent({ session, poster, by, id, accept, note }, broadcast, { killSession } = {}) {
  if (!session?.isBillion && !poster) return { error: 'Only Agent007 can close cards.', forbidden: true };
  const job = allJobs().find(j => j.id === id);
  if (!job) return { error: `No card with id "${id}". list_jobs shows the ids.`, notFound: true };
  const mine = (session?.isBillion && job.postedByBillion) || (poster && job.postedById === poster);
  if (!mine) return { error: `"${job.title}" was not posted by you, so it is not yours to close. Ask the owner.`, forbidden: true };
  const closer = session?.isBillion && job.postedByBillion ? BILLION_NAME : (by || 'its poster');
  const reason = typeof note === 'string' ? note.trim() : '';
  if (job.state === 'todo') {
    if (!accept) return { error: 'A To do card has nothing to send back; close it (accept: true) to archive it.' };
    if (!reason) return { error: 'Say why it is dropped (note): it is the reason the archive keeps.' };
    const result = archiveJob(job.id, { reason, by: closer }, broadcast);
    return result.error ? result : { job: jobSummary(result.job), archived: true };
  }
  if (job.state !== 'review') {
    return { error: `"${job.title}" is in ${STATE_LABELS[job.state] || job.state}; only a card in Review or To do can be closed. Wait for its worker to finish_job, or read_agent_screen to see where it is.` };
  }
  if (merging.has(job.id)) return { error: `"${job.title}" is being merged by merge_job right now; nothing changed.` };
  if (accept) {
    if (job.prUrl) return { error: `"${job.title}" has a pull request (${job.prUrl}). Merge it, or close it to drop the work: either way the board files the card away on its own.` };
    const result = await moveJob(job.id, 'done', broadcast, { killSession });
    return result.error ? result : { job: jobSummary(job), accepted: true };
  }
  if (!reason) return { error: 'Say why it goes back (note): the next worker only knows what the card tells it.' };
  return sendJobBack(job, { closer, reason }, broadcast, { killSession });
}

// A card back to To do with the reason on it, for the next worker. Shared with
// the owner's review notes (server/review.js), which go whole or not at all
// (`whole`): nothing the owner wrote is cut.
export async function sendJobBack(job, { closer, reason, whole = false }, broadcast, { killSession } = {}) {
  if (merging.has(job.id)) return { error: `"${job.title}" is being merged right now; nothing changed.` };
  // The note goes on before the move: once the card is back in To do the
  // dispatcher may hand it out, and the worker must get the reason with it.
  // The PR is kept for the reply, since the move clears it from the card.
  const oldPrUrl = job.prUrl || null;
  const oldDetail = job.detail;
  // The note always fits: it is the old detail that gives way.
  // Capped well short of the card's limit, so the task itself always survives.
  // A local job's branch is kept (its commits were never pushed anywhere), so
  // the next worker is told where the last attempt is.
  const kept = !whole && isLocalMerge(job) && job.branchName ? ` (its branch ${job.branchName} has the last worker's commits)` : '';
  let sentBack = `Sent back by ${closer}: ${reason}${kept}`;
  if (!whole) sentBack = sentBack.slice(0, SENT_BACK_CHARS);
  const room = MAX_DETAIL_LEN - sentBack.length - 2;
  if (whole && (job.detail || '').length > room) {
    return { error: `The notes are ${(job.detail || '').length - room} characters too long for the card, whose details already take ${job.detail.length} of its ${MAX_DETAIL_LEN}. Shorten them, or restart its worker and send them to it.` };
  }
  job.detail = job.detail && room > 0 ? `${job.detail.slice(0, room)}\n\n${sentBack}` : sentBack;
  const result = await moveJob(job.id, 'todo', broadcast, { killSession });
  if (result.error) {
    job.detail = oldDetail;
    return result;
  }
  return { job: jobSummary(job), accepted: false, oldPrUrl };
}

// merge_job: a local job's branch squashed onto its base in the owner's
// checkout, with the card's title as the message, then the card filed as Done
// and its worker retired (its worktree goes, as its content is now on the
// base). Every refusal changes nothing (mergeLocalBranch says which).
//
// Who may: Agent007 on its own cards, the poster over HTTP (POST
// /api/jobs/:id/merge), and the owner from the board (`owner`), as with
// close_job and the board's own Done button.
const merging = new Set();   // card ids merge_job is at work on
export async function mergeLocalJob({ session, poster, owner = false, id }, broadcast, { killSession } = {}) {
  if (!owner && !session?.isBillion && !poster) return { error: 'Only Agent007 can merge cards.', forbidden: true };
  const job = allJobs().find(j => j.id === id);
  if (!job) return { error: `No card with id "${id}". list_jobs shows the ids.`, notFound: true };
  const mine = owner || (session?.isBillion && job.postedByBillion) || (poster && job.postedById === poster);
  if (!mine) return { error: `"${job.title}" was not posted by you, so it is not yours to merge. Ask the owner.`, forbidden: true };
  if (job.prUrl) return { error: `"${job.title}" has a pull request (${job.prUrl}): merge it on GitHub (gh pr merge), and the board files the card away on its own.` };
  if (job.folder === true) return { error: `"${job.title}" is in a plain folder (no git), so there is no branch to merge: its changes are in the folder already. close_job accepts it.` };
  if (!isLocalMerge(job)) {
    return { error: `"${job.title}" is not a local job, so there is nothing to merge here${jobRequiresPr(job) ? ': it ends in a pull request' : ': it ends in a summary; close_job accepts it'}.` };
  }
  if (job.state !== 'review') return { error: `"${job.title}" is in ${STATE_LABELS[job.state] || job.state}: only a local job in Review is merged.` };
  if (merging.has(job.id)) return { error: `"${job.title}" is being merged already.` };
  merging.add(job.id);
  try {
    const branch = job.branchName;
    const base = job.baseBranch || await localBaseBranch(job.repoPath);
    const result = await mergeLocalBranch({
      repoPath: job.repoPath, base, branch, worktreePath: job.worktreePath, message: job.title,
      body: (ahead) => `Squash-merged by Agent 007 from ${branch} (card ${job.id}, ${ahead} commit${ahead === 1 ? '' : 's'}).`,
    });
    if (result.error) return result;
    if (!allJobs().includes(job) || job.state !== 'review' || job.branchName !== branch) {
      return { error: `"${job.title}" changed while it was being merged: ${base} has the merge commit ${result.short}, and the card was left as it is.` };
    }
    job.mergeCommit = result.short;
    job.localMergedAt = new Date().toISOString();
    job.baseBranch = base;
    const moved = await moveJob(job.id, 'done', broadcast, { killSession, landed: { tip: result.tip } });
    if (moved.error) return { error: `${base} has the merge commit ${result.short}, but the card could not be filed: ${moved.error}` };
    if (broadcast) {
      broadcast({ type: 'notification', level: 'info', message: `Job "${job.title}" is done — merged into ${base} (${result.short}). It moved to Finished jobs.` });
    }
    return { job: jobSummary(job), commit: result.short, base, ahead: result.ahead };
  } finally {
    merging.delete(job.id);
  }
}

// A card stops being editable the moment it leaves To do, whoever is asking.
//
// The reasons stack up: its agent was handed the title, detail and attachment
// paths in its prompt at dispatch, so a later edit changes nothing about the
// run and leaves the card describing work nobody was asked to do; repointing
// repoPath misattributes work already under way in a worktree; and flipping an
// in-flight card to a schedule would strand its agent on a card that is never
// dispatched and never moves.
//
// The board's own form has only ever offered Edit on a To do card, so this is
// the rule the interface always implied — now enforced for every door into the
// store rather than trusted to the button not being drawn.
function editableInPlace(job) {
  if (job.state === 'todo') return null;
  const label = STATE_LABELS[job.state] || job.state;
  return {
    error: `"${job.title}" is in ${label}, and only cards still in To do can be edited — `
      + 'its agent has already been handed the card as it stands.',
  };
}

export function updateJob(jobId, fields, broadcast) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: 'Job not found' };
  const gate = editableInPlace(job);
  if (gate) return gate;
  // Everything else that can be refused is checked before anything on the job
  // is touched, or an error reply would leave the card half-edited in memory
  // for the next unrelated persist to write out.
  const plan = planAttachments(job, fields.attachments);
  if (plan?.error) return plan;
  // Refused before anything is written, alongside the attachment plan and the
  // type/schedule pair, for the same reason: an error reply must not leave a
  // half-edited card in memory.
  let mode = null;
  if (fields.permissionMode !== undefined) {
    mode = resolveJobPermissionMode(fields.permissionMode);
    if (mode.error) return { error: mode.error };
  }
  let cli = null;
  if (fields.agent !== undefined) {
    cli = resolveJobAgent(fields.agent);
    if (cli.error) return { error: cli.error };
  }
  // Checked against the agent the card will have. A card switched to another
  // CLI with no model named drops its old one, which belongs to the old CLI.
  const nextAgent = cli ? cli.agent : jobAgent(job);
  let chosen = null;
  if (fields.model !== undefined) {
    chosen = resolveJobModel(fields.model, nextAgent, availableModels());
    if (chosen.error) return { error: chosen.error };
  } else if (nextAgent !== jobAgent(job)) {
    chosen = { model: null };
  }
  // Type and schedule move together: "scheduled with no cron" and "one-time
  // carrying a cron" are both incoherent, so they are resolved as a pair and
  // rejected as a pair.
  let families = null;
  if (fields.skills !== undefined) {
    families = resolveJobSkills(fields.skills);
    if (families.error) return { error: families.error };
  }
  let resolved = null;
  let changes = false;
  if (fields.type !== undefined || fields.schedule !== undefined) {
    resolved = resolveJobType({
      type: fields.type !== undefined ? fields.type : jobType(job),
      schedule: fields.schedule !== undefined ? fields.schedule : job.schedule,
    });
    if (resolved.error) return { error: resolved.error };
    changes = resolved.type !== jobType(job)
      || (resolved.schedule || null) !== (job.schedule || null);
  }
  // A start time: a string sets it (a one-time job only), null or '' clears
  // it, so the card goes as soon as it can. Left out: unchanged.
  const endsScheduled = resolved ? resolved.type === 'scheduled' : isScheduled(job);
  let start = null;
  if (fields.runAt != null && fields.runAt !== '') {
    if (endsScheduled) return { error: 'Pass schedule or run_at, not both: a job with run_at runs once, at that time.' };
    start = parseRunAt(fields.runAt);
    if (start.error) return { error: start.error };
  }
  // The disk write is the last thing that can fail, and it happens before the
  // first field changes.
  const written = plan ? applyAttachments(job, plan) : null;
  if (written?.error) return written;
  if (written) job.attachments = written.attachments;
  if (typeof fields.title === 'string' && fields.title.trim()) job.title = fields.title.trim().slice(0, MAX_TITLE_LEN);
  if (typeof fields.detail === 'string') job.detail = fields.detail.trim().slice(0, MAX_DETAIL_LEN);
  if (fields.repoPath) { job.repoPath = fields.repoPath; if (job.state === 'todo') noteFolder(job); }
  if (mode) job.permissionMode = mode.permissionMode;
  if (cli) job.agent = cli.agent;
  if (chosen) job.model = chosen.model;
  if (families) job.skills = families.skills;
  const typeChanged = !!resolved && resolved.type !== jobType(job);
  if (resolved) {
    job.type = resolved.type;
    // A run turned into a schedule is no longer that schedule's run; left
    // linked, it would sit in To do and hold its parent off for good.
    if (typeChanged && resolved.type === 'scheduled') delete job.scheduleId;
    job.schedule = resolved.schedule;
    // Recompute only on a real change: the old due time belongs to the old
    // cron, but a save that merely retitled the card must not re-arm an
    // overdue schedule and eat the firing that was about to happen.
    if (changes) job.nextRunAt = resolved.schedule ? nextCronIso(resolved.schedule) : null;
  }
  // A type change without an explicit choice takes the new type's default
  // (see jobRequiresPr), so a schedule turned one-time does not silently keep
  // a no-PR setting that only ever meant "its runs".
  if (typeof fields.requiresPr === 'boolean') job.requiresPr = fields.requiresPr;
  else if (typeChanged) job.requiresPr = defaultRequiresPr(job.type);
  if (start) job.runAt = start.runAt;
  else if (fields.runAt !== undefined || isScheduled(job)) job.runAt = null;
  persist(broadcast);
  return { job };
}

// --- Archiving ---
//
// Files a To do card away as finished without running it: a one-date schedule
// a restart finds spent
// (retireSpentSchedules), Agent007's close_job on a To do card and the owner's
// Archive. Never a
// delete: the card goes to the Finished archive with the reason on it, and its
// files and run history stay. Only from To do, where no agent is attached.
export function archiveJob(jobId, { reason, by } = {}, broadcast) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: 'Job not found' };
  if (job.state !== 'todo') {
    return { error: `"${job.title}" is in ${STATE_LABELS[job.state] || job.state}; only a To do card can be archived.` };
  }
  const now = new Date().toISOString();
  job.state = 'done';
  job.doneAt = now;
  job.archivedAt = now;
  job.archivedBy = by || null;
  job.archivedReason = String(reason || '').trim().slice(0, ARCHIVE_REASON_CHARS) || null;
  job.nextRunAt = null;
  job.holdUntil = null;
  persist(broadcast);
  return { job };
}
const ARCHIVE_REASON_CHARS = 500;

// On a server start: archive every one-date schedule ("0 10 24 9 *") that has
// already run, and log which, so cards written before `once` existed stop
// sitting in To do showing next year's date.
export function retireSpentSchedules(broadcast, { log = console.log } = {}) {
  const spent = spentOneDateSchedules(allJobs());
  for (const job of spent) {
    archiveJob(job.id, { reason: `One-date schedule (${job.schedule}) that has already run: archived on restart`, by: 'Agent 007' }, broadcast);
    log(`  Archived one-date schedule "${job.title}" (${job.id}, ${job.schedule}): it has already run`);
  }
  return spent;
}

// On a server start: a once schedule still waiting to fire becomes what a
// scheduled job is now, one one-time card with runAt at its due time. Same id,
// so everything that names the card still finds it; everything else it
// carries (title, detail, repo, agent, model, attachments, permission mode,
// poster) is untouched. Archived ones, and run cards one already posted, are
// left as they are.
export function convertOnceSchedules(broadcast, { log = console.log } = {}) {
  const pending = allJobs().filter(isPendingOnceSchedule);
  for (const job of pending) {
    const cron = job.schedule;
    // Frozen first: the type's default would otherwise flip with the type.
    job.requiresPr = jobRequiresPr(job);
    job.runAt = job.nextRunAt || (cron ? nextCronIso(cron) : null);
    job.type = 'one-time';
    job.schedule = null;
    job.nextRunAt = null;
    // Resuming re-arms a schedule from now; on this card there is nothing to
    // re-arm, so a paused one would only ever be stuck.
    job.paused = false;
    for (const k of ['once', 'lastScheduleObservation', 'lastSkipAt', 'lastSkipReason']) delete job[k];
    log(`  Converted once schedule "${job.title}" (${job.id}, ${cron}) to a one-time job starting ${job.runAt ? new Date(job.runAt).toLocaleString() : 'now'}`);
  }
  if (pending.length) persist(broadcast);
  return pending;
}

// Pause / resume. Deliberately NOT routed through updateJob: that gate refuses
// any edit to a card past To do because the agent has already been handed the
// card's text, and pause changes no text — it only decides whether the NEXT
// firing goes out. So a schedule can be stopped while its current run is still
// going, which is exactly when someone reaches for it.
//
// Resuming re-arms from now rather than leaving a due time that went by during
// the pause: an overdue nextRunAt would dispatch on the very next scan, so a
// card resumed after a week off would fire immediately, which is the backlog
// replay the board avoids everywhere else.
export function setJobPaused(jobId, paused, broadcast) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: 'Job not found' };
  const next = !!paused;
  if (job.paused === next) return { job };
  job.paused = next;
  if (!next && job.schedule) job.nextRunAt = nextCronIso(job.schedule);
  persist(broadcast);
  if (!next) requestDispatch();
  return { job };
}

// "Dispatch now" on a held card, "Run now" on a scheduled one: lift the
// requeue hold and the start time so the next pass takes it.
export function releaseJobHold(jobId, broadcast) {
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: 'Job not found' };
  job.holdUntil = null;
  job.runAt = null;
  persist(broadcast);
  requestDispatch();
  return { job };
}

// Deleting a card retires its agent, for the same reason requeueing does:
// otherwise the agent keeps running with nothing pointing at it, stops counting
// toward the per-repo cap, and is never cleaned up. removeWorktree still
// protects the work — dirty or unpushed changes become an orphan.
export async function deleteJob(jobId, broadcast, { killSession } = {}) {
  const jobs = allJobs();
  const idx = jobs.findIndex(j => j.id === jobId);
  if (idx === -1) return { error: 'Job not found' };
  const [removed] = jobs.splice(idx, 1);
  persist(broadcast);
  requestDispatch();
  // After persist, so a file the OS will not let go of (open in a browser tab
  // on Windows) cannot leave a card that is gone from memory but back on the
  // next restart. The id is checked the same way a path is: it too is
  // config.json text.
  const dir = attachmentDir(removed.id);
  if (insideAttachments(dir)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (err) {
      console.error(`Failed to remove attachments for deleted job "${removed.title}":`, err.message);
    }
  }
  // With the card gone, nothing else would ever retire its agent. An exited
  // one too — its session entry and worktree are just as stranded, and
  // killSession copes with a dead process.
  const sessionId = removed.agentSessionId;
  if (sessionId && killSession && sessions.get(sessionId)) {
    try {
      await killSession(sessionId);
    } catch (err) {
      console.error(`Failed to close agent for deleted job "${removed.title}":`, err.message);
    }
  }
  return { job: removed };
}

// Manual move (the buttons on a card). Permissive everywhere the card is still
// on the board, because automatic transitions can be wrong and the user should
// have the last word — with one exception, below: done is terminal.
//
// Moving back to To do also RETIRES the job's agent. Unlinking it without
// killing it left a running agent that no job pointed at: it no longer counted
// toward the per-repo cap, so the board would dispatch a replacement alongside
// it, and repeating the move walks straight past the cap. removeWorktree still
// protects the work: uncommitted or unpushed changes become an orphan rather
// than being deleted.
// discardChanges: only for a caller that knows the worktree is scratch (a
// superseded run, whose result is its summary); unpushed commits stay protected.
// landed: { tip } of a local job merge_job just merged, so its worktree goes
// though the unpushed test cannot see the squash (removeWorktree).
export async function moveJob(jobId, state, broadcast, { killSession, findPr = findPrForBranch, discardChanges = false, landed = null } = {}) {
  if (!JOB_STATES.includes(state)) return { error: `Unknown state "${state}"` };
  const job = allJobs().find(j => j.id === jobId);
  if (!job) return { error: 'Job not found' };
  // Done is terminal. A finished card is the record of work that shipped, and
  // the only thing that can happen to it is deletion.
  //
  // It is enforced here and not just in the UI because letting a card back onto
  // the board could not be made safe. The card keeps the PR that finished it,
  // and reviewAt is the sweep's time floor, so a job walked back to In progress
  // carried a spent PR of record into its new attempt: checkMergedPullRequests
  // re-matched that same old merge on the very next scan and filed the card
  // away again — killing whatever agent had been re-adopted on the branch,
  // because finishing retires one. Clearing those fields would
  // just trade that for a card whose history is gone. Work that follows a
  // merged PR is a new job, and the archive keeps the old one to point at.
  if (job.state === 'done') {
    return { error: 'That job is finished — post a new job for follow-up work, or delete this card' };
  }
  // A schedule is never dispatched, so it has nowhere to move: its runs are
  // the cards that cross the board. The UI offers it no moves; the raw
  // message has to be refused too.
  if (isScheduled(job)) {
    return { error: 'A schedule stays in To do — its runs are the cards that move. Pause or delete it instead.' };
  }
  // A job with no branch has never been dispatched, so nothing can move it out
  // of in-progress again: the dispatcher only looks at todo, and the PR watcher
  // only at jobs with a branch. Accepting the move would strand it forever.
  if (state === 'in-progress' && !job.branchName) {
    return { error: 'That job has never been dispatched — leave it in To do so the board can pick it up' };
  }
  // Two moves retire the agent: back to To do, and to Done. Review keeps it —
  // the work is finished, the agent idles at its prompt, and it is right there
  // if the review turns up something to fix. The per-repo cap only counts In
  // progress, so a kept Review agent does not hold a slot.
  //
  // To do retires it because the next dispatch spawns a fresh one. Done retires
  // it, worktree and all, because a finished card is off the board and nothing
  // visible would point at an agent left running.
  const retiringSessionId = state === 'todo' || state === 'done' ? job.agentSessionId : null;
  // Captured before To do clears them, for the orphan release at the end.
  const attempt = { branchName: job.branchName, repoPath: job.repoPath, worktreePath: job.worktreePath };
  const fromState = job.state;
  job.state = state;
  if (state === 'todo') {
    job.agentSessionId = null;
    job.agentName = null;
    job.startedAt = null;
    job.branchName = null;
    job.worktreePath = null;
    job.prUrl = null;
    job.prNumber = null;
    job.prNudgedUrl = null;     // the last attempt's PR
    job.prNudgedAt = null;
    job.reviewAt = null;
    job.resultSummary = null;   // the last attempt's result, not this one's
    job.localDiff = null;       // and so is a local job's branch
    // Coming BACK to To do: held so its text can be edited before re-dispatch.
    if (fromState !== 'todo') {
      job.holdUntil = new Date(Date.now() + REQUEUE_HOLD_MS).toISOString();
      // The interval tick may be minutes away; wake the dispatcher when it lifts.
      setTimeout(requestDispatch, REQUEUE_HOLD_MS + 100).unref?.();
    }
  }
  // Restamped when the work comes back from In progress: a run sent back for a
  // follow-up is the newest result again (see supersededRuns).
  // Only on a card that needs no PR: on one that does, reviewAt is also the
  // merge sweep's time floor, which must not move past a merge.
  if (state === 'review' && (!job.reviewAt || (fromState === 'in-progress' && !jobRequiresPr(job)))) job.reviewAt = new Date().toISOString();
  // Stamped on arrival, and never cleared, because nothing leaves done. A job
  // finished by hand gets a doneAt but no prMergedAt: the board is recording
  // that the USER called it finished, which is not a claim about GitHub.
  if (state === 'done') {
    job.doneAt = new Date().toISOString();
    clearAttachments(job);
  }
  // The note explaining why the board could not check this job's PR describes an
  // attempt the user is now overriding by hand, so it must not survive the move:
  // not onto a fresh To do card, where it would report a failure against work
  // that has not been tried yet, and not into the archive, where it would still
  // be telling the user to move the card by hand. The Review case is handled
  // below, where a successful lookup clears it too.
  if (state !== 'review') {
    clearPrCheckError(job);
    job.prClosedSeenAt = null;   // a closed reading is about this stay in Review only
    job.ciNotifiedKey = null;    // and so is the CI notice
  }
  // A manual move means "the PR was opened outside the board". Look it up, or
  // the card sits in Review with no link to the thing it produced — nothing
  // else backfills it, since the watcher only examines in-progress jobs.
  if (state === 'review' && jobRequiresPr(job) && !isLocalJob(job) && !job.prNumber && job.branchName) {
    // Best-effort: a lookup that fails must not abandon the move half-applied,
    // with the state changed in memory but never persisted and the agent never
    // retired. The card just goes without its link, as it did before.
    try {
      const { pr } = await findPr(job.repoPath, job.branchName);
      // Re-check before writing: findPr is a network call, and a concurrent
      // requeue during it would otherwise leave a To do card carrying PR links
      // for an attempt that no longer exists.
      if (pr && job.state === 'review' && allJobs().includes(job)) {
        job.prUrl = pr.url;
        job.prNumber = pr.number;
        job.lastError = null;
        job.lastErrorAt = null;
        // The PR is in hand, so any earlier "cannot check" note is obsolete.
        job.prCheckError = null;
        job.prCheckErrorAt = null;
      }
    } catch (err) {
      console.error(`PR lookup failed while moving "${job.title}" to review:`, err.message);
    }
  }
  // Persist and repaint before the kill so the card moves immediately; the kill
  // then emits its own session-ended and orphan notifications.
  persist(broadcast);
  // Back in To do, or a slot freed by leaving In progress.
  if (state === 'todo' || fromState === 'in-progress') requestDispatch();
  if (retiringSessionId && killSession) {
    const session = sessions.get(retiringSessionId);
    // An exited one too: its CLI quit (a crash, an update, /exit) but its tab,
    // worktree and saved session are all still there, and a restart would
    // bring it back as an orphan of a card that has moved on.
    if (session) {
      try {
        logWorkerClosed(session, job);
        // An exited worker never throws its files away: a CLI that died
        // mid-run may hold work its summary does not.
        await killSession(retiringSessionId, { discardChanges: discardChanges && !session.exited, ...(landed ? { landed } : {}) });
        // Only after it succeeded: a failed kill leaves the agent running, and
        // the card must keep pointing at it rather than become unreachable.
        if (job.agentSessionId === retiringSessionId) {
          job.agentSessionId = null;
          persist(broadcast);
        }
      } catch (err) {
        console.error(`Failed to close agent for job "${job.title}":`, err.message);
      }
    } else if (job.agentSessionId === retiringSessionId) {
      // Nothing to close — the session already went. Drop the link anyway, or
      // the card keeps a dead id, which is how a stale link outlived a restart
      // and resolved to an unrelated agent in the next process generation.
      job.agentSessionId = null;
      persist(broadcast);
    }
  }
  if (state === 'done' || state === 'todo') await releaseOrphanedWorktree(attempt, broadcast, { discardChanges, landed });
  return { job };
}

// A repo taken off the list: its In progress cards go back to To do, where they
// wait (availableRepos skips an unlisted repo) with a note saying why, rather
// than into the archive, which cannot be undone. The caller has already closed
// the workers, so this only unlinks them. Scheduled cards are left alone.
export async function returnJobsOfRemovedRepo(repoPath, broadcast, { killSession } = {}) {
  const moved = [];
  for (const job of allJobs().filter(j => j.repoPath === repoPath && j.state === 'in-progress' && !isScheduled(j))) {
    const { error } = await moveJob(job.id, 'todo', broadcast, { killSession, discardChanges: true });
    if (error) continue;
    job.lastError = 'repo removed from Agent 007';
    job.lastErrorAt = new Date().toISOString();
    moved.push(job);
  }
  if (moved.length) { persist(broadcast); }
  return moved;
}

// A restart kills every agent, and a kept agent's worktree comes back as an
// orphan record rather than a session. A card that reaches Done (or goes back
// to To do) before anyone re-adopts it has no agent to retire, so the worktree
// is released through that orphan instead — the same removeWorktree killSession uses, so
// unpushed or dirty work still stays behind as the orphan.
async function releaseOrphanedWorktree({ branchName, repoPath, worktreePath }, broadcast, { discardChanges = false, landed = null } = {}) {
  if (!branchName) return false;
  // By worktree path when the card recorded one: a schedule's runs share a
  // title, so a later run can reuse an earlier one's branch name.
  const entry = [...orphans.values()].find(o => o.repoPath === repoPath
    && (worktreePath ? o.worktreePath === worktreePath : o.branchName === branchName));
  if (!entry || adoptingOrphans.has(entry.id)) return false;
  // Held for the whole removal, which is several awaited git calls: a re-adopt
  // clicked in that window would spawn an agent in a worktree about to go.
  adoptingOrphans.add(entry.id);
  let orphaned;
  try {
    ({ orphaned } = await removeWorktree(entry, { discardChanges, landed }));
  } finally {
    adoptingOrphans.delete(entry.id);
  }
  if (orphaned) return false;
  codenamePool.recycle(entry.name);
  if (entry.worktreePath) codenamePool.recycle(basename(entry.worktreePath)); // differs after a rename
  orphans.delete(entry.id);
  syncOrphansToConfig(broadcast);
  if (broadcast) broadcast({ type: 'orphans-list', orphans: [...orphans.values()] });
  return true;
}

// An "unpushed" orphan left by an older build (or a stale remote-tracking ref)
// may be fully on the remote by now, or squash-merged into the base branch
// with its remote branch deleted. Re-check each one at startup through the
// same release path, so removeWorktree's rules decide: dirty stays, and a
// commit counts as safe only on the remote branch at the same SHA or with its
// content in origin/<base>. Idempotent: a kept one is simply kept again. A
// card still in progress or in Review may want its agent re-adopted, so its
// orphan is left alone.
export async function releasePushedOrphans(broadcast) {
  let released = 0;
  for (const entry of [...orphans.values()]) {
    if (entry.reason !== 'unpushed' || findJobForBranch(entry)) continue;
    if (await releaseOrphanedWorktree(entry, broadcast)) released++;
  }
  return released;
}

export function updateSettings(fields, broadcast) {
  const settings = boardSettings();
  // Starting the board, or raising its cap, makes room right away.
  const before = { running: settings.running, maxPerRepo: settings.maxPerRepo, maxWorkers: maxWorkersSetting(settings) };
  if (typeof fields.running === 'boolean') settings.running = fields.running;
  if (Number.isFinite(fields.maxPerRepo)) settings.maxPerRepo = Math.max(1, Math.min(10, Math.floor(fields.maxPerRepo)));
  if (Number.isFinite(fields.maxWorkers)) settings.maxWorkers = Math.max(1, Math.min(MAX_WORKERS_LIMIT, Math.floor(fields.maxWorkers)));
  if (Number.isFinite(fields.intervalMs)) settings.intervalMs = Math.max(30_000, Math.min(60 * 60_000, Math.floor(fields.intervalMs)));
  // Allowlisted: this value is interpolated into the agent's command line.
  // A valid one is also the only thing that ever sets permissionModeChosen —
  // that flag is what tells the stored mode apart from one nobody picked.
  if (isValidPermissionMode(fields.permissionMode)) {
    settings.permissionMode = fields.permissionMode;
    settings.permissionModeChosen = true;
  }
  persist(broadcast);
  if (settings.running && (!before.running || settings.maxPerRepo > before.maxPerRepo
    || maxWorkersSetting(settings) > before.maxWorkers)) requestDispatch();
  return { settings };
}

// --- Dispatch ---

function liveSessionIds() {
  const live = new Set();
  for (const [id, s] of sessions) if (!s.exited || s.accountRotating) live.add(id);
  return live;
}

// Whether the board's cap is already full in this repo. A re-spawned worker
// counts like a dispatched one once relinkSessionToJob ties it to its card.
//
// A plain folder (no git) takes one agent at a time, the board's or one
// started by hand: they would all edit the same files. Its cards wait in To do.
// `except`: the session just spawned for the card being checked, not yet on it.
export function repoAtCap(repoPath, { except = null } = {}) {
  const inFlight = countInFlightByRepo(allJobs(), liveSessionIds()).get(repoPath) || 0;
  if (isFolderProject(repoPath)) return inFlight >= 1 || !!folderBusy(repoPath, { except });
  return inFlight >= boardSettings().maxPerRepo;
}

// Board workers at work right now, across every repo.
export function runningWorkers() {
  return countInFlight(allJobs(), liveSessionIds());
}

// The board-wide limit as it stands: config's maxWorkers, lowered by the
// memory reading (the last one taken, or `memory` when the caller just read
// one), with the number running and why nothing more starts, if it doesn't.
export function boardGate(memory = lastMemoryStatus()) {
  return dispatchGate({ maxWorkers: maxWorkersSetting(boardSettings()), running: runningWorkers(), memory: memory || undefined });
}

// Whether the board may start one more worker anywhere. respawnBoardWorkers
// and Agent007's respawn_agent ask this as well as repoAtCap.
export function boardAtCap(memory) {
  return boardGate(memory).room === 0;
}

// Repos we can actually spawn into right now. A repo removed from the sidebar
// (or whose directory has gone missing) leaves its jobs queued rather than
// failing them — the path may well come back.
function availableRepos() {
  const set = new Set();
  for (const repo of config.repos) if (existsSync(repo.path)) set.add(repo.path);
  return set;
}

// `onSessionCreated` publishes the new session to clients. It is injected
// rather than imported: ws.js already imports this module, so reaching back for
// sessionPayload() here would close a cycle. Without it a board agent would run
// invisibly — a PTY with no tab, which is precisely the thing the user must be
// able to reach to answer a question.
export async function dispatchOnce(createSession, broadcast, { onSessionCreated, killSession, memory = memoryStatus, detectLocal = isLocalRepo } = {}) {
  // Snapshot the queue, not reservations: a failed spawn must leave room for
  // the next card in this pass. A finite snapshot also tries each card at most
  // once, even if it fails or is edited while its spawn is in flight.
  const candidates = selectDispatchableJobs(allJobs(), {
    maxPerRepo: Infinity,
    availableRepos: availableRepos(),
    liveSessionIds: liveSessionIds(),
  });
  const dispatched = [];
  const blockedRepos = new Set();
  let attempted = false;
  // Read once a pass, and only when there is something to start: the
  // board-wide limit and the memory gate (lib/memory.js).
  const reading = candidates.length ? await Promise.resolve().then(() => memory()).catch(() => null) : null;
  if (reading) logMemoryLevel(boardGate(reading));
  let marked = false;
  for (const job of candidates) {
    // Earlier awaits can change both eligibility and live capacity.
    if (!allJobs().includes(job) || job.state !== 'todo' || isScheduled(job)
      || !isJobDue(job) || !availableRepos().has(job.repoPath)
      || repoAtCap(job.repoPath) || blockedRepos.has(job.repoPath)) continue;
    // Board-wide: no room, so this card and every one after it waits. Each
    // keeps its place in the queue; one held for memory says so on its card.
    const gate = boardGate(reading);
    if (!gate.room) {
      for (const waiting of candidates.slice(candidates.indexOf(job))) {
        if (waiting.state === 'todo' && allJobs().includes(waiting)) marked = noteMemoryWait(waiting, gate) || marked;
      }
      if (gate.memoryHeld || gate.level === 'critical') retryAfterMemory();
      break;
    }
    marked = noteMemoryWait(job, null) || marked;
    attempted = true;
    // Local or GitHub, decided now for this attempt (isLocalRepo) and kept on
    // the card: the prompt is built from it. One that could not be told (gh
    // offline) stays a GitHub job, so a passing hiccup never turns one local.
    // A plain folder (no git) has neither: its worker works in the folder.
    const detectedRepo = job.repoPath;
    // From the saved kind. createSession's addRepo checks it again; a spawn
    // that came out the other kind (a folder git-init-ed since, or a repo
    // whose .git went) is dropped by the recheck below and goes out again,
    // with the prompt for its new kind, on the next pass.
    noteFolder(job);
    const mode = job.folder ? null : await detectLocal(detectedRepo);
    const base = mode?.local ? await localBaseBranch(detectedRepo) : null;
    // Repointed meanwhile: the answer is about another repo; the next pass asks again.
    if (!allJobs().includes(job) || job.state !== 'todo' || job.repoPath !== detectedRepo) continue;
    job.local = !!mode?.local;
    job.localReason = mode?.local ? mode.reason || null : null;
    job.baseBranch = base;
    // Read now, not when the card was posted: the prompt names /ship or gh
    // from it, and a skill installed since must count.
    noteShipSkill(job);
    const command = buildJobCommand(job, { permissionMode: boardModeFor(jobAgent(job)) });
    // Kept so the recheck below can tell whether the card still dispatches
    // into the same repo as the session it is about to be handed.
    const spawnedRepo = job.repoPath;
    // Branch named after the job, not a cocktail, so `git branch` reads like
    // the board. Two jobs can share a title, so collisions take a unique suffix
    // rather than failing the dispatch.
    const branch = branchSlugFromTitle(job.title);
    // spawnedBy:'board' rides along on the session so the client can open the
    // tab WITHOUT stealing focus. An unattended dispatcher yanking the user out
    // of whatever they are typing every few minutes would be unusable.
    const result = await createSession(command, null, job.repoPath, branch, job.postedBy || null, {
      spawnedBy: 'board', jobId: job.id, branchSuffixOnCollision: true,
      // A local job branches from its local base, with no fetch and no GitHub account.
      local: job.local === true, startPoint: job.local && base ? base : null,
      // Agent007's cards ask Agent007 before they ask a person (part 4).
      approvalsToBillion: job.postedByBillion === true,
      skills: jobSkillFamilies(job, jobRequiresPr(job)),
      // Where in the command a failed setup is told (server/project-setup.js).
      prompt: buildJobPrompt(job),
    });
    // A plain folder someone started an agent in meanwhile: the card waits.
    if (result.folderBusy) continue;
    if (result.error) {
      // Surface the failure on the card and leave it in To do; the next tick
      // retries. A broken repo shows a visible reason instead of a job that
      // silently never starts.
      job.lastError = result.error;
      job.lastErrorAt = new Date().toISOString();
      if (broadcast) broadcast({ type: 'notification', level: 'error', message: `Job "${job.title}" could not start: ${result.error}` });
      continue;
    }
    const session = result.session;

    // Re-validate before claiming the job. createSession takes seconds (addRepo
    // + `git worktree add` + a PTY spawn) and WebSocket handlers run during it,
    // so the job may have been deleted, requeued or moved while we waited.
    // Writing state onto a job that is gone would leave the agent running with
    // no card pointing at it: invisible to the board, uncounted by the cap, and
    // never cleaned up. The scan guard does not cover this — it serialises
    // scans against each other, not against the user.
    //
    // The argv is rechecked on the same terms — rebuilt from the card as it
    // is now (boardSettings() re-read, so a board retuned mid-tick counts too)
    // and compared with the one actually spawned. That covers everything the
    // argv is made of at once: permission mode, which CLI, the prompt (title,
    // detail, attachments) — so a card tightened, switched or rewritten while
    // its agent spawned cannot be claimed by a process running the old text
    // under a mode neither it nor the board still says. The repo is checked
    // the same way, since it is not in the argv but is where the worktree
    // was just made. Abandoning the spawn hands it the same remedy every
    // other change in this window gets: the card stays in To do and the next
    // tick dispatches it again, as it now reads.
    // A card turned into a schedule during the spawn builds the same argv (the
    // prompt no longer depends on the type), so the type is checked outright:
    // a schedule claimed as In progress could never move again.
    const stillQueued = allJobs().includes(job) && job.state === 'todo' && !isScheduled(job)
      && buildJobCommand(job, { permissionMode: boardModeFor(jobAgent(job)) }) === command
      && job.repoPath === spawnedRepo && !!session.folder === !!job.folder && isJobDue(job)
      && availableRepos().has(spawnedRepo) && !repoAtCap(spawnedRepo, { except: session.id }) && !boardAtCap(reading);
    if (!stillQueued) {
      let cleaned = false;
      if (killSession) {
        try { await killSession(session.id); cleaned = true; } catch (err) {
          console.error(`Failed to clean up agent for vanished job "${job.title}":`, err.message);
        }
      }
      // An unclaimed worker may still be alive when cleanup is unavailable or
      // fails. Do not fill its slot with another worker in this pass.
      if (!cleaned) blockedRepos.add(spawnedRepo);
      continue;
    }

    if (onSessionCreated) onSessionCreated(session);
    job.delayedByMemoryAt = null;
    job.state = 'in-progress';
    job.agentSessionId = session.id;
    job.agentName = session.name;
    job.startedAt = new Date().toISOString();
    job.branchName = session.branchName;
    job.worktreePath = session.worktreePath;
    job.setupFailed = session.setupFailed || null;
    job.lastError = null;
    job.lastErrorAt = null;
    job.holdUntil = null;
    // Its start time has come: a card sent back to To do goes straight out.
    job.runAt = null;
    // A plugin the card names that this machine lacks: the agent runs without it.
    job.pluginNote = jobAgent(job) === 'claude' ? missingPluginsNote(missingPlugins(jobSkillFamilies(job, jobRequiresPr(job)))) : null;
    noteGithubRemote(job, broadcast);

    dispatched.push({ job, session });
  }
  if (attempted || marked) persist(broadcast);
  return dispatched;
}

// A queued card the memory gate holds back says so ("delayed by memory"),
// from the first pass that held it until it starts or the gate lets it be.
// Returns whether the card changed, so a pass persists only when one did.
let loggedMemoryLevel = 'ok';
function logMemoryLevel(gate) {
  const level = gate?.level || 'ok';
  if (level === loggedMemoryLevel) return;
  loggedMemoryLevel = level;
  console.log(level === 'ok' ? 'Job board: memory recovered, workers start again'
    : `Job board: memory ${level} (${gate.reasons.join(', ')}), at most ${gate.cap} of ${gate.maxWorkers} workers`);
}

function noteMemoryWait(job, gate) {
  const held = !!gate && (gate.memoryHeld || gate.level === 'critical');
  if (held && !job.delayedByMemoryAt) { job.delayedByMemoryAt = new Date().toISOString(); return true; }
  if (!held && job.delayedByMemoryAt) { job.delayedByMemoryAt = null; return true; }
  return false;
}

// Memory frees up without any event the board hears, so a pass held by it
// looks again after a minute rather than at the next scan, five away.
export const MEMORY_RETRY_MS = 60_000;
let memoryRetryTimer = null;
function retryAfterMemory() {
  if (memoryRetryTimer) return;
  memoryRetryTimer = setTimeout(() => { memoryRetryTimer = null; requestDispatch(); }, MEMORY_RETRY_MS);
  memoryRetryTimer.unref?.();
}

// Reconnect a re-adopted orphan to the job it was working on.
//
// A server restart clears every job's agentSessionId, because those sessions
// are gone. Re-adopting the orphan brings the agent back, but nothing tied it
// to its card: the job stayed "agent gone" while the agent was demonstrably
// alive and working, it never counted toward the per-repo cap again (so the
// board would dispatch a replacement alongside it), and when its PR appeared
// the board could not retire it or release its worktree.
//
// The branch is the link. It is created per job, never reused while it exists,
// and survives the restart on both the orphan record and the job — the one
// identifier that outlives the session.
//
// findJobForBranch is that link on its own: the card an agent on this branch
// belongs to, or null. relinkSessionToJob below ties the session to it, and
// resumeCommandForOrphan reads the card's agent through the same lookup before
// the spawn, so the two cannot disagree about which card the orphan came from.
// A record that saved its card's id (jobId) picks that card when two share the
// branch; the branch alone still decides for older records.
export function findJobForBranch({ repoPath, branchName, jobId }) {
  if (!branchName) return null;
  // in-progress OR review: a job can reach review while its link is null (the
  // PR was found after a restart, so there was no session to retire), and the
  // agent re-adopted afterwards still belongs to that card.
  const matches = allJobs().filter(j =>
    j.branchName === branchName
    && j.repoPath === repoPath
    && (j.state === 'in-progress' || j.state === 'review')
    // Never steal a job that already has a live agent. A link to a session
    // that is gone or exited is not one: an agent closed by hand or crashed
    // leaves its id behind, and re-adopting it must still reach the card.
    && (!j.agentSessionId || !sessions.get(j.agentSessionId) || sessions.get(j.agentSessionId).exited),
  );
  // Prefer work still in flight: if an old review job and a new in-progress job
  // share a branch, the agent belongs to the one that is not finished.
  return (jobId && matches.find(j => j.id === jobId))
    || matches.find(j => j.state === 'in-progress') || matches[0] || null;
}

// What re-adopting an orphan should run. The orphan record says which CLI the
// session ran when it was orphaned by a restart or a close. One written before
// that was noted, or discovered from a bare worktree on disk, carries no such
// note, so its job card, matched on the branch, is the next witness; a manually
// spawned agent has no card either, so the transcripts the CLIs leave under
// their own homes are the last. With none of those it is Claude Code, the
// board's own default — the same guess as before the note existed.
//
// When the card is known its permission mode rides along too: the resumed
// session should run under the sandbox it was dispatched with, not the CLI's
// default. A hand-spawned orphan has no card; its record's `permissionFlags`
// (what it was started with) are resolved and returned as `flags`, and go on
// the command when no card supplies a mode. The returned `agent` is what was
// resolved (null when nothing was).
//
// A Codex agent's command names its session: the newest one recorded in
// exactly its worktree (`codex resume <id>`), or Codex's picker when there is
// none — never `--last`, which would reach a sibling worktree's session.
//
// `homes` is for tests, which must not probe the developer's real ~/.codex.
export function orphanResumePlan(orphan, homes) {
  const card = findJobForBranch(orphan);
  // The note is trusted only when it is one of ours: config.json is hand-
  // editable, and a stray value would otherwise be stamped onto the new
  // session as if it had been seen.
  const known = (isValidJobAgent(orphan.agent) ? orphan.agent : null)
    || (card ? jobAgent(card) : null);
  const probed = known ? null : transcriptsFor(orphan.worktreePath, homes);
  const agent = known || probed.agent;
  // A board agent whose card is gone (done, or deleted) still belongs to the
  // board: it resumes under the board's current mode, not the CLI's default —
  // and not the mode it was dispatched with, which the board may have
  // tightened since.
  const mode = card ? dispatchPermissionMode(card, boardModeFor(jobAgent(card)))
    : orphan.origin === 'board' ? dispatchPermissionMode(null, boardModeFor(agent))
    : null;
  // The flags it was spawned with, for a hand-spawned agent with no card.
  // They belong to the CLI on the record: a note-less orphan resolved by a
  // transcript has none to pass on, and resumes under that CLI's default.
  // Never the .env default: an agent spawned since it was set recorded the
  // flags it got, and one that recorded none may have named a mode the
  // allowlist doesn't read, which a default must not replace.
  const flags = recordedPermissionFlags(orphan);
  // A Codex agent is pinned to its own worktree's session by id — the one
  // the transcript probe already found, when that is how its CLI was known.
  // A Claude agent by its exact conversation when the record knows it (a
  // Restart of an exited session); otherwise --continue.
  const sessionId = agent === 'claude' ? orphan.claudeSessionId || null
    : agent !== 'codex' ? null
    : probed ? probed.codexSessionId
    : codexSessionIdFor(orphan.worktreePath, homes);
  // The card's model, when the card is for this CLI: a worker picked for a
  // strong model comes back on it, not the CLI's default. Else the model the
  // record says it ran (a Restart reads it off the session's command).
  const model = card && jobAgent(card) === agent ? card.model || null : orphan.model || null;
  return { agent, mode, flags, command: resumeCommand(agent, mode, flags, sessionId, model) };
}

export function resumeCommandForOrphan(orphan, homes) {
  return orphanResumePlan(orphan, homes).command;
}

export function relinkSessionToJob(session, broadcast) {
  if (!session) return null;
  const job = findJobForBranch(session);
  if (!job) return null;
  job.agentSessionId = session.id;
  job.agentName = session.name;
  job.lastError = null;
  job.lastErrorAt = null;
  job.prCheckError = null;
  job.prCheckErrorAt = null;
  // A board worker again, so the PR path retires it and its tab and desk go
  // like any board agent's (the client keys that on spawnedBy + jobId).
  session.spawnedBy = 'board';
  session.jobId = job.id;
  persist(broadcast);
  return job;
}

// --- PR watching ---

// --- gh plumbing ---

// One `gh` invocation. `token` picks the account; undefined means "whatever gh
// is signed in as". GITHUB_TOKEN is dropped when we override, since it outranks
// GH_TOKEN and would silently win.
export function runGh(args, { cwd, token, timeout = 15_000 } = {}) {
  const env = { ...process.env };
  if (token) {
    env.GH_TOKEN = token;
    delete env.GITHUB_TOKEN;
  }
  return new Promise((resolve, reject) => {
    execFile('gh', args, { cwd, env, timeout, maxBuffer: 1024 * 1024 },
      (err, out, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(out)));
  });
}

// Every account gh is signed in to, active one first.
export async function ghAccounts() {
  try {
    const parsed = JSON.parse(await runGh(['auth', 'status', '--json', 'hosts'], { timeout: 10_000 }));
    const found = [];
    for (const entries of Object.values(parsed.hosts || {})) {
      for (const entry of entries || []) {
        if (entry && entry.state === 'success' && entry.login) {
          found.push({ login: entry.login, active: !!entry.active });
        }
      }
    }
    found.sort((a, b) => Number(b.active) - Number(a.active));
    return found.map(a => a.login);
  } catch (_) {
    // Older gh has no --json on auth status; fall back to the text form.
    try {
      const text = await runGh(['auth', 'status'], { timeout: 10_000 });
      return [...text.matchAll(/account\s+(\S+)/g)].map(m => m[1]);
    } catch (_) { return []; }
  }
}

async function ghToken(login) {
  try {
    const token = (await runGh(['auth', 'token', '-u', login], { timeout: 10_000 })).trim();
    return token || null;
  } catch (_) { return null; }
}

// Which account last answered for a repo, so the steady state stays one gh call
// instead of a walk. Memory only; a stale guess costs one retry.
const ghAccountForRepo = new Map();

// The account list and its tokens are the same for every job in a scan, but the
// walk is per job — so without this a scan over N jobs pays N `gh auth status`
// plus N-per-account `gh auth token` subprocess spawns for answers that cannot
// have changed. Short TTL rather than a per-scan cache because both sweeps and
// the "Run now" button walk independently; a minute is long enough to collapse
// a scan and short enough that signing in or out is picked up promptly.
const GH_AUTH_TTL_MS = 60_000;
const ghAuthCache = new Map();   // key -> { at, value }

async function ghCached(key, produce) {
  const hit = ghAuthCache.get(key);
  if (hit && Date.now() - hit.at < GH_AUTH_TTL_MS) return hit.value;
  const value = await produce();
  ghAuthCache.set(key, { at: Date.now(), value });
  return value;
}

const ghAccountsCached = () => ghCached('accounts', ghAccounts);
const ghTokenCached = (login) => ghCached(`token:${login}`, () => ghToken(login));

// Names the command in a failure message, so "…failed (tried 2 accounts)" says
// what was actually run rather than leaving the reader to guess.
const GH_PR_LIST = 'gh pr list';

// No gh at all: said as such, not as spawn gh ENOENT.
const GH_MISSING = missingCommandMessage('gh');

// First line only: gh errors are one useful line plus usage noise.
function ghErrorDetail(err) {
  // ENOENT is also a missing cwd, so only when gh is nowhere on the PATH.
  if (err.code === 'ENOENT' && !commandExists('gh')) return GH_MISSING;
  return String(err.stderr || err.message || '').trim().split('\n')[0].slice(0, 200);
}

async function prListOnce(repoPath, branchName, token) {
  try {
    const stdout = await runGh(openPrListArgs(branchName), { cwd: repoPath, token });
    return { pr: parsePrList(stdout) };
  } catch (err) {
    return { error: ghErrorDetail(err) || `${GH_PR_LIST} failed` };
  }
}

// The merged twin of prListOnce. `--state merged` rather than reading the state
// off the open query, because gh's default listing is open-only: a merged PR
// simply vanishes from it, which is indistinguishable from a branch that never
// had one.
async function mergedPrListOnce(repoPath, branchName, token, match) {
  try {
    const stdout = await runGh(mergedPrListArgs(branchName), { cwd: repoPath, token });
    return { pr: parseMergedPr(stdout, match) };
  } catch (err) {
    return { error: ghErrorDetail(err) || `${GH_PR_LIST} failed` };
  }
}

async function closedPrListOnce(repoPath, branchName, token, number) {
  try {
    const stdout = await runGh(closedPrViewArgs(number), { cwd: repoPath, token });
    return { pr: parseClosedPr(stdout, number) };
  } catch (err) {
    return { error: ghErrorDetail(err) || 'gh pr view failed' };
  }
}

// Is this even a path we can ask gh about? Cheap local checks first, so a
// removed repo or an undispatched job never shells out at all.
async function isQueryableRepo(repoPath, branchName) {
  if (!repoPath || !branchName || !existsSync(repoPath)) return false;
  try {
    return !!(await gitExec(['-C', repoPath, 'rev-parse', '--git-dir']));
  } catch { return false; }
}

// --- A spawned agent's GitHub account ---
//
// The owner may be signed in to several gh accounts, each seeing only its own
// repos. An agent that needed another one used to run `gh auth switch`, which
// flips the active account for the whole machine: the owner's shell, Agent007
// and every other worker. Instead each board worker is spawned with GH_TOKEN for the
// account that can see its repo (gh honours it over the active account), and
// nothing ever writes hosts.yml.

// owner/name from a github.com remote, https or ssh; null for anything else.
export function parseGithubRemote(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(String(url || '').trim());
  return m ? { owner: m[1], name: m[2] } : null;
}

async function originUrl(repoPath) {
  try { return (await gitExec(['-C', repoPath, 'remote', 'get-url', 'origin'])).trim(); } catch { return null; }
}

async function ghRepoVisible(slug, token) {
  try { await runGh(['api', `repos/${slug}`, '--silent'], { token, timeout: 10_000 }); return true; } catch { return false; }
}

// The account for repoPath: the one remembered for it (the same memory the PR
// walk keeps, so the two never disagree) while it can still see the repo, else
// the account named like the repo's owner, else the first that can see it.
// null when the repo is not on github.com or no account can see it, and the
// agent gets whatever gh is signed in as, as before.
export async function ghAccountFor(repoPath, {
  remoteUrl = originUrl, listAccounts = ghAccountsCached, tokenFor = ghTokenCached, visible = ghRepoVisible,
} = {}) {
  const repo = repoPath && parseGithubRemote(await remoteUrl(repoPath));
  if (!repo) return null;
  const slug = `${repo.owner}/${repo.name}`;
  const remembered = ghAccountForRepo.get(repoPath);
  if (remembered) {
    const token = await tokenFor(remembered);
    // Re-checked, not trusted: a 404 means access changed, so choose again.
    if (token && await visible(slug, token)) return { login: remembered, token };
    ghAccountForRepo.delete(repoPath);
  }
  const accounts = await listAccounts();
  const owner = accounts.find(a => a.toLowerCase() === repo.owner.toLowerCase());
  if (owner) {
    const token = await tokenFor(owner);
    if (token) { ghAccountForRepo.set(repoPath, owner); return { login: owner, token }; }
  }
  for (const login of accounts) {
    if (login === owner) continue;
    const token = await tokenFor(login);
    if (token && await visible(slug, token)) { ghAccountForRepo.set(repoPath, login); return { login, token }; }
  }
  return null;
}

// What goes into the agent's environment for that account: GH_TOKEN for gh,
// and git's credential helper for github.com reset to gh's own (which reads
// GH_TOKEN), so `git push` over https uses the same account. Appended after any
// GIT_CONFIG_* the owner's environment already has. The token sits in the
// agent's process environment, the same exposure as before, when the agent
// could run `gh auth token` itself; it is never logged.
export function ghAgentEnv(token, env = process.env) {
  if (!token) return {};
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  const key = 'credential.https://github.com.helper';
  return {
    GH_TOKEN: token,
    GIT_CONFIG_COUNT: String(n + 2),
    [`GIT_CONFIG_KEY_${n}`]: key, [`GIT_CONFIG_VALUE_${n}`]: '',   // empty drops helpers set earlier (the keychain's)
    [`GIT_CONFIG_KEY_${n + 1}`]: key, [`GIT_CONFIG_VALUE_${n + 1}`]: '!gh auth git-credential',
  };
}

// --- Local jobs: a repo with no GitHub ---
//
// A job is local when its repo has no GitHub to open a pull request on: no
// remote, a remote that is not on github.com, or gh missing or signed out on
// this machine. A local job's worker commits on its branch and never pushes;
// the branch is merged here, into the base in the owner's checkout, with
// merge_job (mergeLocalJob). Decided when the job is dispatched and kept on
// the card (job.local), so the worker's prompt and the review path agree.

// gh's own words for being signed out (or never signed in), as against a check
// that failed for another reason (offline, a timeout): only these make a
// GitHub repo's job local, so a passing hiccup never turns one.
const GH_SIGNED_OUT = /not logged in|not logged into|no oauth token|gh auth login|token .*(invalid|expired)|authentication failed|bad credentials/i;

// 'signed-in' or 'signed-out' for a GitHub host (github.com, or an Enterprise
// one); throws when gh could not tell. gh not installed counts as signed out:
// nothing could open a pull request. gh lists every account it has, so one
// signed-out account says nothing while another is "Logged in".
export async function ghSignInState({ gh = runGh, host = 'github.com' } = {}) {
  const signedOut = (err) => {
    if (err?.code === 'ENOENT') return true;
    const text = `${err?.message || ''}\n${err?.stderr || ''}\n${err?.stdout || ''}`;
    return GH_SIGNED_OUT.test(text) && !/logged in to/i.test(text);
  };
  let out;
  try {
    out = await gh(['auth', 'status', '--json', 'hosts', '--hostname', host], { timeout: 10_000 });
  } catch (err) {
    if (signedOut(err)) return 'signed-out';
    // An older gh with no --json on auth status: its exit code says it.
    try { await gh(['auth', 'status', '--hostname', host], { timeout: 10_000 }); return 'signed-in'; } catch (err2) {
      if (signedOut(err2)) return 'signed-out';
      throw err2;
    }
  }
  let entries;
  try { entries = JSON.parse(out)?.hosts?.[host] || []; } catch { throw new Error('gh auth status said something unreadable'); }
  if (entries.some(e => e?.state === 'success')) return 'signed-in';
  if (!entries.length) return 'signed-out';
  if (entries.every(e => e?.state === 'error' && GH_SIGNED_OUT.test(String(e.error || '')))) return 'signed-out';
  throw new Error(`gh could not check its sign-in (${entries.map(e => e?.error || e?.state).join('; ')})`);
}
const ghSignInCached = (host = 'github.com') => ghCached(`signin:${host}`, () => ghSignInState({ host }));

// The host of a remote URL, and whether it is reached over ssh. null for a
// local path or file:// remote, which has no host at all.
export function remoteHost(url) {
  const u = String(url || '').trim();
  const scheme = /^([a-z][a-z0-9+.-]*):\/\/(?:[^@/]*@)?([^/:]*)/i.exec(u);
  if (scheme) return scheme[2] ? { host: scheme[2].toLowerCase(), ssh: /^ssh$/i.test(scheme[1]) } : null;
  const scp = /^(?:[^@/]+@)?([^/:]+):/.exec(u);   // git@host:owner/repo
  return scp ? { host: scp[1].toLowerCase(), ssh: true } : null;
}

// An ssh alias's real host (`ssh -G`: Host github.com-work / HostName
// github.com in ~/.ssh/config), or null.
function sshRealHost(host) {
  return new Promise(done => execFile('ssh', ['-G', '--', host], { timeout: 5000, maxBuffer: 1024 * 1024 },
    (err, out) => done(err ? null : (String(out).match(/^hostname\s+(\S+)$/m)?.[1] || '').toLowerCase() || null)));
}

const GITHUB_HOSTS = new Set(['github.com', 'ssh.github.com']);
// github.com, or a GitHub Enterprise host, which has "github" in its name as
// the board has always matched it (hasGithubRemote). gh is asked about that host.
const isGithubHost = (host) => !!host && (GITHUB_HOSTS.has(host) || /github/i.test(host));
const ghHost = (host) => (GITHUB_HOSTS.has(host) ? 'github.com' : host);

async function remoteNames(repoPath) {
  return (await gitExec(['-C', repoPath, 'remote'])).split('\n').map(r => r.trim()).filter(Boolean);
}

// { local: true, reason } when the repo's jobs are local, { local: false } when
// it is on GitHub with gh signed in, or null when it could not be told (not a
// git repo, or gh could not answer), which keeps a job as it would have been.
// reason: 'no-remote' | 'not-github' | 'gh-signed-out'. The remote is origin,
// else the first one.
export async function isLocalRepo(repoPath, {
  remotes = remoteNames, remoteUrl = async (repo, name) => (await gitExec(['-C', repo, 'remote', 'get-url', name])).trim(),
  signIn = ghSignInCached, sshHost = sshRealHost,
} = {}) {
  // No .git here (a folder that is not a repo's top level): nothing to tell,
  // and no git to spawn for it.
  if (!repoPath || !existsSync(join(repoPath, '.git'))) return null;
  let names;
  try { names = await remotes(repoPath); } catch { return null; }
  if (!names.length) return { local: true, reason: 'no-remote' };
  let url = '';
  try { url = await remoteUrl(repoPath, names.includes('origin') ? 'origin' : names[0]); } catch {}
  const where = remoteHost(url);
  let host = where && isGithubHost(where.host) ? where.host : null;
  if (where && !host && where.ssh) {
    const real = await sshHost(where.host).catch(() => null);
    if (isGithubHost(real)) host = real;
  }
  if (!host) return { local: true, reason: 'not-github' };
  try {
    return (await signIn(ghHost(host))) === 'signed-out' ? { local: true, reason: 'gh-signed-out' } : { local: false };
  } catch { return null; }
}

export async function ghEnvForRepo(repoPath, opts) {
  try { return ghAgentEnv((await ghAccountFor(repoPath, opts))?.token); } catch { return {}; }
}

// The account walk, shared by every gh lookup.
//
// Tries EVERY signed-in gh account before giving up. One machine can hold
// several, and a private repo is usually visible to exactly one of them — this
// app routinely manages repos owned by different accounts, so the signed-in
// account failing says nothing about whether the PR exists. Observed:
// `Could not resolve to a Repository` from the active account while another
// account on the same machine could see the repo perfectly well.
//
// `query(token)` runs one lookup and returns `{ error }` to mean "this account
// cannot see the repo" or anything else to mean success. A success ends the
// walk and is handed back verbatim, so each lookup keeps its own return shape.
//
// The collaborators are injectable for the same reason createSession and
// killSession are: otherwise the walk — ordering, dedup, remembering, error
// aggregation — is only reachable by talking to real GitHub accounts.
async function walkGhAccounts(repoPath, query, { listAccounts = ghAccountsCached, tokenFor = ghTokenCached, label = GH_PR_LIST } = {}) {
  // Label for a lookup that uses no explicit token — whatever gh picks itself.
  const AMBIENT = 'signed-in account';
  const tried = [];
  const failures = [];

  const attempt = async (label, token) => {
    if (tried.includes(label)) return null;
    tried.push(label);
    const result = await query(token);
    // Detail only — the account list in the final message names who was tried,
    // and the errors are almost always identical across accounts anyway.
    if (result.error) { failures.push(result.error); return null; }
    return result;
  };

  // 1. The account that answered for this repo last time.
  const remembered = ghAccountForRepo.get(repoPath);
  if (remembered) {
    const token = await tokenFor(remembered);
    if (token) {
      const hit = await attempt(remembered, token);
      if (hit) return { ok: true, result: hit };
    }
  }

  // 2. Every account gh knows about, active first, each with its own token.
  //
  // Named accounts rather than "whatever gh is signed in as" so the walk is
  // unambiguous: an earlier version tried the ambient account first and then
  // skipped accounts[0] to avoid repeating it, which quietly assumed the first
  // entry was the account ambient had used. With more than one host configured
  // that assumption can skip the only account able to see the repo.
  const accounts = await listAccounts();
  for (const login of accounts) {
    const token = await tokenFor(login);
    if (!token) continue;
    const hit = await attempt(login, token);
    if (hit) { ghAccountForRepo.set(repoPath, login); return { ok: true, result: hit }; }
  }

  // 3. Last resort: no explicit token. Covers a token supplied through the
  //    environment, an enterprise host, and older gh versions whose auth status
  //    this cannot enumerate.
  const ambient = await attempt(AMBIENT, undefined);
  if (ambient) { ghAccountForRepo.delete(repoPath); return { ok: true, result: ambient }; }

  ghAccountForRepo.delete(repoPath);
  const plural = tried.length === 1 ? '' : 's';
  return {
    ok: false,
    // Which accounts were tried means nothing when gh itself is missing.
    error: failures[0] === GH_MISSING ? GH_MISSING : `${failures[0] || `${label} failed`} (tried ${tried.length} account${plural}: ${tried.join(', ')})`,
  };
}

// `gh pr list` against the repo, filtered to the job's branch. Runs in the main
// repo (not the worktree) so it still works after the worktree is removed.
//
// Returns { pr } on a successful query — pr null meaning "no PR yet" — or
// { pr: null, error } only when EVERY account failed. An earlier version
// collapsed both into null, so a repo the board could never see looked exactly
// like a branch with no PR, and its jobs sat in progress forever unexplained.
// Guard, walk, unwrap — identical for both branch lookups; only the query
// differs. They stay two named exports rather than one function with a flag so
// each call site says which question it is asking.
async function branchPrLookup(repoPath, branchName, query, { listAccounts, tokenFor, label }) {
  if (!(await isQueryableRepo(repoPath, branchName))) return { pr: null };
  const walked = await walkGhAccounts(repoPath, query, { listAccounts, tokenFor, label });
  return walked.ok ? walked.result : { pr: null, error: walked.error };
}

export async function findPrForBranch(repoPath, branchName, {
  listAccounts = ghAccountsCached,
  tokenFor = ghTokenCached,
  prList = prListOnce,
} = {}) {
  return branchPrLookup(repoPath, branchName, token => prList(repoPath, branchName, token),
    { listAccounts, tokenFor, label: GH_PR_LIST });
}

// The same lookup, asking instead whether the branch's PR has MERGED. Same
// account walk, same error contract — { pr: null } means "not merged (yet)",
// and an error means nobody could see the repo.
//
// `prNumber` and `mergedAfter` are what make the answer about THIS card rather
// than about the branch name — see parseMergedPr for why the distinction is not
// academic. They are passed on to the parser, not to gh: `gh pr list` has no
// way to ask "the merge of PR #7", only "merges on this head ref".
export async function findMergedPrForBranch(repoPath, branchName, {
  listAccounts = ghAccountsCached,
  tokenFor = ghTokenCached,
  prList = mergedPrListOnce,
  prNumber = null,
  mergedAfter = null,
} = {}) {
  const match = { number: prNumber, mergedAfter };
  return branchPrLookup(repoPath, branchName, token => prList(repoPath, branchName, token, match),
    { listAccounts, tokenFor, label: `${GH_PR_LIST} --state merged` });
}

// The card's PR of record, if it was closed without merging.
export async function findClosedPrForBranch(repoPath, branchName, {
  listAccounts = ghAccountsCached,
  tokenFor = ghTokenCached,
  prList = closedPrListOnce,
  prNumber = null,
} = {}) {
  return branchPrLookup(repoPath, branchName, token => prList(repoPath, branchName, token, prNumber),
    { listAccounts, tokenFor, label: 'gh pr view' });
}

async function prCiOnce(repoPath, number, token) {
  try {
    const stdout = await runGh(prCiViewArgs(number), { cwd: repoPath, token });
    return { pr: parsePrCi(stdout) };
  } catch (err) {
    return { error: ghErrorDetail(err) || 'gh pr view failed' };
  }
}

// The card's PR of record with its state and head-commit checks (parsePrCi).
export async function findPrCi(repoPath, branchName, prNumber, {
  listAccounts = ghAccountsCached,
  tokenFor = ghTokenCached,
  view = prCiOnce,
} = {}) {
  return branchPrLookup(repoPath, branchName, token => view(repoPath, prNumber, token),
    { listAccounts, tokenFor, label: 'gh pr view' });
}

// On the rounds tick (startRounds in server.js): a worker stopped by a
// transient API error is told to continue (server/auto-continue.js). Only
// board workers: a card links them.
export function autoContinueWorkers(broadcast, { now = Date.now() } = {}) {
  let changed = false;
  for (const job of allJobs()) {
    if (job.state !== 'in-progress' || !job.agentSessionId) continue;
    const session = sessions.get(job.agentSessionId);
    const did = autoContinueTick(job, session, { now });
    if (did === 'continued' || did === 'spent') console.log(`${session.name}: ${job.autoContinue.log.at(-1).text}`);
    if (did) changed = true;
  }
  if (changed) persist(broadcast);
}

// Whether a card's worker can be closed without cutting someone off: exited,
// or idle at its prompt. One paused by an account switch has exited only for
// the switch and is about to resume mid-turn, so it is not quiet.
function quietWorker(session) {
  if (session.accountRotating || session.rotationResume) return false;
  return session.exited || session.state === 'WAITING';
}

// The board closing a card's worker, by name in server.log.
function logWorkerClosed(session, job) {
  console.log(`${session.name}: closed, its card "${job.title}" moved to ${STATE_LABELS[job.state] || job.state}${session.exited ? ' (its CLI had already exited)' : ''}`);
}

// Close the agent that delivered a job, resolving it by branch when the stored
// link is gone. killSession -> removeWorktree deletes the worktree and the local
// branch (fully pushed by then); the PR is untouched. The card keeps the whole
// record — agent name, branch, PR link — so nothing is lost by the terminal
// going away, and the work itself is on the remote.
//
// Resolved by branch because a restart nulls every agentSessionId, and an agent
// re-adopted afterwards is found by its branch: created per job, not reused
// while it exists, durable across restarts.
//
// Called when the merge sweep files a card as Done. The PR poll and finish_job
// keep the agent — Review is finished work with its agent still on hand — and
// manual moves retire it in moveJob, by the linked session.
//
// Returns whether it actually closed something; with nothing to close it still
// drops the card's link to a session that is gone, for the caller to persist.
// A failure is logged and swallowed: the work has shipped either way, so a
// cleanup that did not work must not strand the card.
// byBranch: false restricts it to the linked session. A Review card's agent is
// always linked (a re-adopt relinks it), so an unlinked session on that branch
// is one someone opened by hand, and a merge is no reason to close it.
async function retireAgentForJob(job, askedBranch, askedSessionId, killSession, { byBranch = true } = {}) {
  if (!killSession) return false;
  const linked = askedSessionId && askedSessionId === job.agentSessionId
    ? sessions.get(askedSessionId)
    : null;
  const session = linked || byBranch && [...sessions.values()].find(candidate =>
    candidate && !candidate.exited
    && candidate.branchName === askedBranch
    && candidate.repoPath === job.repoPath,
  );
  // Nothing to close: a filed card keeps no link to a session that is gone,
  // or the link outlives it and resolves to whatever reuses the id.
  if (!session) {
    if (askedSessionId && job.agentSessionId === askedSessionId) job.agentSessionId = null;
    return false;
  }
  // A linked worker whose CLI already exited is closed too (killSession copes):
  // left alone, its tab and saved session outlive the card, and the next
  // restart turns it into an orphan nothing ever retires.
  try {
    if (!job.agentName) job.agentName = session.name;
    // The board retired it, so it leaves as a board worker does: session-ended
    // carries these, and the client closes the tab and walks it out on them.
    session.spawnedBy = 'board';
    session.jobId = job.id;
    logWorkerClosed(session, job);
    await killSession(session.id);
    job.agentSessionId = null;   // only after the kill actually succeeded
    return true;
  } catch (err) {
    console.error(`Failed to close agent for job "${job.title}":`, err.message);
    return false;
  }
}

// `findPr` is injected for the same reason createSession and killSession are:
// an internal call to findPrForBranch is bound directly by the module system
// and cannot be substituted from outside, so this sweep would otherwise only
// be testable by talking to GitHub.
//
// Only finish_job moves a PR job to Review: an open PR alone is not the
// worker saying it is done (it may still be pushing review fixes). So this
// sweep moves nothing. It writes the "cannot check" note on a card whose repo
// it cannot ask, and is the safety net for a worker that opened its PR and
// then stopped without calling finish_job: once it is idle at its prompt
// (deriveJobStatus says stalled), the board types one reminder into its
// terminal (nudgePrWorker). Cards that require no PR are skipped — their
// agent reports its own finish, and a PR on one proves nothing about that.
//
// Returns the cards it nudged.
export async function checkPullRequests(broadcast, { findPr = findPrForBranch, now = Date.now() } = {}) {
  // A local job has no PR to find (and no GitHub to ask).
  const inProgress = allJobs().filter(j => j.state === 'in-progress' && j.branchName && jobRequiresPr(j) && !isLocalJob(j));
  if (inProgress.length === 0) return [];
  const nudged = [];
  let noted = false;   // a card changed: a PR-check note, or a nudge recorded
  for (const job of inProgress) {
    // Capture what we are asking about: findPr is a network call, and a
    // requeue or delete during it would otherwise let us apply a PR result to
    // a job that has since moved on.
    const askedBranch = job.branchName;
    const { pr, error } = await findPr(job.repoPath, askedBranch);

    // Re-validate before touching the job at all. findPr is a network call and
    // WebSocket handlers run during it, so the job may have been deleted,
    // requeued or moved (finish_job included) while we waited.
    if (!allJobs().includes(job) || job.state !== 'in-progress' || job.branchName !== askedBranch) continue;

    if (error) {
      // Say so on the card. Without this the job looks like an agent that went
      // quiet, and the user has no way to learn the board simply cannot see
      // this repo's pull requests. Its own field, not lastError: a job can
      // already be carrying a restart note naming where its work is, and the
      // two are both true at once. Written only when the text changes, so a
      // permanent failure does not rewrite config.json every five minutes.
      const message = `Cannot check for a pull request here — ${error}. This job stays put until you move it by hand.`;
      if (notePrCheckError(job, message)) noted = true;
      continue;
    }

    // The query worked, so a previous "cannot check" note is wrong — clear it
    // even when there is still no PR, or a repo that regained access would keep
    // claiming it was unreachable until a PR happened to appear.
    if (clearPrCheckError(job)) noted = true;

    if (!pr || job.prNudgedUrl === pr.url) continue;
    if (nudgePrWorker(job, pr, now, broadcast)) {
      noted = true;
      nudged.push(job);
    }
  }
  if (noted) persist(broadcast);
  return nudged;
}

// One reminder per PR (job.prNudgedUrl) to a worker that opened it and went
// idle without calling finish_job. Typed only while it rests at its prompt,
// never into a running turn or a dialog: deriveJobStatus says stalled (idle
// past the quiet window), and the message queue holds it until canDeliver agrees.
//
// A worker that cannot be typed into (its CLI exited, or a restart took it
// and nothing brings it back) cannot finish the card, so a person has to: the
// card says so (lastError, shown on it), every open board gets a notice, and
// Agent007, when it runs, hears about it too.
export const PR_NUDGE_TEXT = (url) => `Your pull request ${url} is open: call finish_job with it as pr_url.`;
function nudgePrWorker(job, pr, now, broadcast) {
  const session = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
  // A restart's worker that respawnWorkers brings back later in this scan
  // (Agent007's cards): it is asked once it is idle again.
  if (!session && respawnPending(job)) return false;
  const live = session && !session.exited;
  if (live && deriveJobStatus(job, session, { now }) !== 'stalled') return false;
  if (live && sendNotice(session, PR_NUDGE_TEXT(pr.url), [], now)) {
    console.log(`${session.name}: reminded to call finish_job with ${pr.url} ("${job.title}")`);
  } else {
    const worker = session?.name || job.agentName || 'its worker';
    job.lastError = `Its pull request ${pr.url} is open, but ${worker} never called finish_job and cannot be reminded. Move this card to Review by hand.`;
    job.lastErrorAt = new Date(now).toISOString();
    if (broadcast) broadcast({ type: 'notification', level: 'info', message: `Job "${job.title}" has an open PR (#${pr.number}) but its worker is gone — move it to Review by hand.` });
    const billion = liveBillion();
    if (billion) {
      sendNotice(billion,
        `"${job.title}" (card ${job.id}) has an open pull request, but ${worker} never called finish_job and could not be reminded in its terminal.`,
        [`Pull request: ${pr.url}`, 'The card stays In progress until finish_job is called or it is moved to Review by hand.'], now);
    }
  }
  job.prNudgedUrl = pr.url;
  job.prNudgedAt = new Date(now).toISOString();
  return true;
}

// Whether respawnBoardWorkers (server/ws.js) will bring this card's worker
// back: an orphan a restart made on its branch, with its worktree, while
// re-spawning is on. Only Agent007's cards are re-spawned.
function respawnPending(job) {
  if (!job.postedByBillion || process.env.RESPAWN_BOARD_WORKERS === '0') return false;
  return [...orphans.values()].some(o => o.reason === 'server-restart' && o.branchName === job.branchName
    && o.repoPath === job.repoPath && o.worktreePath && existsSync(join(o.worktreePath, '.git')));
}

// -> Done, once the PR has merged.
//
// A merged PR is finished work. Leaving its card in Review means the column
// slowly fills with things nobody has to look at again, and stops meaning
// "needs your review" — so the card leaves the board while the job itself is
// kept, reachable through Finished jobs.
//
// Covers In progress as well as Review, because a PR can open and merge inside
// one scan interval and `gh pr list --state open` cannot see it afterwards: the
// open query returns nothing, so checkPullRequests leaves the job in progress,
// and a Review-only sweep would never look at it. That card would sit in In
// progress forever reading "agent gone", holding a slot on the Jobs tab badge,
// for work that had actually shipped — the exact case this whole change exists
// to file away.
//
// Deliberately narrower than checkPullRequests in three ways:
//
//  - Only THIS card's PR counts (see parseMergedPr). Merged files the card as
//    merged. Closed without merging files it too, marked prClosedAt: closing a
//    PR is already someone deciding, and a card left in Review would hold a
//    live agent and worktree for work nobody is going to land (and, on a
//    schedule's run, hold the schedule off). Unpushed work stays an orphan.
//  - Only cards that require a PR. One that does not has no PR of its own to
//    watch, and a branch name matching some merge proves nothing about it.
//
// Reaching Done retires the agent and releases its worktree from either
// column, the same as a manual move to Done: merged means finished.
// How long a closed reading must hold before the card is filed (see the
// closed path in checkMergedPullRequests).
export const CLOSED_CONFIRM_MS = 60_000;

// `only` narrows the sweep to those cards: the CI watch files the ones it saw
// merged or closed without a gh round trip for every other card on the board.
export async function checkMergedPullRequests(broadcast, { killSession, findMerged = findMergedPrForBranch, findClosed = findClosedPrForBranch, findPr = findPrForBranch, only = null } = {}) {
  // prMergedAt is only ever written alongside state 'done', and done is
  // terminal, so the state filter already excludes every stamped job. Kept as a
  // cheap assertion of that invariant rather than a live condition.
  // A schedule has no branch, so it never matches. A run whose PR merges goes
  // to Done here like any card, which is what lets its schedule fire again.
  // Before the early return, so a card with nothing left to merge still gets
  // its straggler files freed.
  const recleared = clearFinishedAttachments();
  const candidates = allJobs().filter(j =>
    (j.state === 'review' || j.state === 'in-progress') && j.branchName && !j.prMergedAt && jobRequiresPr(j)
    && !isLocalJob(j)   // merged here by merge_job, never on GitHub
    && (!only || only.includes(j)));
  if (candidates.length === 0) {
    if (recleared) persist(broadcast);
    return [];
  }
  const finished = [];
  let noted = false;   // a PR-check failure was recorded on some card
  for (const job of candidates) {
    // Captured for the same reason checkPullRequests captures them: findMerged
    // is a network call, and a move or delete during it would otherwise let us
    // apply the answer to a job that has since moved on.
    const askedBranch = job.branchName;
    const askedState = job.state;
    // What makes the answer about this card and not about the branch name: its
    // PR of record when it has one, otherwise the earliest merge that could be
    // its work. Board branch names outlive their branches and get reused.
    const { pr, error } = await findMerged(job.repoPath, askedBranch, {
      prNumber: job.prNumber ?? null,
      mergedAfter: job.reviewAt || job.startedAt || null,
    });

    if (!allJobs().includes(job) || job.state !== askedState || job.branchName !== askedBranch) continue;

    if (error) {
      // Same field as the in-progress check, and for the same reason: the user
      // needs to know the board cannot see this repo's pull requests rather
      // than assuming nothing has merged.
      // Only reported for a Review card. An in-progress job is already covered
      // by checkPullRequests' own note about the same repo, and writing a
      // second one over it would just churn the field between the two sweeps.
      if (askedState === 'review') {
        const message = `Cannot check whether this pull request merged — ${error}. This job stays in Review until you move it by hand.`;
        if (notePrCheckError(job, message)) noted = true;
      }
      continue;
    }

    // A Review card with a PR still has the closed-PR lookups ahead; its note
    // is cleared only once those succeed too, or a lasting failure there would
    // clear and rewrite it on every scan.
    const closedLookupAhead = !pr && askedState === 'review' && job.prNumber != null;
    if (askedState === 'review' && !closedLookupAhead && clearPrCheckError(job)) noted = true;

    if (!pr) {
      if (askedState === 'review' && job.prNumber != null) {
        const prNumber = job.prNumber;
        const still = () => allJobs().includes(job) && job.state === 'review'
          && job.prNumber === prNumber && job.branchName === askedBranch;
        const { pr: closedPr, error: closedError } = await findClosed(job.repoPath, askedBranch, { prNumber });
        if (!still()) continue;
        if (closedError) {
          if (notePrCheckError(job, `Cannot check whether this pull request was closed — ${closedError}. This job stays in Review until you move it by hand.`)) noted = true;
          continue;
        }
        if (!closedPr) {
          if (clearPrCheckError(job)) noted = true;
          if (job.prClosedSeenAt) { job.prClosedSeenAt = null; noted = true; }
          continue;
        }
        // Closed and replaced: an agent asked to rework often closes its PR
        // and opens another on the same branch. That new PR is the card's now.
        // Any open PR means "not closed": the same number reopened in between.
        // A failed lookup decides nothing — the replacement may be there.
        const { pr: openPr, error: openError } = await findPr(job.repoPath, askedBranch);
        if (!still()) continue;
        if (openError) {
          if (notePrCheckError(job, `Cannot check for a replacement pull request — ${openError}. This job stays in Review until you move it by hand.`)) noted = true;
          continue;
        }
        if (clearPrCheckError(job)) noted = true;
        if (openPr) {
          if (openPr.number !== prNumber) {
            job.prNumber = openPr.number;
            job.prUrl = openPr.url;
          }
          if (job.prClosedSeenAt || openPr.number !== prNumber) { job.prClosedSeenAt = null; noted = true; }
          continue;
        }
        // Two readings at least CLOSED_CONFIRM_MS apart before acting: closing
        // and reopening a PR (to re-run CI, to retarget it) must not file the
        // card away, and "Run now" right after a tick must not count as two.
        if (!job.prClosedSeenAt) { job.prClosedSeenAt = new Date().toISOString(); noted = true; continue; }
        if (Date.now() - Date.parse(job.prClosedSeenAt) < CLOSED_CONFIRM_MS) continue;
        // Someone may be talking to its agent about the rework; wait until it
        // is quiet, as superseding does.
        const live = job.agentSessionId ? sessions.get(job.agentSessionId) : null;
        if (live && !quietWorker(live)) continue;
        job.state = 'done';
        job.prClosedAt = new Date().toISOString();
        job.doneAt = job.prClosedAt;
        finished.push(job);
        // Not discarded: a closed PR's work may still be wanted, so anything
        // unpushed or dirty stays behind as an orphan.
        const closedAgent = await retireAgentForJob(job, askedBranch, job.agentSessionId, killSession, { byBranch: false });
        if (!closedAgent) await releaseOrphanedWorktree(job, broadcast);
        if (!attachmentsInUse(job)) clearAttachments(job);
        if (broadcast) {
          broadcast({
            type: 'notification', level: 'info',
            message: `Job "${job.title}" is done — PR #${prNumber} was closed without merging. It moved to Finished jobs.`
              + (job.scheduleId ? ' Its schedule can run again.' : ''),
          });
        }
      }
      continue;
    }
    job.state = 'done';
    job.prMergedAt = pr.mergedAt || new Date().toISOString();
    job.doneAt = new Date().toISOString();
    // The merged PR is the authority on where the work ended up: a card that
    // never reached Review has no URL yet, and this is the moment one exists.
    if (pr.url) job.prUrl = pr.url;
    if (pr.number != null) job.prNumber = pr.number;
    if (!job.reviewAt) job.reviewAt = job.doneAt;
    finished.push(job);

    // The link as it is now, not as it was asked about: an agent re-adopted
    // during the lookup is the one to retire, or it outlives its card.
    const closed = await retireAgentForJob(job, askedBranch, job.agentSessionId, killSession,
      { byBranch: askedState === 'in-progress' });
    const released = !closed && await releaseOrphanedWorktree(job, broadcast);
    // After the retire, so a just-killed agent no longer counts as in use. A
    // kill that failed leaves the files held; the retry pass at the top of
    // this sweep frees them once that session exits.
    if (!attachmentsInUse(job)) clearAttachments(job);
    if (broadcast) {
      broadcast({
        type: 'notification', level: 'info',
        message: `Job "${job.title}" is done — PR #${job.prNumber} merged. It moved to Finished jobs.`
          + (closed ? ` · ${job.agentName} closed, worktree released` : '')
          + (released ? ' · its orphaned worktree was released' : ''),
      });
    }
  }
  if (finished.length > 0 || noted || recleared) persist(broadcast);
  return finished;
}

// --- CI watch ---

// Review cards with a PR are polled on their own, shorter timer (CI_POLL_MS)
// rather than the dispatch interval, for two things the scan is too slow for:
//
//  - Agent007 hears when CI on its card's PR has finished, once per head commit
//    and run (job.ciNotifiedKey), so it merges on that instead of polling gh
//    itself. A new push is a new SHA and a re-run of a failed job finishes
//    later; either re-arms it.
//  - A PR seen merged or closed is filed now, through the same merge sweep the
//    scan runs (agent retired, worktree released, closed-PR confirm window).
//
// Polling, not webhooks: the server usually sits on a laptop behind NAT.
export const CI_POLL_MS = 60_000;
const CI_BACKOFF_MAX_MS = 15 * 60_000;
const ciBackoff = new Map();   // job id -> { failures, nextAt }; memory only

export function notifyBillionCi(job, ci) {
  if (!job.postedByBillion) return false;
  const billion = liveBillion();
  if (!billion) return false;
  const verdict = ci.failed.length ? `failed: ${ci.failed.join(', ')}` : 'all passed';
  return sendNotice(billion, `CI finished on "${job.title}" (card ${job.id}, PR #${job.prNumber}): ${verdict}`,
    job.prUrl ? [`Pull request: ${job.prUrl}`] : []);
}

export async function checkReviewCi(broadcast, { killSession, viewCi = findPrCi, sweep = checkMergedPullRequests, now = Date.now() } = {}) {
  // A local job has no PR, so no CI and no notice.
  const cards = allJobs().filter(j => j.state === 'review' && j.prNumber != null && j.branchName && jobRequiresPr(j) && !isLocalJob(j));
  for (const id of ciBackoff.keys()) if (!cards.some(j => j.id === id)) ciBackoff.delete(id);
  const notified = [];
  const ended = [];
  let changed = false;
  for (const job of cards) {
    const backoff = ciBackoff.get(job.id);
    if (backoff && now < backoff.nextAt) continue;
    const askedPr = job.prNumber;
    const { pr, error } = await viewCi(job.repoPath, job.branchName, askedPr);
    if (!allJobs().includes(job) || job.state !== 'review' || job.prNumber !== askedPr) continue;
    if (error || !pr) {
      // The merge sweep on the scan reports the failure on the card; this only
      // backs off, so an unreachable repo is not asked every minute.
      const failures = (backoff?.failures || 0) + 1;
      ciBackoff.set(job.id, { failures, nextAt: now + Math.min(CI_POLL_MS * 2 ** failures, CI_BACKOFF_MAX_MS) });
      continue;
    }
    ciBackoff.delete(job.id);
    if (pr.state === 'MERGED' || pr.state === 'CLOSED') { ended.push(job); continue; }
    const key = pr.ci && pr.headSha ? `${pr.headSha}@${pr.ci.finishedAt || ''}` : null;
    if (!key || job.ciNotifiedKey === key) continue;
    // Stamped only once the notice is queued, so an Agent007 that was down
    // still hears about it when it is back.
    if (notifyBillionCi(job, pr.ci)) {
      job.ciNotifiedKey = key;
      job.ciNotifiedAt = new Date().toISOString();   // Agent007's wake pace (server/billion-wake.js)
      notified.push(job);
      changed = true;
    }
  }
  if (changed) persist(broadcast);
  // Behind the scan's own flag: two sweeps at once would both retire the same
  // agent. A scan already running files these cards itself.
  let filed = [];
  if (ended.length && !scanInFlight) {
    scanInFlight = true;
    try { filed = await sweep(broadcast, { killSession, only: ended }); } finally { scanInFlight = false; }
  }
  return { notified, filed };
}

// --- Schedules ---

// Post a run for every schedule that has come due, or note why it held off
// (see scheduleHold). Either way the schedule moves on to its next time, so a
// firing it skipped is not replayed later — the same rule a pause follows.
//
// Runs FIRST in the dispatch half of the scan, so a run it posts goes out on
// this same scan rather than waiting a whole interval in To do.
export function fireSchedules(broadcast, { now = Date.now() } = {}) {
  const fired = [];
  let changed = false;
  for (const schedule of allJobs().filter(j => isScheduled(j) && j.state === 'todo')) {
    if (!isJobDue(schedule, now)) continue;
    changed = true;
    // Bounded audit evidence, saved with this existing scan's result. Capture
    // the due cursor BEFORE re-arming; never manufacture intermediate runs.
    const observation = {
      cron: schedule.schedule, expectedAt: schedule.nextRunAt || null,
      observedAt: new Date(now).toISOString(), outcome: 'error',
    };
    schedule.lastScheduleObservation = observation;
    schedule.nextRunAt = schedule.schedule ? nextCronIso(schedule.schedule, now) : null;
    const hold = scheduleHold(schedule, allJobs());
    if (hold) {
      observation.outcome = 'held';
      schedule.lastSkipAt = new Date(now).toISOString();
      schedule.lastSkipReason = hold;
      continue;
    }
    const result = createRunJob(schedule);
    if (result.error) {
      schedule.lastError = `Could not post this run: ${result.error}`;
      schedule.lastErrorAt = new Date(now).toISOString();
      continue;
    }
    // The run gets its own copy of the schedule's files, so neither card's
    // cleanup — a run filed to Done, the schedule deleted or edited — can take
    // a file out from under the other.
    const copied = copyRunAttachments(result.job, schedule);
    if (copied.error) {
      schedule.lastError = `Could not post this run: ${copied.error}`;
      schedule.lastErrorAt = new Date(now).toISOString();
      continue;
    }
    allJobs().push(result.job);
    observation.outcome = 'posted';
    schedule.runCount = (Number(schedule.runCount) || 0) + 1;
    schedule.lastRunAt = new Date(now).toISOString();
    schedule.lastRunJobId = result.job.id;
    schedule.lastSkipAt = null;
    schedule.lastSkipReason = null;
    schedule.lastError = null;
    schedule.lastErrorAt = null;
    fired.push(result.job);
  }
  if (changed) persist(broadcast);
  return fired;
}

function copyRunAttachments(run, schedule) {
  const files = (schedule.attachments || []).filter(a => a && a.path && insideAttachments(a.path) && existsSync(a.path));
  if (!files.length) { run.attachments = []; return {}; }
  const dir = attachmentDir(run.id);
  try {
    mkdirSync(dir, { recursive: true });
    run.attachments = files.map(a => {
      const path = join(dir, safeFilename(a.name));
      copyFileSync(a.path, path);
      return { name: basename(path), path };
    });
    return {};
  } catch (err) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* the error below is what matters */ }
    return { error: `copying its files failed: ${err.message}` };
  }
}

// Keep each schedule's finished runs to the newest MAX_FINISHED_RUNS (see
// runsToPrune), attachment folders included. One pass and one save, however
// many go: deleteJob per run would rewrite config.json and rebroadcast the
// board once for each. A run whose agent is still alive (a kill at Done that
// failed) is left for a later scan, so no agent loses the card pointing at it.
export function pruneFinishedRuns(broadcast) {
  const pruned = runsToPrune(allJobs()).filter(run => !attachmentsInUse(run));
  if (!pruned.length) return [];
  const gone = new Set(pruned.map(run => run.id));
  config.jobs = allJobs().filter(job => !gone.has(job.id));
  persist(broadcast);
  for (const run of pruned) {
    const dir = attachmentDir(run.id);
    if (!insideAttachments(dir)) continue;
    try { rmSync(dir, { recursive: true, force: true }); } catch (err) {
      console.error(`Failed to remove attachments for pruned run "${run.title}":`, err.message);
    }
  }
  return pruned;
}

// File away every no-PR run that a newer run of the same schedule has
// replaced in Review, and retire its agent — through moveJob, so it is the
// same Done as a person pressing the button. The newest run records how many
// it replaced, so a board nobody read for a day says so.
export async function supersedeRuns(broadcast, { killSession } = {}) {
  const replaced = [];
  for (const { old, by } of supersededRuns(allJobs())) {
    // Rechecked per run: each move awaits a kill and git, and a person can
    // requeue or delete either card in the meantime.
    if (!allJobs().includes(old) || !allJobs().includes(by) || old.state !== 'review' || by.state !== 'review') continue;
    // An agent working a follow-up or asking something is someone's live
    // conversation; it is superseded on a later scan, once it is quiet.
    const session = old.agentSessionId ? sessions.get(old.agentSessionId) : null;
    if (session && !quietWorker(session)) continue;
    // Its result is the summary it reported, so what it left in the worktree is
    // scratch; an hourly schedule would otherwise orphan a worktree a run.
    const result = await moveJob(old.id, 'done', broadcast, { killSession, discardChanges: true });
    if (result.error) continue;
    old.supersededBy = by.id;
    by.supersededRuns = (Number(by.supersededRuns) || 0) + 1 + (Number(old.supersededRuns) || 0);
    replaced.push(old);
  }
  if (replaced.length) {
    persist(broadcast);
    if (broadcast) {
      broadcast({
        type: 'notification', level: 'info',
        message: `Filed ${replaced.length} earlier run${replaced.length === 1 ? '' : 's'} to Finished — a newer run is in Review`,
      });
    }
  }
  return replaced;
}

// --- Scan ---

// One scan = find PRs, file away superseded and merged runs, fire due
// schedules, then dispatch.
// Both entry points (the interval timer and the "Run now" button) go through
// here, behind a single in-flight flag.
//
// The guard is not decorative. dispatchOnce reads job.state to pick candidates,
// then awaits createSession, and only sets state = 'in-progress' after that
// await returns. Two overlapping scans therefore both see the same job as
// 'todo' and both dispatch it: two agents, two worktrees, two branches for one
// job, with job.agentSessionId keeping only the last — the other agent is
// orphaned, invisible to the board, and never cleaned up. It also lets the
// per-repo cap be exceeded, since both scans read the same in-flight count.
// The window is wide (createSession does addRepo + `git worktree add` + a PTY
// spawn) and trivially hit by clicking Run now while a tick is in flight.
let scanInFlight = false;

// findPr/findMerged are forwarded rather than left to their defaults so the
// order of the scan — PRs found, then merges swept, then dispatch — is
// reachable from a test without talking to GitHub.
export async function runScan(createSession, broadcast, { onSessionCreated, killSession, respawnWorkers, findPr, findMerged, findClosed } = {}) {
  if (scanInFlight) return { skipped: true };
  scanInFlight = true;
  try {
    await checkPullRequests(broadcast, { findPr });
    await supersedeRuns(broadcast, { killSession });
    await checkMergedPullRequests(broadcast, { killSession, findMerged, findClosed, findPr });
    pruneFinishedRuns(broadcast);
    fireSchedules(broadcast);
    // Before dispatch: a worker parked by a restart has its slot first, ahead
    // of a new card in the same repo.
    if (respawnWorkers) await respawnWorkers();
    await dispatchOnce(createSession, broadcast, { onSessionCreated, killSession });
    return { skipped: false };
  } finally {
    scanInFlight = false;
    // Age-based status can change even on an otherwise unchanged or failed
    // scan. Refresh the passive snapshot on this existing cadence, no writes.
    broadcastJobs(broadcast);
  }
}

// --- Dispatch on events ---

// A card posted or requeued, or a slot freed, asks for a dispatch pass here
// instead of waiting out the scan interval (5 minutes by default). Events
// within DISPATCH_DEBOUNCE_MS coalesce into one pass. The pass is dispatchOnce
// alone, behind the scan's flag: the PR and merge sweeps ask GitHub about
// every card and have nothing to do with a card just posted, so they stay on
// the interval. A pass that finds a scan running asks again, since the scan
// may have picked its candidates before the event.
export const DISPATCH_DEBOUNCE_MS = 2000;
let dispatchPass = null;
let kickTimer = null;

export function requestDispatch() {
  if (!dispatchPass || kickTimer) return;
  kickTimer = setTimeout(async () => {
    kickTimer = null;
    try { await dispatchPass(); } catch (err) {
      console.error('Job dispatch pass failed:', err.message);
    }
  }, DISPATCH_DEBOUNCE_MS);
  // Never the thing keeping a process alive: the interval loop is the board.
  kickTimer.unref?.();
}

// --- Loop ---

let dispatchTimer = null;
let ciTimer = null;
// Bumped by every stop, so a tick still awaiting when the loop was stopped
// does not reschedule itself into a second, unstoppable loop.
let loopGeneration = 0;

// Self-rescheduling rather than setInterval so a slow git/gh pass can never
// overlap the next tick (same reasoning as startTreeScanLoop in git.js).
export function startDispatcher(createSession, broadcast, { onSessionCreated, killSession, respawnWorkers } = {}) {
  stopDispatcher();
  const generation = loopGeneration;
  const tick = async () => {
    try {
      if (boardSettings().running) {
        await runScan(createSession, broadcast, { onSessionCreated, killSession, respawnWorkers });
      }
    } catch (err) {
      console.error('Job dispatcher tick failed:', err.message);
    }
    if (generation === loopGeneration) dispatchTimer = setTimeout(tick, boardSettings().intervalMs);
  };
  // First tick soon after start so pressing Start feels responsive, rather than
  // appearing to do nothing until the first full interval elapses.
  dispatchTimer = setTimeout(tick, 2000);
  const ciTick = async () => {
    try {
      if (boardSettings().running) await checkReviewCi(broadcast, { killSession });
    } catch (err) {
      console.error('CI watch tick failed:', err.message);
    }
    if (generation === loopGeneration) ciTimer = setTimeout(ciTick, CI_POLL_MS);
  };
  ciTimer = setTimeout(ciTick, CI_POLL_MS);
  dispatchPass = async () => {
    if (!boardSettings().running) return;
    if (scanInFlight) { requestDispatch(); return; }
    scanInFlight = true;
    try {
      await dispatchOnce(createSession, broadcast, { onSessionCreated, killSession });
    } finally {
      scanInFlight = false;
    }
  };
}

export function stopDispatcher() {
  loopGeneration++;
  clearTimeout(dispatchTimer);
  clearTimeout(ciTimer);
  clearTimeout(kickTimer);
  clearTimeout(memoryRetryTimer);
  memoryRetryTimer = null;
  dispatchTimer = null;
  ciTimer = null;
  kickTimer = null;
  dispatchPass = null;
}
