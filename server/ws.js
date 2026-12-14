// WebSocket — connection management, message routing, broadcast

import { existsSync, rmSync, writeFileSync, mkdirSync } from 'fs';
import { basename, join } from 'path';
import { randomUUID } from 'crypto';
import {
  config, sessions, orphans, adoptingOrphans,
  codenamePool, colorCycler, nextSessionId,
  GIT_USER_TIMEOUT, isAllowedOrigin, PUBLIC_URL, CONFIG_DIR,
} from './state.js';
import { authEnabled, resolveToken, tokenFromRequest, publicUser, userById, loadUsers, WS_UNAUTHORIZED } from './auth.js';
import { saveActiveSession, removeActiveSession, syncOrphansToConfig, saveConfig, sessionOrigin, sessionPermissionFlags } from './config.js';
import { addRepo, removeRepo, folderBusy, scanFileTree, startTreeScanLoop, getDiff, broadcastReposList, gitExec, deleteBranch, discardWorktree, inWorktreeAddTurn, worktreeRisk } from './git.js';
import { createSessionFromConfig } from './pty.js';
import { startInNewWorktree, settingUp, setupCommandFor, setSetupCommand, setupNote, told } from './project-setup.js';
import { isTyping, sendText } from './messages.js';
import { redactEmails } from './account-migration.js';
import { autoTrusts, trustClaudeFolder } from './claude-trust.js';
import { statusPayload } from './billion-status.js';
import { roundView, startRoundNow, markDone } from './owner.js';
import { waitingPayload, dismissWaiting, answerWaiting, reopenQuestion, chatPayload, ownerSays, cancelOwnerMessage, telegramPayload, useTelegramChat, dismissTelegramChat, forgetTelegramChat } from './owner.js';
import { parseGitStatus, buildFileTree, safeFilename } from '../lib/helpers.js';
import { isValidJobAgent, sessionAgentFromCommand, jobRequiresPr, modelFromCommand } from '../lib/jobs.js';
import { jobSkillFamilies } from './skill-families.js';
import { refreshIfStale } from './models.js';
import { billionRuns, billionDir } from './billion.js';
import {
  addJob, updateJob, deleteJob, moveJob, updateSettings, setJobPaused, releaseJobHold, archiveJob,
  jobsPayload, broadcastJobs, runScan, relinkSessionToJob, allJobs,
  orphanResumePlan, findJobForBranch, returnJobsOfRemovedRepo, repoAtCap, boardGate, boardSettings, ghEnvForRepo,
  mergeLocalJob, jobOwnerId,
} from './jobs.js';
import { jobReview, jobReviewFile, jobNotes, saveNote, deleteNote, sendNotes } from './review.js';
import { memoryStatus } from './memory.js';

export const RESPAWN_NUDGE = 'Agent 007 restarted and you were re-spawned. Continue your card where you left off.';

// --- Client tracking ---
const clients = new Set();
// New on every server start. A page that reconnects to the same boot keeps
// its state and resyncs from the replay; a different one means a restart or
// an update, and the page reloads for the new code (public/modules/ws.js).
export const BOOT_ID = randomUUID();

export function broadcast(message) {
  // The owner's chat with Agent007 (server/owner.js) is theirs alone: their
  // browser, and nobody's while user accounts are on.
  // So are Telegram's chat offers: a chat id and who sent it, and the tab's
  // round (its brief) and status line, which are Agent007's words to the owner.
  if (['chat-message', 'telegram-state', 'round-state', 'billion-status'].includes(message.type)) {
    if (mayAnswerOwner()) broadcastToBrowsers(message);
    return;
  }
  // A terminal's output goes only to the windows showing it: every agent's
  // spinner to every browser is what buried a reply on a slow link. The rest
  // hear that it is busy, a few seconds late at most (the stalled badges).
  if (message.type === 'pty-output') {
    const data = JSON.stringify(message);
    for (const ws of clients) {
      if (ws.readyState === 1 && ws.watching?.sessionId === message.sessionId) ws.send(data);
    }
    if (!activityTimers.has(message.sessionId)) {
      activityTimers.set(message.sessionId, setTimeout(() => {
        activityTimers.delete(message.sessionId);
        broadcast({ type: 'pty-activity', sessionId: message.sessionId });
      }, ACTIVITY_MS));
    }
    return;
  }
  const data = JSON.stringify(message);
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(data);
  }
}
export const ACTIVITY_MS = 3000;
const activityTimers = new Map();   // sessionId -> the pty-activity due for it

// A window that starts showing a terminal gets its scrollback then, not at
// connect. Every chunk of it is a `replay` (not new output, so no activity);
// the first says `reset`, to clear what the window held, which may be stale.
function replayTo(ws, session) {
  const chunks = session.ringBuffer.getAll();
  for (let i = 0; i < chunks.length; i += 100) {
    const batch = chunks.slice(i, i + 100).join('');
    ws.send(JSON.stringify({ type: 'pty-output', sessionId: session.id, data: Buffer.from(batch).toString('base64'), replay: true, ...(i === 0 ? { reset: true } : {}) }));
  }
}

// Everyone gets the new tab, but only the window that asked for it switches to
// it — otherwise one person's spawn yanks every other browser off their tab.
function announceSession(session, requester) {
  const data = JSON.stringify(sessionPayload(session));
  const mine = JSON.stringify({ ...sessionPayload(session), focus: true });
  for (const ws of clients) {
    if (ws.readyState === 1) ws.send(ws === requester ? mine : data);
  }
}

export function sessionPayload(session) {
  const owner = userById(session.ownerId);
  return {
    type: 'session-created',
    sessionId: session.id,
    name: session.name,
    color: session.color,
    command: session.command,
    state: session.state,
    setupFailed: session.setupFailed || null,
    repoPath: session.repoPath,
    repoSlug: session.repoSlug,
    branchName: session.branchName,
    folder: !!session.folder,   // in a plain folder: no branch, diff or PR (server/git.js isFolderProject)
    changedCount: session.changedCount,
    additions: session.additions || 0,
    removals: session.removals || 0,
    commitsAhead: session.commitsAhead || 0,   // of a job's branch (server/git.js scanFileTree)
    ownerId: session.ownerId || null,
    ownerName: owner ? owner.displayName : null,
    ownerColor: owner ? owner.color : null,
    spawnedBy: session.spawnedBy || 'user',
    jobId: session.jobId || null,
    isBillion: !!session.isBillion,
    agent: session.agent || null,
    notice: session.notice || null,   // Agent007's: why it cannot talk yet
    // So a client builds its xterm at the pty's size before the scrollback
    // replay lands, instead of reflowing it into xterm's default 80x24.
    cols: session.pty.cols,
    rows: session.pty.rows,
  };
}

// Every window renders at the size it is sent, so one client's report reaches
// every browser: far past any real screen, and xterm allocates cols x rows.
const MAX_PTY_COLS = 1000;
const MAX_PTY_ROWS = 500;

// A pty has one size, and every window showing it gets the same bytes. So it
// takes the smallest of the owner's windows showing it (as tmux does): each
// sees the whole screen at the right width, a bigger one with some empty
// space. A view-only window has no say. Every window is told the size when it
// changes and renders its copy at exactly that.
function fitPtyToWatchers(session) {
  let cols = Infinity, rows = Infinity;
  for (const ws of clients) {
    const w = ws.watching;
    if (ws.readyState === 1 && w && w.sessionId === session.id && owns(ws, session.ownerId)) {
      cols = Math.min(cols, w.cols);
      rows = Math.min(rows, w.rows);
    }
  }
  if (cols === Infinity) return;   // no owner window is showing it: keep the last size
  if (cols === session.pty.cols && rows === session.pty.rows) return;
  try {
    session.pty.resize(cols, rows);
  } catch (err) {
    // The pty can die a moment before onExit marks the session exited, and
    // this runs from the socket close handler too, outside any try.
    console.warn(`pty resize failed for ${session.id}: ${err.message}`);
    return;
  }
  session.lastResizeAt = Date.now();
  broadcast({ type: 'pty-size', sessionId: session.id, cols, rows });
}

// Delete an orphan's worktree and branch and forget it. False when the
// worktree could not be removed (the orphan stays).
async function deleteOrphan(orphan) {
  if (!await discardWorktree(orphan.repoPath, orphan.worktreePath)) return false;
  await deleteBranch(orphan.repoPath, orphan.branchName);
  codenamePool.recycle(orphan.name);
  if (orphan.worktreePath) codenamePool.recycle(basename(orphan.worktreePath)); // differs after a rename
  orphans.delete(orphan.id);
  syncOrphansToConfig(broadcast);
  broadcastOrphansList();
  return true;
}

// What removing a repo takes with it: its live sessions and orphans, and (with
// `risk`) which of them hold work that is nowhere else, read by the same
// checks removeWorktree uses to decide an orphan. Agent007's own folder is never
// removable.
async function repoRemovalPlan(repoPath, { risk = true } = {}) {
  if (typeof repoPath !== 'string' || !config.repos.some(r => r.path === repoPath)) return { error: 'That repo is not on the board' };
  if (repoPath === billionDir()) return { error: "Agent007's own folder can't be removed" };
  const live = [...sessions.values()].filter(x => x.repoPath === repoPath && !x.isBillion);
  const kept = [...orphans.values()].filter(o => o.repoPath === repoPath);
  const items = [];
  if (risk) {
    for (const [kind, list] of [['agent', live], ['orphan', kept]]) {
      for (const x of list) {
        const r = x.worktreePath && existsSync(x.worktreePath) ? await worktreeRisk(x) : { uncommitted: false, unpushed: 0 };
        items.push({ name: x.name, kind, uncommitted: r.uncommitted, unpushed: r.unpushed });
      }
    }
  }
  return { sessions: live, orphans: kept, items };
}

// Closes every agent of the repo with nothing kept, deletes its orphans, and
// only then takes the repo off the list. The repo's own folder is never touched.
const removingRepos = new Set();
async function removeRepoWithAgents(repoPath, plan, killSession) {
  if (removingRepos.has(repoPath)) return;
  removingRepos.add(repoPath);
  try {
    for (const s of plan.sessions) {
      try { await killSession(s.id, { discardChanges: true, force: true }); } catch (err) {
        console.error(`remove-repo: closing ${s.name} failed:`, err.message);
      }
    }
    await returnJobsOfRemovedRepo(repoPath, broadcast, { killSession });
    // A close that could not finish leaves an orphan: swept with the rest.
    for (const o of [...orphans.values()].filter(o => o.repoPath === repoPath)) await deleteOrphan(o);
    try { await gitExec(['-C', repoPath, 'worktree', 'prune']); } catch {}
    removeRepo(repoPath, broadcast);
  } finally {
    removingRepos.delete(repoPath);
  }
}

export function broadcastOrphansList() {
  broadcast({ type: 'orphans-list', orphans: [...orphans.values()] });
}

// --- Re-spawn ---

// An orphan back as a session in its own worktree, resuming its own
// conversation: the UI's Re-spawn, Agent007's respawn_agent and the startup
// pass all come through here. Only the UI's Re-spawn (`recreate`) rebuilds a
// vanished worktree from its branch; the other two never make a worktree and
// report it instead, leaving the orphan for the owner. `requester` is the
// window whose tab should take focus. Returns { session } | { error, command? }.
export async function respawnOrphan(orphanId, { recreate = false, requester = null } = {}) {
  const orphan = orphans.get(orphanId);
  if (!orphan) return { error: 'Orphan not found' };
  if (adoptingOrphans.has(orphanId)) return { error: `${orphan.name} is already restarting` };
  adoptingOrphans.add(orphanId);
  try {
    let recreated = false;
    if (!existsSync(join(orphan.worktreePath, '.git'))) {
      if (!recreate) return { error: 'Worktree directory no longer exists', gone: true };
      if (orphan.repoPath && orphan.branchName && existsSync(orphan.repoPath)) {
        try {
          try { rmSync(orphan.worktreePath, { recursive: true }); } catch {}
          await inWorktreeAddTurn(orphan.repoPath, async () => {
            await gitExec(['-C', orphan.repoPath, 'worktree', 'prune']);
            await gitExec(['-C', orphan.repoPath, 'worktree', 'add', orphan.worktreePath, orphan.branchName]);
          });
          recreated = true;
        } catch (err) { console.error(`Failed to re-create worktree for ${orphan.name}:`, err.message || err.stderr); }
      }
      if (!recreated) {
        // Dropping the orphan record has to hand its codename back, or the
        // name is burned for the life of the process — nothing else releases
        // it. The branch needs no bookkeeping: git is asked directly at spawn
        // time, so whether this branch still exists takes care of itself.
        codenamePool.recycle(orphan.name);
        if (orphan.worktreePath) codenamePool.recycle(basename(orphan.worktreePath)); // differs after a rename
        orphans.delete(orphanId);
        syncOrphansToConfig(broadcast);
        broadcastOrphansList();
        return { error: 'Worktree directory no longer exists' };
      }
    }
    // Per CLI: a Codex agent revived with `claude --continue` has no
    // conversation to continue and dies at once. The new session keeps
    // only what the orphan RECORD said (possibly nothing): a CLI picked
    // by a card, a transcript or the default is a guess, and writing it
    // down would make a wrong one permanent.
    const plan = orphanResumePlan(orphan);
    const { mode, flags } = plan;
    // Agent 007 restarted while its worktree was being set up: there is no
    // conversation to resume, so it starts as it was going to, and is told.
    const unstarted = typeof orphan.startCommand === 'string' ? orphan.startCommand : null;
    const command = unstarted || plan.command;
    // The card it worked on: its saved jobId, or (an older record) the
    // one on its branch in its repo — the same lookup relinkSessionToJob
    // makes below. With one, it comes back as that card's board worker.
    const card = findJobForBranch(orphan);
    const spawnedBy = card ? 'board' : 'user';
    const autoTrust = autoTrusts({ spawnedBy, worktreePath: orphan.worktreePath, command });
    if (autoTrust && sessionAgentFromCommand(command) === 'claude') trustClaudeFolder(orphan.worktreePath);
    // A worktree rebuilt here is a new one, so it is set up first; one that was
    // there is resumed as it is.
    const result = (recreated ? startInNewWorktree : createSessionFromConfig)({
      sessionId: nextSessionId(),
      name: orphan.name,
      color: orphan.color,
      command,
      repoPath: orphan.repoPath,
      worktreePath: orphan.worktreePath,
      branchName: orphan.branchName,
      repoSlug: orphan.repoSlug,
      cocktail: (orphan.branchName || '').split('/').pop(),
      isTUI: true,
      ownerId: orphan.ownerId || null,
      agent: isValidJobAgent(orphan.agent) ? orphan.agent : null,
      // Under a card's or the board's mode the session records no
      // flags of its own: they decide again next time. Under its own
      // recorded flags, it keeps them.
      permissionFlags: mode ? [] : flags,
      origin: orphan.origin === 'board' ? 'board' : 'user',
      spawnedBy, jobId: card?.id || null, autoTrust,
      approvalsToBillion: card ? card.postedByBillion === true : orphan.approvalsToBillion === true,
      skills: card ? jobSkillFamilies(card, jobRequiresPr(card)) : orphan.repoPath ? ['engineering'] : [],
      // A local job gets no GitHub account, as at its first spawn (server.js).
      ghEnv: card && card.local !== true ? await ghEnvForRepo(orphan.repoPath) : {},
    }, broadcast, { announce: (s) => announceSession(s, null), unstarted: !!unstarted, latest: () => unstarted || orphanResumePlan(orphan).command });
    if (result.error) return { error: result.error, command };
    const session = result.session;
    sessions.set(session.id, session);
    saveActiveSession(session, broadcast);
    if (!settingUp(session)) startTreeScanLoop(session, broadcast);
    // Its worktree is as the cut-short setup left it, unless rebuilt just now.
    const cut = orphan.setupCut && !recreated ? setupCommandFor(orphan.repoPath) : null;
    if (cut) told(result, setupNote({ command: cut, result: 'cut short by a restart of Agent 007' }), 'cut short by a restart');
    // If this orphan was a job's agent, put them back together — matched
    // on the branch, the only identifier that survives a restart.
    const relinked = relinkSessionToJob(session, broadcast);
    if (relinked) {
      broadcast({
        type: 'notification', level: 'info',
        message: `${session.name} reconnected to job "${relinked.title}"`,
      });
      // `claude --continue` resumes at the prompt and waits there. Typed
      // once it rests at the prompt; a card in Review has nothing to do.
      if (relinked.state === 'in-progress') sendText(session, RESPAWN_NUDGE);
    }
    orphans.delete(orphanId);
    syncOrphansToConfig(broadcast);
    announceSession(session, requester);
    broadcastOrphansList();
    return { session };
  } finally {
    adoptingOrphans.delete(orphanId);
  }
}

// --- Restart ---

export const RESTART_NUDGE = 'You were restarted. Continue your card where you left off.';
const restarting = new Set();   // session ids with a Restart in flight

// What Restart runs for an exited session: its own CLI resuming its own
// conversation, through the same plan an orphan's re-spawn uses (the card's
// permission mode and model, or the flags and model it was started with).
// A command that is neither Claude Code nor Codex just runs again.
export function restartPlan(session) {
  // Its setup ran but its agent never started (server/project-setup.js).
  if (session.startCommand) return { command: session.startCommand, mode: null, flags: sessionPermissionFlags(session) };
  const agent = isValidJobAgent(session.agent) ? session.agent : sessionAgentFromCommand(session.command);
  if (!agent) return { command: session.command, mode: null, flags: sessionPermissionFlags(session) };
  return orphanResumePlan({
    name: session.name, repoPath: session.repoPath, branchName: session.branchName,
    // A hand-started agent outside a repo resumes in the folder it ran in.
    worktreePath: session.worktreePath || session.cwd,
    jobId: session.jobId || null, origin: sessionOrigin(session), agent,
    permissionFlags: sessionPermissionFlags(session),
    claudeSessionId: session.claudeSessionId || null,
    model: modelFromCommand(session.command),
  });
}

// Restart: one button for any agent that is not running. An exited session
// (its CLI quit: an update, a crash, a stray /exit) comes back in place — same
// tab, session id and card — resuming its conversation; an orphan goes through
// respawnOrphan. Agent007 is started by the caller (startBillion). Never for a
// running session, and never twice at once. Returns { session } | { error }.
export async function restartSession(sessionId, { requester = null } = {}) {
  const old = sessions.get(sessionId);
  // Closing (killSession is awaiting git): it is on its way out, not back.
  if (!old || old.closing) return { error: 'Agent not found' };
  if (!old.exited || old.accountRotating) return { error: `${old.name} is already running` };
  if (restarting.has(sessionId)) return { error: `${old.name} is already restarting` };
  // A plain folder takes one agent at a time (server/git.js folderBusy).
  const busy = old.folder ? folderBusy(old.repoPath) : null;
  if (busy) return { error: `${old.repoSlug} is a plain folder (no git), and ${busy} is already working in it. Only one agent at a time works in a folder without git.` };
  restarting.add(sessionId);
  try {
    const { command, mode, flags } = restartPlan(old);
    const workDir = old.worktreePath || (old.folder ? old.cwd : null);
    const autoTrust = autoTrusts({ spawnedBy: old.spawnedBy, worktreePath: workDir, command });
    if (autoTrust && sessionAgentFromCommand(command) === 'claude') trustClaudeFolder(workDir);
    const result = createSessionFromConfig({
      ...old, sessionId: old.id, command, autoTrust,
      permissionFlags: mode ? [] : flags,
    }, broadcast);
    if (result.error) return { error: result.error, command };
    const session = result.session;
    session.ringBuffer = old.ringBuffer;   // a reload still shows what came before
    if (old.firstNote) told(result, old.firstNote, old.setupFailed);   // its setup failed, and then its agent could not start
    sessions.set(session.id, session);
    if (session.worktreePath) {
      removeActiveSession(session.worktreePath, broadcast);
      saveActiveSession(session, broadcast);
      startTreeScanLoop(session, broadcast);
    }
    const card = session.jobId ? allJobs().find(j => j.id === session.jobId) : null;
    if (card?.state === 'in-progress' && card.agentSessionId === session.id) sendText(session, RESTART_NUDGE);
    announceSession(session, requester);
    broadcastJobs(broadcast);
    console.log(`Restarted ${session.name}: ${command}`);
    return { session };
  } finally {
    restarting.delete(sessionId);
  }
}

// The card an orphan worked, when Agent007 posted it; null otherwise. Hand-
// started agents and other people's cards are never Agent007's to bring back:
// the orphan must have been that card's worker (its saved card, or a board
// worker from before cards were saved), not merely an agent on its branch.
function billionCardOf(orphan) {
  const card = findJobForBranch(orphan);
  if (card?.postedByBillion !== true) return null;
  return orphan.jobId === card.id || (!orphan.jobId && orphan.origin === 'board') ? card : null;
}

// Agent007's respawn_agent: one orphan on a card it posted, by name. Same
// access rule as read_agent_screen (same owner, Agent007's card), and the
// board's per-repo cap holds.
export async function respawnAgent(from, name) {
  if (!from?.isBillion) return { error: 'Only Agent007 can re-spawn agents.' };
  const named = [...orphans.values()].filter(o => o.name === name && (o.ownerId || null) === (from.ownerId || null));
  if (!named.length) return { error: `No orphaned agent named "${name}". Only agents parked in the orphans list can be re-spawned; list_jobs shows which agent worked each card.` };
  const orphan = named.find(billionCardOf);
  if (!orphan) return { error: `${name} is not on a card you posted. You can re-spawn only the workers on your own cards, not agents the owner started by hand or workers on someone else's cards.` };
  if (!existsSync(join(orphan.worktreePath, '.git'))) {
    return { error: `${name}'s worktree is gone (${orphan.worktreePath}), so there is nothing to resume. Its work, if any was committed, is on branch ${orphan.branchName}; tell the owner rather than re-posting the card.` };
  }
  if (repoAtCap(orphan.repoPath)) {
    return { error: `${orphan.repoSlug || orphan.repoPath} already has ${boardSettings().maxPerRepo} agent(s) at work, the board's cap. Try again when one finishes.` };
  }
  // The board-wide limit and the memory gate hold for a re-spawn too.
  const gate = boardGate(await memoryStatus());
  if (!gate.room) return { error: `${gate.reason} Try again later.` };
  const card = billionCardOf(orphan);
  const result = await respawnOrphan(orphan.id);
  if (result.error) return { error: `Could not re-spawn ${name}: ${result.error}` };
  console.log(`Agent007 re-spawned ${name} on "${card.title}"`);
  return { name, card };
}

// After a restart the board brings back its own workers, on its first scan
// while it is running (and every scan after, for any left over): each orphan the
// restart made (reason 'server-restart') whose card Agent007 posted and is
// still In progress. A card in Review needs no worker. Paced one spawn per
// `paceMs`; a repo at its cap keeps the rest as orphans for the next pass
// (every scan runs one). RESPAWN_BOARD_WORKERS=0 turns it off.
export const RESPAWN_PACE_MS = 2000;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function respawnBoardWorkers({ paceMs = RESPAWN_PACE_MS, env = process.env, memory = memoryStatus } = {}) {
  if (env.RESPAWN_BOARD_WORKERS === '0') return [];
  const due = (o) => orphans.has(o.id) && o.reason === 'server-restart'
    && billionCardOf(o)?.state === 'in-progress' && existsSync(join(o.worktreePath, '.git'));
  const back = [];
  // Read only when there is someone to bring back.
  const reading = [...orphans.values()].some(due) ? await Promise.resolve().then(() => memory()).catch(() => null) : null;
  // The board-wide limit and the memory gate count too: a worker brought back
  // is one more process, the same as a new one.
  const ready = (o) => due(o) && !repoAtCap(o.repoPath) && boardGate(reading).room > 0;
  for (const orphan of [...orphans.values()].filter(due)) {
    if (!ready(orphan)) continue;
    // Checked again after the wait: the owner may have acted meanwhile.
    if (back.length) { await sleep(paceMs); if (!ready(orphan)) continue; }
    const card = billionCardOf(orphan);
    // A throw must not stop the scan: dispatch runs after this pass.
    let result;
    try { result = await respawnOrphan(orphan.id); } catch (err) { result = { error: err.message }; }
    if (result.error) { console.warn(`  Could not re-spawn ${orphan.name}: ${result.error}`); continue; }
    console.log(`  Re-spawned ${orphan.name} on "${card.title}"`);
    back.push(orphan.name);
  }
  return back;
}

// --- Presence (phase 1) ---
// The distinct set of authenticated users currently connected. Empty when auth
// is disabled (no identities to report).
export function broadcastPresence() {
  const seen = new Map();
  for (const ws of clients) {
    if (ws.readyState === 1 && ws.user) seen.set(ws.user.id, publicUser(ws.user));
  }
  broadcast({ type: 'presence', users: [...seen.values()] });
}

// --- WebSocket origin check (B3) ---
// verifyClient rejects the handshake for disallowed origins. localhost is always
// allowed; add remote hostnames via ALLOWED_ORIGINS (see server/state.js).
// Requests with no Origin header are allowed (same-origin or non-browser).
export function verifyClient({ origin }) {
  return isAllowedOrigin(origin);
}

// --- Ownership (phase 2) ---
// Only the owner may control a session/orphan. When auth is disabled (single-
// player) or the item is unowned (spawned before auth existed), anyone may.
//
// Two rejection shapes for non-owners, by design:
//  - high-frequency streaming (pty-input, pty-resize): silently drop, so a
//    read-only viewer's keystrokes don't spam a notification per character.
//  - discrete user actions (kill, upload-file, refresh-tree, restart,
//    orphan delete): call denyControl() to surface a read-only notice.
// Match this when wiring any new gated message.
function owns(ws, ownerId) {
  if (!authEnabled()) return true;
  if (!ownerId) return true;
  return !!(ws.user && ws.user.id === ownerId);
}
// Answering or dismissing Agent007's questions to the owner. Agent007 belongs to
// no one, so with user accounts on nobody may type into it (see pty-input),
// and nobody may answer for the owner either.
export function mayAnswerOwner() {
  return !authEnabled();
}
const readOnly = (name, ownerId) => `Read-only — ${name} is owned by ${userById(ownerId)?.displayName || 'someone else'}`;
function denyControl(ws, name, ownerId) {
  ws.send(JSON.stringify({ type: 'notification', level: 'error', message: readOnly(name, ownerId) }));
}

// --- Setup ---
export const HEARTBEAT_MS = 30 * 1000;
// Both sides normalised through URL, so a default port written one way and
// not the other still matches. PUBLIC_URL's page counts too: a proxy may pass
// its own Host (nginx's default) rather than the browser's.
export function fromBrowser(req) {
  const origin = req.headers.origin;
  if (!origin || !isAllowedOrigin(origin)) return false;
  try { return new URL(origin).host === new URL(`http://${req.headers.host}`).host || new URL(origin).origin === PUBLIC_URL; } catch { return false; }
}

// To the sockets of the owner's own pages only (fromBrowser above).
export function broadcastToBrowsers(payload) {
  const data = JSON.stringify(payload);
  for (const client of clients) {
    if (client.readyState === 1 && client.fromBrowser) client.send(data);
  }
}

export function setupWebSocket(wss, { createSession, killSession, startBillion, switchBillion, accountAction, accountState, officeState, officeLive, heartbeatMs = HEARTBEAT_MS }) {
  // A socket left half-dead by a network change stays open on both ends until
  // something is sent and goes unanswered: one missed pong and it is cut.
  const heartbeat = setInterval(() => {
    for (const ws of clients) {
      if (ws.isAlive === false) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch {}
    }
  }, heartbeatMs);
  heartbeat.unref?.();
  wss.on('close', () => clearInterval(heartbeat));

  wss.on('connection', (ws, req) => {
    // Auth gate (phase 1): when users are configured, require a valid token
    // (?token= on the WS URL, since browsers can't set handshake headers).
    // Close code 4401 tells the client to prompt for a token.
    const enabled = authEnabled();
    const user = enabled ? resolveToken(tokenFromRequest(req)) : null;
    if (enabled && !user) {
      try { ws.close(WS_UNAUTHORIZED, 'Unauthorized'); } catch {}
      return;
    }
    ws.user = user; // null when auth is disabled
    clients.add(ws);
    ws.isAlive = true;
    // Any message proves the link too: through a proxy (cloudflared, Tailscale
    // Serve) or from a suspended tab a protocol pong can go missing while the
    // page's own 15 s ping still arrives, and a healthy page was being cut.
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', () => { ws.isAlive = true; });

    // Tell the client who it is and whether auth is on.
    // platform lets the client offer the right shell preset (bash vs PowerShell).
    // sessionIds: a page reconnecting in place drops tabs closed while it was away.
    ws.send(JSON.stringify({ type: 'welcome', bootId: BOOT_ID, sessionIds: [...sessions.keys()], authEnabled: enabled, user: publicUser(user), platform: process.platform, billionEnabled: billionRuns() }));

    // Send repos list
    ws.send(JSON.stringify({
      type: 'repos-list',
      repos: config.repos.map(r => ({ path: r.path, slug: basename(r.path), exists: existsSync(r.path), kind: r.kind === 'folder' ? 'folder' : 'git' })),
    }));

    // Send existing sessions, Agent007 first: a window that has not picked a
    // tab opens the first one it is sent, and Agent007 is the default.
    const replay = [...sessions.values()].sort((a, b) => Number(!!b.isBillion) - Number(!!a.isBillion));
    for (const session of replay) {
      ws.send(JSON.stringify(sessionPayload(session)));
      if (session.fileTree && session.fileTree.length > 0) {
        ws.send(JSON.stringify({
          type: 'file-tree', sessionId: session.id,
          tree: buildFileTree(session.fileTree, basename(session.repoPath)),
          files: session.fileTree, changedCount: session.changedCount,
          additions: session.additions || 0, removals: session.removals || 0,
        }));
      }
    }

    ws.send(JSON.stringify({ type: 'orphans-list', orphans: [...orphans.values()] }));
    ws.send(JSON.stringify(jobsPayload()));
    ws.send(JSON.stringify(waitingPayload()));
    // The page this server serves: an Origin that is allowed and is this
    // server's own host. A plain socket from a shell sends none, and a page
    // on another local port has another; both are refused the account switch.
    ws.fromBrowser = fromBrowser(req);
    // The owner's Claude account state, only where the owner may act on it.
    if (accountState && mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(accountState()));
    // So is their chat with Agent007.
    if (mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(chatPayload()));
    if (mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(telegramPayload()));
    if (mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(roundView()));
    if (mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(statusPayload()));
    // The team office (server/office-client.js): joined, or the solo room's `allowed`. Never its token.
    const office = mayAnswerOwner() && ws.fromBrowser && officeState?.();
    if (office) ws.send(JSON.stringify(office));

    broadcastPresence();

    ws.on('message', async (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }

      // Re-check auth per message (connect-time gating alone misses two cases):
      //  - a socket that connected while auth was disabled, then auth was enabled
      //  - a user removed from users.json while their socket is still open
      // Both must lose access without waiting for a voluntary reconnect.
      if (authEnabled() && !(ws.user && loadUsers().some(u => u.id === ws.user.id))) {
        try { ws.close(WS_UNAUTHORIZED, 'Unauthorized'); } catch {}
        return;
      }

      try {
      switch (msg.type) {
        case 'spawn': {
          const result = await createSession(
            msg.command || 'claude', msg.name, msg.repoPath || null, msg.branch || null,
            ws.user ? ws.user.id : null,
            // Optional: branch from somewhere other than the repo's base branch.
            { startPoint: typeof msg.startPoint === 'string' && msg.startPoint.trim() ? msg.startPoint.trim() : null },
          );
          if (result.error) {
            ws.send(JSON.stringify({ type: 'spawn-error', command: msg.command || 'claude', error: result.error }));
          } else if (result.session) {
            announceSession(result.session, ws);
          }
          break;
        }
        case 'pty-input': {
          const session = sessions.get(msg.sessionId);
          // Non-owners are read-only: silently drop input (no per-keystroke error).
          // Agent007 belongs to no one, so with user accounts nobody may type
          // into it — not even in the second before the check stops it.
          if (session && !session.exited && !session.accountRotating && owns(ws, session.ownerId) && !(session.isBillion && authEnabled())) {
            // Holds agent messages back while a person is mid-line (messages.js).
            if (isTyping(msg.data)) session.lastUserInputAt = Date.now();
            session.pty.write(msg.data);
          }
          break;
        }
        case 'pty-resize': {
          // A window reports the terminal it is showing and how much of it
          // fits, or sessionId null when it shows none (the job board,
          // another view, a hidden browser tab). One terminal at a time, so
          // it stops counting towards whichever it showed before. Any window
          // may report; fitPtyToWatchers counts only the owner's.
          const session = msg.sessionId == null ? null : sessions.get(msg.sessionId);
          const fits = Number.isInteger(msg.cols) && Number.isInteger(msg.rows)
            && msg.cols > 0 && msg.rows > 0 && msg.cols <= MAX_PTY_COLS && msg.rows <= MAX_PTY_ROWS;
          // An exited one is still watched, for its last screen, but not fitted.
          if (msg.sessionId != null && !(session && fits)) break;
          const prev = ws.watching && sessions.get(ws.watching.sessionId);
          ws.watching = session ? { sessionId: session.id, cols: msg.cols, rows: msg.rows } : null;
          if (prev && prev !== session && !prev.exited) fitPtyToWatchers(prev);
          if (session && prev !== session) replayTo(ws, session);
          if (session && !session.exited) fitPtyToWatchers(session);
          break;
        }
        // The office's Live page (public/modules/office-live.js): this page
        // opened or closed a teammate's screen. The owner's own pages only.
        case 'office-live': {
          if (officeLive && mayAnswerOwner() && ws.fromBrowser) officeLive(ws, msg.open === true);
          break;
        }
        // The page's own heartbeat (public/modules/ws.js): any answer will do.
        case 'ping': {
          ws.send('{"type":"pong"}');
          break;
        }
        case 'billion-start': {
          // Say why, rather than a Start button that silently does nothing
          // (it can outlive the switch-off: user accounts are read live).
          if (!billionRuns()) {
            ws.send(JSON.stringify({ type: 'spawn-error', command: 'claude', error: 'Agent007 is off: turned off with AGENT007=0, or user accounts are enabled' }));
            break;
          }
          const result = await startBillion();
          if (result.error) ws.send(JSON.stringify({ type: 'spawn-error', command: 'claude', error: result.error }));
          // Already running (a second click): everyone has its tab already.
          else if (!result.existing) announceSession(result.session, ws);
          break;
        }
        case 'billion-switch': {
          // Moves Agent007 to the other CLI: handover, stop, start
          // (server/billion.js). Refused where Start is.
          if (!billionRuns()) {
            ws.send(JSON.stringify({ type: 'spawn-error', command: 'billion', error: 'Agent007 is off: turned off with AGENT007=0, or user accounts are enabled' }));
            break;
          }
          const result = await switchBillion(msg.agent);
          if (result.error) ws.send(JSON.stringify({ type: 'spawn-error', command: 'billion', error: result.error }));
          else if (!result.existing) announceSession(result.session, ws);
          break;
        }
        case 'account': {
          // The owner's Claude account switch (server/account-migration.js):
          // setup, arm, migrate, rollback, retire. The owner alone, like
          // answering Agent007, and only from this server's own page: no board
          // tool reaches it, and a socket opened without an Origin (a script
          // in an agent's shell), or with another site's, is refused. That is
          // friction, not a sandbox: a process running as the owner can forge
          // an Origin, and can reach the Keychain itself without this server.
          // The charter forbids it. A refusal goes back as account-error, which
          // the panel shows in place; the state follows so its buttons wake up.
          let result;
          try {
            result = !accountAction ? { error: 'Not available.' }
              : !mayAnswerOwner() ? { error: 'Only the owner switches accounts, and with user accounts on nobody does.' }
              : !ws.fromBrowser ? { error: 'Accounts are switched from the browser only.' }
              : await accountAction(msg);
          } catch (err) {
            console.error('Account action failed:', redactEmails(err.message));
            result = { error: `Account action failed: ${err.message}` };
          }
          if (result?.error) ws.send(JSON.stringify({ type: 'account-error', message: result.error }));
          if (accountState && mayAnswerOwner() && ws.fromBrowser) ws.send(JSON.stringify(accountState()));
          break;
        }
        case 'waiting-dismiss': {
          if (typeof msg.id === 'string' && mayAnswerOwner()) dismissWaiting(msg.id, broadcast);
          break;
        }
        case 'waiting-answer': {
          if (typeof msg.id !== 'string') break;
          const result = mayAnswerOwner()
            ? await answerWaiting(msg.id, msg.answer, 'app', { broadcast })
            : { error: 'Only the owner answers Agent007, and with user accounts on nobody does.' };
          if (result.error) ws.send(JSON.stringify({ type: 'waiting-error', id: msg.id, error: result.error }));
          break;
        }
        // Undo on "you answered: ...", for a minute after.
        case 'waiting-reopen': {
          if (typeof msg.id !== 'string') break;
          const result = mayAnswerOwner()
            ? await reopenQuestion({ id: msg.id }, { broadcast, owner: true })
            : { error: 'Only the owner answers Agent007, and with user accounts on nobody does.' };
          if (result.error) ws.send(JSON.stringify({ type: 'waiting-error', id: msg.id, error: result.error }));
          break;
        }
        // The Agent007 tab's text box: typed into Agent007's terminal as
        // [Owner via app], from the owner's browser only.
        case 'chat-send': {
          const result = !mayAnswerOwner() ? { error: 'Only the owner talks to Agent007 here, and with user accounts on nobody does.' }
            : !ws.fromBrowser ? { error: 'Agent007 is messaged from the browser only.' }
            // The page's nonce is the message's idempotency key, as a voice
            // turn's utterance id is: one sent again after a dropped
            // connection is the message already in the thread, not a second.
            : await ownerSays(msg.text, { answers: typeof msg.answers === 'string' ? msg.answers : undefined,
              quotes: typeof msg.quotes === 'string' ? msg.quotes : undefined, files: msg.files, broadcast,
              utterance: typeof msg.nonce === 'string' && msg.nonce.length <= 64 ? `chat-${msg.nonce}` : undefined });
          ws.send(JSON.stringify({ type: 'chat-sent', nonce: msg.nonce, ...(result.error ? { error: result.error } : {}) }));
          break;
        }
        // Cancel on the owner's message still waiting to be typed into
        // Agent007's terminal: the owner's browser only, like chat-send.
        case 'chat-cancel': {
          if (typeof msg.id !== 'string') break;
          const result = !mayAnswerOwner() ? { error: 'Only the owner talks to Agent007 here, and with user accounts on nobody does.' }
            : !ws.fromBrowser ? { error: 'Agent007 is messaged from the browser only.' }
            : cancelOwnerMessage(msg.id, { broadcast });
          ws.send(JSON.stringify({ type: 'chat-cancelled', id: msg.id, ...(result.delivered ? { delivered: true } : {}), ...(result.error ? { error: result.error } : {}) }));
          break;
        }
        // The Agent007 tab's "Start the round now", and Done on a round's item
        // (or several, from "1d 3d" typed in a card's box): the owner's browser only.
        case 'round-start':
        case 'round-done': {
          const nums = Array.isArray(msg.nums) ? msg.nums.filter(n => Number.isInteger(n) && n > 0 && n < 1000).slice(0, 50) : [];
          const result = !mayAnswerOwner() ? { error: 'Only the owner runs the briefings, and with user accounts on nobody does.' }
            : !ws.fromBrowser ? { error: 'Briefings are run from the browser only.' }
            : msg.type === 'round-start' ? await startRoundNow({ broadcast })
            : nums.length ? await markDone(nums, 'app', { broadcast })
            : { error: 'Which item?' };
          if (result.error) {
            if (msg.type === 'round-done' && typeof msg.id === 'string') ws.send(JSON.stringify({ type: 'waiting-error', id: msg.id, error: result.error }));
            else ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          }
          break;
        }
        // "Use this chat" on a Telegram chat offer, its dismiss, and Settings'
        // "Change" that forgets the chat: the owner's
        // browser only, like chat-send, since the chat picked is who talks to Agent007.
        case 'telegram-use':
        case 'telegram-dismiss':
        case 'telegram-forget': {
          if (msg.type !== 'telegram-forget' && typeof msg.chatId !== 'string') break;
          const result = !mayAnswerOwner() ? { error: 'Only the owner connects Telegram, and with user accounts on nobody does.' }
            : !ws.fromBrowser ? { error: 'Telegram is connected from the browser only.' }
            : msg.type === 'telegram-use' ? await useTelegramChat(msg.chatId, { broadcast })
            : msg.type === 'telegram-forget' ? forgetTelegramChat({ broadcast })
            : (dismissTelegramChat(msg.chatId, { broadcast }), {});
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        case 'kill': {
          const session = sessions.get(msg.sessionId);
          if (session && !owns(ws, session.ownerId)) { denyControl(ws, session.name, session.ownerId); break; }
          await killSession(msg.sessionId);
          break;
        }
        case 'add-repo': {
          const result = await addRepo(msg.path, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'repo-error', error: result.error }));
          break;
        }
        // A project's setup command, read and set: it runs on this machine in
        // every new worktree, so from the owner's own page only, like the
        // account switch above, and answered to that page alone.
        case 'project-setup':
        case 'project-setup-set': {
          const allowed = mayAnswerOwner() && ws.fromBrowser && typeof msg.path === 'string' && msg.path !== billionDir();
          const result = !allowed ? { error: 'Only the owner sets this, in the app, and with user accounts on nobody does.' }
            : msg.type === 'project-setup-set' ? setSetupCommand(msg.path, msg.command, broadcast)
            : { command: setupCommandFor(msg.path) || '' };
          ws.send(JSON.stringify({ type: 'project-setup', path: msg.path, saved: msg.type === 'project-setup-set' && !result.error, ...result }));
          break;
        }
        case 'remove-repo-check': {
          const plan = await repoRemovalPlan(msg.path);
          const denied = plan.error ? null : [...plan.sessions, ...plan.orphans].find(x => !owns(ws, x.ownerId));
          if (denied) { denyControl(ws, denied.name, denied.ownerId); break; }
          ws.send(JSON.stringify(plan.error
            ? { type: 'notification', level: 'error', message: plan.error }
            : { type: 'repo-removal-preview', path: msg.path, slug: basename(msg.path), agents: plan.items }));
          break;
        }
        case 'remove-repo': {
          const plan = await repoRemovalPlan(msg.path, { risk: false });
          if (plan.error) { ws.send(JSON.stringify({ type: 'notification', level: 'error', message: plan.error })); break; }
          const denied = [...plan.sessions, ...plan.orphans].find(x => !owns(ws, x.ownerId));
          if (denied) { denyControl(ws, denied.name, denied.ownerId); break; }
          await removeRepoWithAgents(msg.path, plan, killSession);
          break;
        }
        case 'rename-session': {
          const session = sessions.get(msg.sessionId);
          if (!session) break;
          if (!owns(ws, session.ownerId)) { denyControl(ws, session.name, session.ownerId); break; }
          // send_message finds Agent007 by name, so the name is fixed.
          if (session.isBillion) {
            ws.send(JSON.stringify({ type: 'notification', level: 'error', message: `${session.name}'s name can't be changed` }));
            break;
          }
          const name = typeof msg.name === 'string' ? msg.name.trim().slice(0, 40) : '';
          if (!/[a-zA-Z0-9]/.test(name) || name === session.name) break;
          // The pool holds every live label, every orphan's label, and every
          // worktree directory's codename, so one lookup covers all three. The
          // one name this session may reclaim is its own directory's codename.
          const dirName = session.worktreePath ? basename(session.worktreePath) : null;
          if (codenamePool.has(name) && name !== dirName) {
            ws.send(JSON.stringify({ type: 'notification', level: 'error', message: `An agent named ${name} already exists` }));
            break;
          }
          const oldName = session.name;
          session.name = name;
          // Only the label moves. The worktree directory keeps its codename:
          // moving it under a live PTY would strand the agent's cwd. That codename
          // stays reserved until the directory is gone (killSession, delete-orphan),
          // or the next spawn in this repo would try to create the same path.
          if (oldName !== dirName) codenamePool.recycle(oldName);
          codenamePool.addUsed(name);
          const rec = config.activeSessions.find(s => s.worktreePath && s.worktreePath === session.worktreePath);
          if (rec) rec.name = name;
          for (const job of allJobs()) {
            if (job.agentSessionId === session.id) job.agentName = name;
          }
          saveConfig(broadcast);
          broadcast({ type: 'session-renamed', sessionId: session.id, name });
          broadcastJobs(broadcast);
          break;
        }
        case 'refresh-tree': {
          const session = sessions.get(msg.sessionId);
          if (session && !owns(ws, session.ownerId)) { denyControl(ws, session.name, session.ownerId); break; }
          if (session) { session.lastTreeHash = null; await scanFileTree(session, broadcast); }
          break;
        }
        case 'get-diff': {
          const session = sessions.get(msg.sessionId);
          if (session) {
            const diff = await getDiff(session, msg.filePath, msg.status);
            ws.send(JSON.stringify({ type: 'file-diff', sessionId: session.id, filePath: msg.filePath, diff }));
          }
          break;
        }
        case 'get-full-tree': {
          const session = sessions.get(msg.sessionId);
          if (session && session.worktreePath) {
            try {
              const [lsOutput, statusOutput] = await Promise.all([
                gitExec(['-C', session.worktreePath, 'ls-files'], { timeout: GIT_USER_TIMEOUT }),
                gitExec(['-C', session.worktreePath, 'status', '--porcelain=v1']),
              ]);
              const changedFiles = parseGitStatus(statusOutput);
              const changedMap = new Map(changedFiles.map(f => [f.path, f.status]));
              const allFiles = [];
              for (const line of lsOutput.split('\n')) {
                const p = line.trim();
                if (!p) continue;
                allFiles.push({ path: p, status: changedMap.get(p) || null });
              }
              for (const f of changedFiles) { if (f.status === '?') allFiles.push(f); }
              const tree = buildFileTree(allFiles, basename(session.repoPath));
              ws.send(JSON.stringify({ type: 'full-tree', sessionId: session.id, tree }));
            } catch (err) { console.error(`Full tree fetch failed for ${session.id}:`, err.message); }
          }
          break;
        }
        case 'restart': {
          // One Restart for an agent that is not running: an exited session
          // ({ sessionId }) or an orphan ({ orphanId }). Same owner rule as Close.
          const item = msg.orphanId ? orphans.get(msg.orphanId) : sessions.get(msg.sessionId);
          if (!item) { ws.send(JSON.stringify({ type: 'spawn-error', error: 'Agent not found' })); break; }
          if (!owns(ws, item.ownerId)) { denyControl(ws, item.name, item.ownerId); break; }
          let result;
          if (msg.orphanId) result = await respawnOrphan(msg.orphanId, { recreate: true, requester: ws });
          else if (!item.isBillion) result = await restartSession(msg.sessionId, { requester: ws });
          else if (!billionRuns()) result = { error: 'Agent007 is off: turned off with AGENT007=0, or user accounts are enabled' };
          else {
            result = await startBillion();
            if (!result.error && !result.existing) announceSession(result.session, ws);
          }
          if (result.error) ws.send(JSON.stringify({ type: 'spawn-error', command: result.command, error: result.error }));
          break;
        }
        case 'delete-orphan': {
          const orphan = orphans.get(msg.orphanId);
          if (!orphan) break;
          if (!owns(ws, orphan.ownerId)) { denyControl(ws, orphan.name, orphan.ownerId); break; }
          if (!await deleteOrphan(orphan)) {
            broadcast({ type: 'notification', level: 'error', message: `Failed to delete orphan ${orphan.name} — worktree removal failed` });
            break;
          }
          broadcast({ type: 'notification', level: 'info', message: `Deleted orphan ${orphan.name} — worktree and branch removed` });
          break;
        }
        case 'upload-file': {
          const session = sessions.get(msg.sessionId);
          if (session && !owns(ws, session.ownerId)) { denyControl(ws, session.name, session.ownerId); break; }
          // A plain folder is the owner's own: its uploads go in the app's folder, by absolute path.
          const uploadRoot = session?.worktreePath || (session?.folder ? join(CONFIG_DIR, 'uploads', session.id) : null);
          if (!session || !uploadRoot) { ws.send(JSON.stringify({ type: 'notification', level: 'error', message: 'No worktree for file upload' })); break; }
          if (!msg.filename || !msg.data) { ws.send(JSON.stringify({ type: 'notification', level: 'error', message: 'Invalid upload data' })); break; }
          const buf = Buffer.from(msg.data, 'base64');
          if (buf.length > 10 * 1024 * 1024) { ws.send(JSON.stringify({ type: 'notification', level: 'error', message: 'File too large (max 10MB)' })); break; }
          const uploadsDir = session.worktreePath ? join(uploadRoot, '.uploads') : uploadRoot;
          mkdirSync(uploadsDir, { recursive: true });
          let finalName = safeFilename(msg.filename);
          if (existsSync(join(uploadsDir, finalName))) {
            const ext = finalName.includes('.') ? '.' + finalName.split('.').pop() : '';
            const base = finalName.includes('.') ? finalName.slice(0, finalName.lastIndexOf('.')) : finalName;
            let counter = 1;
            while (existsSync(join(uploadsDir, `${base}-${counter}${ext}`))) counter++;
            finalName = `${base}-${counter}${ext}`;
          }
          writeFileSync(join(uploadsDir, finalName), buf);
          const relativePath = session.worktreePath ? `.uploads/${finalName}` : join(uploadsDir, finalName);
          if (!session.exited) {
            // Typed into the composer like a keystroke: holds agent messages back.
            session.lastUserInputAt = Date.now();
            session.pty.write(relativePath);
          }
          ws.send(JSON.stringify({ type: 'upload-complete', sessionId: msg.sessionId, path: relativePath, filename: finalName }));
          break;
        }

        // --- Job board ---
        // Deliberately not ownership-gated, matching add-repo/remove-repo: the
        // board is shared workspace state, not a per-user resource. postedBy is
        // recorded for attribution, not access control. (Auth here is identity,
        // not a sandbox — see the note at the top of server/auth.js.)
        case 'job-create': {
          const result = addJob({
            title: msg.title, detail: msg.detail, repoPath: msg.repoPath,
            type: msg.jobType, schedule: msg.schedule, runAt: msg.runAt, attachments: msg.attachments,
            // Empty means "inherit the board setting" — a real unset, so the
            // card follows the board if that changes before it is dispatched.
            permissionMode: msg.permissionMode,
            agent: msg.agent,
            model: msg.model,
            skills: msg.skills,
            requiresPr: msg.requiresPr,
            postedBy: ws.user ? ws.user.id : null,
            postedByName: ws.user ? ws.user.displayName : null,
          }, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        case 'job-update': {
          const result = updateJob(msg.jobId, {
            title: msg.title, detail: msg.detail, repoPath: msg.repoPath,
            type: msg.jobType, schedule: msg.schedule, runAt: msg.runAt, attachments: msg.attachments,
            permissionMode: msg.permissionMode, agent: msg.agent, model: msg.model, skills: msg.skills, requiresPr: msg.requiresPr,
          }, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        // The card form opening: look again if the list is over 10 minutes
        // old, so a CLI installed since shows up without a restart.
        case 'models-refresh': {
          refreshIfStale().then(changed => { if (changed) broadcastJobs(broadcast); }).catch(err => console.error('models-refresh:', err));
          break;
        }
        case 'job-pause': {
          const result = setJobPaused(msg.jobId, msg.paused, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        // The owner's Archive on a To do card: filed to Finished without running.
        case 'job-archive': {
          const result = archiveJob(msg.jobId, {
            reason: typeof msg.reason === 'string' ? msg.reason : 'Archived from the Jobs tab',
            by: ws.user?.displayName || 'the owner',
          }, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        case 'job-release-hold': {
          const result = releaseJobHold(msg.jobId, broadcast);
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        case 'job-delete': {
          const result = await deleteJob(msg.jobId, broadcast, { killSession });
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        case 'job-move': {
          const result = await moveJob(msg.jobId, msg.state, broadcast, { killSession });
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        // The owner's Merge button on a local card in Review (server/jobs.js mergeLocalJob).
        case 'job-merge': {
          const result = await mergeLocalJob({ owner: true, id: msg.jobId }, broadcast, { killSession });
          if (result.error) ws.send(JSON.stringify({ type: 'notification', level: 'error', message: result.error }));
          break;
        }
        // Review changes (server/review.js): a job's whole diff and the notes on
        // it. Unlike the cards, only for who may control the job, reading too.
        case 'job-review':
        case 'job-review-file':
        case 'job-notes':
        case 'job-note-save':
        case 'job-note-delete':
        case 'job-notes-send': {
          const job = allJobs().find(j => j.id === msg.jobId);
          let result;
          try {
            // Answered, not only notified: the page waits for this reply.
            result = job && !owns(ws, jobOwnerId(job)) ? { error: readOnly(job.title, jobOwnerId(job)) }
              : msg.type === 'job-review' ? await jobReview(msg.jobId)
              : msg.type === 'job-review-file' ? await jobReviewFile(msg.jobId, msg)
              : msg.type === 'job-notes' ? await jobNotes(msg.jobId)
              : msg.type === 'job-note-save' ? await saveNote(msg.jobId, msg, broadcast)
              : msg.type === 'job-note-delete' ? await deleteNote(msg.jobId, msg.noteId, broadcast)
              : await sendNotes(msg.jobId, msg.to, broadcast, { killSession });
          } catch (err) {
            console.error(`${msg.type} failed:`, err.message);
            result = { error: 'Git could not read the changes.' };
          }
          ws.send(JSON.stringify({ ...result, type: msg.type, jobId: msg.jobId, path: msg.path, ref: msg.ref }));
          break;
        }
        case 'job-settings': {
          updateSettings({
            running: msg.running, maxPerRepo: msg.maxPerRepo, maxWorkers: msg.maxWorkers,
            intervalMs: msg.intervalMs, permissionMode: msg.permissionMode,
          }, broadcast);
          break;
        }
        // "Run now" — the same tick the timer fires, on demand, so the user
        // never has to wait out the interval to see the board act.
        case 'job-dispatch-now': {
          const { skipped } = await runScan(createSession, broadcast, {
            onSessionCreated: (s) => broadcast(sessionPayload(s)),
            killSession,
            respawnWorkers: () => respawnBoardWorkers(),
          });
          if (skipped) {
            ws.send(JSON.stringify({ type: 'notification', level: 'info', message: 'A scan is already running' }));
          }
          broadcastJobs(broadcast);
          break;
        }
      }
      } catch (err) {
        console.error(`WebSocket handler error (msg.type=${msg.type}):`, err);
        if (msg.type === 'spawn') {
          try {
            ws.send(JSON.stringify({
              type: 'spawn-error',
              command: msg.command || 'claude',
              error: `Server error: ${err.message || err}`,
            }));
          } catch {}
        }
      }
    });

    ws.on('close', () => {
      clients.delete(ws);
      // A page that had a teammate's Live screen open has closed it.
      try { officeLive?.(ws, false); } catch (err) { console.error(`office: ${err.message}`); }
      // The terminal it was showing can grow back to the windows still open.
      const watched = ws.watching && sessions.get(ws.watching.sessionId);
      if (watched && !watched.exited) fitPtyToWatchers(watched);
      broadcastPresence();
    });
  });
}
