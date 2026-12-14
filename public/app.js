// Main init + message routing
import { agents, repos, selfUserId, setSelf, shellPreset, setView, setBillionEnabled, billionOff, setWaitingItems, waitingActive, setChatMessages, setRoundInfo, setBillionStatus } from './modules/state.js';
import { renderRound, renderBillionStatus, handleRoundError } from './modules/round.js';
import { connect, send } from './modules/ws.js';
import {
  handleSessionCreated, handlePtyOutput, handlePtyActivity, handlePtySize, handleStateChange,
  handleSpawnError, handleSessionEnded, handleSessionRemoved, switchToSession,
  removeSession, updateTabs, updateStatusBar, fitActiveTerminal,
  setOnSessionChanged, setOnViewSwitch, handleUploadComplete, setupUpload,
  updateTerminalThemes, updateTopbarAgent, setupTabRow, fitTabRow,
} from './modules/terminal.js';
import { applySkyline } from './modules/skyline.js';
import {
  setupExplorer, handleReposList, handleFileTree, handleFullTree,
  handleConflictsUpdate, handleFileDiff, handleOrphansList,
  renderExplorer, closeDiffViewer,
  handleRepoError as explorerHandleRepoError,
  handleRepoRemovalPreview, handleProjectSetup,
} from './modules/explorer.js';
import { setupShortcuts } from './modules/shortcuts.js';
import { setupSettings, renderTelegramSettings } from './modules/settings.js';
import { setOfficeState } from './modules/office-settings.js';
import { setOfficeThread } from './modules/office-chat.js';
import { setRoomState, officeViewSwitched, roomLost, roomNotice, soloChanged } from './modules/office-room.js';
import { setupOfficePanel } from './modules/office-panel.js';
import { setupOfficeLive, onLiveMessage, liveReconnected } from './modules/office-live.js';
import { setupVoice, stopVoice } from './modules/voice.js';
import { setupJobBoard, handleJobsList, renderBoard, closeJobForm, showJobBoard } from './modules/jobs.js';
import { handleReview, reviewBranchMoved, reviewJobsChanged, reviewReconnected } from './modules/review.js';
import { isAbsolutePath, joinBrowsePath } from './modules/paths.js';
import { talkHeardAll, talkStatus } from './modules/talk.js';
import { renderWaiting, handleWaitingError, handleChatSent, handleChatCancelled, handleChatMessage, settleFromThread, showWaiting, leftChat, setBillionNotice, setTelegramState } from './modules/waiting.js';
import { handleAccountState, handleAccountError, renderAccount } from './modules/account.js';
import { captureTokenFromUrl, authHeaders, showLogin, renderPresence, escapeHtml } from './modules/auth.js';

// Cross-module coordination: when sessions change, re-render the explorer
// (the tab row re-renders itself). An open diff covers the viewport until it
// is closed or the open view changes (an agent, Agent007 or Jobs, by any path).
setOnViewSwitch(() => { closeDiffViewer({ back: false }); officeViewSwitched(); });
setOnSessionChanged(() => {
  renderExplorer();
  // Agent state drives the board's "needs you" badges, so they refresh on the
  // same signal as the tabs and explorer.
  renderBoard();
});

// The board tab's attention badge is derived from the job list, so a jobs-list
// broadcast has to repaint the tab bar as well as the board itself.
window._onBoardVisibilityChanged = () => updateTabs();

// --- Spawn Form ---
const DEFAULT_COMMAND = 'claude';

// Reassigned by setupSpawnForm; called again when the welcome message arrives
// so a form opened during the connect window picks up the server's real OS.
let refreshSpawnPresets = () => {};

function setupSpawnForm() {
  const form = document.getElementById('spawn-form');
  const cmdInput = document.getElementById('spawn-command');
  const nameInput = document.getElementById('spawn-name');
  const branchInput = document.getElementById('spawn-branch');
  const startPointInput = document.getElementById('spawn-start-point');
  const repoInput = document.getElementById('spawn-repo');
  const repoDropdown = document.getElementById('repo-dropdown');
  const advancedToggle = document.getElementById('spawn-advanced-toggle');
  const advancedSection = document.getElementById('spawn-advanced');
  const presetsEl = document.getElementById('spawn-presets');

  // Presets fill the Command field in Advanced; rendered on each open because
  // the server platform arrives async in the welcome message.
  function renderPresets() {
    const presets = [
      { label: 'Claude Code', cmd: DEFAULT_COMMAND },
      { label: 'Codex', cmd: 'codex' },
      { label: 'Gemini', cmd: 'gemini' },
      shellPreset(),
    ];
    presetsEl.innerHTML = '';
    for (const p of presets) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'spawn-preset-btn';
      btn.textContent = p.label;
      btn.dataset.cmd = p.cmd;
      btn.onclick = () => {
        cmdInput.value = p.cmd;
        highlightPreset();
      };
      presetsEl.appendChild(btn);
    }
    highlightPreset();
  }

  function highlightPreset() {
    const cmd = cmdInput.value.trim();
    for (const btn of presetsEl.children) {
      btn.classList.toggle('selected', btn.dataset.cmd === cmd);
    }
  }
  cmdInput.addEventListener('input', highlightPreset);
  refreshSpawnPresets = renderPresets;

  advancedToggle.onclick = () => {
    const open = advancedSection.style.display !== 'none';
    advancedSection.style.display = open ? 'none' : 'flex';
    advancedToggle.innerHTML = open ? 'Advanced &#x25B6;' : 'Advanced &#x25BC;';
  };

  const errorEl = document.getElementById('spawn-form-error');
  function showSpawnError(text) {
    errorEl.textContent = text;
    errorEl.style.display = 'block';
  }
  function clearSpawnError() {
    errorEl.textContent = '';
    errorEl.style.display = 'none';
  }

  // Both header buttons sit in the top 36px strip, above this overlay's 40px
  // offset, so they stay clickable while it is open. Each one dismisses the
  // other's form; openJobForm() handles the reverse direction.
  document.getElementById('btn-new-agent').onclick = () => {
    closeJobForm();
    form.style.display = 'flex';
    nameInput.value = '';
    branchInput.value = '';
    startPointInput.value = '';
    cmdInput.value = DEFAULT_COMMAND;
    renderPresets();
    advancedSection.style.display = 'none';
    advancedToggle.innerHTML = 'Advanced &#x25B6;';
    clearSpawnError();
    // A blank repo starts the agent in the home folder, so with one repo
    // there is nothing to choose.
    if (!repoInput.value.trim() && repos.size === 1) repoInput.value = [...repos.keys()][0];
    updateRepoDropdown();
    repoInput.focus();
  };

  document.getElementById('btn-spawn-cancel').onclick = () => {
    form.style.display = 'none';
    clearSpawnError();
  };

  const startBtn = document.getElementById('btn-spawn-start');
  let spawnTimeout = null;

  function doSpawn() {
    const command = cmdInput.value.trim() || DEFAULT_COMMAND;
    const name = nameInput.value.trim() || undefined;
    const branch = branchInput.value.trim() || undefined;
    const repoPath = repoInput.value.trim() || undefined;
    // Blank means the repo's base branch on the remote, freshly fetched.
    const startPoint = startPointInput.value.trim() || undefined;
    clearSpawnError();
    const ok = send({ type: 'spawn', command, name, branch, repoPath, startPoint });
    if (!ok) {
      showSpawnError('Not connected to server — refresh the page and try again.');
      return;
    }
    startBtn.disabled = true;
    startBtn.textContent = 'Creating...';
    // Generous, because spawning now fetches the repo before branching so the
    // agent starts from the current remote base. Must stay above the server's
    // FETCH_TIMEOUT (server/git.js) plus the worktree add and the PTY spawn, or
    // a slow network makes this report a timeout for a spawn that then succeeds.
    spawnTimeout = setTimeout(() => {
      resetSpawnForm();
      showSpawnError('Spawn timed out — server did not reply within 30 seconds. Check server logs.');
    }, 30000);
  }

  function resetSpawnForm() {
    startBtn.disabled = false;
    startBtn.textContent = 'Start';
    clearTimeout(spawnTimeout);
  }

  window._onSessionCreatedCloseSpawn = () => {
    // Only clear savedActiveTab if we were actually spawning (form was visible)
    if (form.style.display !== 'none') {
      savedActiveTab = null;
    }
    form.style.display = 'none';
    clearSpawnError();
    resetSpawnForm();
  };
  window._onSpawnErrorInForm = (error) => {
    resetSpawnForm();
    showSpawnError(`Error: ${error}`);
  };

  startBtn.onclick = doSpawn;
  cmdInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSpawn(); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSpawn(); });
  branchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSpawn(); });
  startPointInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSpawn(); });
  repoInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doSpawn();
    if (e.key === 'Escape') repoDropdown.style.display = 'none';
  });

  // Combo-box: show dropdown on focus, filter on input
  repoInput.addEventListener('focus', () => {
    updateRepoDropdown();
    if (repos.size > 0) repoDropdown.style.display = 'block';
  });
  repoInput.addEventListener('input', () => {
    updateRepoDropdown();
  });
  repoInput.addEventListener('blur', () => {
    // Delay to allow click on dropdown item
    setTimeout(() => { repoDropdown.style.display = 'none'; }, 150);
  });

  form.onclick = (e) => { if (e.target === form) form.style.display = 'none'; };

  // Directory browser
  document.getElementById('btn-browse-repo').onclick = () => openDirBrowser(repoInput.value.trim() || '');
}

// --- Directory Browser ---
let dirBrowserCurrentPath = '';
let dirBrowserIsGitRepo = false;
let dirBrowserOnSelect = null;

function openDirBrowser(startPath, onSelect) {
  dirBrowserOnSelect = onSelect || null;
  document.getElementById('dir-browser-modal').style.display = 'flex';
  fetchDirectory(isAbsolutePath(startPath) ? startPath : '');
}

function closeDirBrowser(selectedPath) {
  document.getElementById('dir-browser-modal').style.display = 'none';
  if (selectedPath) {
    if (dirBrowserOnSelect) {
      dirBrowserOnSelect(selectedPath);
    } else {
      document.getElementById('spawn-repo').value = selectedPath;
    }
  }
  dirBrowserOnSelect = null;
}

async function fetchDirectory(path) {
  const list = document.getElementById('dir-browser-list');
  list.innerHTML = '<div class="dir-browser-empty">Loading...</div>';

  const url = path ? `/api/browse?path=${encodeURIComponent(path)}` : '/api/browse';
  try {
    const resp = await fetch(url, { headers: authHeaders() });
    if (resp.status === 401) {
      showLogin();
      list.innerHTML = '<div class="dir-browser-error">Not authorized</div>';
      return;
    }
    const data = await resp.json();
    if (!resp.ok) {
      list.innerHTML = `<div class="dir-browser-error">${escapeHtml(data.error || 'Failed to browse')}</div>`;
      return;
    }
    dirBrowserCurrentPath = data.path;
    dirBrowserIsGitRepo = data.isGitRepo;
    document.getElementById('dir-browser-path').textContent = data.path;
    const selectBtn = document.getElementById('btn-dir-browser-select');
    // Any folder can be a project: a git repo gets worktrees and branches, a
    // plain folder one agent at a time working in it directly.
    selectBtn.disabled = false;
    selectBtn.textContent = data.isGitRepo ? 'Select This Repo' : 'Select This Folder (no git)';
    selectBtn.title = data.isGitRepo ? '' : 'A plain folder: agents work in it directly, one at a time, with no branches, diffs or pull requests';
    renderDirList(data);
  } catch (err) {
    list.innerHTML = `<div class="dir-browser-error">Network error: ${escapeHtml(err.message)}</div>`;
  }
}

function renderDirList(data) {
  const list = document.getElementById('dir-browser-list');
  list.innerHTML = '';

  // Parent entry
  if (data.parent !== null) {
    const parentEl = document.createElement('div');
    parentEl.className = 'dir-browser-entry';
    parentEl.innerHTML = '<span class="dir-browser-entry-icon">..</span><span class="dir-browser-entry-name">(parent directory)</span>';
    parentEl.onclick = () => fetchDirectory(data.parent);
    list.appendChild(parentEl);
  }

  if (data.entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'dir-browser-empty';
    empty.textContent = 'No subdirectories';
    list.appendChild(empty);
    return;
  }

  for (const entry of data.entries) {
    const el = document.createElement('div');
    el.className = `dir-browser-entry${entry.isGitRepo ? ' is-git' : ''}`;

    const icon = document.createElement('span');
    icon.className = 'dir-browser-entry-icon';
    // A git repo's folder is drawn filled in the accent; a plain folder outlined.
    icon.innerHTML = entry.isGitRepo
      ? '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 3h4l1-1h5v8H1z" fill="currentColor" fill-opacity="0.25" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>'
      : '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 3h4l1-1h5v8H1z" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round"/></svg>';
    el.appendChild(icon);

    const name = document.createElement('span');
    name.className = 'dir-browser-entry-name';
    name.textContent = entry.name;
    el.appendChild(name);

    if (entry.isGitRepo) {
      const badge = document.createElement('span');
      badge.className = 'dir-browser-git-badge';
      badge.textContent = 'git';
      el.appendChild(badge);
    }

    const fullPath = joinBrowsePath(data.path, entry.name);
    // Single-click always navigates into directory
    el.onclick = () => fetchDirectory(fullPath);
    list.appendChild(el);
  }
}

function setupDirBrowser() {
  document.getElementById('btn-dir-browser-close').onclick = () => closeDirBrowser();
  document.getElementById('btn-dir-browser-cancel').onclick = () => closeDirBrowser();
  document.getElementById('btn-dir-browser-select').onclick = () => {
    if (dirBrowserCurrentPath) closeDirBrowser(dirBrowserCurrentPath);
  };
  document.getElementById('dir-browser-modal').onclick = (e) => {
    if (e.target.id === 'dir-browser-modal') closeDirBrowser();
  };
}

function setupAddRepoButton() {
  const bar = document.getElementById('add-repo-bar');
  const input = document.getElementById('add-repo-input');
  const browseBtn = document.getElementById('add-repo-browse');

  document.getElementById('btn-add-repo').onclick = () => {
    const visible = bar.style.display !== 'none';
    bar.style.display = visible ? 'none' : 'flex';
    if (!visible) {
      input.value = '';
      input.focus();
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const path = input.value.trim();
      if (path) {
        send({ type: 'add-repo', path });
        bar.style.display = 'none';
      }
    } else if (e.key === 'Escape') {
      bar.style.display = 'none';
    }
  });

  browseBtn.onclick = () => {
    openDirBrowser(input.value.trim() || '', (selectedPath) => {
      send({ type: 'add-repo', path: selectedPath });
      bar.style.display = 'none';
    });
  };
}

function updateRepoDropdown() {
  const repoInput = document.getElementById('spawn-repo');
  const dropdown = document.getElementById('repo-dropdown');
  dropdown.innerHTML = '';
  const filter = repoInput.value.trim().toLowerCase();
  let count = 0;
  for (const [path, repo] of repos) {
    if (filter && !path.toLowerCase().includes(filter) && !repo.slug.toLowerCase().includes(filter)) continue;
    const item = document.createElement('div');
    item.className = 'repo-dropdown-item';
    item.innerHTML = `<span class="repo-dropdown-slug">${escapeHtml(repo.slug)}</span><span class="repo-dropdown-path">${escapeHtml(path)}</span>`;
    item.onmousedown = (e) => {
      e.preventDefault();
      repoInput.value = path;
      dropdown.style.display = 'none';
    };
    dropdown.appendChild(item);
    count++;
  }
  dropdown.style.display = count > 0 ? 'block' : 'none';
}

// --- Dividers (N-panel layout) ---
function setupDividers() {
  restorePanelWidths();
  setupDivider('divider-explorer', 'explorer-panel', 'terminal-panel', 180, 300);
}

function savePanelWidths() {
  const widths = {};
  for (const id of ['explorer-panel']) {
    const el = document.getElementById(id);
    if (el && el.style.width) widths[id] = el.style.width;
  }
  localStorage.setItem('agent007-panel-widths', JSON.stringify(widths));
}

function restorePanelWidths() {
  try {
    const saved = JSON.parse(localStorage.getItem('agent007-panel-widths'));
    if (!saved) return;
    for (const [id, width] of Object.entries(saved)) {
      const el = document.getElementById(id);
      if (el) el.style.width = width;
    }
  } catch {}
}

function setupDivider(dividerId, leftId, rightId, leftMin, rightMin) {
  const divider = document.getElementById(dividerId);
  const left = document.getElementById(leftId);
  if (!divider || !left) return;

  let startX, startWidth;

  divider.addEventListener('mousedown', (e) => {
    startX = e.clientX;
    startWidth = left.offsetWidth;
    divider.classList.add('dragging');
    document.addEventListener('mousemove', onDrag);
    document.addEventListener('mouseup', onDragEnd);
    e.preventDefault();
  });

  function onDrag(e) {
    const right = document.getElementById(rightId);
    const totalAvail = left.offsetWidth + right.offsetWidth;
    let newWidth = startWidth + e.clientX - startX;
    newWidth = Math.max(leftMin, Math.min(totalAvail - rightMin, newWidth));
    left.style.width = `${newWidth}px`;
    if (rightId === 'terminal-panel') fitActiveTerminal();
  }

  function onDragEnd() {
    divider.classList.remove('dragging');
    document.removeEventListener('mousemove', onDrag);
    document.removeEventListener('mouseup', onDragEnd);
    savePanelWidths();
  }
}

// --- Resize ---
function setupResize() {
  document.addEventListener('visibilitychange', fitActiveTerminal);
  window.addEventListener('resize', fitActiveTerminal);
  // iOS never shrinks the layout viewport for the software keyboard (Android
  // does, via interactive-widget in the viewport meta), so no resize event
  // fires and the prompt line sits under the keyboard. Follow the visual
  // viewport instead, on phones only and only unzoomed: it also tracks
  // pinch-zoom, which would halve the body. Cleared otherwise, so a rotation
  // or a widened window never keeps a stale px height.
  // ponytail: no scroll compensation; add window.scrollTo(0, 0) if iOS still shoves the layout up
  window.visualViewport?.addEventListener('resize', () => {
    const vv = window.visualViewport;
    const phone = window.matchMedia('(max-width: 700px)').matches && vv.scale === 1;
    document.body.style.height = phone ? `${vv.height}px` : '';
    fitActiveTerminal();
  });
  // Phone bottom nav: Projects or Agents (the tab row and what it shows).
  // The shown panel changes size from 0, so refit after reflow.
  document.addEventListener('office-panel-away', () => { stopVoice({ only: 'terminal', notice: 'Voice input stopped — the panel was closed' }); leftChat(); });
  document.getElementById('mobile-nav').onclick = (e) => {
    const view = e.target.closest('button')?.dataset.view;
    if (!view) return;
    // The mic's "recording" cue and the Agent007 tab's mic and reading live in
    // the Agents panel.
    if (view !== 'terminal') {
      stopVoice({ only: 'terminal', notice: 'Voice input stopped — left the terminal' });
      leftChat();
    }
    setView(view);
    requestAnimationFrame(() => { fitTabRow(); fitActiveTerminal(); });
  };
}

// --- WS Message Router ---
function onMessage(msg) {
  // The office's room in the main area (modules/office-room.js); Settings → Office takes the same message below.
  if (msg.type === 'office-state') setRoomState(msg);
  if (msg.type === 'billion-status' && msg.disconnected) roomLost();
  switch (msg.type) {
    case 'welcome':
      if (msg.reconnected) { liveReconnected(); reviewReconnected(); }
      if (msg.reconnected) {
        // Back on the same server after a dropped socket (public/modules/ws.js):
        // tabs closed meanwhile go, and the terminal on screen asks again for
        // its scrollback, which a new socket only gets once it says so.
        const live = new Set(msg.sessionIds || []);
        for (const id of [...agents.keys()]) {
          if (!live.has(id)) handleSessionRemoved({ sessionId: id });
        }
        fitActiveTerminal();
      }
      setSelf(msg.user ? msg.user.id : null, msg.authEnabled, msg.platform);
      setBillionEnabled(msg.billionEnabled);
      document.body.classList.toggle('no-billion', billionOff());
      // The page opened on the chat before this arrived; without Agent007 it opens on Jobs.
      if (billionOff() && waitingActive) { showJobBoard(); updateTabs(); }
      refreshSpawnPresets();
      renderAccount();
      break;
    case 'presence': renderPresence(msg.users, selfUserId); break;
    case 'session-created':
      handleSessionCreated(msg);
      // Only this window's own spawn closes its form; someone else's must not
      // hide a half-filled form or re-arm a Start still waiting on its reply.
      if (msg.focus && window._onSessionCreatedCloseSpawn) window._onSessionCreatedCloseSpawn();
      scheduleTabRestore();
      break;
    case 'pty-output': handlePtyOutput(msg); break;
    case 'pty-activity': handlePtyActivity(msg); break;
    case 'billion-notice': setBillionNotice(msg.sessionId, msg.notice); break;
    case 'pty-size': handlePtySize(msg); break;
    case 'state-change': handleStateChange(msg); break;
    case 'session-ended': handleSessionEnded(msg); break;
    case 'session-removed': handleSessionRemoved(msg); break;
    case 'spawn-error':
      handleSpawnError(msg);
      if (window._onSpawnErrorInForm) window._onSpawnErrorInForm(msg.error);
      break;
    case 'repos-list': handleReposList(msg); break;
    case 'project-setup': handleProjectSetup(msg); break;
    case 'repo-removal-preview': handleRepoRemovalPreview(msg); break;
    case 'file-tree': handleFileTree(msg); break;
    case 'branch-changed': {
      const agent = agents.get(msg.sessionId);
      if (agent) {
        agent.branchName = msg.branchName;
        updateStatusBar();
        renderExplorer();
      }
      break;
    }
    case 'session-renamed': {
      const agent = agents.get(msg.sessionId);
      if (agent) {
        agent.name = msg.name;
        updateTabs();
        updateTopbarAgent();
        renderExplorer();
      }
      break;
    }
    case 'conflicts-update': handleConflictsUpdate(msg); break;
    case 'file-diff': handleFileDiff(msg); break;
    case 'branch-commits': {
      const agent = agents.get(msg.sessionId);
      if (agent) { agent.commitsAhead = msg.commitsAhead; renderBoard(); reviewBranchMoved(msg.sessionId); }
      break;
    }
    case 'job-review': case 'job-review-file': case 'job-notes':
    case 'job-note-save': case 'job-note-delete': case 'job-notes-send': handleReview(msg); break;
    case 'full-tree': handleFullTree(msg); break;
    case 'orphans-list': handleOrphansList(msg); break;
    case 'waiting-list': setWaitingItems(msg.items); renderWaiting(); updateTabs(); soloChanged(); break;
    case 'waiting-error': handleWaitingError(msg); handleRoundError(msg); break;
    case 'round-state': setRoundInfo(msg); renderRound(); renderBillionStatus(); break;
    case 'billion-status': setBillionStatus(msg); renderBillionStatus(); renderWaiting(); talkStatus(msg); soloChanged(); break;
    case 'chat-list': setChatMessages(msg.messages); renderWaiting(); talkHeardAll(msg.messages); settleFromThread(); break;
    case 'chat-message': handleChatMessage(msg.message); break;
    case 'chat-sent': handleChatSent(msg); break;
    case 'chat-cancelled': handleChatCancelled(msg); break;
    case 'telegram-state': handleTelegramState(msg); break;
    // The team office (Settings → Office): joined, or the solo room's.
    case 'office-state': setOfficeState(msg); break;
    // A teammate's Live screen, only to a page that has it open (modules/office-live.js).
    case 'office-live': onLiveMessage(msg); break;
    case 'office-thread': setOfficeThread(msg); break;
    case 'office-notice': roomNotice(msg.text); break;
    case 'account-state': handleAccountState(msg); break;
    case 'account-error': handleAccountError(msg); break;
    // The top bar's Job Board button badges the jobs that need the owner.
    case 'jobs-list': handleJobsList(msg); updateTabs(); reviewJobsChanged(); break;
    case 'upload-complete': handleUploadComplete(msg); break;
    case 'notification': handleNotification(msg); break;
    case 'repo-error':
      handleRepoError(msg);
      explorerHandleRepoError(msg);
      break;
  }
}

function handleNotification(msg) {
  const bar = document.getElementById('status-bar');
  bar.textContent = msg.message;
  bar.style.color = msg.level === 'error' ? 'var(--state-disconnected)' : 'var(--state-message)';
  const duration = msg.level === 'warning' ? 6000 : 4000;
  setTimeout(() => {
    bar.style.color = '';
    updateStatusBar();
  }, duration);
}

// A new Telegram chat on offer flashes here too; it is taken in the Agent007 tab.
let telegramOffers = 0;
function handleTelegramState(msg) {
  const newest = (msg.offers || []).at(-1);
  if ((msg.offers || []).length > telegramOffers && newest) {
    handleNotification({ level: 'info', message: `Telegram: a message from ${newest.name} (chat ${newest.chatId}). Use it for Agent007 from the Agent007 tab.` });
  }
  telegramOffers = (msg.offers || []).length;
  setTelegramState(msg);
  renderTelegramSettings(msg);
}

function handleRepoError(msg) {
  const bar = document.getElementById('status-bar');
  bar.textContent = `Repo error: ${msg.error}`;
  bar.style.color = 'var(--state-disconnected)';
  setTimeout(() => {
    bar.style.color = '';
    updateStatusBar();
  }, 4000);
}

// --- Theme Toggle ---
function setupThemePicker() {
  const saved = localStorage.getItem('agent007-theme') || 'dark';
  applyTheme(saved);

  document.getElementById('theme-toggle').onclick = () => {
    const current = localStorage.getItem('agent007-theme') || 'dark';
    applyTheme(current === 'dark' ? 'light' : 'dark');
  };
}

function applyTheme(theme) {
  if (theme === 'light') {
    document.documentElement.setAttribute('data-theme', 'light');
  } else {
    document.documentElement.removeAttribute('data-theme');
  }
  // Toggle icon: show sun in dark mode (to switch to light), moon in light mode (to switch to dark)
  document.getElementById('theme-icon-sun').style.display = theme === 'dark' ? '' : 'none';
  document.getElementById('theme-icon-moon').style.display = theme === 'light' ? '' : 'none';
  localStorage.setItem('agent007-theme', theme);
  updateTerminalThemes();
}

// --- Active Tab Restore ---
// Capture saved tab before connect() triggers replay (which overwrites localStorage)
let savedActiveTab = localStorage.getItem('agent007-active-tab');
let restoreTimer = null;

function scheduleTabRestore() {
  clearTimeout(restoreTimer);
  restoreTimer = setTimeout(() => {
    // Restore tab order from saved preference
    try {
      const savedOrder = JSON.parse(localStorage.getItem('agent007-tab-order'));
      if (savedOrder && Array.isArray(savedOrder)) {
        const reordered = new Map();
        for (const id of savedOrder) {
          if (agents.has(id)) reordered.set(id, agents.get(id));
        }
        for (const [id, agent] of agents) {
          if (!reordered.has(id)) reordered.set(id, agent);
        }
        agents.clear();
        for (const [id, agent] of reordered) agents.set(id, agent);
        updateTabs();
      }
    } catch {}
    // Once only, for the connect replay: a later session-created (someone
    // else's spawn) must not drag this window back to its page-load tab.
    if (savedActiveTab && agents.has(savedActiveTab)) {
      switchToSession(savedActiveTab);
      savedActiveTab = null;
    }
    restoreTimer = null;
  }, 100);
}

// --- Init ---
async function init() {
  captureTokenFromUrl();
  setupThemePicker();
  setupSettings();
  setupSpawnForm();
  setupDirBrowser();
  setupAddRepoButton();
  setupDividers();
  applySkyline();
  setupTabRow();
  setupExplorer();
  setupOfficePanel();
  setupOfficeLive();
  setupShortcuts();
  setupResize();
  setupUpload();
  setupVoice();
  setupJobBoard();
  // The page opens on the chat with Agent007, unless a remembered tab is
  // restored once the replay lands (scheduleTabRestore). A phone too: its
  // panel is the terminal one, lit as Agent007.
  showWaiting();
  setView('terminal');
  connect(onMessage);
  updateTabs();
}

init();
