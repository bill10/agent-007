/* Clickable mock: made-up agents, projects and messages only. */
(function () {
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // Which of the office's six character sheets and two desks each one gets.
  // The app picks these by hashing the agent id (charVariant); fixed here so
  // the mock shows a spread.
  const ART = {
    agent007: { char: 0, desk: 0 },
    viper:  { char: 1, desk: 1 }, raven:  { char: 2, desk: 0 }, onyx:   { char: 3, desk: 1 },
    cipher: { char: 4, desk: 0 }, echo:   { char: 5, desk: 1 }, falcon: { char: 1, desk: 0 },
    mirage: { char: 3, desk: 0 }, dagger: { char: 2, desk: 1 },
  };

  // state: the office's own agent states (WORKING / MESSAGE / WAITING / IDLE).
  const ALL_AGENTS = [
    { id: 'viper',  name: 'Viper',  project: 'shop',        branch: 'agent/fix-cart-total', state: 'WORKING' },
    { id: 'raven',  name: 'Raven',  project: 'shop',        branch: 'agent/dark-mode',      state: 'MESSAGE' },
    { id: 'onyx',   name: 'Onyx',   project: 'notes-app',   branch: 'agent/search-index',   state: 'IDLE' },
    { id: 'cipher', name: 'Cipher', project: 'shop',        branch: 'agent/coupon-codes',   state: 'WORKING' },
    { id: 'echo',   name: 'Echo of the Night', project: 'notes-app', branch: 'agent/offline-sync', state: 'WAITING', additions: 42, removals: 7 },
    { id: 'falcon', name: 'Falcon', project: 'weather-api', branch: 'agent/rate-limits',    state: 'IDLE' },
    { id: 'mirage', name: 'Mirage', project: 'shop',        branch: 'agent/checkout-copy',  state: 'MESSAGE' },
    { id: 'dagger', name: 'Dagger', project: 'notes-app',   branch: 'agent/export-pdf',     state: 'WORKING' },
  ];
  const STATE_LABEL = { WORKING: 'Working', MESSAGE: 'Needs you', WAITING: 'Ready for you', IDLE: 'Idle' };
  const DOT = { WORKING: 'working', MESSAGE: 'message', WAITING: 'waiting', IDLE: 'idle' };

  const params = new URLSearchParams(location.search);
  const state = {
    count: params.get('agents') === '8' ? 8 : 3,
    tabsMode: params.get('tabs') || 'auto',
    active: params.get('view') || 'agent007',
    theme: params.get('theme') || 'dark',
  };
  document.documentElement.dataset.theme = state.theme;
  document.documentElement.style.setProperty('--skyline', Sky.skyline());
  document.documentElement.style.setProperty('--moon', Sky.moon());

  const agents = () => ALL_AGENTS.slice(0, state.count);
  const jobsNeedingYou = () => agents().filter(a => a.state === 'MESSAGE').length;

  /* ---------- tab row ---------- */
  function tabHTML(t) {
    const on = state.active === t.id;
    const badge = t.badge ? `<span class="badge" aria-hidden="true">${t.badge}</span>` : '';
    return `<div class="tab tab-${t.kind}${on ? ' active' : ''} st-${t.state || 'board'}" role="tab" tabindex="${on ? 0 : -1}"
      aria-selected="${on}" data-id="${t.id}" title="${esc(t.tip)}" aria-label="${esc(t.name + ', ' + t.status)}"
      ${t.kind === 'agent' ? 'aria-haspopup="menu"' : ''}>
      <span class="art"><canvas aria-hidden="true"></canvas>${badge}</span>
      <span class="name">${esc(t.name)}</span>
    </div>`;
  }

  function tabList() {
    const need = jobsNeedingYou();
    const list = [
      { id: 'agent007', kind: 'main', name: 'Agent007', state: 'MESSAGE', ...ART.agent007,
        status: 'Needs you', tip: 'Agent007 · 1 question for you' },
      { id: 'jobs', kind: 'jobs', name: 'Jobs', art: 'board', jobs: agents().filter(a => a.state !== 'IDLE').length, badge: need,
        status: need ? `${need} need you` : 'Jobs board', tip: need ? `Jobs · ${need} need you` : 'Jobs' },
    ];
    for (const a of agents()) {
      list.push({ ...a, ...ART[a.id], kind: 'agent', status: STATE_LABEL[a.state],
        tip: `${a.name} · ${STATE_LABEL[a.state]}\n${a.project} · ${a.branch}\nRight-click to rename or close` });
    }
    return list;
  }

  function renderTabs() {
    const el = $('#tabs');
    const list = tabList();
    el.innerHTML = list.map(tabHTML).join('');
    el.querySelectorAll('.tab').forEach((tab, i) => {
      const t = list[i];
      OfficeArt.mount(tab.querySelector('canvas'), t.art === 'board' ? { kind: 'board', jobs: t.jobs } : t);
    });
    applyTabMode();
  }

  function applyTabMode() {
    const el = $('#tabs');
    el.classList.remove('compact');
    if (state.tabsMode === 'compact') el.classList.add('compact');
    else if (state.tabsMode === 'auto' && el.scrollWidth > el.clientWidth + 1) el.classList.add('compact');
    updateFade();
  }
  function updateFade() {
    const el = $('#tabs');
    const more = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    $('.tabs-wrap').classList.toggle('has-more', more);
  }

  /* ---------- right-click menu on an agent tab ---------- */
  const menu = $('#tab-menu');
  let menuFor = null;
  function openMenu(tab, x, y) {
    menuFor = tab.dataset.id;
    const a = ALL_AGENTS.find(v => v.id === menuFor);
    menu.querySelector('.menu-title').textContent = a.name;
    menu.hidden = false;
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + 'px';
    tab.classList.add('menu-open');
    menu.querySelector('[role="menuitem"]').focus({ preventScroll: true });
  }
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    const tab = $(`.tab[data-id="${menuFor}"]`);
    if (tab) { tab.classList.remove('menu-open'); tab.focus({ preventScroll: true }); }
  }
  function startRename(id) {
    const tab = $(`.tab[data-id="${id}"]`);
    if (!tab) return;
    const name = tab.querySelector('.name');
    tab.classList.add('renaming');
    name.contentEditable = 'true';
    name.focus();
    document.getSelection().selectAllChildren(name);
    let cancelled = false;
    const done = () => {
      name.contentEditable = 'false';
      const a = ALL_AGENTS.find(x => x.id === id);
      const v = name.textContent.trim().slice(0, 40);
      if (a && v && !cancelled) a.name = v;
      renderAll();
    };
    name.addEventListener('blur', done, { once: true });
    name.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') { ev.preventDefault(); name.blur(); }
      if (ev.key === 'Escape') { cancelled = true; name.blur(); }
    });
  }
  function closeAgent(id) {
    const i = ALL_AGENTS.findIndex(a => a.id === id);
    if (i >= 0) { ALL_AGENTS.splice(i, 1); state.count = Math.min(state.count, ALL_AGENTS.length); }
    if (state.active === id) state.active = 'agent007';
    renderAll();
  }
  menu.addEventListener('click', e => {
    const item = e.target.closest('[data-act]');
    if (!item) return;
    const id = menuFor;
    closeMenu();
    if (item.dataset.act === 'rename') startRename(id);
    if (item.dataset.act === 'close') closeAgent(id);
  });
  menu.addEventListener('keydown', e => {
    const items = [...menu.querySelectorAll('[role="menuitem"]')];
    const i = items.indexOf(document.activeElement);
    if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); }
  });
  document.addEventListener('pointerdown', e => { if (!menu.contains(e.target)) closeMenu(); });
  $('#tabs').addEventListener('scroll', closeMenu, { passive: true });

  /* ---------- header ---------- */
  function renderWhere() {
    const a = agents().find(x => x.id === state.active);
    const branchIcon = '<svg width="10" height="12" viewBox="0 0 10 12" aria-hidden="true"><circle cx="2.5" cy="2.5" r="1.5" stroke="currentColor" fill="none"/><circle cx="2.5" cy="9.5" r="1.5" stroke="currentColor" fill="none"/><circle cx="7.5" cy="4" r="1.5" stroke="currentColor" fill="none"/><path d="M2.5 4v4M7.5 5.5c0 2-5 1.5-5 2.5" stroke="currentColor" fill="none"/></svg>';
    let html;
    if (a) {
      html = `<button class="icon-btn" title="Rename ${esc(a.name)}" aria-label="Rename ${esc(a.name)}"><svg width="12" height="12" viewBox="0 0 12 12"><path d="M8.5 1.5l2 2L4 10H2V8z" stroke="currentColor" stroke-width="1.2" fill="none"/></svg></button>
        <strong>${esc(a.name)}</strong><span class="sep">/</span><span class="proj">${esc(a.project)}</span>
        <span class="branch" title="${esc(a.branch)}">${branchIcon}<span class="branch-text">${esc(a.branch)}</span></span>`;
    } else if (state.active === 'jobs') {
      html = '<strong>Jobs</strong>';
    } else {
      html = '<strong>Agent007</strong><span class="sep">/</span><span class="proj">all projects</span>';
    }
    $('#where').innerHTML = html;
  }

  /* ---------- Projects tree ---------- */
  function renderTree() {
    const groups = {};
    for (const a of agents()) (groups[a.project] = groups[a.project] || []).push(a);
    const activeAgent = agents().find(a => a.id === state.active);
    const openProject = activeAgent ? activeAgent.project : 'shop';
    const files = { shop: ['src/', 'test/', 'package.json', 'README.md'], 'notes-app': ['app/', 'lib/', 'package.json'], 'weather-api': ['server/', 'Dockerfile'] };
    const dot = p => `<span class="dot dot-${p}" aria-hidden="true"></span>`;
    let html = `<div class="row agent-row main-row${state.active === 'agent007' ? ' on' : ''}" data-id="agent007" role="treeitem">${dot('message')}<span>Agent007</span></div>`;
    for (const p of ['shop', 'notes-app', 'weather-api']) {
      if (!groups[p] && !files[p]) continue;
      const open = p === openProject;
      html += `<div class="row project-row" role="treeitem" aria-expanded="${open}"><svg class="chev${open ? ' open' : ''}" width="8" height="8" viewBox="0 0 8 8"><path d="M2 1l4 3-4 3" stroke="currentColor" stroke-width="1.2" fill="none"/></svg>${esc(p)}</div>`;
      for (const a of groups[p] || []) {
        html += `<div class="row agent-row${state.active === a.id ? ' on' : ''}" data-id="${a.id}" role="treeitem" title="${esc(a.branch)}">${dot(DOT[a.state])}<span>${esc(a.name)}</span><span class="dim">${esc(a.branch.replace('agent/', ''))}</span></div>`;
      }
      if (open) for (const f of files[p]) html += `<div class="row file-row" role="treeitem">${f.endsWith('/') ? '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 2.5h3l1 1h4v5H1z" stroke="currentColor" fill="none"/></svg>' : '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1h4l2 2v6H2z" stroke="currentColor" fill="none"/></svg>'}${esc(f)}</div>`;
    }
    $('#tree').innerHTML = html;
  }

  /* ---------- views ---------- */
  function chatView() {
    return `<div class="chat">
      <div class="chat-log" role="log" aria-label="Chat with Agent007">
        <div class="msg me"><p>Ship dark mode and fix the cart total</p><time>9:12</time></div>
        <div class="msg"><p>On it. Two jobs on the board: dark mode (Raven) and the cart total (Viper).</p><time>9:12</time></div>
        <div class="msg"><p>Cart total fix is merged (#58).</p><time>10:04</time></div>
        <div class="msg ask">
          <span class="q">Q1</span>
          <p>Dark mode needs a new icon set. Use the free one, or wait for custom art? I recommend the free set.</p>
          <div class="ask-actions">
            <button class="choice rec">Free set<span>recommended</span></button>
            <button class="choice">Wait for art</button>
            <button class="link-btn">Reply</button>
          </div>
          <time>10:31</time>
        </div>
      </div>
      <form class="composer" onsubmit="return false">
        <input type="text" placeholder="Message Agent007" aria-label="Message Agent007">
        <button class="icon-btn mic" type="button" title="Voice" aria-label="Voice input"><svg width="14" height="14" viewBox="0 0 14 14"><rect x="5" y="1.5" width="4" height="7" rx="2" stroke="currentColor" stroke-width="1.2" fill="none"/><path d="M3 7a4 4 0 0 0 8 0M7 11v2" stroke="currentColor" stroke-width="1.2" fill="none"/></svg></button>
        <button class="send" type="submit">Send</button>
      </form>
    </div>`;
  }

  function jobsView() {
    const card = (t, who, extra = '') => `<div class="card${extra}"><p>${esc(t)}</p>${who ? `<span class="who">${esc(who)}</span>` : ''}</div>`;
    const a = agents();
    const has = id => a.some(x => x.id === id);
    return `<div class="board">
      <div class="col"><h3>To do <span>2</span></h3>${card('Add a sitemap', '')}${card('Rotate the API keys', '')}</div>
      <div class="col"><h3>In progress <span>${a.filter(x => x.state !== 'IDLE').length}</span></h3>
        ${card('Dark mode', 'Raven', has('raven') ? ' needs' : '')}
        ${card('Fix cart total', 'Viper')}
        ${has('cipher') ? card('Coupon codes', 'Cipher') : ''}
        ${has('echo') ? card('Offline sync', 'Echo') : ''}
        ${has('mirage') ? card('Checkout copy', 'Mirage', ' needs') : ''}
        ${has('dagger') ? card('Export to PDF', 'Dagger') : ''}
      </div>
      <div class="col"><h3>Review <span>1</span></h3>${card('Search index', 'Onyx')}</div>
      <div class="col"><h3>Done <span>3</span></h3>${card('Login page', '')}${card('Order emails', '')}${card('Footer links', '')}</div>
    </div>`;
  }

  const TERM = {
    WORKING: a => [
      ['dim', `~/${a.project}/.worktrees/${a.id} (${a.branch})`],
      ['me', '> ' + ({ viper: 'Fix the cart total when a coupon is removed', cipher: 'Add coupon codes at checkout', echo: 'Keep notes in sync when offline', dagger: 'Export a note to PDF' }[a.id] || 'Keep going')],
      ['', ''],
      ['ok', '● Read src/cart/total.js'],
      ['ok', '● Edit src/cart/total.js (+12 −4)'],
      ['ok', '● Bash npm test -- cart'],
      ['dim', '  ✓ 41 passed'],
      ['', ''],
      ['work', '✻ Working… (2m 14s)'],
    ],
    MESSAGE: a => [
      ['dim', `~/${a.project}/.worktrees/${a.id} (${a.branch})`],
      ['me', '> ' + ({ raven: 'Add a dark mode toggle', mirage: 'Tighten the checkout copy' }[a.id] || 'Keep going')],
      ['', ''],
      ['ok', '● Edit src/theme.css (+88 −3)'],
      ['', ''],
      ['ask', '? Overwrite the existing icons folder?'],
      ['', '  ❯ 1. Yes'],
      ['', '    2. No, keep both'],
    ],
    IDLE: a => [
      ['dim', `~/${a.project}/.worktrees/${a.id} (${a.branch})`],
      ['ok', '● Pull request opened: #14'],
      ['', ''],
      ['dim', 'Done. Waiting for review.'],
      ['', ''],
      ['me', '> ▌'],
    ],
  };
  TERM.WAITING = a => [
    ['dim', `~/${a.project}/.worktrees/${a.id} (${a.branch})`],
    ['me', '> Keep notes in sync when offline'],
    ['', ''],
    ['ok', '● Edit app/sync/queue.js (+42 −7)'],
    ['ok', '● Bash npm test -- sync'],
    ['dim', '  ✓ 18 passed'],
    ['', ''],
    ['dim', 'Done. Anything else?'],
    ['me', '> ▌'],
  ];
  function termView(a) {
    return `<pre class="term" aria-label="${esc(a.name)} terminal">${TERM[a.state](a).map(([c, t]) => `<span class="t-${c || 'x'}">${esc(t)}</span>`).join('\n')}</pre>`;
  }

  function renderView() {
    const a = agents().find(x => x.id === state.active);
    if (!a && state.active !== 'jobs') state.active = 'agent007';
    $('#viewport').innerHTML = a ? termView(a) : state.active === 'jobs' ? jobsView() : chatView();
    $('#viewport').dataset.kind = a ? 'term' : state.active;
  }

  function renderAll() { renderTabs(); renderWhere(); renderTree(); renderView(); }

  /* ---------- interaction ---------- */
  function select(id) {
    state.active = id;
    renderAll();
    const tab = $(`.tab[data-id="${id}"]`);
    if (tab) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    document.body.dataset.view = 'main';
    syncPhoneNav();
  }

  $('#tabs').addEventListener('click', e => {
    const tab = e.target.closest('.tab');
    if (tab && !tab.classList.contains('renaming')) select(tab.dataset.id);
  });
  // Right-click (long-press on a phone; Shift+F10 or the menu key from the keyboard)
  $('#tabs').addEventListener('contextmenu', e => {
    const tab = e.target.closest('.tab-agent');
    if (!tab) return;
    e.preventDefault();
    if (e.clientX || e.clientY) openMenu(tab, e.clientX, e.clientY);
    else { const r = tab.getBoundingClientRect(); openMenu(tab, r.left + 8, r.bottom - 8); }
  });
  $('#tabs').addEventListener('keydown', e => {
    if (e.target.isContentEditable) return;
    if (e.key === 'F2') { const t = e.target.closest('.tab-agent'); if (t) { e.preventDefault(); startRename(t.dataset.id); } return; }
    const tabs = [...document.querySelectorAll('.tab')];
    const i = tabs.indexOf(e.target.closest('.tab'));
    if (i < 0) return;
    let n = -1;
    if (e.key === 'ArrowRight') n = Math.min(i + 1, tabs.length - 1);
    if (e.key === 'ArrowLeft') n = Math.max(i - 1, 0);
    if (n >= 0) { e.preventDefault(); select(tabs[n].dataset.id); $(`.tab[data-id="${tabs[n].dataset.id}"]`).focus(); }
  });
  $('#tabs').addEventListener('scroll', updateFade, { passive: true });
  $('#tabs').addEventListener('wheel', e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('#tabs').scrollLeft += e.deltaY; e.preventDefault(); }
  }, { passive: false });

  $('#tree').addEventListener('click', e => {
    const row = e.target.closest('.agent-row');
    if (row) select(row.dataset.id);
  });

  $('#btn-theme').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = state.theme;
  });

  function syncPhoneNav() {
    document.querySelectorAll('.phone-nav button').forEach(b => b.classList.toggle('on', b.dataset.go === document.body.dataset.view));
  }
  document.querySelectorAll('.phone-nav button').forEach(b => b.addEventListener('click', () => {
    document.body.dataset.view = b.dataset.go; syncPhoneNav(); applyTabMode();
  }));

  const ctlAgents = $('#ctl-agents'), ctlTabs = $('#ctl-tabs');
  ctlAgents.value = String(state.count);
  ctlTabs.value = state.tabsMode;
  ctlAgents.addEventListener('change', () => { state.count = +ctlAgents.value; renderAll(); });
  ctlTabs.addEventListener('change', () => { state.tabsMode = ctlTabs.value; applyTabMode(); });
  if (params.get('ctl') === 'hide') $('#mock-ctl').hidden = true;

  window.addEventListener('resize', applyTabMode);
  renderAll();
  if (params.get('menu')) {
    const tab = $(`.tab[data-id="${params.get('menu')}"]`);
    if (tab) { const r = tab.getBoundingClientRect(); openMenu(tab, r.left + 12, r.bottom + 4); }
  }
  if (params.get('rename')) startRename(params.get('rename'));
  if (params.get('scroll')) {
    const el = $('#tabs');
    el.scrollLeft = params.get('scroll') === 'end' ? el.scrollWidth : +params.get('scroll');
    updateFade();
  }
})();
