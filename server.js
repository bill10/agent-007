#!/usr/bin/env node

// Agent 007 — Entry point + orchestrator functions
//
// Architecture:
//   server.js        Entry point, createSession/killSession orchestrators
//   server/state.js  Shared mutable state (sessions, orphans, pools, config)
//   server/config.js Config persistence (load, save, crash recovery)
//   server/git.js    Git operations (worktree, file tree, diff)
//   server/pty.js    PTY lifecycle (spawn, handlers, state detection)
//   server/jobs.js   Job board (persistence, dispatcher loop, PR watching)
//   server/ws.js     WebSocket (message routing, broadcast, origin check)
//   server/http.js   HTTP routes (/api/browse, /api/jobs, /mcp, origin + auth)

import express from 'express';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { fileURLToPath, pathToFileURL } from 'url';
import { isDirectRun } from './server/direct-run.js';
import { dirname, join, basename } from 'path';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { randomBytes } from 'crypto';

import {
  PORT, HOST, LOOPBACK_HOSTS, WILDCARD_BIND_HOSTS, WORKTREE_DIR, PUBLIC_URL, sessions,
  codenamePool, colorCycler, nextSessionId,
} from './server/state.js';
import { loadConfig, saveConfig, recoverCrashedSessions, saveActiveSession, removeActiveSession, syncOrphansToConfig, sessionAgent, sessionPermissionFlags, sessionOrigin } from './server/config.js';
import { addRepo, recheckRepoKinds, isFolderProject, folderBusy, folderClaims, repoKind, createWorktree, removeWorktree, pruneWorktrees, discardWorktree, scanForOrphanedWorktrees, startTreeScanLoop, detectConflicts, deleteBranch } from './server/git.js';
import { createSessionFromConfig, killSessionProcesses, blockSpawns } from './server/pty.js';
import { startInNewWorktree, settingUp, neverStarted, stopSetup } from './server/project-setup.js';
import { setupWebSocket, broadcast, broadcastToBrowsers, sessionPayload, broadcastOrphansList, verifyClient, respawnAgent, respawnBoardWorkers, mayAnswerOwner } from './server/ws.js';
import { setupRoutes, checkOrigin } from './server/http.js';
import { proxySeen } from './server/proxy.js';
import { controlRoutes, writeServerFile, busyWorkers, RESTART_EXIT, VERSION } from './server/control.js';
import { startDispatcher, stopDispatcher, boardSettings, boardGate, releasePushedOrphans, requestDispatch, ghEnvForRepo, retireSpentSchedules, convertOnceSchedules } from './server/jobs.js';
import { orphans, config, CONFIG_DIR } from './server/state.js';
import { toolsFor } from './server/mcp.js';
import { sweepMcpConfigs, startCodexHookLookup, boardBaseUrl } from './server/agent-mcp.js';
import { withDefaultPermission, envPermissionMode, PERMISSION_MODES, ENV_PERMISSION_MODE, sessionAgentFromCommand, deriveJobStatus, isCodexSessionId } from './lib/jobs.js';
import { BILLION_NAME, billionEnabled, billionRuns, billionDir, ensureBillionRepo, refreshCharter, suggestProjectsDir, billionCommand, noAgentCommand, changedBoardTools, saveBoardTools, charterChanges, writeAgentsMd, billionAgent, saveBillionAgent, billionAgentWarning, noAgentNotice, notLoggedInNotice, setBillionNotice, switchBillion as switchBillionSteps, liveBillion, withBillionStopped } from './server/billion.js';
import { writeHandover } from './server/billion-handover.js';
import { migrateRename, carryConversation, takeRenameStart, carriedCodexSession, endCarriedSession, deprecatedEnvNotices, OLD_NAME, OLD_AGENT_FOLDER } from './server/rename-agent007.js';
import { wakeTick, billionBusy, WAKE_TICK_MS } from './server/billion-wake.js';
import { sizeNotes } from './server/billion-size.js';
import { limitTick, cliReady, matchLimit, SETTLE_MS } from './server/billion-limit.js';
import { migrate as migrateAccount, rollback as rollbackAccount, retire as retireAccount, setup as setupAccount, setArmed as armAccount, isArmed as accountArmed, publicState as accountState, canMigrate, checkSwitch, recheck as recheckAccount, BUSY_ERROR } from './server/account-migration.js';
import { publicRotationState, rotationState, addRotationAccount, configureRotation, rotateAccount, recoverRotation, selectedCount, otherCli, ROTATION_CLIS } from './server/account-rotation.js';
import { assertClaudeProcessesManaged } from './server/claude-processes.js';
import { withClaudeSessionsStopped } from './server/claude-rotation-sessions.js';
import { stopCodexDaemon } from './server/codex-login.js';
import { takeMessages, restoreMessages, dropMessages, screenTail, sendNotice } from './server/messages.js';
import { readMap as readFamilyMap, reportUngrouped } from './server/skill-families.js';
import { reportDuplicates } from './server/skill-duplicates.js';
import { autoSync, reportStoreConflicts, reportRepoSkills } from './server/skill-store.js';
import { allJobs, autoContinueWorkers } from './server/jobs.js';
import { commandExists, missingCommandMessage } from './server/command-path.js';
import { parseCommand, envSwitchOn } from './lib/helpers.js';
import { refreshListing } from './server/skill-listing.js';
import { hasClaudeTranscript, codexSessionIdFor } from './server/agent-transcripts.js';
import { autoTrusts, trustClaudeFolder } from './server/claude-trust.js';
import { startTelegram, stopTelegram, notifyOwner, tellOwner, roundTick, requeueOwnerMessages, retypeOwnerMessage } from './server/owner.js';
import { setStatusFacts, publishStatus, noteScreenSteps, STEP_TICK_MS, officeStatusLine } from './server/billion-status.js';
import { createOfficeClient, knownSecrets } from './server/office-client.js';
import { createOfficeHost } from './server/office-host.js';
import { createOfficeLock, rawPath } from './server/office-lock.js';
import { OFFICE_WS_PATH } from './server/office-members.js';
import { createLiveHost } from './server/office-live.js';
import { sideAnswer, sideFolders, sideSupport } from './server/side-answer.js';
import { waitingOn } from './server/asks.js';
import { waitingItems } from './server/owner.js';
import { authEnabled, USERS_PATH } from './server/auth.js';
import { receiveHook, noteIdle, billionStarted, setHookToken, hookConfigPath, hookSpoolDir, currentTurn } from './server/billion-turns.js';
import { billionHookSettings, writeHookConfig } from './server/billion-hook.js';
import { billionCodexHooks } from './server/billion-codex-hooks.js';
import { startModelRefresh, modelsReady, availableModels, onModelsChange } from './server/models.js';
import { agentAccounts, setOnScan } from './server/agent-accounts.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
// A reverse proxy on this machine (docs/REMOTE.md) is believed about the
// browser's scheme and address (X-Forwarded-Proto/For); nobody else is.
app.set('trust proxy', 'loopback');
const server = createServer(app);
// Compressed: terminal redraws and JSON shrink several-fold, which is what a
// remote browser on a slow link needs. Each socket keeps a deflate context
// (deflate about 100 KB at these window and memory sizes, inflate 32 KB);
// messages under 1 KB go raw.
const wss = new WebSocketServer({
  noServer: true, verifyClient,
  perMessageDeflate: { threshold: 1024, serverMaxWindowBits: 13, zlibDeflateOptions: { level: 6, memLevel: 7 } },
});
// One upgrade handler for both: the office this app hosts takes its own path
// (server/office-host.js), the pages' socket takes everything else.
server.on('upgrade', (req, socket, head) => {
  if (!officeLock.upgrade(req, socket)) return;
  // The raw path, as the lock reads it (server/office-lock.js).
  if (rawPath(req) === OFFICE_WS_PATH) return officeHost.upgrade(req, socket, head);
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// --- HTTP routes ---
// broadcast is injected for the same reason server/jobs.js takes it as an
// argument: http.js must not import ws.js, and a job posted through the MCP
// tool has to repaint every open board the moment it lands.
// killSession is a hoisted declaration below: close_job retires a card's worker.
// The team office (server/office-client.js, docs/office-spec.md). With no
// office.json it holds no connection and runs no timer. What it sends is in
// officeFacts below; the status line passes the secret filter first, with
// these as its known values: the secret-named settings and the app's tokens.
const envSecrets = knownSecrets();
const officeKnown = () => [...envSecrets, controlToken, ...[...sessions.values()].map(s => s.agentToken)];
const office = createOfficeClient({
  facts: officeFacts,
  known: officeKnown,
  // Live (spec 8.3): Agent007's screen, to teammates watching at this desk.
  // No terminal model, timer or tap exists until one is. Its filter gets the
  // known values above, and the office token.
  liveHost: createLiveHost({ session: liveBillion }),
  // A teammate's screen, to the pages of mine that have it open and no other.
  onLive: (message, pages) => { const data = JSON.stringify(message); for (const ws of pages) if (ws.readyState === 1) ws.send(data); },
  allowed: () => !authEnabled(),      // an app with user accounts has no agent to seat (section 8.6)
  // To the owner's own pages only, as the Agent007 chat goes.
  onChange: (view) => { if (mayAnswerOwner()) broadcastToBrowsers(view); },
  onThread: (thread) => { if (mayAnswerOwner()) broadcastToBrowsers(thread); },
  onNotice: (text) => { if (mayAnswerOwner()) broadcastToBrowsers({ type: 'office-notice', text }); },
  answer: officeAnswer,
  sideAnswers: () => (billionRuns() ? { ...sideSupport(billionAgent()), ...sideKeptOut() } : { ok: false, why: 'Agent007 is off' }),
  extra: () => officeHost.view(),
});
// The office this app hosts, when the owner pressed Invite teammate (docs/office-spec.md 6.6).
const officeHost = createOfficeHost({ office, port: Number(PORT), host: HOST, publicUrl: PUBLIC_URL, allowed: () => !authEnabled() });
// While it hosts: another machine gets the office's routes and nothing else, unless it is the owner.
const officeLock = createOfficeLock({ hosting: () => officeHost.hosting(), owners: () => officeHost.owners(), names: () => officeHost.names() });
// The owner's projects a side run may read from; the deny-list holds in them too.
const sideProjects = () => config.repos.map(r => r.path).filter(p => typeof p === 'string' && existsSync(p));
// The ones it is not let into, for Settings → Office to say so: a project that
// is, or lies inside, a folder of keys, logins or the app's own files (server/side-answer.js sideFolders).
function sideKeptOut() {
  const { keptOut, named, cwdOut, cwdNamed, cwdApp } = sideFolders({ cwd: liveBillion()?.cwd || billionDir(), dirs: sideProjects(), configDir: CONFIG_DIR });
  if (cwdOut || cwdApp) return { ok: false, why: 'Agent007\'s own folder is the app\'s folder or inside a folder of keys or logins, which is never read' };
  if (cwdNamed) return { ok: false, why: 'Agent007\'s own folder has a name in its path that is never read (like "secret", "credentials" or ".env")' };
  return { ...(keptOut.length ? { keptOut } : {}), ...(named.length ? { named } : {}) };
}
// A teammate's question (docs/office-spec.md 8.2): answered by a separate
// read-only run forked from Agent007's conversation (server/side-answer.js).
// Agent007's terminal gets no input and its session is only read.
function officeAnswer({ from, text, earlier }) {
  const billion = liveBillion();
  if (!billion || !billionRuns()) return { refused: 'unavailable', message: 'This agent is not running, so it cannot answer.' };
  const agent = billion.agent || billionAgent();
  const held = sideKeptOut();
  if (held.ok === false) return { refused: 'unavailable', message: `This agent cannot answer on the side: ${held.why}.` };
  const sessionId = agent === 'codex' ? codexIdFor(billion) : billion.claudeSessionId;
  // No conversation to fork (Agent007 has only just started): the run starts
  // fresh in its folder, told so, with the status line teammates already see.
  // ponytail: not 8.2's whole context pack (briefing, board, last turns). Both CLIs fork, so this is only the first minutes of an agent; add the rest if a CLI that cannot fork is ever supported.
  const view = office.view(), mine = view.members?.find(m => m.id === view.you);
  const extra = sessionId ? '' : `[This agent has no conversation yet to answer from; answer from the files in its folder.${mine?.status?.line ? ` Its status line reads: ${JSON.stringify(mine.status.line)}.` : ''}]`;
  return sideAnswer({
    agent, cwd: billion.cwd, configDir: CONFIG_DIR, asker: from.name, question: text, earlier, sessionId, extra,
    dirs: sideProjects(),
  });
}
setupRoutes(app, join(__dirname, 'public'), { broadcast, killSession, respawnAgent, office, officeHost, officeLock });
// `agent007 status` and `restart` (server/control.js); server.json carries
// the token once the server listens.
const controlToken = randomBytes(32).toString('hex');
// The board's worker limit as `agent007 status` and `agent007 doctor` show it.
function dispatchStatus() {
  const { maxWorkers, cap, running, level, reasons, reason } = boardGate();
  return { maxWorkers, cap, running, level, reasons, reason, maxPerRepo: boardSettings().maxPerRepo, boardRunning: !!boardSettings().running };
}

controlRoutes(app, {
  token: controlToken,
  checkOrigin,
  status: () => ({ pid: process.pid, version: VERSION, port: Number(PORT), service: process.env.AGENT007_SERVICE || null, uptime: Math.round(process.uptime()), sessions: sessions.size, workers: busyWorkers(sessions), dispatch: dispatchStatus(), publicUrl: PUBLIC_URL, usersPath: authEnabled() ? USERS_PATH : null, proxy: proxySeen() }),
  restart: () => gracefulShutdown({ restart: true }),
  // `agent007 office join` wrote office.json: read it and connect.
  officeReload: () => office.start(),
});

// --- Orchestrators ---
// These span multiple modules (git, pty, config, ws) and stay here.

async function createSession(command, name, repoPath, customBranch, ownerId, meta = {}) {
  // A custom name must not already be a live label, an orphan's label, or a
  // worktree directory's codename: two holders of one name means the first
  // kill frees it while the other still names a directory on disk.
  if (name && codenamePool.has(name)) return { error: `An agent named ${name} already exists` };
  // A missing CLI, before any worktree is made for it: the board retries a
  // failed card every tick. A path is left to the spawn, which knows the cwd.
  const { file } = parseCommand(command);
  if (!/[\\/]/.test(file) && !commandExists(file)) return { error: missingCommandMessage(file) };
  // An agent someone starts gets the .env default mode for its CLI, unless its
  // command already says how it asks. The board settles its own workers' mode
  // (boardModeFor in server/jobs.js), so their commands are left as built.
  if (meta.spawnedBy !== 'board') command = withDefaultPermission(command);
  const sessionId = nextSessionId();
  const agentName = name || codenamePool.pick();
  if (name) codenamePool.addUsed(name);
  const color = colorCycler.next();

  let worktreePath = null;
  let branchName = null;
  let repoSlug = null;
  let resolvedRepoPath = null;
  let cocktail = null;

  let folderCwd = null;
  let folderClaim = null;
  if (repoPath) {
    const result = await addRepo(repoPath, broadcast);
    if (result.error) { codenamePool.recycle(agentName); return { error: result.error }; }
    resolvedRepoPath = result.path;
    repoSlug = result.slug;
  }
  if (resolvedRepoPath && isFolderProject(resolvedRepoPath)) {
    // A plain folder (no git): the agent works in the folder itself, with no
    // worktree or branch, so only one agent at a time may run there. Claimed
    // synchronously, so two starts in the same tick cannot both get in.
    const busy = folderBusy(resolvedRepoPath);
    if (busy) {
      codenamePool.recycle(agentName);
      return { error: `${repoSlug} is a plain folder (no git), and ${busy} is already working in it. Only one agent at a time works in a folder without git.`, folderBusy: true };
    }
    folderClaims.add(resolvedRepoPath);
    folderClaim = resolvedRepoPath;
    folderCwd = resolvedRepoPath;
  } else if (resolvedRepoPath) {
    // createWorktree picks the name by trying it against git, so it reports back
    // which cocktail actually landed. Nothing to reserve or release here.
    const wtResult = await createWorktree(resolvedRepoPath, agentName, customBranch, {
      suffixOnCollision: !!meta.branchSuffixOnCollision,
      startPoint: meta.startPoint || null,
      local: meta.local === true,
    });
    if (wtResult.error) {
      codenamePool.recycle(agentName);
      return { error: wtResult.error };
    }
    worktreePath = wtResult.worktreePath;
    branchName = wtResult.branchName;
    cocktail = wtResult.cocktail;
  }

  // A board worker's worktree is brand new, so Claude Code would stop at its
  // workspace-trust dialog until someone clicked (server/claude-trust.js).
  // Codex's is skipped by a flag instead (server/pty.js).
  // A plain folder the owner put on the board is trusted the same way.
  const workDir = worktreePath || folderCwd;
  const autoTrust = autoTrusts({ spawnedBy: meta.spawnedBy, worktreePath: workDir, command });
  if (autoTrust && sessionAgentFromCommand(command) === 'claude') trustClaudeFolder(workDir);

  // With the project's setup command first, when it has one.
  const result = startInNewWorktree({
    sessionId, name: agentName, color, command, prompt: meta.prompt || null,
    repoPath: resolvedRepoPath, worktreePath, branchName, cwd: folderCwd, folder: !!folderCwd,
    repoSlug, cocktail, ownerId: ownerId || null,
    spawnedBy: meta.spawnedBy || 'user', jobId: meta.jobId || null,
    approvalsToBillion: !!meta.approvalsToBillion, autoTrust,
    // The skill families switched on: a card's (server/jobs.js), or
    // engineering for an agent someone starts in a repo.
    skills: meta.skills || (resolvedRepoPath ? ['engineering'] : []),
    // A board worker gets its repo's GitHub account (server/jobs.js).
    // A local job has no GitHub to reach, so it gets none.
    ghEnv: meta.spawnedBy === 'board' && meta.local !== true && !folderCwd ? await ghEnvForRepo(resolvedRepoPath) : {},
  }, broadcast, { newWorktree: true, killSession, announce: (s) => broadcast(sessionPayload(s)) });

  if (folderClaim) folderClaims.delete(folderClaim);
  if (result.error) {
    codenamePool.recycle(agentName);
    // Spawn failed after the worktree was created — remove it and its branch
    // so a bad command doesn't leak a worktree + branch on disk.
    if (worktreePath && resolvedRepoPath) {
      await discardWorktree(resolvedRepoPath, worktreePath);
      await deleteBranch(resolvedRepoPath, branchName);
    }
    return { error: result.error };
  }

  const session = result.session;
  sessions.set(sessionId, session);
  saveActiveSession(session, broadcast);

  if (worktreePath && !settingUp(session)) {
    startTreeScanLoop(session, broadcast);
  }

  return { session };
}

// landed: a local job merge_job just merged (removeWorktree in server/git.js).
async function killSession(sessionId, { discardChanges = false, force = false, landed = null } = {}) {
  // Board retirement must complete after rotation, not report a silent success
  // while the same worker is about to resume under its original session id.
  if (sessions.get(sessionId)?.accountRotating && switching) {
    try { await switching; } catch { /* Retirement still owns the stopped session. */ }
  }
  const session = sessions.get(sessionId);
  if (!session) return;
  if (session.rotationResume) { session.accountRotating = false; session.rotationResume = false; dropMessages(sessionId); }
  session.closing = true;   // its exit is a close, with no Restart (pty.js onExit)
  // Already exited, so onExit will not say so: its tabs drop their Restart.
  if (session.exited) broadcast({ type: 'session-ended', sessionId, reason: 'Closed', spawnedBy: session.spawnedBy, jobId: session.jobId, closed: true });
  clearInterval(session.stateCheckInterval);
  clearTimeout(session.scanTimer);
  // A setup is waited out: it was writing into the worktree removed next. What
  // it left there is no work to keep, since no agent ran (commits still are).
  if (settingUp(session)) await stopSetup(session);
  else killSessionProcesses(session);

  removeActiveSession(session.worktreePath, broadcast);
  const { orphaned, reason } = await removeWorktree(session, { discardChanges: discardChanges || neverStarted(session), force, landed });

  if (orphaned) {
    const orphanId = `orphan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const orphan = {
      id: orphanId, name: session.name, repoPath: session.repoPath,
      repoSlug: session.repoSlug, worktreePath: session.worktreePath,
      branchName: session.branchName, color: session.color,
      ownerId: session.ownerId || null,
      agent: sessionAgent(session),
      permissionFlags: sessionPermissionFlags(session),
      origin: sessionOrigin(session),
      jobId: session.jobId || null,
      approvalsToBillion: !!session.approvalsToBillion,
      // Closed before its agent ran here: started, and told, when it comes back.
      ...(session.setup === 'running' ? { setupCut: true, ...(session.unstarted ? { startCommand: session.command } : {}) } : {}),
      reason, createdAt: new Date().toISOString(),
    };
    orphans.set(orphanId, orphan);
    syncOrphansToConfig(broadcast);
    broadcastOrphansList();
    broadcast({ type: 'notification', level: 'info', message: `${session.name} orphaned — worktree kept (${reason} changes)` });
  } else {
    codenamePool.recycle(session.name);
    if (session.worktreePath) codenamePool.recycle(basename(session.worktreePath)); // differs after a rename
  }
  if (sessions.get(sessionId) === session) {
    sessions.delete(sessionId);
    // A close, unlike a crash, takes the tab with it in every browser.
    broadcast({ type: 'session-removed', sessionId });
  }
}

// Agent007 (server/billion.js): started at boot, and again only when someone
// asks — an agent that crashes in a loop is worse than one that stays stopped.
// Returns the running one if there is one. On whichever CLI billionAgent()
// says; `handover` starts it fresh after a switch, with `carried` the mail the
// last one had waiting.
// Async only for the model lists its prompt names (the first discovery is
// waited for, at most 15 s) and, alongside, whether a Codex Agent007 takes its
// hooks (server/billion-codex-hooks.js). Everything after that wait is
// synchronous, so two starts at once still find each other's session.
async function startBillion({ handover = false, carried = null } = {}) {
  const live = [...sessions.values()].some(s => s.isBillion && !s.exited);
  const codexHooks = !live && billionAgent() === 'codex' && commandExists('codex', process.env, process.platform, billionDir())
    ? billionCodexHooks({ config: hookConfigPath(), spool: hookSpoolDir() }).catch((err) => ({ why: `the lookup failed: ${err.message}` }))
    : null;
  const [modelsIn, codexFound] = await Promise.all([modelsReady(), codexHooks]);
  for (const [id, s] of sessions) {
    if (!s.isBillion) continue;
    if (s.rotationResume) return { error: `Retry the paused ${CLI_LABEL[s.agent] || 'Claude'} conversations in Settings before starting Agent007.` };
    if (!s.exited) return { session: s, existing: true };
    sessions.delete(id);   // a stopped one's tab goes; the new one replaces it
  }
  const dir = billionDir();
  let created;
  try {
    ({ created } = ensureBillionRepo(dir));
  } catch (err) {
    console.error(`Agent007: could not set up ${dir}:`, err.message);
    return { error: `Could not set up Agent007's folder ${dir}: ${err.message}` };
  }
  // Best effort: a charter that could not be committed is still the new one on
  // disk, and an Agent007 on last version's charter beats no Agent007.
  if (!created) {
    try {
      if (refreshCharter(dir)) console.log('  Agent007: charter updated to this version');
    } catch (err) {
      console.error(`Agent007: could not commit the updated charter in ${dir}:`, err.message);
    }
  }
  // Codex's copy of the charter and the owner's rules. Best effort too: a
  // Claude Agent007 never reads it.
  try { writeAgentsMd(dir); } catch (err) {
    console.error(`Agent007: could not write AGENTS.md in ${dir}:`, err.message);
  }
  const agent = billionAgent();
  const hasCli = commandExists(agent, process.env, process.platform, dir);
  // The first start after the rename moved its folder: its conversation,
  // carried over and resumed, told its new name and folder; or, when there
  // was none to carry, a new conversation that reads the HANDOVER.md written
  // before the move. Taken by any start that launches the CLI, so a switch
  // uses it up too (its own handover is the newer one); a start without the
  // CLI leaves it.
  const owed = hasCli ? takeRenameStart() : null;
  const carriedResume = !handover && owed?.resume?.agent === agent ? owed.resume : null;
  const renamed = !handover && !!owed && !owed.resume;
  // A Codex conversation carried over began in the old folder: resumed by its
  // id until one begun here is newer.
  const carriedCodex = !created && agent === 'codex' ? carriedCodexSession() : null;
  const ownCodex = !created && agent === 'codex' ? codexSessionIdFor(dir, undefined, carriedCodex ? carriedCodex.since : -Infinity) : null;
  // Over once a conversation of its own began here, or a switch (or a new
  // folder) starts a new one: never resumed again after that.
  if (hasCli && (handover || created || ownCodex)) endCarriedSession();
  // Agent007 reports its turns through its CLI's hooks (server/billion-turns.js):
  // Claude Code's, or Codex's on a Codex new enough for them
  // (server/billion-codex-hooks.js), with a token of their own, new for each
  // start, in a 0600 file. Best effort: without them Agent007 still runs; a
  // Claude Code one with no steps and no reply from its turns, a Codex one as
  // before hooks (steps off its screen, replies by tell_owner).
  let hookSettings = null;
  let codexHookArgs = null;
  // Only this start's hooks report turns: no older token stays good, and an
  // old token's file goes (written again below).
  setHookToken(null);
  try { rmSync(hookConfigPath(), { force: true }); } catch {}
  // An owner's turn the last Agent007 never finished (no Stop came, nor one
  // from the spool), typed in again below once the new one is up.
  const cut = currentTurn()?.replyTo || null;
  if (hasCli && agent === 'codex') {
    codexHookArgs = codexFound?.args || null;
    if (!codexHookArgs) console.log(`  Agent007 on Codex: no hooks (${codexFound?.why || 'not looked up'}); its steps are read off its screen and it answers with tell_owner`);
  }
  billionStarted(agent, { hooks: agent === 'claude' || !!codexHookArgs });
  if (hasCli && (agent === 'claude' || codexHookArgs)) {
    try {
      const token = `a007h_${randomBytes(32).toString('base64url')}`;
      writeHookConfig(hookConfigPath(), { url: `${boardBaseUrl()}/billion-hook`, token });
      setHookToken(token);
      if (agent === 'claude') hookSettings = billionHookSettings({ config: hookConfigPath(), spool: hookSpoolDir() });
    } catch (err) {
      console.error('Agent007: could not set up its hooks; its turns will not be reported:', err.message);
      // Without the token file, a Codex Agent007's hooks would report nothing:
      // it runs as before hooks instead.
      if (agent === 'codex') { codexHookArgs = null; billionStarted(agent, { hooks: false }); }
    }
  }
  // With the model lists toolsFor adds, so a list that changed since the last
  // start names post_job. Only when the CLI starts, so no start without it
  // uses up the notice: it is about Claude Code's resumed conversations, but
  // a Codex Agent007 reads the file too when its prompt had no model list.
  // Best effort, like the charter.
  let changedTools = [];
  if (hasCli) {
    try { changedTools = changedBoardTools(BILLION_TOOLS_FILE, billionTools()); } catch (err) {
      console.error(`Agent007: could not save the board tool definitions to ${BILLION_TOOLS_FILE}:`, err.message);
    }
  }
  // Only when the CLI starts, like the tools, so a start without it does not
  // use up the notice. Best effort: an Agent007 without it still starts.
  let charterNotice = '';
  if (hasCli) {
    try { charterNotice = charterChanges(join(CONFIG_DIR, 'agent007-charter.md'), readFileSync(join(dir, 'CHARTER.md'), 'utf8')); } catch (err) {
      console.error('Agent007: could not compare the charter with the last one:', err.message);
    }
  }
  const command = hasCli ? billionCommand({
    agent,
    created,
    handover: handover || (renamed && owed.handover),
    renamed,
    movedFrom: carriedResume ? join(CONFIG_DIR, OLD_AGENT_FOLDER) : null,
    hasConversation: !created && agent === 'claude' && hasClaudeTranscript(dir),
    claudeSessionId: carriedResume?.agent === 'claude' ? carriedResume.sessionId : null,
    codexSessionId: ownCodex || carriedCodex?.id || null,
    codexMoved: !ownCodex && !!carriedCodex,
    dir,
    projectsHint: suggestProjectsDir(config.repos.map(r => r.path)),
    changedTools,
    toolsFile: BILLION_TOOLS_FILE,
    charterNotice,
    models: modelsIn ? availableModels() : null,
    hookSettings,
    codexHookArgs,
  }) : noAgentCommand(agent);
  const result = createSessionFromConfig({
    sessionId: nextSessionId(), name: BILLION_NAME, color: colorCycler.next(), command,
    repoPath: null, worktreePath: null, cwd: dir, isBillion: true, ownerId: null,
    // Marketing and the review skills by default; skill-families.json's "agent007" changes it.
    skills: readFamilyMap().agent007,
  }, broadcast);
  if (result.error) return result;
  // Read by billion-turns.js reportsTurns: a Codex Agent007 started with hooks.
  if (codexHookArgs) result.session.turnHooks = true;
  // Mail waits until Agent007 calls agent007_ready: at the end of its
  // introduction, and at the start of every cycle after a restart.
  result.session.messagesHeld = true;
  restoreMessages(result.session.id, carried);
  sessions.set(result.session.id, result.session);
  // What the owner sent that the last session never got.
  const requeued = requeueOwnerMessages(result.session, { broadcast });
  if (requeued) console.log(`  Agent007: queued ${requeued} owner message(s) the last session never got`);
  if (cut && retypeOwnerMessage(result.session, cut, { broadcast })) console.log('  Agent007: typed in again the owner message its last turn never answered');
  reportUngrouped(result.session, sendNotice);
  reportDuplicates(result.session, sendNotice);
  reportStoreConflicts(result.session, sendNotice);
  reportRepoSkills(result.session, sendNotice);
  // Why it cannot talk yet, for its chat tab. Logged out, the CLI sits at its
  // own sign-in and never calls agent007_ready, so mail would wait unexplained.
  const session = result.session;
  const cli = agent === 'codex' ? 'Codex (codex)' : 'Claude Code (claude)';
  if (!hasCli) session.notice = noAgentNotice(agent);
  else cliReady(agent).then((ok) => {
    // Only a definite no: a slow or failed check says nothing either way.
    if (ok !== false || session.exited || !session.messagesHeld) return;
    console.log(`  Agent007: ${cli} is not logged in; its tab is at the sign-in`);
    setBillionNotice(session, notLoggedInNotice(agent), broadcast);
    // Its sign-in goes with it; a stopped Agent007's bar says Start instead.
    session.pty.onExit(() => setBillionNotice(session, null, broadcast));
  });
  return { session: result.session, ...(hasCli ? {} : { notice: `${cli} is not installed; its tab says how to fix that` }) };
}

// Agent007's board tools as it sees them, model lists included. Rewritten when
// a refresh finds new lists, so the copy its prompt points to stays current.
const BILLION_TOOLS_FILE = join(CONFIG_DIR, 'agent007-tools.json');
const billionTools = () => toolsFor({ isBillion: true, agent: billionAgent() }, availableModels());
onModelsChange(() => {
  if (!liveBillion()) return;
  try { saveBoardTools(BILLION_TOOLS_FILE, billionTools()); } catch (err) {
    console.error(`Agent007: could not save the board tool definitions to ${BILLION_TOOLS_FILE}:`, err.message);
  }
});

// Stops a running Agent007 and waits for it to go, handing back the mail it
// had waiting. SIGKILL after a few seconds, as at shutdown.
function stopBillion(session) {
  const carried = takeMessages(session.id);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); session.exited = true; resolve(carried); };
    const timer = setTimeout(() => {
      try { process.kill(session.pty.pid, 'SIGKILL'); } catch {}
      done();
    }, 3000);
    session.pty.onExit(done);
    try { session.pty.kill(); } catch { done(); }
  });
}

// Moves Agent007 to the other CLI, or to `to` (server/billion.js). One at a
// time: a second click while the first waits on the old one to exit would
// otherwise start a second Agent007. `reason` is saved when the server made
// the switch itself (server/billion-limit.js).
let switching = null;
const BILLION_SWITCHING = 'Agent007 is already switching';
async function switchBillion(to, reason) {
  if (switching) return { error: BILLION_SWITCHING };
  const current = liveBillion() || [...sessions.values()].find(s => s.isBillion) || null;
  switching = switchBillionSteps({
    to, current, currentAgent: billionAgent(), dir: billionDir(),
    writeHandover, saveAgent: (agent) => saveBillionAgent(agent, process.env, undefined, reason), stop: stopBillion, start: startBillion,
  });
  try { return await switching; } finally { switching = null; announceAccount(); }
}

// The owner's Claude account switch (server/account-migration.js): every
// action here is the browser's, gated in server/ws.js to the owner's browser
// alone; no board tool reaches any of it. The checks run first; only a switch
// that can start stops Agent007 (server/billion.js, withBillionStopped: its
// running claude would otherwise keep the old account's session and could
// write that account's token back) and starts it again after, on whatever
// login the swap left. A switch or rollback also holds the CLI-switch lock,
// so the button next to Agent007's name cannot restart it mid-swap. The owner
// is told the emails and the result, never a token: on Telegram, and in the
// browser only for the armed switch (a click already gets its answer over the
// socket). Workers are left alone: claude re-reads its token every 30
// seconds; RECHECK_MS later the login is looked at again, in case one wrote
// the old account's token back first. The state goes to browsers only where
// the owner may act (user accounts off), as the actions themselves do.
const RECHECK_MS = 40_000;
const CLI_LABEL = { claude: 'Claude', codex: 'Codex' };
const rotationPayload = cli => ({ ...publicRotationState(undefined, undefined, cli), resumePending: [...sessions.values()].some(s => s.rotationResume && s.agent === cli) });
const accountStatePayload = () => ({ type: 'account-state', ...accountState(), rotation: rotationPayload('claude'), codexRotation: rotationPayload('codex'), billionCli: liveBillion()?.agent || null });
const announceAccount = () => { if (mayAnswerOwner()) broadcastToBrowsers(accountStatePayload()); };
async function tellOwnerOrShow(text, level, { show = true } = {}) {
  // In the Agent007 tab either way; a toast too unless it reached the phone.
  const result = await tellOwner(text, { broadcast, notice: true });
  if (!result.telegram && show && mayAnswerOwner()) broadcastToBrowsers({ type: 'notification', level, message: text });
}
const workersOnClaude = () => [...sessions.values()].filter(s => !s.isBillion && !s.exited && s.agent === 'claude').length;
async function aroundBillion(fn) {
  if (switching) return { error: BILLION_SWITCHING };
  switching = withBillionStopped(fn, {
    live: liveBillion, stop: stopBillion, start: startBillion,
    announce: (session) => broadcast(sessionPayload(session)),
    failed: (error) => tellOwnerOrShow(`Agent007 did not restart after the Claude account action: ${error}. Press Start next to Agent007.`, 'error'),
  });
  try { return await switching; } finally { switching = null; }
}
// A Codex session's conversation, only while no other app Codex session
// shares its folder: the newest recorded there since it started (so a /new in
// the TUI counts), else the one its own `codex resume <id>` names (a rotation
// restart, Restart, a respawned orphan): Codex writes nothing to it until a
// turn runs.
const codexIdFor = session => {
  const dir = session.worktreePath || session.cwd;
  const shared = [...sessions.values()].some(s => s !== session && s.agent === 'codex' && (!s.exited || s.rotationResume) && (s.worktreePath || s.cwd) === dir);
  if (shared) return null;
  const args = parseCommand(session.command || '').args, at = args.indexOf('resume');
  return codexSessionIdFor(dir, undefined, session.createdAt || -Infinity)
    || (at >= 0 && isCodexSessionId(args[at + 1]) ? args[at + 1] : null);
};
// Rotation restarts every managed session of that CLI in its own conversation.
// Session ids and job links stay stable, including queued mail and UI tabs.
async function aroundAgent(cli, fn) {
  if (switching) return { error: BILLION_SWITCHING, busy: true };
  blockSpawns(true, cli);
  const check = () => assertClaudeProcessesManaged([...sessions.values()], { agent: cli });
  switching = check().then(() => withClaudeSessionsStopped(async () => {
    const { daemon } = await check();
    // Codex's background server keeps the old login in memory: stopped with
    // every app session down, it starts again on the new one.
    if (daemon) {
      await stopCodexDaemon();
      if ((await check()).daemon) throw new Error('The Codex background server did not stop. No account was switched.');
    }
    return fn();
  }, {
    agent: cli,
    // One still in setup runs no CLI yet; its agent waits for the switch to end.
    list: () => [...sessions.values()].filter(s => !settingUp(s)),
    idFor: session => (cli === 'codex' ? codexIdFor(session) : session.claudeSessionId),
    stop: async session => {
      if (session.exited && session.rotationResume) return takeMessages(session.id);
      session.accountRotating = true;
      const held = session.messagesHeld;
      if (!session.rotationResume) session.rotationMessagesHeld = held;
      session.messagesHeld = true;
      try {
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error(`A ${CLI_LABEL[cli]} process did not stop; account switching was cancelled.`)), 7000);
          session.pty.onExit(() => { clearTimeout(timeout); resolve(); });
          killSessionProcesses(session);
        });
        // killSessionProcesses also terminates detached tool children after 3s.
        await new Promise(resolve => setTimeout(resolve, 3100));
        return takeMessages(session.id);
      } catch (err) {
        // A late exit must retain mail and remain eligible for an exact retry.
        session.rotationResume = true;
        throw err;
      }
    },
    start: ({ session, command, carried }) => {
      clearTimeout(session.scanTimer);
      session.rotationResume = true;
      // Keep mail recoverable even if spawning the replacement fails.
      restoreMessages(session.id, carried);
      const result = createSessionFromConfig({ ...session, sessionId: session.id, command, rotationRestart: true, autoTrust: session.answersTrust }, broadcast);
      if (result.error) return result;
      result.session.rotationResume = false;
      result.session.accountRotating = false;
      result.session.messagesHeld = !!session.rotationMessagesHeld;
      result.session.lastWakeAt = session.lastWakeAt;
      result.session.wakeAt = session.wakeAt;
      sessions.set(session.id, result.session);
      if (session.worktreePath) { saveActiveSession(result.session, broadcast); startTreeScanLoop(result.session, broadcast); }
      broadcast(sessionPayload(result.session));
      return result;
    },
    failed: (session, error) => tellOwnerOrShow(`${session.name} could not resume after the account switch: ${error}`, 'error'),
  }));
  try { return await switching; }
  catch (err) { return { error: err.message, blocked: true, busy: !!err.busy }; }
  finally { switching = null; blockSpawns(false); requestDispatch(); }
}
async function rotate(cli, options = {}) {
  const result = await rotateAccount({ ...options, around: fn => aroundAgent(cli, fn) }, { cli });
  if (result.error === BUSY_ERROR || result.error === BILLION_SWITCHING) result.busy = true;
  announceAccount();
  if (result.ok && !result.unchanged) await tellOwnerOrShow(`${CLI_LABEL[cli]} account switched from ${result.oldEmail} to ${result.newEmail}. ${CLI_LABEL[cli]} conversations resumed.`, 'info');
  return result;
}
// Every logged-in Claude and Codex login a scan finds joins the one Accounts
// list, Claude first, then Codex; a new one joins the end, unselected while
// switching is on. Only where the owner sees the list (Agent007 on, user accounts off).
async function enrollScanned(scan) {
  if (!billionRuns()) return;
  for (const cli of ROTATION_CLIS) {
    for (const { folder, loggedIn } of scan.agents.find(a => a.cli === cli)?.accounts || []) {
      if (!loggedIn) continue;
      const result = await addRotationAccount(folder, { cli });
      if (!result.error) continue;
      const message = `${folder} was not added to ${CLI_LABEL[cli]} account switching: ${result.error}`;
      console.error(`Accounts: ${message}`);
      if (mayAnswerOwner()) broadcastToBrowsers({ type: 'account-error', message });
    }
  }
  announceAccount();
}
setOnScan(scan => enrollScanned(scan).catch(err => console.error(`Accounts: enrolling scanned logins failed: ${err.message}`)));

// While Agent007 is out of the way for a swap, nobody starts another one under it.
const startBillionUnlessSwitching = async () => (switching ? { error: BILLION_SWITCHING } : startBillion());
async function switchAccount(how, { fromBrowser = false } = {}) {
  const can = canMigrate();
  if (can.error) return can;
  const check = await checkSwitch(can.folder);
  if (check.error) {
    if (check.error !== BUSY_ERROR) await tellOwnerOrShow(`Claude account switch to ${accountState().newEmail || 'the new account'} not started: ${check.error}`, 'error', { show: !fromBrowser });
    return check;
  }
  const result = await aroundBillion(() => migrateAccount(can.folder));
  if (result.error === BUSY_ERROR || result.error === BILLION_SWITCHING) return result;   // the other run tells the owner
  const workers = workersOnClaude();
  await tellOwnerOrShow(result.ok
    ? `Claude account switched${how ? ` (${how})` : ''}: the default Claude Code login is now ${result.newEmail}, was ${result.oldEmail}. Backup in ${result.backupDir}. Leave ${can.folder} alone; retire it from the app once you have checked the switch.${workers ? ` ${workers} Claude Code worker(s) were running; they pick the new token up within 30 seconds, and the login is checked again in ${RECHECK_MS / 1000} seconds.` : ''}`
    : `Claude account switch to ${check.newEmail} failed: ${result.error}`, result.ok ? 'info' : 'error', { show: !fromBrowser });
  if (result.ok) {
    setTimeout(async () => {
      const again = await recheckAccount();
      if (again.error && again.error !== BUSY_ERROR) {   // busy: another action is on it and reports itself
        announceAccount();
        await tellOwnerOrShow(`Claude account: ${again.error}. Roll back, then Switch now again once the workers are idle.`, 'error');
      }
    }, RECHECK_MS).unref?.();
  }
  return result;
}
const cliOf = msg => (msg.cli === 'codex' ? 'codex' : 'claude');
// Keys looked up with Object.hasOwn: a message naming a prototype key is not an action.
const accountActions = {
  // msg.cli picks the registry: 'codex', else Claude's. The settings cover
  // both; the scan enrolls logins (enrollScanned).
  'rotation-add': msg => typeof msg.folder === 'string' ? addRotationAccount(msg.folder, { cli: cliOf(msg) }) : { error: cliOf(msg) === 'codex' ? 'Give a Codex home folder.' : 'Give a Claude config folder.' },
  'rotation-configure': msg => configureRotation(msg),
  'rotation-switch': msg => typeof msg.id === 'string' && /^[a-f0-9]{64}$/.test(msg.id) ? rotate(cliOf(msg), { id: msg.id }) : { error: `Select a saved ${CLI_LABEL[cliOf(msg)]} account.` },
  'rotation-recover': msg => recoverRotation(fn => aroundAgent(cliOf(msg), fn), { cli: cliOf(msg) }),
  'rotation-resume': msg => aroundAgent(cliOf(msg), async () => ({ ok: true })),
  setup: (msg) => setupAccount(msg.folder),
  arm: (msg) => armAccount(msg.on !== false),
  migrate: () => switchAccount('by the owner', { fromBrowser: true }),
  rollback: async () => {
    const result = await aroundBillion(() => rollbackAccount());
    if (result.error !== BUSY_ERROR && result.error !== BILLION_SWITCHING) {
      await tellOwnerOrShow(result.ok ? `Claude account rolled back: the default Claude Code login is ${result.email} again.` : `Claude account rollback failed: ${result.error}`, result.ok ? 'info' : 'error', { show: false });
    }
    return result;
  },
  retire: () => retireAccount(),
};
async function accountAction(msg) {
  const name = typeof msg.action === 'string' && Object.hasOwn(accountActions, msg.action) ? msg.action : null;
  if (!name) return { error: `Unknown account action ${String(msg.action).slice(0, 40)}` };
  const result = await accountActions[name](msg);
  announceAccount();
  return result;
}

// The server's operating loop for Agent007 (server/billion-wake.js): sooner
// while one of its cards is being worked, or just reached Review or finished CI.
let wakeTimer = null;
let accountLimitRunning = false;
// The CLI's own saved switch (Settings saves both alike) and a selected account of it.
const poolOn = cli => rotationState(undefined, cli).enabled && selectedCount(undefined, cli) > 0;
async function workerAccountLimitTick(now) {
  if (accountLimitRunning || switching || !mayAnswerOwner()) return;
  const clis = ROTATION_CLIS.filter(poolOn);
  const session = [...sessions.values()].find(s => !s.exited && !s.isBillion && !settingUp(s) && clis.includes(s.agent)
    && s.state !== 'WORKING' && now - (s.lastOutputAt || 0) >= SETTLE_MS
    && !(s.rotationRetryAt > now) && matchLimit(screenTail(s.ringBuffer.getAll().join(''), 15))?.kind === 'hard');
  if (!session) return;
  accountLimitRunning = true;
  try {
    const hit = matchLimit(screenTail(session.ringBuffer.getAll().join(''), 15));
    const result = await rotate(session.agent, { limited: !session.rotationMarked, line: hit.retry, allowCurrent: !!session.rotationMarked });
    if (result.busy) return;
    session.rotationMarked = true;
    if (result.exhausted || result.error) {
      session.rotationRetryAt = Number.isFinite(result.retryAt) ? result.retryAt : now + 30 * 60_000;
      if (!session.rotationNotified) { session.rotationNotified = true; await tellOwnerOrShow(result.error || `${CLI_LABEL[session.agent]} accounts are unavailable. Workers will retry after a usage reset.`, 'info'); }
    }
  } finally { accountLimitRunning = false; }
}
// An enabled account pool for limitTick, or null: switching on and a selected
// account of this CLI in the list. Agent007 hands over to the other CLI only
// when the list has a selected account of that one.
const pool = cli => (mayAnswerOwner() && poolOn(cli) ? {
  run: (hit, { limited }) => rotate(cli, { limited, line: hit.retry ?? hit.line, allowCurrent: !limited }),
  fallback: () => selectedCount(undefined, otherCli(cli)) > 0,
  prepare: () => rotate(cli, { allowCurrent: true, preferCurrent: true }),
} : null);
// Agent007's files over their size limits, for the wake prompt; the back-off
// is kept in config.json, so a restart doesn't repeat a flag.
function billionSizeNotes(now) {
  const { lines, flagged } = sizeNotes(billionDir(), config.agent007FileSizes, now);
  return { lines, sent: () => {
    if (JSON.stringify(flagged) === JSON.stringify(config.agent007FileSizes || {})) return;
    config.agent007FileSizes = flagged;
    saveConfig();
  } };
}
function startBillionWakes() {
  clearInterval(wakeTimer);
  wakeTimer = setInterval(() => {
    const now = Date.now();
    workerAccountLimitTick(now).catch(() => console.error('Worker account rotation failed.'));
    const session = liveBillion();
    if (!session || accountLimitRunning || switching) return;
    const busy = billionBusy(allJobs(), (job) => (job.agentSessionId ? sessions.get(job.agentSessionId) : null),
      session.lastWakeAt || session.createdAt || 0, now);
    wakeTick(session, { now, busy, notes: billionSizeNotes });
    limitTick(session, {
      now,
      switchTo: async (to, reason) => {
        const result = await switchBillion(to, reason);
        if (!result.error && !result.existing) broadcast(sessionPayload(result.session));
        return result.error === BILLION_SWITCHING ? { ...result, busy: true } : result;
      },
      // Agent007 stalled with no one to unstick it: super urgent, so the phone too.
      notify: (text) => notifyOwner(text, { broadcast, telegram: true }),
      // No Telegram: the browser's notice instead.
      tell: (text) => tellOwnerOrShow(text, 'info'),
      // Only while the owner may act (user accounts off): the session's own
      // CLI moves to its next login before any move to the other CLI.
      rotation: pool('claude'),
      codexRotation: pool('codex'),
      migration: {
        armed: () => mayAnswerOwner() && !rotationState().accounts.length && !rotationState().damaged && accountArmed(),
        run: (hit) => switchAccount(`armed: Claude Code said "${hit.line}"`).finally(announceAccount),
      },
    }).catch(err => console.error('Agent007: usage-limit check failed:', err.message));
  }, WAKE_TICK_MS);
  wakeTimer.unref?.();
}

// Rounds (server/rounds.js) and the Agent007 tab's status line
// (server/billion-status.js): whether or not Agent007 runs, a round still
// comes due and the line still says so.
let roundTimer = null;
let stepTimer = null;
const sessionForJob = (job) => (job.agentSessionId ? sessions.get(job.agentSessionId) : null);
const runningWorkers = () => allJobs().filter(job => job.postedByBillion && job.state === 'in-progress'
  && ['running', 'setting-up'].includes(deriveJobStatus(job, sessionForJob(job)))).length;
// What the office is told about Agent007 (docs/office-spec.md, sections 6.4 and
// 7), and nothing more: no names, no repos, no question text. "waiting" is
// Agent007 needing its owner: a dialog in its terminal, or open questions while it rests.
function officeFacts() {
  const billion = liveBillion();
  const questions = waitingItems().filter(item => item.status === 'open').length;
  return {
    state: !billion ? 'idle' : waitingOn(billion) ? 'waiting' : billion.state === 'WORKING' ? 'working' : questions ? 'waiting' : 'idle',
    workers: runningWorkers(),
    questions,
    status: officeStatusLine(),      // set_status's line, kept its 30 minutes; filtered in office-client.js
  };
}
function startRounds() {
  setStatusFacts(() => ({ billion: liveBillion(), workers: runningWorkers() }));
  clearInterval(roundTimer);
  let ticking = false;
  roundTimer = setInterval(async () => {
    if (ticking) return;
    ticking = true;
    try {
      // Here, not in the wake loop: board workers run with Agent007 off too.
      try { autoContinueWorkers(broadcast); } catch (err) { console.error('Worker auto-continue failed:', err.message); }
      await roundTick({ broadcast });
      publishStatus(broadcast);
    } catch (err) {
      console.error('Rounds: tick failed:', err.message);
    } finally {
      ticking = false;
    }
  }, WAKE_TICK_MS);
  roundTimer.unref?.();
  // The step log under a waiting message: the tools Agent007 uses, read off its
  // screen this often. publishStatus sends only when something changed.
  clearInterval(stepTimer);
  stepTimer = setInterval(() => {
    try {
      if (noteScreenSteps().length) publishStatus(broadcast);
      // A turn with no Stop closes once Agent007 rests at its prompt.
      if (noteIdle(liveBillion(), Date.now(), { broadcast })) publishStatus(broadcast);
      // What the hook spooled while it could not reach the server (a busy
      // moment), taken in now rather than at the next hook.
      receiveHook(null, { broadcast }).then(({ spooled }) => { if (spooled) publishStatus(broadcast); })
        .catch(err => console.error('Agent007: could not take in the hook spool:', err.message));
    } catch (err) {
      console.error('Agent007: step log failed:', err.message);
    }
  }, STEP_TICK_MS);
  stepTimer.unref?.();
}

// --- WebSocket ---
setupWebSocket(wss, { createSession, killSession, startBillion: startBillionUnlessSwitching, switchBillion, accountAction, accountState: accountStatePayload, officeState: () => office.view(),
  // A page opened or closed a teammate's Live screen; the answer says at once when there is none to wait for.
  officeLive: (ws, open) => {
    const result = office.watch(ws, open);
    if (open && (result.error || result.off)) ws.send(JSON.stringify({ type: 'office-live', from: result.host || null, off: result.off || 'not-there' }));
  } });

// --- Startup ---
async function startup() {
  // Agent MCP configs are removed when their PTY exits; a crash or a restart
  // never runs that handler, so clear whatever the last run left behind.
  //
  // Inside startup(), NOT at module scope: importing server.js must not delete
  // anything. test/server.test.js imports this file before it sets PORT, so a
  // module-scope sweep would target the default port and wipe the configs of a
  // real server running on 7007 while the suite ran.
  sweepMcpConfigs();
  // Before anything spawns: a Codex worker on Agent007's card is hooked only
  // once Codex has told us the hook's hash (a second or so, 10 at most; skipped without codex).
  await startCodexHookLookup();
  // Before anything reads them: what an install from before the rename saved
  // under Billion's names moves to Agent007's (server/rename-agent007.js).
  // The CLI it runs on (under either name) has its conversation carried to
  // the new folder, or, with none to carry, handed over.
  for (const line of deprecatedEnvNotices()) console.warn(`  ${line}`);
  migrateRename({ carry: (from, to) => carryConversation({ agent: billionAgent(), from, to }), writeHandover: (folder) => writeHandover(folder, { from: billionAgent(), reason: 'when Billion was renamed Agent007 and its folder moved, which ends its conversation' }) });
  loadConfig();
  // Reserved whether or not it runs: no other agent may take the name that
  // send_message delivers to Agent007 by, nor its old one, still taken for it.
  codenamePool.reserve(BILLION_NAME);
  codenamePool.reserve(OLD_NAME);
  const halfMade = recoverCrashedSessions(broadcast);
  // A plain folder `git init`-ed while the server was down is a git project now.
  for (const path of await recheckRepoKinds(broadcast)) console.log(`  ${path}: now a ${repoKind(path) === 'git' ? 'git project' : 'plain folder (no git)'}`);
  mkdirSync(WORKTREE_DIR, { recursive: true });
  await pruneWorktrees();
  // Cut short in setup: the card goes out again in a worktree of its own.
  for (const s of halfMade) if (await discardWorktree(s.repoPath, s.worktreePath)) await deleteBranch(s.repoPath, s.branchName);
  await scanForOrphanedWorktrees(broadcast);
  // Not awaited: each check can ask the remote, and boot must not wait on the network.
  releasePushedOrphans(broadcast).then(n => { if (n) console.log(`  Released ${n} orphaned worktree(s) now on the remote`); })
    .catch(err => console.error('Orphan re-check failed:', err.message));
  // The loop always runs; each tick is a no-op while settings.running is false.
  // Keeping one timer alive (instead of creating/destroying it on toggle) means
  // the Start button only has to flip a boolean, and a config restored with
  // running:true resumes dispatching without any extra wiring.
  // Before the dispatcher: a card's model is checked against this list.
  startModelRefresh();
  // The scan the start's doctor check began (bin/agent-007.js), or a new one.
  agentAccounts();
  // A once schedule not yet fired becomes a one-time card with its start time;
  // then one-date schedules ("0 10 24 9 *") that have already run are done:
  // archived here, each one logged, rather than left showing next year's date.
  convertOnceSchedules(broadcast);
  retireSpentSchedules(broadcast);
  // One skill store, when the owner turned it on (server/skill-store.js).
  autoSync();
  // Claude Code's own skill list for the built-in skill family, probed in the
  // background when this version has none cached (server/skill-listing.js).
  if (envSwitchOn(process.env.SKILL_FAMILIES)) refreshListing();
  startDispatcher(createSession, broadcast, {
    onSessionCreated: (s) => broadcast(sessionPayload(s)),
    killSession,
    // Agent007's workers orphaned by this restart come back on the first scan.
    respawnWorkers: () => respawnBoardWorkers(),
  });
  if (boardSettings().running) console.log('  Job board dispatcher: running');
  if (process.env.RESPAWN_BOARD_WORKERS === '0') console.log('  Board workers stay orphaned after a restart (RESPAWN_BOARD_WORKERS=0)');
  // A misspelt mode would otherwise be ignored without a word.
  for (const [agent, key] of Object.entries(ENV_PERMISSION_MODE)) {
    const raw = (process.env[key] || '').trim();
    if (raw && !envPermissionMode(agent)) console.warn(`  ${key}=${raw} is not a permission mode (${PERMISSION_MODES.join(', ')}); ignored`);
    else if (raw) console.log(`  ${agent} agents start in ${raw} unless told otherwise`);
  }
  if (billionRuns()) {
    // What Agent007's hooks spooled while the server was down (a restart), in
    // before the new Agent007's first turn: a reply written then still arrives.
    try {
      const { spooled } = await receiveHook(null, { broadcast });
      if (spooled) console.log(`  Agent007: took in ${spooled} hook report(s) spooled while the server was down`);
    } catch (err) {
      console.error('Agent007: could not take in the hook spool:', err.message);
    }
    const warning = billionAgentWarning();
    if (warning) console.warn(`  ${warning}`);
    const { error, notice, session } = await startBillion();
    startBillionWakes();
    console.log(error ? `  Agent007: not started (${error})` : notice ? `  Agent007: ${notice}` : `  Agent007: running on ${session.agent} in ${billionDir()}`);
  } else if (billionEnabled()) {
    console.log('  Agent007: off while user accounts are enabled');
  }
  // After Agent007, so a reply waiting in Telegram finds it running.
  startTelegram({ broadcast });
  startRounds();
  // The team office, only for an app that joined one; the one it hosts first.
  try { await officeHost.boot(); } catch (err) { console.error(`office: could not host the office: ${err.message}`); }
  if (office.joined) office.start();
  server.listen(PORT, HOST, () => {
    // Bracket IPv6 literals so the URL is valid/clickable; show wildcard binds as localhost.
    const bracket = (h) => h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
    const displayHost = WILDCARD_BIND_HOSTS.includes(HOST) ? 'localhost' : bracket(HOST);
    writeServerFile({ port: PORT, host: HOST, token: controlToken });
    console.log(`\n  Agent 007 is running at http://${displayHost}:${PORT}`);
    if (PUBLIC_URL) console.log(`  Behind a reverse proxy at ${PUBLIC_URL} (PUBLIC_URL); the proxy is what keeps strangers out.`);
    else if (process.env.PUBLIC_URL?.trim()) console.warn(`  PUBLIC_URL=${process.env.PUBLIC_URL.trim()} is not an http(s) URL; ignored`);
    if (!LOOPBACK_HOSTS.includes(HOST)) {
      console.log(`  Listening on ${bracket(HOST)}:${PORT} — reachable from other machines. Keep this behind Tailscale/a trusted network.`);
    }
    console.log('');
  });
}

// --- Graceful Shutdown (B10) ---
// Wait for PTY processes to exit with 3s timeout, then force kill.
// restart: exit with RESTART_EXIT, which the service (or bin/agent-007.js in
// a terminal) answers by starting the server again. The port is let go first.
// Called as a signal handler too, with the signal's name.
function gracefulShutdown({ restart = false } = {}) {
  console.log(restart ? '\nRestarting...' : '\nShutting down...');
  const code = restart ? RESTART_EXIT : 0;
  if (restart) {
    server.close();
    for (const ws of wss.clients) ws.terminate();
    server.closeAllConnections();
  }
  stopDispatcher();
  stopTelegram();
  office.stop();
  officeHost.stop();
  clearInterval(wakeTimer);
  clearInterval(roundTimer);
  clearInterval(stepTimer);
  const killPromises = [];
  for (const [, session] of sessions) {
    clearInterval(session.stateCheckInterval);
    clearTimeout(session.scanTimer);
    if (settingUp(session)) {
      session.closing = true;   // no agent after it; its saved record says it was in setup
      killPromises.push(stopSetup(session));
    } else if (!session.exited) {
      killPromises.push(new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { process.kill(session.pty.pid, 'SIGKILL'); } catch {}
          resolve();
        }, 3000);
        session.pty.onExit(() => { clearTimeout(timer); resolve(); });
        try { session.pty.kill(); } catch { clearTimeout(timer); resolve(); }
      }));
    }
  }
  if (killPromises.length === 0) { process.exit(code); return; }
  Promise.all(killPromises).then(() => process.exit(code));
  // Hard deadline: exit after 5s no matter what
  setTimeout(() => process.exit(1), 5000).unref();
}

// --- Exports for testing ---
export { app, server, wss, startup, gracefulShutdown, sessions, createSession, killSession, startBillion, switchBillion };

// Auto-start when run directly
if (isDirectRun(import.meta.url, process.argv[1])) {
  startup();
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);
} else if (process.argv[1] && basename(process.argv[1]) === basename(fileURLToPath(import.meta.url))) {
  // The launched file has this file's name but the URLs still differ — a
  // path-resolution miss, not a deliberate import. Say so instead of exiting
  // 0 with no output (the failure mode this guard has silently hit before).
  console.error(
    `server.js entry-point guard mismatch: ${pathToFileURL(process.argv[1]).href} vs ${import.meta.url} — not auto-starting.`
  );
}
