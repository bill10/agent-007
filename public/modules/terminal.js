// Terminal (xterm.js) lifecycle, tabs, session switching, file upload
import { agents, activeSessionId, setActiveSession, stateColor, canControlAgent, boardActive, waitingActive, jobs, billionFirst, billionTabOpen, setBillionTabOpen, billionOff, closeLanding } from './state.js';
import { send } from './ws.js';
import { escapeHtml, safeColor } from './auth.js';
import { isGlobalShortcut } from './shortcuts.js';
import { stopVoice } from './voice.js';
import { showJobBoard, hideJobBoard } from './jobs.js';
import { showWaiting, hideWaiting, openCount, setQuestionsOpen, renderComposer, setBillionNotice } from './waiting.js';
// Circular with office.js (it imports switchToSession), which is fine: both
// sides only call the other's functions at event time, never during load.
import { noteAgentDeparture } from './office.js';

function waitForXterm() {
  return new Promise((resolve) => {
    if (window.Terminal) return resolve();
    const check = setInterval(() => {
      if (window.Terminal) { clearInterval(check); resolve(); }
    }, 50);
  });
}

function getTerminalTheme() {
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

export async function handleSessionCreated(msg) {
  // Before the wait, so a billion-notice sent after this message is not
  // overwritten by it. A re-emit on reconnect clears one this window missed.
  if (msg.isBillion) setBillionNotice(msg.sessionId, msg.notice);
  await waitForXterm();
  const { sessionId, name, color, command, state, repoPath, repoSlug, branchName, changedCount, additions, removals, ownerId, ownerName, ownerColor, spawnedBy, jobId, cols, rows, focus, isBillion, agent } = msg;

  if (agents.has(sessionId)) {
    const a = agents.get(sessionId);
    a.state = state || 'WORKING';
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
  document.getElementById('terminal-viewport').appendChild(termEl);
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

  // A restarted Billion replaces the stopped one's tab: the server has already
  // dropped that session.
  let replacesActive = false;
  if (isBillion) {
    for (const [id, a] of [...agents]) {
      if (!a.isBillion) continue;
      // Only when its terminal was on screen: never over the chat or the board.
      if (id === activeSessionId && !boardActive && !waitingActive) replacesActive = true;
      disposeAgent(id, { replaced: true });
    }
  }

  agents.set(sessionId, {
    name, color, command, fitAddon,
    isBillion: !!isBillion,
    agent: agent || null,   // 'claude', 'codex' or null: Billion's row shows it
    state: state || 'WORKING',
    term, termEl,
    ownerId: ownerId || null,
    ownerName: ownerName || null,
    ownerColor: ownerColor || null,
    repoPath: repoPath || null,
    repoSlug: repoSlug || null,
    branchName: branchName || null,
    changedCount: changedCount || 0,
    additions: additions || 0,
    removals: removals || 0,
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
  // spawns open quietly — the tab dot, the office character and the job card
  // still announce them, and clicking any of them jumps here. A window showing
  // nothing takes it, unless that nothing is the job board being worked on.
  // A started, restarted or switched Billion never covers the chat or the
  // board, even in the window that asked for it (the server marks that one
  // `focus`): the owner talks to Billion in the chat.
  const covered = boardActive || waitingActive;
  const stealFocus = (focus && !(isBillion && covered)) || replacesActive || (!activeSessionId && !covered);
  if (stealFocus) switchToSession(sessionId);
  updateTabs();
  updateStatusBar();
  document.getElementById('office-empty').style.display = 'none';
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
  const cli = agent.isBillion ? 'Billion' : kind === 'codex' ? 'Codex' : kind === 'claude' ? 'Claude Code' : agent.name;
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
// A replaced one (a restarted Billion) lands nowhere: its successor takes its place.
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

export function switchToSession(sessionId) {
  // Dictation targets the active session — don't let speech begun for one
  // agent land in another's shell after a tab switch (or auto-switch on kill).
  if (sessionId !== activeSessionId) stopVoice({ only: 'terminal', notice: 'Voice input stopped — switched agents' });
  hideJobBoard();
  hideWaiting();
  if (activeSessionId && agents.has(activeSessionId)) {
    agents.get(activeSessionId).termEl.style.display = 'none';
  }
  setActiveSession(sessionId);
  const agent = agents.get(sessionId);
  if (!agent) return;
  if (agent.isBillion) setBillionTabOpen(true);
  agent.termEl.style.display = 'block';
  localStorage.setItem('agent007-active-tab', sessionId);
  document.getElementById('terminal-empty').style.display = 'none';
  // Double rAF ensures browser has reflowed after display change
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      fitAgent(sessionId);
      agent.term.scrollToBottom();
      agent.term.focus();
    });
  });
  updateTabs();
  updateTopbarAgent();
  if (onSessionChanged) onSessionChanged();
}

// The sessions with a tab showing, in strip order: all but a hidden Billion.
const shownTabs = () => billionFirst(agents).filter(([, a]) => !a.isBillion || billionTabOpen).map(([id]) => id);

// Where closing this session's tab leaves the owner, worked out before it goes.
const landingFor = (sessionId) => closeLanding({ tabs: shownTabs(), closing: sessionId, active: activeSessionId, boardActive, chatActive: waitingActive });

// After a close: the chat or the board stays as it is (only the remembered
// terminal behind it is forgotten); a closed terminal on screen gives way to
// its neighbour, else the chat.
function land(sessionId, landing) {
  if (!agents.size) document.getElementById('office-empty').style.display = 'flex';
  if (activeSessionId !== sessionId) return;
  setActiveSession(null);
  // A reload must not look for the closed one (switchToSession and showWaiting set their own).
  if (localStorage.getItem('agent007-active-tab') === sessionId) localStorage.removeItem('agent007-active-tab');
  if (landing.to === 'tab') switchToSession(landing.id);
  else if (landing.to === 'chat') showWaiting();
}

// Closing Billion's tab only hides it: Billion is never killed from here.
function closeBillionTab() {
  setBillionTabOpen(false);
  const billion = agents.get(activeSessionId);
  if (billion?.isBillion) {
    billion.termEl.style.display = 'none';
    setActiveSession(null);
    localStorage.removeItem('agent007-active-tab');
    // The board keeps activeSessionId while it shows; leave the owner there.
    if (!boardActive) showWaiting();
    fitActiveTerminal();
  }
  updateTabs();
  updateTopbarAgent();
  if (onSessionChanged) onSessionChanged();
}

export function removeSession(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent) return;
  // Confirm before closing agent with a repo (unsaved work will be orphaned)
  if (agent.repoPath && agent.state !== 'DISCONNECTED') {
    if (!confirm(`Close ${agent.name}? Unsaved work will be kept as an orphan.`)) return;
  }
  // Closing the last session never reaches switchToSession, so its stopVoice
  // guard would be bypassed and the mic would stay hot over the empty state.
  if (sessionId === activeSessionId) stopVoice({ only: 'terminal', notice: 'Voice input stopped — agent closed' });
  if (agent.state !== 'DISCONNECTED') noteAgentDeparture(sessionId); // walk out before the tile disappears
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

export const CHAT_ICON = '<svg class="board-tab-icon" aria-hidden="true" width="14" height="14" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M2 2h8a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H5.5L3 11V9H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/></svg>';

// The chat bubble's badge: the open question count, "9+" above 9, none at zero.
function chatBadge(badge, open) {
  badge.textContent = open > 9 ? '9+' : open > 0 ? String(open) : '';
  badge.hidden = open === 0;
}

const waitingLabel = (open) => open > 0 ? `Talk to Billion, ${open} open question${open === 1 ? '' : 's'}` : 'Talk to Billion';

// The phone's bottom bar carries the same bubble and badge.
function updateNavBadge(open) {
  const badge = document.getElementById('mobile-nav-waiting-count');
  if (!badge) return;
  chatBadge(badge, open);
  const btn = badge.closest('button');
  btn.classList.toggle('empty', open === 0);
  btn.setAttribute('aria-label', waitingLabel(open));
  btn.title = 'Talk to Billion';
}

export function updateTabs() {
  const container = document.getElementById('terminal-tabs');
  container.innerHTML = '';

  // Pinned board tab: always first, never draggable, never closable. It has no
  // data-session-id, so the drag-reorder handler below skips it automatically.
  const boardTab = document.createElement('div');
  boardTab.className = `terminal-tab board-tab${boardActive ? ' active' : ''}`;
  boardTab.title = 'Job board';
  const attention = [...jobs.values()].filter((j) => {
    if (j.state !== 'in-progress' || !j.agentSessionId) return false;
    const a = agents.get(j.agentSessionId);
    return !a || a.state === 'MESSAGE' || a.state === 'DISCONNECTED';
  }).length;
  boardTab.innerHTML = '<svg class="board-tab-icon" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="1" y="1.5" width="2.6" height="9"/><rect x="4.7" y="1.5" width="2.6" height="6"/><rect x="8.4" y="1.5" width="2.6" height="7.5"/></svg>';
  boardTab.appendChild(document.createTextNode('Jobs'));
  if (attention > 0) {
    const badge = document.createElement('span');
    badge.className = 'board-tab-badge';
    badge.textContent = String(attention);
    badge.title = `${attention} job${attention === 1 ? '' : 's'} need attention`;
    boardTab.appendChild(badge);
  }
  boardTab.onclick = () => { showJobBoard(); updateTabs(); };
  container.appendChild(boardTab);

  // Pinned next to it, and what a page opens on: the chat with Billion, its
  // bubble counting open questions. Like Jobs, it never closes.
  const waitingTab = document.createElement('div');
  waitingTab.className = `terminal-tab board-tab waiting-tab${waitingActive ? ' active' : ''}`;
  const open = openCount();
  waitingTab.classList.toggle('empty', open === 0);
  waitingTab.setAttribute('role', 'button');
  waitingTab.tabIndex = 0;
  waitingTab.setAttribute('aria-label', waitingLabel(open));
  waitingTab.title = 'Talk to Billion';
  const icon = document.createElement('span');
  icon.className = 'chat-icon';
  icon.innerHTML = CHAT_ICON;
  const badge = document.createElement('span');
  badge.className = 'board-tab-badge chat-badge';
  chatBadge(badge, open);
  // The badge goes straight to the Open questions panel.
  badge.onclick = (e) => { e.stopPropagation(); showWaiting(); setQuestionsOpen(true); updateTabs(); };
  icon.appendChild(badge);
  waitingTab.append(icon, document.createTextNode('Billion'));
  waitingTab.onclick = () => { showWaiting(); updateTabs(); };
  waitingTab.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); waitingTab.onclick(); } };
  if (!billionOff()) container.appendChild(waitingTab);
  updateNavBadge(open);
  // Whether Billion is running shows in the text box.
  renderComposer();

  for (const [sessionId, agent] of billionFirst(agents)) {
    if (agent.isBillion && !billionTabOpen) continue;
    const tab = document.createElement('div');
    tab.className = `terminal-tab${sessionId === activeSessionId && !boardActive && !waitingActive ? ' active' : ''}`;
    // Billion's tab stays first, and its name is fixed.
    tab.draggable = !agent.isBillion;
    tab.dataset.sessionId = sessionId;
    tab.onclick = (e) => {
      if (!e.target.classList.contains('close-btn') && !e.target.classList.contains('upload-btn')) switchToSession(sessionId);
    };
    if (canControlAgent(agent) && !agent.isBillion) {
      tab.title = 'Double-click to rename';
      tab.ondblclick = () => promptRename(sessionId);
    }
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
        const mid = rect.left + rect.width / 2;
        if (e.clientX < mid) {
          container.insertBefore(dragging, tab);
        } else {
          container.insertBefore(dragging, tab.nextSibling);
        }
      }
    };
    tab.ondrop = (e) => {
      e.preventDefault();
      // Rebuild agents Map in new tab order
      const tabs = [...container.querySelectorAll('.terminal-tab[data-session-id]')];
      const newOrder = new Map();
      for (const t of tabs) {
        const id = t.dataset.sessionId;
        if (agents.has(id)) newOrder.set(id, agents.get(id));
      }
      // Add any agents not in tabs (shouldn't happen but be safe)
      for (const [id, agent] of agents) {
        if (!newOrder.has(id)) newOrder.set(id, agent);
      }
      agents.clear();
      for (const [id, agent] of newOrder) agents.set(id, agent);
      localStorage.setItem('agent007-tab-order', JSON.stringify([...agents.keys()]));
      if (onSessionChanged) onSessionChanged();
    };
    const dot = document.createElement('span');
    dot.className = 'dot';
    dot.style.background = stateColor(agent.state);
    tab.appendChild(dot);
    if (agent.spawnedBy === 'board') tab.classList.add('board-spawned');
    tab.appendChild(document.createTextNode(agent.name));
    const close = document.createElement('span');
    close.className = 'close-btn';
    close.title = 'Close';
    close.textContent = '\u00d7';
    close.onclick = (e) => { e.stopPropagation(); if (agent.isBillion) closeBillionTab(); else removeSession(sessionId); };
    tab.appendChild(close);
    container.appendChild(tab);
  }
}

// Shared by the tab double-click and the topbar button (the keyboard path).
export function promptRename(sessionId) {
  const agent = agents.get(sessionId);
  if (!agent) return;
  const name = prompt('Rename agent', agent.name);
  if (name && name.trim() && name.trim() !== agent.name) send({ type: 'rename-session', sessionId, name: name.trim() });
}

export function updateTopbarAgent() {
  const el = document.getElementById('topbar-agent-info');
  if (!el) return;
  if (!activeSessionId) {
    el.innerHTML = '';
    return;
  }
  const agent = activeSessionId ? agents.get(activeSessionId) : null;
  // Read-only visual treatment, recomputed here so it stays fresh even if identity
  // (welcome) or ownership arrives after the tab was switched.
  const panel = document.getElementById('terminal-panel');
  if (panel) panel.classList.toggle('readonly', !!agent && !canControlAgent(agent));
  if (!agent) { el.innerHTML = ''; return; }
  const parts = [];
  // Read-only badge when viewing an agent you don't own (phase 3).
  if (!canControlAgent(agent)) {
    const c = safeColor(agent.ownerColor);
    const who = agent.ownerName ? ` · ${escapeHtml(agent.ownerName)}` : '';
    parts.push(`<span class="topbar-readonly" style="color:${c};border-color:${c}">\u{1F441} view-only${who}</span>`);
  }
  if (canControlAgent(agent)) {
    parts.push(`<button class="icon-btn topbar-rename" title="Rename agent" aria-label="Rename agent"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3"><path d="M8.5 1.5l2 2L4 10H2V8z"/></svg></button>`);
  }
  if (agent.repoSlug) {
    parts.push(`<span class="topbar-repo-label">Repo:</span> <span class="topbar-repo-name">${escapeHtml(agent.repoSlug)}</span>`);
  }
  if (agent.branchName) {
    parts.push(`<svg class="topbar-branch-icon" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1"><circle cx="3.5" cy="2.5" r="1.2"/><circle cx="3.5" cy="9.5" r="1.2"/><circle cx="8.5" cy="4" r="1.2"/><path d="M3.5 3.7v4.6"/><path d="M8.5 5.2c0 2.2-1.8 2.6-3.4 3.1"/></svg><span class="topbar-branch-name">${escapeHtml(agent.branchName)}</span>`);
  }
  el.innerHTML = parts.join(' ');
  const rename = el.querySelector('.topbar-rename');
  if (rename) rename.onclick = () => promptRename(activeSessionId);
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
    // Nor one pasted in the Billion tab: that attaches to the chat (waiting.js).
    if (waitingActive) return;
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
