// File explorer panel — repo sections, branch trees, inline diffs
import { agents, repos, orphans, activeSessionId, setView, canControlAgent, authEnabled } from './state.js';
import { send } from './ws.js';
import { renderBillionSettings, CLI_NAMES } from './settings.js';
import { switchToSession, restartAgent, restartPending, updateTabs, fitActiveTerminal } from './terminal.js';

// Restart, for an agent that is not running (terminal.js restartAgent): the
// same button on an exited session's row and an orphan's.
function restartButton(target, name) {
  const id = target.sessionId || target.orphanId;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'explorer-restart-btn';
  btn.disabled = restartPending(id);
  btn.textContent = btn.disabled ? 'Restarting…' : 'Restart';
  btn.title = `Restart ${name}, resuming its conversation`;
  btn.onclick = (e) => { e.stopPropagation(); restartAgent(target); };
  return btn;
}

let explorerVisible = true;
let expandedBranches = new Set();  // sessionIds with expanded file trees
let activeDiff = null;             // { sessionId, filePath, diff } for modal
let pendingDiffs = new Set();      // loading state
let conflicts = [];                // current conflict list
let fullTreeSessions = new Set();  // sessionIds showing full tree
let fullTreeCache = new Map();     // sessionId -> full tree data
let fullTreePending = new Set();   // in-flight full tree requests
let expandedDirs = new Set();      // "sessionId:dir/path" expanded directories (collapsed by default)
const COLLAPSED_KEY = 'agent007-collapsed-repos';
let collapsedRepos = loadCollapsedRepos();  // repoPaths with collapsed sections

function loadCollapsedRepos() {
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSED_KEY));
    return new Set(Array.isArray(saved) ? saved : []);
  } catch { return new Set(); }
}

export function setupExplorer() {
  document.getElementById('btn-toggle-explorer').onclick = toggleExplorer;
  document.getElementById('btn-reopen-explorer').onclick = toggleExplorer;
  // Refresh button
  const refreshBtn = document.getElementById('btn-refresh-tree');
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      for (const [sessionId, agent] of agents) {
        if (agent.repoPath) send({ type: 'refresh-tree', sessionId });
      }
    };
  }
  // Start collapsed if no repos
  if (repos.size === 0) {
    setExplorerVisible(false);
  }
}

export function toggleExplorer() {
  setExplorerVisible(!explorerVisible);
}

export function setExplorerVisible(visible) {
  explorerVisible = visible;
  const panel = document.getElementById('explorer-panel');
  const divider = document.getElementById('divider-explorer');
  const toggleBtn = document.getElementById('btn-toggle-explorer');
  const reopenBtn = document.getElementById('btn-reopen-explorer');
  if (visible) {
    panel.classList.remove('collapsed');
    divider.style.display = '';
    reopenBtn.style.display = 'none';
    toggleBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M8 1L3 6l5 5" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>';
  } else {
    panel.classList.add('collapsed');
    divider.style.display = 'none';
    reopenBtn.style.display = '';
    toggleBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12"><path d="M4 1l5 5-5 5" stroke="currentColor" stroke-width="1.5" fill="none"/></svg>';
  }
}

export function handleReposList(msg) {
  const hadRepos = repos.size;
  repos.clear();
  for (const r of msg.repos) {
    repos.set(r.path, { slug: r.slug, exists: r.exists, kind: r.kind === 'folder' ? 'folder' : 'git', modifiedAt: Number.isFinite(r.modifiedAt) ? r.modifiedAt : null });
  }
  renderExplorer();
  // Auto-expand explorer when first repo added
  if (repos.size > 0 && !explorerVisible) {
    setExplorerVisible(true);
  }
}

const joinNames = names => names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The server's repo-removal-preview: what leaving the list takes with it. Our
// own dialog rather than confirm(), so the work that would be lost can be
// listed one agent to a line. Cancel holds focus; Esc and the backdrop cancel.
export function handleRepoRemovalPreview(msg) {
  document.getElementById('remove-repo-dialog')?.remove();
  const live = msg.agents.filter(a => a.kind === 'agent');
  const lost = msg.agents.filter(a => a.uncommitted || a.unpushed);

  const dlg = document.createElement('dialog');
  dlg.id = 'remove-repo-dialog';
  dlg.className = 'confirm-dialog';
  dlg.setAttribute('aria-labelledby', 'remove-repo-title');
  const box = document.createElement('div');
  box.className = 'confirm-box';

  const title = document.createElement('h2');
  title.id = 'remove-repo-title';
  title.textContent = `Remove ${msg.slug} from Agent 007?`;
  box.appendChild(title);

  const body = document.createElement('div');
  body.className = 'confirm-body';
  const what = document.createElement('p');
  const folder = repos.get(msg.path)?.kind === 'folder';
  const closes = live.length ? `This closes its ${plural(live.length, 'agent')} (${live.map(a => a.name).join(', ')})${folder ? '. ' : ' and deletes their worktrees and branches. '}` : '';
  const orphanNames = msg.agents.filter(a => a.kind === 'orphan').map(a => a.name);
  const sweeps = orphanNames.length ? `${live.length ? 'It also deletes' : 'This deletes'} ${plural(orphanNames.length, 'orphaned worktree')} (${joinNames(orphanNames)}). ` : '';
  what.textContent = `${closes}${sweeps}The project folder itself is not touched.`;
  body.appendChild(what);

  if (lost.length) {
    const warn = document.createElement('ul');
    warn.className = 'confirm-warn';
    for (const a of lost) {
      const bits = [];
      if (a.uncommitted) bits.push('uncommitted changes');
      if (a.unpushed > 0) bits.push(plural(a.unpushed, 'unpushed commit'));
      else if (a.unpushed < 0) bits.push('commits that may not be pushed');
      const li = document.createElement('li');
      li.textContent = `${a.name} has ${bits.join(' and ')}; ${bits.length === 1 && a.unpushed === 1 ? 'it' : 'they'} will be lost.`;
      warn.appendChild(li);
    }
    body.appendChild(warn);
  }
  box.appendChild(body);

  const foot = document.createElement('div');
  foot.className = 'confirm-foot';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'confirm-btn';
  cancel.textContent = 'Cancel';
  cancel.onclick = () => dlg.close();
  const ok = document.createElement('button');
  ok.type = 'button';
  ok.className = 'confirm-btn confirm-danger';
  ok.textContent = 'Remove project';
  ok.onclick = () => {
    dlg.close();
    send({ type: 'remove-repo', path: msg.path });
  };
  foot.append(cancel, ok);
  box.appendChild(foot);
  dlg.appendChild(box);

  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  document.body.appendChild(dlg);
  dlg.showModal();
  cancel.focus();
}

// A project's settings, so far its setup command (server/project-setup.js).
// The server's answer opens it, with what is saved: only the owner's page gets
// one. A dialog rather than a field in the panel, which repaints on every
// agent change and would take a half-typed command with it.
export function handleProjectSetup(msg) {
  const open = document.getElementById('project-settings-dialog');
  if (open && open.dataset.path === msg.path) {
    if (!msg.error) { if (msg.saved) open.close(); return; }
    const problem = open.querySelector('.project-settings-error');
    problem.textContent = msg.error;
    problem.hidden = false;
    open.querySelector('input').setAttribute('aria-invalid', 'true');
    open.querySelector('[type="submit"]').disabled = false;
    return;
  }
  if (msg.error) return handleRepoError(msg);
  open?.remove();

  const dlg = document.createElement('dialog');
  dlg.id = 'project-settings-dialog';
  dlg.className = 'confirm-dialog';
  dlg.dataset.path = msg.path;
  dlg.setAttribute('aria-labelledby', 'project-settings-title');
  dlg.innerHTML = `<form class="confirm-box">
    <h2 id="project-settings-title"></h2>
    <div class="confirm-body project-settings">
      <label for="project-setup-command">Setup command</label>
      <input id="project-setup-command" type="text" maxlength="1000" placeholder="npm ci" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-describedby="project-setup-hint">
      <p id="project-setup-hint">Runs in each new worktree, up to 10 min</p>
      <p class="project-settings-error" role="alert" hidden></p>
    </div>
    <div class="confirm-foot">
      <button type="button" class="confirm-btn">Cancel</button>
      <button type="submit" class="confirm-btn confirm-primary">Save</button>
    </div>
  </form>`;
  dlg.querySelector('h2').textContent = repos.get(msg.path)?.slug || msg.path;
  const input = dlg.querySelector('input');
  input.value = msg.command || '';
  dlg.querySelector('[type="button"]').onclick = () => dlg.close();
  dlg.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    dlg.querySelector('.project-settings-error').hidden = true;
    input.removeAttribute('aria-invalid');
    dlg.querySelector('[type="submit"]').disabled = true;
    send({ type: 'project-setup-set', path: msg.path, command: input.value });
  };
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('mousedown', e => { if (e.target === dlg) dlg.close(); });
  document.body.appendChild(dlg);
  dlg.showModal();
  input.focus();
}

export function handleRepoError(msg) {
  const bar = document.getElementById('status-bar');
  if (bar) {
    bar.style.display = '';
    bar.textContent = msg.error;
    bar.style.color = 'var(--state-disconnected)';
    setTimeout(() => { bar.style.display = 'none'; bar.style.color = ''; }, 5000);
  }
}

export function handleFileTree(msg) {
  const agent = agents.get(msg.sessionId);
  if (!agent) return;
  agent.fileTree = msg.tree;
  agent.changedCount = msg.changedCount;
  agent.additions = msg.additions || 0;
  agent.removals = msg.removals || 0;
  fullTreeCache.delete(msg.sessionId); // invalidate stale full tree
  renderExplorer();
  updateTabs();   // the tab's screen shows the line counts
}

export function handleFullTree(msg) {
  fullTreePending.delete(msg.sessionId);
  fullTreeCache.set(msg.sessionId, msg.tree);
  renderExplorer();
}

export function handleConflictsUpdate(msg) {
  conflicts = msg.conflicts || [];
  // Update agent conflict state
  for (const [, agent] of agents) {
    agent.conflicts = [];
  }
  for (const c of conflicts) {
    for (const sid of c.sessionIds) {
      const agent = agents.get(sid);
      if (agent) {
        agent.conflicts = [...(agent.conflicts || []), ...c.files];
      }
    }
  }
  renderExplorer();
  updateTabs();   // and its desk the conflict mark
}

export function handleFileDiff(msg) {
  const key = `${msg.sessionId}:${msg.filePath}`;
  pendingDiffs.delete(key);
  activeDiff = { sessionId: msg.sessionId, filePath: msg.filePath, diff: msg.diff };
  showDiffViewer();
  renderExplorer();
}

export function handleOrphansList(msg) {
  orphans.clear();
  for (const o of msg.orphans) {
    orphans.set(o.id, o);
  }
  renderExplorer();
}

export function renderExplorer() {
  const content = document.getElementById('explorer-content');
  if (!content) return;
  const scrollTop = content.scrollTop;
  content.innerHTML = '';

  renderBillionCli();

  const otherAgents = [...agents.values()].filter(a => !a.isBillion).length;
  if (repos.size === 0 && otherAgents === 0 && orphans.size === 0) {
    const empty = document.createElement('div');
    empty.className = 'explorer-empty';
    empty.textContent = 'No projects yet. Add one with + above.';
    content.appendChild(empty);
  }

  // Group agents by repo
  const repoAgents = new Map();
  for (const [sessionId, agent] of agents) {
    if (!agent.repoPath) continue;
    if (!repoAgents.has(agent.repoPath)) repoAgents.set(agent.repoPath, []);
    repoAgents.get(agent.repoPath).push({ sessionId, agent });
  }

  // Group orphans by repo
  const repoOrphans = new Map();
  for (const [orphanId, orphan] of orphans) {
    if (!repoOrphans.has(orphan.repoPath)) repoOrphans.set(orphan.repoPath, []);
    repoOrphans.get(orphan.repoPath).push({ orphanId, orphan });
  }

  // Render each configured repo
  for (const [repoPath, repo] of repos) {
    const section = document.createElement('div');
    section.className = 'explorer-repo';

    // Sticky header — click to collapse/expand section
    const branchAgents = repoAgents.get(repoPath) || [];
    const repoOrphanList = repoOrphans.get(repoPath) || [];
    const { header, isCollapsed } = makeRepoHeader(repoPath, repo.slug);
    // The list is ordered by this time, so hovering the name says why a
    // project sits where it does (and shows a name cut short by the panel).
    const changed = repo.exists ? lastChangedText(repo.modifiedAt) : '';
    header.querySelector('.explorer-repo-name').title = changed ? `${repo.slug}\nLast changed ${changed}` : repo.slug;

    if (!repo.exists) {
      const err = document.createElement('span');
      err.className = 'explorer-error-badge';
      err.textContent = 'not found';
      header.appendChild(err);
    }
    const isFolder = repo.kind === 'folder';
    if (isFolder && repo.exists) {
      const tag = document.createElement('span');
      tag.className = 'explorer-kind-badge';
      tag.textContent = 'no git';
      tag.title = 'Plain folder, no git: agents work in the folder itself, one at a time. Branches, diffs and pull requests need git.';
      header.appendChild(tag);
    }
    // A plain folder takes one agent at a time (the server refuses a second).
    const folderAgent = isFolder ? branchAgents.find(b => b.agent.state !== 'DISCONNECTED')?.agent : null;

    const headerActions = document.createElement('span');
    headerActions.className = 'explorer-repo-actions';

    // Spawn agent on this repo
    const addBtn = document.createElement('button');
    addBtn.className = 'explorer-icon-btn';
    addBtn.textContent = '+';
    addBtn.title = folderAgent
      ? `${folderAgent.name} is working here. A plain folder takes one agent at a time`
      : 'Start an agent in this project';
    addBtn.setAttribute('aria-label', addBtn.title);
    if (folderAgent) addBtn.disabled = true;
    addBtn.onclick = (e) => {
      e.stopPropagation();
      openSpawnFormWithRepo(repoPath);
    };
    headerActions.appendChild(addBtn);

    // Project settings: the owner's alone, so none with user accounts on, and
    // none for a plain folder, whose agents get no worktree to set up.
    if (!isFolder && !authEnabled) {
      const setBtn = document.createElement('button');
      setBtn.type = 'button';
      setBtn.className = 'explorer-icon-btn explorer-settings-btn';
      setBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 13 13" aria-hidden="true"><path d="M1 4h6.5M10.5 4H12M1 9h1.5M5.5 9H12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="9" cy="4" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4" cy="9" r="1.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>';
      setBtn.title = 'Project settings';
      setBtn.setAttribute('aria-label', `${repo.slug} settings`);
      setBtn.onclick = (e) => {
        e.stopPropagation();
        send({ type: 'project-setup', path: repoPath });
      };
      headerActions.appendChild(setBtn);
    }

    // Remove repo
    const removeBtn = document.createElement('button');
    removeBtn.className = 'explorer-icon-btn explorer-remove-btn';
    removeBtn.textContent = '\u00d7';
    removeBtn.title = 'Remove project';
    removeBtn.onclick = (e) => {
      e.stopPropagation();
      collapsedRepos.delete(repoPath);
      saveCollapsedRepos();
      send({ type: 'remove-repo-check', path: repoPath });
    };
    headerActions.appendChild(removeBtn);

    if (isCollapsed) {
      header.appendChild(makeCollapsedBadge(
        branchAgents.map(b => b.agent),
        branchAgents.length + repoOrphanList.length
      ));
    }
    header.appendChild(headerActions);
    section.appendChild(header);

    // Branches
    if (!isCollapsed) {
      if (branchAgents.length === 0 && repoOrphanList.length === 0 && repo.exists) {
        const noBranch = document.createElement('div');
        noBranch.className = 'explorer-no-agents';
        noBranch.textContent = '(no agents)';
        section.appendChild(noBranch);
      }

      for (const { sessionId, agent } of branchAgents) {
        const branchEl = createBranchEntry(sessionId, agent);
        section.appendChild(branchEl);
      }

      // Render orphans for this repo
      for (const { orphanId, orphan } of repoOrphanList) {
        section.appendChild(createOrphanEntry(orphanId, orphan));
      }
    }

    content.appendChild(section);
  }

  // Render orphans for repos not in the configured repos list
  for (const [repoPath, orphanList] of repoOrphans) {
    if (repos.has(repoPath)) continue; // Already rendered above
    const section = document.createElement('div');
    section.className = 'explorer-repo';
    const { header, isCollapsed } = makeRepoHeader(repoPath, `${orphanList[0].orphan.repoSlug || repoPath.split('/').pop()} · not on the board`);
    if (isCollapsed) header.appendChild(makeCollapsedBadge([], orphanList.length));
    section.appendChild(header);
    if (!isCollapsed) {
      for (const { orphanId, orphan } of orphanList) {
        section.appendChild(createOrphanEntry(orphanId, orphan));
      }
    }
    content.appendChild(section);
  }

  // Agents without repos (legacy mode)
  const noRepoAgents = [...agents.entries()].filter(([, a]) => !a.repoPath && !a.isBillion);
  if (noRepoAgents.length > 0) {
    const section = document.createElement('div');
    section.className = 'explorer-repo';
    const { header, isCollapsed } = makeRepoHeader('(no repo)', 'No project');
    if (isCollapsed) {
      header.appendChild(makeCollapsedBadge(noRepoAgents.map(([, a]) => a), noRepoAgents.length));
    }
    section.appendChild(header);
    if (!isCollapsed) {
      for (const [sessionId, agent] of noRepoAgents) {
        const entry = document.createElement('div');
        entry.className = `explorer-branch${sessionId === activeSessionId ? ' active' : ''}`;
        entry.onclick = () => switchToSession(sessionId);
        const dot = document.createElement('span');
        dot.className = 'explorer-dot';
        dot.style.background = stateColor(agent.state);
        entry.appendChild(dot);
        entry.appendChild(document.createTextNode(agent.name));
        if (agent.restartable && canControlAgent(agent)) entry.appendChild(restartButton({ sessionId }, agent.name));
        section.appendChild(entry);
      }
    }
    content.appendChild(section);
  }

  content.scrollTop = scrollTop;
}

// Which CLI Agent007 runs on: a label in its tab's bar, nothing to press.
// The switch is in Settings (settings.js renderBillionSettings), out of the
// way of a stray click. Agent007 has no row here, its tab is the way to it.
// Painted with the explorer, which repaints on every agent change.
function renderBillionCli() {
  renderBillionSettings();
  const cli = document.getElementById('billion-cli');
  if (!cli) return;
  const kind = [...agents.values()].find(a => a.isBillion)?.agent;
  cli.hidden = kind !== 'claude' && kind !== 'codex';
  if (cli.hidden) return;
  cli.textContent = kind;
  cli.title = `Agent007 runs on ${CLI_NAMES[kind]}. Switch it in Settings`;
}

function saveCollapsedRepos() {
  localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsedRepos]));
}

function toggleRepoCollapse(repoPath) {
  if (collapsedRepos.has(repoPath)) collapsedRepos.delete(repoPath);
  else collapsedRepos.add(repoPath);
  saveCollapsedRepos();
  renderExplorer();
  // Re-render destroys the focused header node; refocus it so keyboard
  // toggling works repeatedly, not just once.
  for (const h of document.querySelectorAll('.explorer-repo-header')) {
    if (h.dataset.repoKey === repoPath) { h.focus(); break; }
  }
}

// Clickable section header: ▸/▾ arrow + name, click toggles collapse
// "3 hours ago", "yesterday": how long since a project last changed.
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
const TIME_STEPS = [['year', 365 * 864e5], ['month', 30 * 864e5], ['week', 7 * 864e5], ['day', 864e5], ['hour', 36e5], ['minute', 6e4]];
export function lastChangedText(ms, now = Date.now()) {
  if (!Number.isFinite(ms)) return '';
  const ago = Math.max(0, now - ms);
  for (const [unit, size] of TIME_STEPS) if (ago >= size) return relativeFormat.format(-Math.floor(ago / size), unit);
  return 'just now';
}

function makeRepoHeader(key, label) {
  const isCollapsed = collapsedRepos.has(key);
  const header = document.createElement('div');
  header.className = 'explorer-repo-header';
  header.onclick = () => toggleRepoCollapse(key);
  // No role="button": the configured-repo header nests real buttons (+/×),
  // and the button role makes descendants presentational (see learning
  // job-card-role-button-hides-nested-controls). Keyboard path kept via
  // tabindex + keydown instead.
  header.tabIndex = 0;
  header.dataset.repoKey = key;
  header.setAttribute('aria-expanded', String(!isCollapsed));
  header.onkeydown = (e) => {
    if (e.target !== header) return; // let nested +/× buttons keep their keys
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleRepoCollapse(key);
    }
  };
  const arrow = document.createElement('span');
  arrow.className = 'explorer-toggle-arrow';
  arrow.textContent = isCollapsed ? '▸' : '▾';
  header.appendChild(arrow);
  const headerName = document.createElement('span');
  headerName.className = 'explorer-repo-name';
  headerName.textContent = label;
  header.appendChild(headerName);
  return { header, isCollapsed };
}

// Collapsed sections still surface entry count + most urgent agent state
const STATE_PRIORITY = ['MESSAGE', 'WAITING', 'WORKING', 'SETUP', 'DISCONNECTED', 'IDLE'];
function makeCollapsedBadge(agentList, count) {
  const badge = document.createElement('span');
  badge.className = 'explorer-collapsed-badge';
  const top = STATE_PRIORITY.find(s => agentList.some(a => a.state === s));
  if (top) {
    const dot = document.createElement('span');
    dot.className = 'explorer-dot';
    dot.style.background = stateColor(top);
    badge.appendChild(dot);
  }
  badge.appendChild(document.createTextNode(String(count)));
  return badge;
}

function stateColor(state) {
  switch (state) {
    case 'SETUP': return 'var(--text-dim)';
    case 'WORKING': return 'var(--state-working)';
    case 'WAITING': return 'var(--state-waiting)';
    case 'MESSAGE': return 'var(--state-message)';
    case 'IDLE': return 'var(--state-idle)';
    case 'DISCONNECTED': return 'var(--state-disconnected)';
    default: return 'var(--state-idle)';
  }
}

function createBranchEntry(sessionId, agent) {
  const isActive = sessionId === activeSessionId;
  const isExpanded = expandedBranches.has(sessionId);
  const wrapper = document.createElement('div');
  wrapper.className = 'explorer-branch-wrapper';

  // Branch header row — click to toggle file tree
  const branchEl = document.createElement('div');
  branchEl.className = `explorer-branch${isActive ? ' active' : ''}`;
  if (isActive) branchEl.style.borderLeftColor = agent.color;
  branchEl.onclick = () => {
    if (expandedBranches.has(sessionId)) {
      expandedBranches.delete(sessionId);
    } else {
      expandedBranches.add(sessionId);
    }
    renderExplorer();
  };

  // Status dot
  const dot = document.createElement('span');
  dot.className = 'explorer-dot';
  dot.style.background = stateColor(agent.state);
  branchEl.appendChild(dot);

  // Agent name (click to switch session)
  const nameEl = document.createElement('span');
  nameEl.className = 'explorer-branch-name';
  nameEl.textContent = agent.name;
  nameEl.onclick = (e) => {
    e.stopPropagation();
    switchToSession(sessionId);
    if (expandedBranches.has(sessionId)) {
      expandedBranches.delete(sessionId);
    } else {
      expandedBranches.add(sessionId);
    }
    renderExplorer();
  };
  branchEl.appendChild(nameEl);

  // Branch label: "on branch/vesper"; an agent in a plain folder has none.
  if (agent.state === 'SETUP') {
    const setup = document.createElement('span');
    setup.className = 'explorer-branch-label';
    setup.textContent = 'Setting up';
    branchEl.appendChild(setup);
  } else if (agent.folder) {
    const inLabel = document.createElement('span');
    inLabel.className = 'explorer-branch-label';
    inLabel.textContent = 'in the folder';
    branchEl.appendChild(inLabel);
  } else if (agent.branchName) {
    const onLabel = document.createElement('span');
    onLabel.className = 'explorer-branch-label';
    onLabel.textContent = `on ${agent.branchName}`;
    branchEl.appendChild(onLabel);
  }
  if (agent.restartable && canControlAgent(agent)) branchEl.appendChild(restartButton({ sessionId }, agent.name));

  // Tree mode toggle switch (changes vs all files)
  let toggleEl = null;
  if (isExpanded && (agent.fileTree || fullTreeCache.has(sessionId))) {
    const showFull = fullTreeSessions.has(sessionId);
    const toggle = document.createElement('span');
    toggle.className = 'explorer-tree-toggle';

    const changesOpt = document.createElement('span');
    changesOpt.className = 'explorer-tree-toggle-opt' + (!showFull ? ' active' : '');
    changesOpt.textContent = 'changes';
    changesOpt.onclick = (e) => {
      e.stopPropagation();
      fullTreeSessions.delete(sessionId);
      renderExplorer();
    };

    const allOpt = document.createElement('span');
    allOpt.className = 'explorer-tree-toggle-opt' + (showFull ? ' active' : '');
    allOpt.textContent = 'all';
    allOpt.onclick = (e) => {
      e.stopPropagation();
      fullTreeSessions.add(sessionId);
      if (!fullTreeCache.has(sessionId) && !fullTreePending.has(sessionId)) {
        fullTreePending.add(sessionId);
        send({ type: 'get-full-tree', sessionId });
      }
      renderExplorer();
    };

    toggle.appendChild(changesOpt);
    toggle.appendChild(allOpt);
    toggleEl = toggle;
  }

  wrapper.appendChild(branchEl);

  // A plain folder has no git status to list changes from.
  if (isExpanded && agent.folder) {
    const note = document.createElement('div');
    note.className = 'explorer-no-agents explorer-folder-note';
    note.textContent = 'Changed files need git';
    wrapper.appendChild(note);
  }

  // File tree (if expanded)
  if (isExpanded && !agent.folder) {
    const showFull = fullTreeSessions.has(sessionId);
    const treeData = showFull ? fullTreeCache.get(sessionId) : agent.fileTree;

    if (fullTreePending.has(sessionId)) {
      const loading = document.createElement('div');
      loading.className = 'explorer-diff-loading';
      loading.style.paddingLeft = '16px';
      loading.textContent = 'Loading file tree\u2026';
      wrapper.appendChild(loading);
    } else if (treeData) {
      // Filter toggle gets its own row above the tree, so it no longer
      // overlaps (and looks attached to) the first file/folder row.
      if (toggleEl) {
        const toggleRow = document.createElement('div');
        toggleRow.className = 'explorer-tree-toggle-row';
        toggleRow.appendChild(toggleEl);
        wrapper.appendChild(toggleRow);
      }
      const treeEl = document.createElement('div');
      treeEl.className = 'explorer-file-tree';
      renderTreeNode(treeEl, treeData, sessionId, 1, showFull);
      wrapper.appendChild(treeEl);
    }
  }

  return wrapper;
}

function createOrphanEntry(orphanId, orphan) {
  const wrapper = document.createElement('div');
  wrapper.className = 'explorer-branch-wrapper explorer-orphan';

  const row = document.createElement('div');
  row.className = 'explorer-branch';

  // Warning icon instead of toggle arrow
  const warn = document.createElement('span');
  warn.className = 'explorer-toggle-arrow';
  warn.textContent = '\u26a0'; // ⚠
  warn.style.color = 'var(--state-message)';
  row.appendChild(warn);

  // Dimmed dot
  const dot = document.createElement('span');
  dot.className = 'explorer-dot';
  dot.style.background = 'var(--state-idle)';
  row.appendChild(dot);

  // Name
  const nameEl = document.createElement('span');
  nameEl.className = 'explorer-branch-name';
  nameEl.textContent = orphan.name;
  row.appendChild(nameEl);

  // Reason badge
  const badge = document.createElement('span');
  badge.className = 'orphan-badge';
  badge.textContent = orphan.reason;
  row.appendChild(badge);

  wrapper.appendChild(row);

  // Action buttons
  const actions = document.createElement('div');
  actions.className = 'explorer-orphan-actions';

  actions.appendChild(restartButton({ orphanId }, orphan.name));

  const deleteBtn = document.createElement('button');
  deleteBtn.className = 'orphan-delete-btn';
  deleteBtn.textContent = 'Delete';
  deleteBtn.onclick = (e) => {
    e.stopPropagation();
    if (confirm(`Delete orphan ${orphan.name}? This will remove the worktree and branch permanently.`)) {
      send({ type: 'delete-orphan', orphanId });
    }
  };
  actions.appendChild(deleteBtn);

  wrapper.appendChild(actions);
  return wrapper;
}

function renderTreeNode(container, node, sessionId, depth, fullTreeMode = false, parentPath = '') {
  if (!node || !node.children) return;
  // Sort: dirs first, then files, alphabetical
  const sorted = [...node.children].sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const child of sorted) {
    if (child.type === 'dir') {
      const dirPath = parentPath ? `${parentPath}/${child.name}` : child.name;
      const dirKey = `${sessionId}:${dirPath}`;
      const isExpanded = expandedDirs.has(dirKey);
      const dirEl = document.createElement('div');
      dirEl.className = 'explorer-dir';
      dirEl.style.paddingLeft = `${depth * 8}px`;
      dirEl.textContent = (isExpanded ? '\u25be ' : '\u25b8 ') + child.name + '/';
      dirEl.onclick = (e) => {
        e.stopPropagation();
        if (expandedDirs.has(dirKey)) expandedDirs.delete(dirKey);
        else expandedDirs.add(dirKey);
        renderExplorer();
      };
      container.appendChild(dirEl);
      if (isExpanded) {
        renderTreeNode(container, child, sessionId, depth + 1, fullTreeMode, dirPath);
      }
    } else {
      const hasChange = child.status != null;
      const fileEl = document.createElement('div');
      fileEl.className = 'explorer-file';
      fileEl.style.paddingLeft = `${depth * 8}px`;

      // Status dot (only for changed files)
      if (hasChange) {
        const statusDot = document.createElement('span');
        statusDot.className = 'explorer-status-dot';
        statusDot.style.background = statusColor(child.status);
        statusDot.setAttribute('aria-label', statusLabel(child.status));
        fileEl.appendChild(statusDot);
      }

      // Filename (dim unchanged files in full tree mode)
      const fname = document.createElement('span');
      fname.className = 'explorer-filename';
      if (fullTreeMode && !hasChange) fname.style.opacity = '0.45';
      fname.textContent = child.name;
      fileEl.appendChild(fname);

      // Conflict indicator
      const agent = agents.get(sessionId);
      if (agent && agent.conflicts && agent.conflicts.includes(child.path)) {
        const warn = document.createElement('span');
        warn.className = 'explorer-conflict';
        warn.textContent = '\u26a0';
        const otherConflict = conflicts.find(c =>
          c.sessionIds.includes(sessionId) && c.files.includes(child.path)
        );
        if (otherConflict) {
          const otherId = otherConflict.sessionIds.find(id => id !== sessionId);
          const otherAgent = agents.get(otherId);
          if (otherAgent) {
            warn.title = `Also modified by ${otherAgent.name}`;
            warn.onclick = (e) => {
              e.stopPropagation();
              switchToSession(otherId);
            };
          }
        }
        fileEl.appendChild(warn);
      }

      // Click to open diff modal (only for changed files)
      if (hasChange) {
        const diffKey = `${sessionId}:${child.path}`;
        fileEl.onclick = () => {
          if (!pendingDiffs.has(diffKey)) {
            pendingDiffs.add(diffKey);
            send({ type: 'get-diff', sessionId, filePath: child.path, status: child.status });
          }
        };
        fileEl.style.cursor = 'pointer';
      }
      container.appendChild(fileEl);
    }
  }
}

// A diff's lines: [{ kind: 'add' | 'del' | 'hunk' | '', text, old, new }], `old`
// and `new` being the line's number on each side, where it has one. Inside a
// hunk the counts in its header say where it ends, so a removed line that
// itself starts with "--" is not taken for a file header.
export function diffRows(diff) {
  const rows = [];
  let oldNo = 0, newNo = 0, oldLeft = 0, newLeft = 0;
  for (const text of diff.replace(/\n$/, '').split('\n')) {
    const inHunk = oldLeft > 0 || newLeft > 0;
    const hunk = !inHunk && /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    if (hunk) {
      [oldNo, oldLeft, newNo, newLeft] = [+hunk[1], +(hunk[2] ?? 1), +hunk[3], +(hunk[4] ?? 1)];
      rows.push({ kind: 'hunk', text });
    } else if (text.startsWith('+') && (inHunk || !text.startsWith('+++'))) {
      rows.push({ kind: 'add', text, ...(inHunk ? { new: newNo++ } : {}) });
      newLeft--;
    } else if (text.startsWith('-') && (inHunk || !text.startsWith('---'))) {
      rows.push({ kind: 'del', text, ...(inHunk ? { old: oldNo++ } : {}) });
      oldLeft--;
    } else if (inHunk && !text.startsWith('\\')) {
      rows.push({ kind: '', text, old: oldNo++, new: newNo++ });
      oldLeft--; newLeft--;
    } else rows.push({ kind: text.startsWith('@@') ? 'hunk' : '', text });
  }
  return rows;
}

// One block span per line (style.css .diff-viewer-content > span), so a long
// line wraps with its add/del background over every row it takes.
function renderDiffHtml(diff) {
  if (!diff || !diff.trim()) return '<span class="diff-empty">No changes</span>';
  return diffRows(diff).map(({ kind, text }) => {
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<span${kind ? ` class="diff-${kind}"` : ''}>${escaped}</span>`;
  }).join('');
}

// The diff opens as a drawer at the left of the main area, taking half of it
// from the Agents panel (style.css .diff-viewer); on a phone it covers the
// Agents panel, so the view moves there from the file list. The terminal
// changes width either way, so it refits after the reflow.
// It shows one file's diff, or a job's whole change (review.js): `review`
// says which, `backTo` the view a phone returns to when it is closed.
let backTo = 'files';
let onClose = null;
export function openDiffDrawer({ title, review = false, back = 'files', onClose: closed = null }) {
  const viewer = document.getElementById('diff-viewer');
  const path = document.getElementById('diff-viewer-path');
  path.textContent = path.title = title;
  viewer.setAttribute('aria-label', review ? 'Review changes' : 'File diff');
  document.getElementById('diff-viewer-content').hidden = review;
  document.getElementById('review').hidden = !review;
  document.getElementById('review-send').hidden = true;
  backTo = back;
  onClose = closed;
  viewer.style.display = 'flex';
  document.body.classList.add('diff-open');
  setView('terminal');
  requestAnimationFrame(fitActiveTerminal);
  document.getElementById('diff-viewer-close').onclick = () => closeDiffViewer();
  if (!closeDiffViewer._keyHandler) {
    closeDiffViewer._keyHandler = (e) => { if (e.key === 'Escape' && document.getElementById('diff-viewer').style.display !== 'none') closeDiffViewer(); };
    document.addEventListener('keydown', closeDiffViewer._keyHandler);
  }
}

function showDiffViewer() {
  if (!activeDiff) return;
  document.getElementById('diff-viewer-content').innerHTML = renderDiffHtml(activeDiff.diff);
  openDiffDrawer({ title: activeDiff.filePath });
}

// back: a phone was moved to the Agents panel to read this; closing it sends
// it back to where it was opened from (desktop CSS ignores the view).
// Picking a tab closes it with back false: the owner stays on Agents.
export function closeDiffViewer({ back = true } = {}) {
  activeDiff = null;
  const viewer = document.getElementById('diff-viewer');
  if (viewer && viewer.style.display !== 'none') {
    viewer.style.display = 'none';
    document.body.classList.remove('diff-open');
    setView(back ? backTo : document.body.dataset.view);      // either way, what is on screen changed
    requestAnimationFrame(fitActiveTerminal);
    if (back) onClose?.();
  }
}

export function statusColor(status) {
  switch (status) {
    case 'M': return 'var(--state-working)';   // yellow
    case 'A': return 'var(--state-waiting)';    // green
    case 'D': return 'var(--state-disconnected)'; // red
    case '?': return 'var(--state-idle)';       // gray
    case 'R': return 'var(--state-message)';    // orange
    default: return 'var(--state-idle)';
  }
}

export function statusLabel(status) {
  switch (status) {
    case 'M': return 'modified';
    case 'A': return 'added';
    case 'D': return 'deleted';
    case '?': return 'untracked';
    case 'R': return 'renamed';
    default: return status;
  }
}

function openSpawnFormWithRepo(repoPath) {
  const form = document.getElementById('spawn-form');
  const repoInput = document.getElementById('spawn-repo');
  form.style.display = 'flex';
  if (repoInput) repoInput.value = repoPath;
  const nameInput = document.getElementById('spawn-name');
  if (nameInput) {
    nameInput.value = '';
    nameInput.focus();
  }
}

export function isExplorerVisible() {
  return explorerVisible;
}
