// Terminal (xterm.js) lifecycle, tabs, session switching, file upload
import { agents, activeSessionId, setActiveSession, canControlAgent, boardActive, boardBehind, waitingActive, jobs, billionTermOn, billionOff, closeLanding, stationOrder, agentOrderFromRow } from './state.js';
import { send } from './ws.js';
import { escapeHtml, safeColor } from './auth.js';
import { isGlobalShortcut } from './shortcuts.js';
import { stopVoice } from './voice.js';
import { hideJobBoard } from './jobs.js';
import { showWaiting, hideWaiting, openCount, setQuestionsOpen, renderComposer, setBillionNotice, openBillionTerminal, paintBillionTerm } from './waiting.js';
import { mountStation } from './stations.js';

function waitForXterm() {
  return new Promise((resolve) => {
    if (window.Terminal) return resolve();
    const check = setInterval(() => {
      if (window.Terminal) { clearInterval(check); resolve(); }
    }, 50);
  });
}

export function getTerminalTheme() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return isLight
    ? {
        // GitHub-light ANSI palette on a warm paper background — the dark
        // palette's cyan/green/yellow were near-invisible on light. The
        // background/foreground/cursor track the CSS light-theme tokens
        // (guarded by test/theme-tokens.test.js); selection is a gold-tinted
        // cream chosen to stay visible against the #f2f0e5 ground.
        background: '#f2f0e5', foreground: '#1c1b1a', cursor: '#7d611f', selectionBackground: '#e4d8ab',
        black: '#24292f',
        red: '#cf222e',
        green: '#1a7f37',
        yellow: '#7d4e00',
        blue: '#0969da',
        magenta: '#8250df',
        cyan: '#1b7c83',
        // white / bright entries darkened from stock GitHub-light: that
        // palette assumes a #ffffff ground and loses AA on the cream one.
        white: '#5c6570',
        brightBlack: '#57606a',
        brightRed: '#a40e26',
        brightGreen: '#1a7f37',
        brightYellow: '#633c01',
        brightBlue: '#0969da',
        brightMagenta: '#8250df',
        brightCyan: '#3192aa',
        brightWhite: '#24292f',
      }
    : {
        background: '#0d1117',
        foreground: '#c9d1d9',
        cursor: '#7fdbca',
        selectionBackground: '#264f78',
        black: '#6e7681',
        red: '#ff7b72',
        green: '#3fb950',
        yellow: '#d29922',
        blue: '#58a6ff',
        magenta: '#bc8cff',
        cyan: '#76d9e6',
        white: '#c9d1d9',
        brightBlack: '#8b949e',
        brightRed: '#ffa198',
        brightGreen: '#56d364',
        brightYellow: '#e3b341',
        brightBlue: '#79c0ff',
        brightMagenta: '#d2a8ff',
        brightCyan: '#a5d6ff',
        brightWhite: '#f0f3f6',
      };
}

export function updateTerminalThemes() {
  const theme = getTerminalTheme();
  for (const [, agent] of agents) {
    if (agent.term) agent.term.options.theme = theme;
  }
}

// Callbacks set by app.js for cross-module coordination
let onSessionChanged = null;
export function setOnSessionChanged(fn) { onSessionChanged = fn; }
export function sessionChanged() { if (onSessionChanged) onSessionChanged(); }

export async function handleSessionCreated(msg) {
  // Before the wait, so a billion-notice sent after this message is not
  // overwritten by it. A re-emit on reconnect clears one this window missed.
  if (msg.isBillion) setBillionNotice(msg.sessionId, msg.notice);
  await waitForXterm();
  const { sessionId, name, color, command, state, repoPath, repoSlug, branchName, folder, changedCount, additions, removals, commitsAhead, ownerId, ownerName, ownerColor, spawnedBy, jobId, cols, rows, focus, isBillion, agent } = msg;

  if (agents.has(sessionId)) {
    const a = agents.get(sessionId);
    a.state = state || 'WORKING';
    a.setupFailed = msg.setupFailed || null;
    // A Restart comes back in place, under the same id (server/ws.js restartSession).
    a.command = command;
    a.restartable = a.state === 'DISCONNECTED';
    restartsPending.delete(sessionId);
    syncRestartBar(sessionId);
    // Keep name and ownership fresh if the session is re-emitted (reconnect/reassignment).
    a.name = name;
    a.ownerId = ownerId || null;
    a.ownerName = ownerName || null;
    a.ownerColor = ownerColor || null;
    a.commitsAhead = commitsAhead || 0;
    // A reconnect missed any pty-size sent while this window was away.
    if (cols && rows) handlePtySize({ sessionId, cols, rows });
    updateStatusBar();
    if (onSessionChanged) onSessionChanged();
    return;
  }

  const term = new Terminal({
    // The pty's size, so the replayed scrollback lands at the width it was
    // drawn for. fitAgent() below then settles the size with the server.
    ...(cols && rows ? { cols, rows } : {}),
    theme: getTerminalTheme(),
    // Agents inside the PTY (e.g. Claude Code) pick their own truecolor text
    // for prompts and can't see the browser theme — dark-on-dark otherwise.
    // xterm nudges any foreground below WCAG AA toward readable, live, in
    // both themes, without touching colors that already pass.
    minimumContrastRatio: 4.5,
    fontFamily: "'SF Mono', 'Fira Code', 'Cascadia Code', 'Consolas', monospace",
    fontSize: 13,
    cursorBlink: true,
    allowProposedApi: true,
  });

  const termEl = document.createElement('div');
  termEl.className = 'terminal-container';
  termEl.style.display = 'none';
  // Agent007's terminal lives under the Agent007 tab's Terminal pill.
  (isBillion && document.getElementById('billion-term') || document.getElementById('terminal-viewport')).appendChild(termEl);
  term.open(termEl);

  let fitAddon = null;
  if (window.FitAddon) {
    fitAddon = new FitAddon.FitAddon();
    term.loadAddon(fitAddon);
  }
  if (window.WebLinksAddon) {
    term.loadAddon(new WebLinksAddon.WebLinksAddon());
  }

  // Custom key handler for global shortcuts
  term.attachCustomKeyEventHandler((event) => {
    if (isGlobalShortcut(event)) {
      return false;
    }
    return true;
  });

  // A restarted Agent007 replaces the stopped one under the Terminal pill: the
  // server has already dropped that session.
  if (isBillion) {
    for (const [id, a] of [...agents]) if (a.isBillion) disposeAgent(id, { replaced: true });
  }

  agents.set(sessionId, {
    name, color, command, fitAddon,
    isBillion: !!isBillion,
    agent: agent || null,   // 'claude', 'codex' or null: the Agent007 tab's bar shows it
    state: state || 'WORKING',
    setupFailed: msg.setupFailed || null,   // why its worktree's setup did not work
    term, termEl,
    ownerId: ownerId || null,
    ownerName: ownerName || null,
    ownerColor: ownerColor || null,
    repoPath: repoPath || null,
    repoSlug: repoSlug || null,
    branchName: branchName || null,
    folder: !!folder,   // in a plain folder (no git): no branch, diff or PR
    changedCount: changedCount || 0,
    additions: additions || 0,
    removals: removals || 0,
    commitsAhead: commitsAhead || 0,   // on its job's branch: the card's Review changes
    fileTree: null,
    conflicts: [],
    spawnedBy: spawnedBy || 'user',
    jobId: jobId || null,
    // Exited by itself (not closed), so Restart can bring it back. A session
    // the server still sends as DISCONNECTED is one: a closed one is gone.
    restartable: state === 'DISCONNECTED',
    // Local mirror of the server's lastOutputAt, maintained in handlePtyOutput
    // and, for a terminal not on screen, handlePtyActivity. The job board uses
    // it to tell "still working" from "parked at a prompt, probably waiting on
    // a human".
    lastOutputAt: Date.now(),
  });

  syncRestartBar(sessionId);
  requestAnimationFrame(() => fitAgent(sessionId));
  // Showing or hiding a terminal (tab switch, job board, phone views, panel
  // drags) changes its size, so this one place keeps the server told which
  // terminal this window is showing, or that it shows none.
  if (window.ResizeObserver) {
    new ResizeObserver(() => { if (activeSessionId === sessionId) fitActiveTerminal(); }).observe(termEl);
  }

  term.onData((data) => {
    // Read-only for non-owners: don't forward keystrokes (server enforces too).
    if (!canControlAgent(agents.get(sessionId))) return;
    send({ type: 'pty-input', sessionId, data });
  });

  // Only the window that spawned or adopted this agent switches to it (the
  // server marks that copy `focus`). Board dispatches and other people's
  // spawns open quietly — the tab's character and the job card
  // still announce them, and clicking any of them jumps here. A window showing
  // nothing takes it, unless that nothing is the job board being worked on.
  // A started, restarted or switched Agent007 never moves the owner: it shows
  // under the Agent007 tab's Terminal pill when that is what is on screen.
  const covered = boardActive || waitingActive;
  if (!isBillion && (focus || (!activeSessionId && !covered))) switchToSession(sessionId);
  updateTabs();
  if (isBillion) paintBillionTerm();
  updateStatusBar();
  if (onSessionChanged) onSessionChanged();
}

export function handlePtyOutput(msg) {
  const agent = agents.get(msg.sessionId);
  if (!agent) return;
  const bytes = Uint8Array.from(atob(msg.data), c => c.charCodeAt(0));
  // A replay is the scrollback again from the top (switching to the tab), not
  // new output: what the window held is cleared, and the agent is no busier.
  if (msg.reset) agent.term.reset();
  if (!msg.replay) agent.lastOutputAt = Date.now();
  agent.term.write(bytes);
}

// Output from a terminal this window is not showing, a few seconds late at most.
export function handlePtyActivity(msg) {
  const agent = agents.get(msg.sessionId);
  if (agent) agent.lastOutputAt = Date.now();
}

// Tell the server how big this window could show the terminal. The pty takes
// the smallest size among the owner's windows showing it (ws.js
// fitPtyToWatchers) and answers with pty-size, so the copy here is only ever
// resized to that, never to this window alone. A view-only window reports
// too, which is how the server learns it moved off a terminal it owns.
function fitAgent(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent || agent.termEl.offsetWidth === 0) return;
  // Output written while hidden leaves xterm's scroll area short, so the
  // wheel stops rows above the prompt. Every show passes through here.
  // ponytail: private xterm 5.5 API; test/client-pty-size pins the version
  agent.term._core?.viewport?.syncScrollArea?.(true);
  if (!agent.fitAddon) return;
  const dims = agent.fitAddon.proposeDimensions();
  if (dims && dims.cols > 0 && dims.rows > 0) send({ type: 'pty-resize', sessionId, cols: dims.cols, rows: dims.rows });
}

// Render at the pty's size, not this window's, so its output is never
// reflowed into a width it wasn't drawn for.
export function handlePtySize(msg) {
  const agent = agents.get(msg.sessionId);
  if (agent && (agent.term.cols !== msg.cols || agent.term.rows !== msg.rows)) agent.term.resize(msg.cols, msg.rows);
}

export function handleStateChange(msg) {
  const agent = agents.get(msg.sessionId);
  if (!agent) return;
  agent.state = msg.state;
  if (msg.state !== 'DISCONNECTED' && agent.restartable) { agent.restartable = false; syncRestartBar(msg.sessionId); }
  updateTabs();
  updateStatusBar();
  if (onSessionChanged) onSessionChanged();
}

// --- Restart ---
// One button for any agent that is not running: here on its exited terminal,
// and in the left panel (explorer.js), for exited sessions and orphans alike.
const restartsPending = new Set();   // session or orphan ids sent, not yet answered

export function restartPending(id) { return restartsPending.has(id); }

export function restartAgent({ sessionId, orphanId }) {
  const id = sessionId || orphanId;
  if (restartsPending.has(id)) return;
  restartsPending.add(id);
  send(sessionId ? { type: 'restart', sessionId } : { type: 'restart', orphanId });
  if (sessionId) syncRestartBar(sessionId);
  if (onSessionChanged) onSessionChanged();
}

// The bar across the bottom of an exited terminal: what happened, and Restart.
function syncRestartBar(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent) return;
  const show = agent.restartable && canControlAgent(agent);
  let bar = agent.termEl.querySelector('.terminal-restart');
  if (!show) { bar?.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.className = 'terminal-restart';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span class="terminal-restart-text"></span><button type="button" class="terminal-restart-btn"></button>';
    bar.querySelector('button').onclick = () => restartAgent({ sessionId });
    agent.termEl.appendChild(bar);
  }
  const kind = agent.agent || /(?:^|[\\/])(codex|claude)(?:\s|$)/.exec(agent.command || '')?.[1];
  const cli = agent.isBillion ? 'Agent007' : kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude Code' : agent.name;
  const resumes = agent.isBillion || cli !== agent.name;
  bar.querySelector('.terminal-restart-text').textContent = `${cli} stopped.${resumes ? ' Restart picks the conversation up where it left off.' : ''}`;
  const btn = bar.querySelector('button');
  const pending = restartsPending.has(sessionId);
  btn.disabled = pending;
  btn.textContent = pending ? 'Restarting…' : 'Restart';
}

export function handleSpawnError(msg) {
  // A refused Restart can be tried again.
  restartsPending.clear();
  for (const id of agents.keys()) syncRestartBar(id);
  const bar = document.getElementById('status-bar');
  bar.textContent = `Error: ${msg.error}`;
  bar.style.color = 'var(--state-disconnected)';
  setTimeout(() => {
    bar.style.color = '';
    updateStatusBar();
  }, 4000);
}

export function handleSessionEnded(msg) {
  const agent = agents.get(msg.sessionId);
  if (!agent) return;
  // The server drops input to an exited session — keeping the mic hot here
  // would transcribe speech into a dead pty forever.
  if (msg.sessionId === activeSessionId) stopVoice({ only: 'terminal', notice: 'Voice input stopped — agent ended' });
  agent.state = 'DISCONNECTED';
  // Closed by Agent 007 (a Close, or the board retiring it): the server has
  // dropped it, so there is nothing to restart.
  agent.restartable = !msg.closed;
  // The server's word at exit wins: a re-spawned agent relinked to its card,
  // or one the board retired, is a board worker even if it opened as a user's.
  if ('spawnedBy' in msg) { agent.spawnedBy = msg.spawnedBy; agent.jobId = msg.jobId || null; }

  // A board agent retired after opening its PR takes its tab with it. Under
  // unattended dispatch these arrive steadily, and a row of dead tabs is pure
  // clutter — the job card still carries the agent name, branch and PR link.
  // Agents you spawned yourself keep their tab, as before, so you can read the
  // output and close it when you're ready.
  // One whose CLI quit by itself (an update, a crash) stays, with Restart.
  if (agent.spawnedBy === 'board' && agent.jobId && msg.closed) {
    disposeAgent(msg.sessionId);
    return;
  }

  syncRestartBar(msg.sessionId);
  updateTabs();
  updateStatusBar();
  if (onSessionChanged) onSessionChanged();
}

// The server closed the agent (a close in any browser, the board retiring it).
// The closing browser already disposed it, so a missing agent is not an error.
export function handleSessionRemoved(msg) {
  if (agents.has(msg.sessionId)) disposeAgent(msg.sessionId);
}

// Tear down a session's terminal locally. Unlike removeSession() this sends no
// 'kill' — the process is already gone; this only reclaims the client's UI.
// A replaced one (a restarted Agent007) lands nowhere: its successor takes its place.
function disposeAgent(sessionId, { replaced = false } = {}) {
  const agent = agents.get(sessionId);
  if (!agent) return;
  const landing = replaced ? { to: 'stay' } : landingFor(sessionId);
  agent.term.dispose();
  agent.termEl.remove();
  agents.delete(sessionId);
  land(sessionId, landing);
  updateTabs();
  updateStatusBar();
  if (onSessionChanged) onSessionChanged();
}

// Bumped by every switch and by an inline rename, so a terminal focus queued
// by an earlier switch never lands after something else took focus.
let focusToken = 0;
// Told whenever the open view changes (an agent, Agent007 or Jobs): app.js
// closes an open diff with it.
let onViewSwitch = null;
export function setOnViewSwitch(fn) { onViewSwitch = fn; }
export function viewSwitched() { if (onViewSwitch) onViewSwitch(); }

// focus false: the switch came from the tab row's arrow keys, which keep
// focus on the tabs.
export function switchToSession(sessionId, { focus = true } = {}) {
  // Agent007's terminal has one home: the Agent007 tab's Terminal pill.
  if (agents.get(sessionId)?.isBillion) return openBillionTerminal({ focus });
  // Dictation targets the active session — don't let speech begun for one
  // agent land in another's shell after a tab switch (or auto-switch on kill).
  if (sessionId !== activeSessionId) stopVoice({ only: 'terminal', notice: 'Voice input stopped — switched agents' });
  hideJobBoard();
  hideWaiting();
  viewSwitched();
  if (activeSessionId && agents.has(activeSessionId)) {
    agents.get(activeSessionId).termEl.style.display = 'none';
  }
  setActiveSession(sessionId);
  const agent = agents.get(sessionId);
  // Gone already (a stale link, a race with its exit): the row and the
  // header still drop the board they were showing.
  if (!agent) { updateTabs(); return; }
  agent.termEl.style.display = 'block';
  localStorage.setItem('agent007-active-tab', sessionId);
  document.getElementById('terminal-empty').style.display = 'none';
  // Double rAF ensures browser has reflowed after display change
  const token = ++focusToken;
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      fitAgent(sessionId);
      agent.term.scrollToBottom();
      if (focus && token === focusToken) agent.term.focus();
    });
  });
  updateTabs();
  updateTopbarAgent();
  if (onSessionChanged) onSessionChanged();
}

// The sessions with a tab, in strip order: all but Agent007's.
const shownTabs = () => stationOrder(agents, { billionOff: true }).map(e => e.id);

// Where closing this session's tab leaves the owner, worked out before it goes.
const landingFor = (sessionId) => closeLanding({ tabs: shownTabs(), closing: sessionId, active: activeSessionId, boardActive, chatActive: waitingActive });

// From the board back to the agent side, as it was left: the chat, or the open
// session's terminal. With that one gone, where a close lands.
// The keyboard stays where it is: on the button that was pressed, or in the room.
export function showAgentView() {
  if (boardBehind.chat && !billionOff()) return showWaiting();
  const landing = agents.has(activeSessionId) ? { to: 'tab', id: activeSessionId } : closeLanding({ tabs: shownTabs(), closing: null, active: null });
  if (landing.to === 'tab') return switchToSession(landing.id, { focus: false });
  if (!billionOff()) return showWaiting();
  // No chat either: the empty page, since showWaiting would bring the board back.
  hideJobBoard();
  viewSwitched();
  document.getElementById('terminal-empty').style.display = '';
  updateTabs();
}

// After a close: the chat or the board stays as it is (only the remembered
// terminal behind it is forgotten); a closed terminal on screen gives way to
// its neighbour, else the chat.
function land(sessionId, landing) {
  if (activeSessionId !== sessionId) return;
  setActiveSession(null);
  // A reload must not look for the closed one (switchToSession and showWaiting set their own).
  if (localStorage.getItem('agent007-active-tab') === sessionId) localStorage.removeItem('agent007-active-tab');
  if (landing.to === 'tab') switchToSession(landing.id);
  else if (landing.to === 'chat') showWaiting();
}

export function removeSession(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent) return;
  // Confirm before closing agent with a repo (unsaved work will be orphaned)
  if (agent.repoPath && agent.state !== 'DISCONNECTED') {
    if (!confirm(agent.state === 'SETUP' ? `Close ${agent.name}? Its setup stops.` : `Close ${agent.name}? Unsaved work will be kept as an orphan.`)) return;
  }
  // Closing the last session never reaches switchToSession, so its stopVoice
  // guard would be bypassed and the mic would stay hot over the empty state.
  if (sessionId === activeSessionId) stopVoice({ only: 'terminal', notice: 'Voice input stopped — agent closed' });
  // An exited one too, or the server keeps it and it comes back on a reload.
  // Its work is kept as an orphan, with Restart, unless there is none.
  send({ type: 'kill', sessionId });
  const landing = landingFor(sessionId);
  agent.term.dispose();
  agent.termEl.remove();
  agents.delete(sessionId);
  land(sessionId, landing);
  updateTabs();
  updateStatusBar();
  if (onSessionChanged) onSessionChanged();
}

// --- The tab row: stations over the night skyline ---
// Each tab shows its agent at its desk (stations.js), the name under it. The
// main agent (Agent007's chat) sits in the middle, the agents on both sides
// (stationOrder); the Jobs board opens from the top bar's Job Board button.
// Rename and close live in a right-click menu (long-press on touch, Shift+F10
// or the menu key from the keyboard); the open agent tab also has a small x.

const STATE_LABEL = { SETUP: 'Setting up', WORKING: 'Working', MESSAGE: 'Needs you', WAITING: 'Ready for you', IDLE: 'Idle', DISCONNECTED: 'Ended' };
export const stateLabel = (state) => STATE_LABEL[state] || 'Idle';

// Agent007's chat tab draws Agent007 at its desk: asking the owner while it has
// open questions, otherwise its session's own state; not running, the empty chair.
export function mainStationState(billion, open) {
  if (open > 0) return 'MESSAGE';
  return billion ? billion.state : 'DISCONNECTED';
}

// The top bar's Job Board button: pressed while the board is on screen
// (pressViewButtons below); its badge counts the in-progress jobs that need the
// owner (their agent asks, ended or is gone).
function jobCounts() {
  let running = 0, attention = 0;
  for (const j of jobs.values()) {
    if (j.state !== 'in-progress') continue;
    running++;
    if (!j.agentSessionId) continue;
    const a = agents.get(j.agentSessionId);
    if (!a || a.state === 'MESSAGE' || a.state === 'DISCONNECTED') attention++;
  }
  return { running, attention };
}

let lastActiveKey = null;
let centeredOnce = false;
let renaming = null;      // the name element being edited inline; the row holds still meanwhile

function stationEl({ kind, id, name, title, label, active, badge, badgeTitle, model, menu }) {
  const tab = document.createElement('div');
  tab.className = `terminal-tab station station-${kind}${active ? ' active' : ''}`;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', String(!!active));
  tab.tabIndex = active ? 0 : -1;
  tab.title = title;
  tab.setAttribute('aria-label', label);
  if (menu) tab.setAttribute('aria-haspopup', 'menu');
  if (id) tab.dataset.sessionId = id;
  const art = document.createElement('span');
  art.className = 'station-art';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  art.appendChild(canvas);
  if (badge) {
    const b = document.createElement('span');
    b.className = 'station-badge';
    b.textContent = badge > 9 ? '9+' : String(badge);
    if (badgeTitle) b.title = badgeTitle;
    art.appendChild(b);
  }
  const nameEl = document.createElement('span');
  nameEl.className = 'station-name';
  nameEl.textContent = name;
  tab.append(art, nameEl);
  mountStation(canvas, model);
  return tab;
}

function stationKey(el) {
  return el.dataset.sessionId || 'main';
}

// Which of the two views is on screen: 'board', 'agent' (a terminal or the chat
// with Agent007) or null. Over the office they share a panel that can be shut
// (office-room.js), where a diff covers it up to 900px; a phone shows one view
// at a time, and a diff in the place of this one.
export function viewOnScreen() {
  const { classList, dataset } = document.body;
  const phone = window.innerWidth <= 700, office = classList.contains('in-office');
  const covered = classList.contains('diff-open') && (phone || (office && window.innerWidth <= 900));
  const out = phone ? dataset.view === 'terminal' : !office || classList.contains('office-panel-open');
  return covered || !out ? null : boardActive ? 'board' : 'agent';
}

// The top bar's My Agent and Job Board: the one place that lights them, so at most one is lit.
function pressViewButtons() {
  const on = viewOnScreen();
  for (const [id, view] of [['btn-my-agent', 'agent'], ['btn-job-board', 'board']]) {
    document.getElementById(id)?.setAttribute('aria-pressed', String(on === view));
  }
}

function updateJobBoardButton() {
  pressViewButtons();
  const btn = document.getElementById('btn-job-board');
  if (!btn) return;
  const { running, attention } = jobCounts();
  const status = attention ? `${attention} need${attention === 1 ? 's' : ''} you` : `${running} in progress`;
  btn.title = `Job Board · ${status}`;
  btn.setAttribute('aria-label', `Job Board, ${status}`);
  const badge = btn.querySelector('.topbar-badge');
  if (badge) { badge.hidden = !attention; badge.textContent = attention > 9 ? '9+' : String(attention); }
}

// What is on screen changed and the open view did not.
if (typeof document !== 'undefined') {
  document.addEventListener('view-shown', pressViewButtons);
  window.addEventListener('resize', pressViewButtons);
}

export function updateTabs() {
  const container = document.getElementById('terminal-tabs');
  if (!container) return;
  // Re-rendering mid-rename would throw the half-typed name away; the header
  // and the text box still follow.
  if (renaming?.isConnected) { updateJobBoardButton(); updateTopbarAgent(); renderComposer(); return; }
  renaming = null;
  // An open menu stays open across a re-render while its agent is still here.
  if (menuFor && !agents.has(menuFor)) closeTabMenu({ refocus: false });
  // A keyboard user's focus moves to the rebuilt copy of the tab it was on.
  const focused = container.contains(document.activeElement) ? document.activeElement.closest('.station') : null;
  const focusKey = focused ? stationKey(focused) : null;
  const scroll = container.scrollLeft;
  const open = openCount();
  const onAgent = !boardActive && !waitingActive;
  const tabs = [];

  for (const entry of stationOrder(agents, { billionOff: billionOff() })) {
    if (entry.kind === 'main') {
      const billion = [...agents.entries()].find(([, a]) => a.isBillion);
      const state = mainStationState(billion?.[1], open);
      const status = open > 0 ? `${open} open question${open === 1 ? '' : 's'}` : billion ? stateLabel(state) : 'Not running';
      const tab = stationEl({
        kind: 'main', name: 'Agent007', active: waitingActive,
        title: `Agent007 · ${status}`, label: `Agent007, ${status}`,
        badge: open, badgeTitle: 'Open questions',
        model: { id: billion?.[0] || 'billion', state, conflicts: null, own: true },
      });
      tab.classList.add('board-tab', 'waiting-tab');
      tab.classList.toggle('empty', open === 0);
      tab.onclick = (e) => {
        showWaiting({ focus: !keyboardSwitch });
        // The badge goes straight to the Open questions panel.
        if (e.target.closest('.station-badge')) setQuestionsOpen(true);
        updateTabs();
      };
      tabs.push(tab);
    } else {
      tabs.push(agentStation(entry.id, agents.get(entry.id), onAgent && entry.id === activeSessionId, container));
    }
  }
  container.replaceChildren(...tabs);
  updateJobBoardButton();
  if (menuFor && !menuEl()?.hidden) container.querySelector(`.station[data-session-id="${CSS.escape(menuFor)}"]`)?.classList.add('menu-open');
  if (focusKey) tabs.find(t => stationKey(t) === focusKey)?.focus({ preventScroll: true });
  // The open tab is the one Tab lands on; with none open (an empty row), the first.
  if (!container.querySelector('.station[tabindex="0"]') && tabs[0]) tabs[0].tabIndex = 0;
  container.scrollLeft = scroll;
  fitTabRow();
  // A newly opened tab scrolls into view (a pick in the Projects panel, a spawn).
  const active = container.querySelector('.station.active');
  const key = active ? active.dataset.sessionId || active.className : null;
  if (active && key !== lastActiveKey) active.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  lastActiveKey = key;
  // The first time the row overflows, it opens on Agent007 in the middle,
  // unless an agent tab is open (that one was just scrolled into view).
  const main = container.querySelector('.station-main');
  if (!centeredOnce && main && container.scrollWidth > container.clientWidth + 1) {
    centeredOnce = true;
    if (!active || active === main) container.scrollLeft = mainNaturalLeft(container, main) + main.offsetWidth / 2 - container.clientWidth / 2;
  }
  updateTopbarAgent();
  // Whether Agent007 is running shows in the text box, and under the Terminal pill.
  renderComposer();
  paintBillionTerm();
}

function agentStation(sessionId, agent, active, container) {
  const status = stateLabel(agent.state) + (agent.setupFailed ? ` · Setup failed (${agent.setupFailed})` : '');
  const name = agent.name;
  const where = [agent.repoSlug, agent.folder ? 'plain folder, no git' : agent.branchName].filter(Boolean).join(' · ');
  const readOnly = !canControlAgent(agent);
  const owner = readOnly && agent.ownerName ? `\n${agent.ownerName}'s agent · view only` : '';
  const tab = stationEl({
    kind: 'agent', id: sessionId, name, active, menu: !readOnly,
    title: `${name} · ${status}${where ? `\n${where}` : ''}${owner}`,
    label: `${name}, ${status}`,
    model: { id: sessionId, state: agent.state, additions: agent.additions, removals: agent.removals, conflicts: agent.conflicts },
  });
  if (readOnly) tab.classList.add('readonly');
  if (agent.state === 'SETUP') {
    const note = document.createElement('span');
    note.className = 'station-note';
    note.textContent = stateLabel('SETUP');
    tab.querySelector('.station-art').appendChild(note);
  }
  if (agent.spawnedBy === 'board') tab.classList.add('board-spawned');
  tab.onclick = (e) => {
    if (tab.classList.contains('renaming') || e.target.closest('.close-btn')) return;
    // The second click of a double-click is the start of a rename, and a
    // switch from the arrow keys keeps focus on the row.
    switchToSession(sessionId, { focus: !keyboardSwitch && e.detail < 2 });
  };
  // The open tab's small x: the quick way to close what is on screen.
  if (active && !readOnly) {
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'close-btn';
    close.tabIndex = -1;
    close.title = 'Close agent';
    close.setAttribute('aria-label', `${close.title} ${name}`);
    close.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    close.onclick = (e) => { e.stopPropagation(); closeTab(sessionId); };
    tab.appendChild(close);
  }
  tab.draggable = true;
  tab.ondragstart = (e) => {
    e.dataTransfer.setData('text/plain', sessionId);
    tab.classList.add('dragging');
  };
  tab.ondragend = () => { tab.classList.remove('dragging'); };
  tab.ondragover = (e) => {
    e.preventDefault();
    const dragging = container.querySelector('.dragging');
    if (dragging && dragging !== tab) {
      const rect = tab.getBoundingClientRect();
      container.insertBefore(dragging, e.clientX < rect.left + rect.width / 2 ? tab : tab.nextSibling);
    }
  };
  tab.ondrop = (e) => {
    e.preventDefault();
    // Rebuild the agents Map in the new tab order (the row alternates around
    // Agent007, so it is read back through agentOrderFromRow).
    const newOrder = new Map();
    for (const id of agentOrderFromRow([...container.querySelectorAll('.station')].map(stationKey))) {
      if (agents.has(id)) newOrder.set(id, agents.get(id));
    }
    for (const [id, a] of agents) if (!newOrder.has(id)) newOrder.set(id, a);
    agents.clear();
    for (const [id, a] of newOrder) agents.set(id, a);
    localStorage.setItem('agent007-tab-order', JSON.stringify([...agents.keys()]));
    if (onSessionChanged) onSessionChanged();
  };
  return tab;
}

function closeTab(sessionId) {
  if (agents.has(sessionId)) removeSession(sessionId);
}

// Narrow tabs once the row overflows: the art never shrinks, so an agent tab
// gets no wider than its desk and a long name is cut (whole in the tooltip).
// A row that fits is centred on Agent007 (style.css's auto margins, plus
// padding on the lighter side here: names differ in width, and an odd count
// puts one more agent on the right). One that overflows scrolls, and Agent007
// is sticky at either edge (style.css), so it is never scrolled out of view.
export function fitTabRow() {
  const row = document.getElementById('terminal-tabs');
  if (!row) return;
  row.classList.remove('compact');
  row.style.paddingLeft = row.style.paddingRight = '';
  if (row.scrollWidth > row.clientWidth + 1) row.classList.add('compact');
  else balanceRow(row);
  updateTabFade();
}
function balanceRow(row) {
  const main = row.querySelector('.station-main');
  if (!main) return;
  const m = main.getBoundingClientRect();
  const left = m.left - row.firstElementChild.getBoundingClientRect().left;
  const right = row.lastElementChild.getBoundingClientRect().right - m.right;
  const base = parseFloat(getComputedStyle(row).paddingLeft) || 0;
  const room = row.clientWidth - 2 * base - left - right - m.width;
  const pad = Math.min(Math.abs(right - left), room);
  if (pad > 0) row.style[right > left ? 'paddingLeft' : 'paddingRight'] = `${base + pad}px`;
}
// Where Agent007 sits in the scrolled row when not stuck, from its neighbour.
function mainNaturalLeft(row, main) {
  const prev = main.previousElementSibling;
  if (!prev) return parseFloat(getComputedStyle(row).paddingLeft) || 0;
  return prev.getBoundingClientRect().right - row.getBoundingClientRect().left + row.scrollLeft;
}
function updateTabFade() {
  const row = document.getElementById('terminal-tabs');
  if (!row) return;
  const more = row.scrollLeft + row.clientWidth < row.scrollWidth - 2;
  row.parentElement?.classList.toggle('has-more', more);
  row.parentElement?.classList.toggle('has-less', row.scrollLeft > 2);
  // Stuck at an edge, Agent007 sits over the tabs scrolling under it, and
  // gets a backing so they do not show through.
  const main = row.querySelector('.station-main');
  if (main) {
    const r = main.getBoundingClientRect();
    const p = main.previousElementSibling?.getBoundingClientRect();
    const n = main.nextElementSibling?.getBoundingClientRect();
    const left = !!(n && n.left < r.right - 1), right = !!(p && p.right > r.left + 1);
    main.classList.toggle('stuck', left || right);
    // Which edge: the shadow falls on the tabs passing under it.
    main.classList.toggle('stuck-left', left);
    main.classList.toggle('stuck-right', right && !left);
  }
}

// --- The tab menu: Rename and Close for an agent tab ---
let menuFor = null;
let keyboardSwitch = false;
function menuEl() { return document.getElementById('tab-menu'); }

export function openTabMenu(sessionId, x, y) {
  const agent = agents.get(sessionId);
  const menu = menuEl();
  if (!agent || !menu) return false;
  const readOnly = !canControlAgent(agent);
  // Agent007's session has no tab, so no menu: it is never closed from here.
  if (readOnly || agent.isBillion) return false;
  menuFor = sessionId;
  menu.querySelector('.tab-menu-title').textContent = agent.name;
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - r.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - r.height - 8))}px`;
  document.querySelector(`.station[data-session-id="${CSS.escape(sessionId)}"]`)?.classList.add('menu-open');
  [...menu.querySelectorAll('[role="menuitem"]')].find(b => !b.hidden)?.focus({ preventScroll: true });
  return true;
}

export function closeTabMenu({ refocus = true } = {}) {
  const menu = menuEl();
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  const tab = menuFor && document.querySelector(`.station[data-session-id="${CSS.escape(menuFor)}"]`);
  if (tab) { tab.classList.remove('menu-open'); if (refocus) tab.focus({ preventScroll: true }); }
  menuFor = null;
}

// Inline rename on the tab's own name: Enter keeps it, Escape or an empty
// name puts the old one back.
export function startRename(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent || agent.isBillion || !canControlAgent(agent)) return;
  const tab = document.querySelector(`.station[data-session-id="${CSS.escape(sessionId)}"]`);
  const nameEl = tab?.querySelector('.station-name');
  if (!nameEl) return;
  tab.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  renaming = nameEl;
  focusToken++;   // a terminal focus still queued from a click must not end the rename
  tab.classList.add('renaming');
  tab.draggable = false;
  nameEl.contentEditable = 'true';
  nameEl.spellcheck = false;
  nameEl.setAttribute('role', 'textbox');
  nameEl.setAttribute('aria-label', `Rename ${agent.name}`);
  nameEl.focus();
  const sel = window.getSelection?.();
  if (sel) { sel.removeAllRanges(); const range = document.createRange(); range.selectNodeContents(nameEl); sel.addRange(range); }
  let cancelled = false;
  const finish = () => {
    // Switching to another window blurs the field too: keep editing, and the
    // browser gives it focus back on return.
    if (!cancelled && typeof document.hasFocus === 'function' && !document.hasFocus()) {
      nameEl.addEventListener('blur', finish, { once: true });
      return;
    }
    nameEl.removeEventListener('keydown', onKey);
    const value = nameEl.textContent.trim().replace(/\s+/g, ' ').slice(0, 60);
    renaming = null;
    if (!cancelled && value && value !== agent.name) send({ type: 'rename-session', sessionId, name: value });
    updateTabs();
    document.querySelector(`.station[data-session-id="${CSS.escape(sessionId)}"]`)?.focus({ preventScroll: true });
  };
  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); nameEl.blur(); }
    else if (e.key === 'Escape') { e.preventDefault(); cancelled = true; nameEl.blur(); }
  };
  nameEl.addEventListener('keydown', onKey);
  nameEl.addEventListener('blur', finish, { once: true });
}

// Kept for the header's rename button: renames inline on the tab.
export function promptRename(sessionId) { startRename(sessionId); }

// Row-level wiring, once: the menu, long-press, keyboard, wheel and resize.
export function setupTabRow() {
  const row = document.getElementById('terminal-tabs');
  const menu = menuEl();
  if (!row || row._wired) return;
  row._wired = true;
  const agentTab = (el) => el?.closest?.('.station-agent[aria-haspopup="menu"]');

  row.addEventListener('contextmenu', (e) => {
    const tab = agentTab(e.target);
    if (!tab || tab.classList.contains('renaming')) return;
    e.preventDefault();
    if (menuFor === tab.dataset.sessionId && !menu.hidden) return;
    if (e.clientX || e.clientY) openTabMenu(tab.dataset.sessionId, e.clientX, e.clientY);
    else { const r = tab.getBoundingClientRect(); openTabMenu(tab.dataset.sessionId, r.left + 8, r.bottom - 8); }
  });

  // Long-press on touch (iOS never fires contextmenu for it).
  let press = null, swallowClick = false;
  row.addEventListener('pointerdown', (e) => {
    // Phones often send no click after a long-press: the flag must not eat
    // the next real tap.
    swallowClick = false;
    if (e.pointerType !== 'touch') return;
    const tab = agentTab(e.target);
    if (!tab) return;
    const { clientX: x, clientY: y } = e;
    clearTimeout(press?.timer);
    press = { x, y, timer: setTimeout(() => { if (openTabMenu(tab.dataset.sessionId, x, y + 12)) swallowClick = true; press = null; }, 500) };
  });
  const cancelPress = (e) => {
    if (!press) return;
    if (e.type === 'pointermove' && Math.hypot(e.clientX - press.x, e.clientY - press.y) < 10) return;
    clearTimeout(press.timer);
    press = null;
  };
  for (const t of ['pointermove', 'pointerup', 'pointercancel']) row.addEventListener(t, cancelPress, { passive: true });
  row.addEventListener('click', (e) => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);

  // Double-click renames too, as the old tabs did.
  row.addEventListener('dblclick', (e) => {
    const tab = e.target.closest?.('.station-agent');
    if (tab && !tab.classList.contains('renaming')) startRename(tab.dataset.sessionId);
  });

  row.addEventListener('keydown', (e) => {
    if (e.target.isContentEditable) return;
    const tab = e.target.closest?.('.station');
    if (!tab) return;
    if (e.key === 'F2' && tab.dataset.sessionId) { e.preventDefault(); startRename(tab.dataset.sessionId); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tab.click(); return; }
    const all = [...row.querySelectorAll('.station')];
    const i = all.indexOf(tab);
    let n = -1;
    if (e.key === 'ArrowRight') n = Math.min(i + 1, all.length - 1);
    else if (e.key === 'ArrowLeft') n = Math.max(i - 1, 0);
    else if (e.key === 'Home') n = 0;
    else if (e.key === 'End') n = all.length - 1;
    if (n < 0) return;
    e.preventDefault();
    keyboardSwitch = true;
    try { all[n].click(); } finally { keyboardSwitch = false; }
    const id = all[n].dataset.sessionId;
    const sel = id ? `.station[data-session-id="${CSS.escape(id)}"]` : '.station-main';
    row.querySelector(sel)?.focus({ preventScroll: false });
  });

  // A vertical wheel scrolls the row sideways.
  row.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth) { row.scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });
  row.addEventListener('scroll', () => { closeTabMenu({ refocus: false }); updateTabFade(); }, { passive: true });
  if (window.ResizeObserver) new ResizeObserver(() => fitTabRow()).observe(row);

  if (!menu) return;
  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-act]');
    if (!item) return;
    const id = menuFor;
    closeTabMenu({ refocus: item.dataset.act !== 'rename' });
    if (item.dataset.act === 'rename') startRename(id);
    else if (item.dataset.act === 'close') closeTab(id);
  });
  menu.addEventListener('keydown', (e) => {
    const items = [...menu.querySelectorAll('[role="menuitem"]')].filter(b => !b.hidden);
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeTabMenu(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target)) closeTabMenu({ refocus: false }); });
  window.addEventListener('blur', () => closeTabMenu({ refocus: false }));
}

// An agent tab's project, branch, rename and view-only badge sit in the bar
// under the tab row (#agent-bar), where the Agent007 tab has its pill bar.
// What each bar was last filled with, so a rebuilt bar is filled again.
const barHtml = new WeakMap();
export function updateTopbarAgent() {
  const bar = document.getElementById('agent-bar');
  const agent = activeSessionId ? agents.get(activeSessionId) : null;
  // Read-only visual treatment, recomputed here so it stays fresh even if identity
  // (welcome) or ownership arrives after the tab was switched.
  const panel = document.getElementById('terminal-panel');
  if (panel) panel.classList.toggle('readonly', !!agent && !canControlAgent(agent));
  const onAgent = !!agent && !agent.isBillion && !boardActive && !waitingActive;
  if (!bar) return;
  if (!onAgent) {
    // Rename had the keyboard: it goes to the open tab, not the page's top.
    const hadFocus = bar.contains(document.activeElement);
    bar.hidden = true;
    bar.replaceChildren();
    barHtml.delete(bar);
    if (hadFocus) document.querySelector('#terminal-tabs .station.active, #terminal-tabs .station[tabindex="0"]')?.focus({ preventScroll: true });
    return;
  }
  const parts = [];
  if (agent.repoSlug) parts.push(`<span class="agent-bar-repo" title="Project: ${escapeHtml(agent.repoSlug)}">${escapeHtml(agent.repoSlug)}</span>`);
  if (agent.folder) {
    // No branch to name: the agent works in the folder itself.
    parts.push(`<span class="agent-bar-branch agent-bar-folder" title="Plain folder, no git: this agent works in the folder itself, the only one there while it runs. Branches, diffs and pull requests need git."><svg class="agent-bar-icon" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" aria-hidden="true"><path d="M1 3h4l1-1h5v8H1z"/></svg><span class="agent-bar-branch-name">no git</span></span>`);
  } else if (agent.branchName) {
    parts.push(`<span class="agent-bar-branch" title="Branch: ${escapeHtml(agent.branchName)}"><svg class="agent-bar-icon" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1" aria-hidden="true"><circle cx="3.5" cy="2.5" r="1.2"/><circle cx="3.5" cy="9.5" r="1.2"/><circle cx="8.5" cy="4" r="1.2"/><path d="M3.5 3.7v4.6"/><path d="M8.5 5.2c0 2.2-1.8 2.6-3.4 3.1"/></svg><span class="agent-bar-branch-name">${escapeHtml(agent.branchName)}</span></span>`);
  }
  // The CLI it runs on, and its card's model when a job started it (the
  // client already has the card): a label, nothing to press.
  if (agent.agent === 'claude' || agent.agent === 'codex') {
    const model = jobs.get(agent.jobId)?.model;
    const short = model && agent.agent === 'claude' ? model.replace(/^claude-/, '') : model;
    const title = `Runs on ${agent.agent === 'codex' ? 'Codex' : 'Claude Code'}${model ? `, model ${model}` : ''}`;
    parts.push(`<span class="cli-label agent-bar-cli" title="${escapeHtml(title)}">${agent.agent}${short ? `<span class="agent-bar-cli-model"> · ${escapeHtml(short)}</span>` : ''}</span>`);
  }
  // Read-only badge when viewing an agent you don't own.
  if (!canControlAgent(agent)) {
    const c = safeColor(agent.ownerColor);
    const who = agent.ownerName ? ` · ${escapeHtml(agent.ownerName)}` : '';
    parts.push(`<span class="agent-bar-readonly" style="color:${c};border-color:${c}">view only${who}</span>`);
  }
  // Rename at the far end, as the Agent007 bar ends in its own controls.
  if (canControlAgent(agent)) {
    parts.push('<button class="agent-bar-rename billion-bar-control" title="Rename (F2)" aria-label="Rename agent"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><path d="M8.5 1.5l2 2L4 10H2V8z"/></svg><span class="agent-bar-rename-label">Rename</span></button>');
  }
  const html = parts.join('');
  // Rewritten only on a change: a state update must not flash the bar or
  // knock focus off the pencil.
  if (html !== barHtml.get(bar)) {
    barHtml.set(bar, html);
    bar.innerHTML = html;
    const rename = bar.querySelector('.agent-bar-rename');
    if (rename) rename.onclick = () => startRename(activeSessionId);
  }
  bar.hidden = false;
}

export function updateStatusBar() {
  const bar = document.getElementById('status-bar');
  const count = agents.size;
  const needsAttention = [...agents.values()].filter(a => a.state === 'MESSAGE').length;
  if (count === 0) {
    bar.textContent = 'No agents running';
  } else {
    let text = `${count} agent${count !== 1 ? 's' : ''} running`;
    if (needsAttention > 0) {
      text += ` \u00b7 ${needsAttention} need${needsAttention !== 1 ? '' : 's'} attention`;
    }
    bar.textContent = text;
  }
  updateTopbarAgent();
}

// Report the terminal on screen, or that none is: a window on the job board,
// another phone view or a background browser tab must not hold a terminal at
// its size.
export function fitActiveTerminal() {
  // A drag of the office drawer's edge: one size when it ends, not one per frame (office-drawer.js).
  if (document.body.classList.contains('office-drawer-dragging')) return;
  const agent = activeSessionId && agents.get(activeSessionId);
  if (agent && agent.termEl.offsetWidth > 0 && !document.hidden) fitAgent(activeSessionId);
  else send({ type: 'pty-resize', sessionId: null });
}

// --- File Upload ---

function uploadFiles(files, sessionId) {
  for (const file of files) {
    if (file.size > 10 * 1024 * 1024) {
      showUploadNotification(`${file.name} too large (max 10MB)`, true);
      continue;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result.split(',')[1];
      send({ type: 'upload-file', sessionId, filename: file.name, data: base64 });
    };
    reader.readAsDataURL(file);
  }
}

function showUploadNotification(message, isError) {
  const bar = document.getElementById('status-bar');
  bar.textContent = message;
  bar.style.color = isError ? 'var(--state-disconnected)' : 'var(--state-message)';
  setTimeout(() => { bar.style.color = ''; updateStatusBar(); }, 3000);
}

export function handleUploadComplete(msg) {
  showUploadNotification(`Uploaded: ${msg.path}`, false);
}

export function setupUpload() {
  setupClipboardPaste();
  const viewport = document.getElementById('terminal-viewport');
  if (!viewport) return;

  // Drag-and-drop overlay
  const overlay = document.createElement('div');
  overlay.className = 'upload-drop-overlay';
  overlay.textContent = 'Drop files to upload';
  overlay.style.display = 'none';
  viewport.appendChild(overlay);

  let dragCounter = 0;

  viewport.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    if (activeSessionId && agents.get(activeSessionId)?.repoPath) {
      overlay.style.display = 'flex';
    }
  });

  viewport.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  viewport.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragCounter--;
    if (dragCounter <= 0) {
      dragCounter = 0;
      overlay.style.display = 'none';
    }
  });

  viewport.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    overlay.style.display = 'none';
    if (!activeSessionId) return;
    const agent = agents.get(activeSessionId);
    if (!agent || !agent.repoPath) {
      showUploadNotification('Upload requires an agent with a repo', true);
      return;
    }
    if (e.dataTransfer.files.length > 0) {
      uploadFiles(e.dataTransfer.files, activeSessionId);
    }
  });
}

function setupClipboardPaste() {
  // Use capture phase to intercept before xterm.js handles paste
  document.addEventListener('paste', (e) => {
    if (!activeSessionId) return;
    // A screenshot pasted into the job form is a card attachment, not an
    // upload to whichever agent happens to be selected.
    if (e.target.closest?.('#job-form')) return;
    // A review note takes text only: an image pasted there is nobody's.
    if (e.target.closest?.('#review')) return;
    // Nor one pasted in the Agent007 tab's chat: that attaches to the box
    // (waiting.js). Under its Terminal pill it goes to Agent007's terminal.
    if (waitingActive && !billionTermOn) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        e.preventDefault();
        const agent = agents.get(activeSessionId);
        if (!agent || !agent.repoPath) {
          showUploadNotification('Paste requires an agent with a repo', true);
          return;
        }
        const blob = item.getAsFile();
        if (!blob) return;
        const ext = item.type.split('/')[1] === 'png' ? 'png' : 'jpg';
        const filename = `screenshot-${Date.now()}.${ext}`;
        const reader = new FileReader();
        reader.onload = () => {
          const base64 = reader.result.split(',')[1];
          send({ type: 'upload-file', sessionId: activeSessionId, filename, data: base64 });
        };
        reader.readAsDataURL(blob);
        return;
      }
    }
  }, true);
}

export function triggerUpload() {
  if (!activeSessionId) return;
  const agent = agents.get(activeSessionId);
  if (!agent || !agent.repoPath) {
    showUploadNotification('Upload requires an agent with a repo', true);
    return;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.multiple = true;
  input.onchange = () => {
    if (input.files.length > 0) uploadFiles(input.files, activeSessionId);
  };
  input.click();
}
