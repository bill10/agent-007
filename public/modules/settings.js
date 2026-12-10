// The Settings panel behind the gear in the terminal header. "Accounts" is
// the server's last scan of installed agent CLIs and their login folders (GET
// /api/agent-accounts; Refresh rescans with POST): account.js lists the
// logins, and below them each CLI gets one line with its version, path and
// Update. "Telegram" shows the connected chat, with Change. "Voice" says
// whether whisper.cpp and Kokoro are set up on the computer running Agent 007
// (one line each on how when not) and picks Kokoro's voice and speed for this
// browser (Read aloud and Talk to Agent007). On top, this copy's version and,
// when npm has a newer one, Update.

import { authHeaders, showLogin, escapeHtml } from './auth.js';
import { send } from './ws.js';
import { loadVoiceState, voiceState, savedVoice, setVoice, savedSpeed, setSpeed, toggleSpeak, speakingMessage, readAloudProblem, onReadAloudChange } from './readaloud.js';
import { setScan, homeOf, tilde } from './account.js';
import { agents } from './state.js';
import { loadOffice } from './office-settings.js';

// The two Agent007 and the board run on: named even when missing, with where
// to get them (server/command-path.js has the same hints).
const WANTED = {
  claude: 'Install Claude Code: https://docs.anthropic.com/en/docs/claude-code/setup',
  codex: 'Install Codex: npm install -g @openai/codex',
};

// One line per agent CLI: its name, version and path, and for Claude Code and
// Codex (GET /api/cli-updates, server/cli-update.js, the owner's pages only)
// Update when npm has a newer one, which runs the CLI's own `<cli> update`.
// Running agents keep the old one until their next Restart, so it says so.
const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
export const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
const RESTART_NOTE = 'Running agents pick it up on their next Restart.';
export function renderClis(agents, updates = {}) {
  const home = homeOf(agents);
  const lines = agents.map(a => {
    const name = CLI_NAMES[a.cli] || a.cli, u = updates[a.cli] || {};
    const bits = [`<span class="settings-version-name">${escapeHtml(name)}</span> ${escapeHtml(u.version || a.version || '(version unknown)')}`,
      `<span class="settings-path" title="${escapeHtml(a.path)}">${escapeHtml(tilde(a.path, home))}</span>`];
    const more = [];
    if (u.updating) bits.push('Updating…');
    else if (u.finished?.code === 0) more.push(`<div class="settings-version-new">Updated. ${RESTART_NOTE}</div>`);
    else if (u.finished) {
      more.push('<div>The update failed:</div>', `<div class="settings-version-error">${escapeHtml(u.finished.log || 'It stopped without saying why.')}</div>`,
        `<div>Run it in a terminal instead: <code>${escapeHtml(a.cli)} update</code></div>`);
    } else if (u.latest && u.version && newer(u.latest, u.version)) {
      bits.push(`<button type="button" class="settings-link" data-cli-update="${escapeHtml(a.cli)}" title="Runs ${escapeHtml(a.cli)} update. ${RESTART_NOTE}" aria-label="Update ${escapeHtml(name)} to ${escapeHtml(u.latest)}">Update to ${escapeHtml(u.latest)}</button>`);
    }
    return `<div class="settings-cli"><div>${bits.join(' · ')}</div>${more.join('')}</div>`;
  });
  // The two Agent007 and the board run on: named even when missing, with where
  // to get them (server/command-path.js has the same hints).
  for (const [cli, hint] of Object.entries(WANTED)) {
    if (!agents.some(a => a.cli === cli)) lines.push(`<div class="settings-cli"><div><span class="settings-version-name">${CLI_NAMES[cli]}</span> · <span class="settings-status out">not installed</span></div><div class="settings-path">${escapeHtml(hint)}, then restart Agent 007</div></div>`);
  }
  return `${agents.length ? '' : '<p class="settings-empty">No agent CLIs found on the PATH.</p>'}${lines.join('')}`;
}

// "Agent007": the CLI it runs on and the switch to the other, a handover
// file then a fresh conversation there (docs/AGENT007.md, "Claude Code or
// Codex"; server/ws.js billion-switch). Hidden while Agent007 is not running
// on a known CLI. Repainted with the explorer, on every agent change.
export function renderBillionSettings() {
  const box = document.getElementById('billion-settings');
  if (!box) return;
  const kind = [...agents.values()].find(a => a.isBillion)?.agent;
  box.hidden = kind !== 'claude' && kind !== 'codex';
  if (box.hidden) { delete box.dataset.kind; box.replaceChildren(); return; }
  const [now, other, to] = kind === 'codex' ? ['Codex', 'Claude Code', 'claude'] : ['Claude Code', 'Codex', 'codex'];
  if (box.dataset.kind === kind) return;   // unchanged: keep the button (and its focus)
  box.dataset.kind = kind;
  box.innerHTML = `<div class="settings-section-head"><h2>Agent007</h2></div>
    <div class="billion-settings-row"><span>Agent007 runs on <strong class="settings-version-name">${now}</strong></span>
    <button type="button" class="settings-refresh" id="billion-switch">Switch to ${other}</button></div>
    <p class="settings-dim billion-settings-note">Switching stops Agent007, writes the end of its conversation to HANDOVER.md, and starts ${other} on a new conversation that reads STATE.md and HANDOVER.md first.</p>`;
  box.querySelector('#billion-switch').onclick = () => {
    if (confirm(`Switch Agent007 to ${other}?\n\nIt stops, the end of its conversation goes into HANDOVER.md, and ${other} starts a new conversation that reads STATE.md and HANDOVER.md first.`)) {
      send({ type: 'billion-switch', agent: to });
    }
  };
}

// The Telegram line (server/owner.js telegramPayload): the connected chat and
// "Change", which forgets it so the next message to the bot is offered in the
// Agent007 tab; or, with none, how to connect one.
export function renderTelegramSettings(state) {
  const box = document.getElementById('telegram-settings');
  if (!box) return;
  box.hidden = false;
  const chat = state.chat;
  const line = !state.on ? 'Off. Put a bot token from @BotFather in ~/.agent-007/.env as TELEGRAM_BOT_TOKEN (agent007 init creates that file) and restart.'
    : !chat ? 'Not connected. 1. Message your bot, or add it to your group. 2. Press "Use this chat" in the Agent007 tab.'
    : `Connected to ${chat.name ? `${chat.name} (chat ${chat.chatId})` : `chat ${chat.chatId}`}${chat.fromEnv ? ', set by TELEGRAM_CHAT_ID' : ''}.`;
  box.innerHTML = `<div class="settings-section-head"><h2>Telegram</h2></div><p class="settings-telegram"></p>`;
  const p = box.querySelector('.settings-telegram');
  p.textContent = line;
  if (chat && !chat.fromEnv) {
    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'settings-refresh';
    change.textContent = 'Change';
    change.title = 'Forget this chat; the next chat to message the bot is offered in the Agent007 tab';
    change.onclick = () => send({ type: 'telegram-forget' });
    box.querySelector('.settings-section-head').appendChild(change);
  }
}

// "Voice": one line on what is set up (or, for each missing half, the line
// that says how), then Kokoro's voice and speed for this browser and a sample.
const SAMPLE_ID = '__voice-sample__';
const SAMPLE_TEXT = 'Hi, I am Agent007. This is how I will sound when I read to you and talk with you.';
const speedLabel = (n) => `${n}×`;
// Both halves missing: one sentence, the setup command once. Each line is
// "<What> needs <thing> on the computer running Agent 007: run `...` there."
// from the server; anything else is shown as it came.
export function joinMissing(lines) {
  if (lines.length < 2) return lines.join(' ');
  const parts = lines.map(l => l.match(/^(.+?) on the computer running Agent 007: (.+)$/));
  if (parts.some(m => !m) || parts[0][2] !== parts[1][2]) return lines.join(' ');
  const second = parts[1][1].charAt(0).toLowerCase() + parts[1][1].slice(1);
  return `${parts[0][1]}, and ${second}, on the computer running Agent 007: ${parts[0][2]}`;
}

export function renderVoiceSettings(state = voiceState()) {
  const box = document.getElementById('voice-settings');
  const line = document.getElementById('voice-setup-line');
  const controls = document.getElementById('voice-controls');
  if (!box || !line || !controls) return;
  box.hidden = !state;
  if (!state) return;
  const missing = [state.sttMissing, state.ttsMissing].filter(Boolean);
  const problem = readAloudProblem();
  line.textContent = missing.length ? joinMissing(missing)
    : problem || `Heard by whisper.cpp and spoken by ${state.ttsModel || 'Kokoro-82M'}, both on the computer running Agent 007.`;
  line.classList.toggle('settings-voice-missing', missing.length > 0 || !!problem);
  controls.hidden = !state.tts;
  if (!state.tts) return;
  const pick = document.getElementById('voice-pick');
  const speed = document.getElementById('voice-speed');
  const sample = document.getElementById('voice-sample');
  const voices = Array.isArray(state.voices) ? state.voices : [];
  const speeds = Array.isArray(state.speeds) ? state.speeds : [];
  const key = `${voices.map(v => v.id).join('|')}#${speeds.join('|')}#${state.defaultVoice}#${state.defaultSpeed}`;
  if (pick.dataset.key !== key) {
    pick.dataset.key = key;
    const byId = Object.fromEntries(voices.map(v => [v.id, v]));
    const option = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
    const describe = (v) => `${v.name} · ${v.accent} ${v.gender}`;
    pick.replaceChildren(
      option('', `Default · ${byId[state.defaultVoice]?.name || state.defaultVoice}`),
      ...voices.map(v => option(v.id, describe(v))),
    );
    speed.replaceChildren(
      option('', `Default · ${speedLabel(state.defaultSpeed)}`),
      ...speeds.map(n => option(String(n), speedLabel(n))),
    );
    pick.onchange = () => setVoice(pick.value);
    speed.onchange = () => setSpeed(Number(speed.value) || null);
    sample.onclick = () => toggleSpeak(SAMPLE_ID, SAMPLE_TEXT);
  }
  const voice = savedVoice();
  pick.value = voices.some(v => v.id === voice) ? voice : '';
  const sp = savedSpeed();
  speed.value = speeds.includes(sp) ? String(sp) : '';
  const playing = speakingMessage() === SAMPLE_ID;
  sample.textContent = playing ? 'Stop' : 'Play sample';
  sample.setAttribute('aria-pressed', String(playing));
}

// One skill store (GET /api/skill-store, server/skill-store.js): the last
// sync, or, while it is being turned on, what turning it on would do with
// Turn on and Cancel. Turning it on always shows that dry run first.
export function renderSkillStore(view) {
  if (view.error) return `<div class="account-error">${escapeHtml(view.error)}</div>`;
  if (view.preview) {
    return `<div><span class="settings-dim">Dry run, nothing changed yet:</span> ${escapeHtml(view.preview.summary)}</div>`
      + '<div class="settings-dim">Every folder it replaces goes to ~/.agent-007/skill-backup first.</div>'
      + '<div class="skill-store-actions"><button type="button" class="settings-refresh settings-primary" data-store="confirm">Turn on</button>'
      + '<button type="button" class="settings-refresh" data-store="cancel">Cancel</button></div>';
  }
  if (!view.last) return view.enabled ? '<div>No sync yet.</div>' : '';
  const when = new Date(view.last.at);
  return `<div><span class="settings-dim">Last sync${Number.isNaN(when.getTime()) ? '' : ` ${escapeHtml(when.toLocaleString())}`}:</span> ${escapeHtml(view.summary)}</div>`
    + (view.last.backup ? `<div class="settings-dim" title="${escapeHtml(view.last.backup)}">Backup: ${escapeHtml(tilde(view.last.backup, view.home))}</div>` : '');
}

// The version line (GET /api/update, server/self-update.js) and where an
// update started from it has got to. step: null, 'updating', 'restarting',
// 'done' or 'failed'. check: null, 'checking' or 'checked' (the Check for updates button).
const UPDATE_CMD = 'agent007 update';
export function renderVersion(info, step = null, check = null) {
  const lines = [`<div><span class="settings-version-name">Agent 007</span> ${escapeHtml(info.version)}</div>`];
  // Who Cloudflare Access let in (server/proxy.js): its header, not verified here.
  if (info.accessEmail) lines.push(`<div class="settings-dim">Signed in through Cloudflare Access as ${escapeHtml(info.accessEmail)}</div>`);
  if (step === 'done') {
    lines.push(`<div class="settings-version-new">Updated to ${escapeHtml(info.version)}. Reload the page to use it.</div>`,
      '<button type="button" class="settings-refresh" data-update="reload">Reload</button>');
  } else if (step === 'failed') {
    const log = info.finished?.log || 'The update stopped without saying why.';
    lines.push('<div>The update failed:</div>', `<div class="settings-version-error">${escapeHtml(log)}</div>`,
      `<div>Run it in a terminal instead: <code>${UPDATE_CMD}</code></div>`);
  } else if (step === 'restarting') {
    lines.push('<div>Restarting…</div>');
  } else if (step === 'updating') {
    const n = info.updating?.waiting;
    lines.push(`<div>${n ? `Waiting for ${n} busy worker${n === 1 ? '' : 's'}…` : 'Updating…'}</div>`);
  } else if (info.finished?.code === 0) {
    lines.push(`<div>${escapeHtml(info.finished.log.split('\n').at(-1) || 'Up to date.')}</div>`);
  } else if (info.kind === 'npx') {
    lines.push('<div class="settings-dim">npx runs the latest each start.</div>');
  }
  if (!step && info.kind !== 'npx') {
    if (check === 'checked' && info.checkFailed) lines.push('<div class="settings-version-error">The check failed: could not reach the npm registry.</div>');
    if (info.latest) {
      lines.push(`<div class="settings-version-new">Version ${escapeHtml(info.latest)} is available · <button type="button" class="settings-link" data-update="notes" aria-haspopup="dialog">What’s new</button></div>`,
        `<button type="button" class="settings-refresh settings-primary" data-update="start" title="Runs ${UPDATE_CMD}: ${info.kind === 'checkout' ? 'git pull' : 'npm install -g'}, then a restart once busy workers finish">Update</button>`);
    } else if (check === 'checked') {
      if (!info.checkFailed) lines.push(`<div>Up to date (version ${escapeHtml(info.version)})</div>`);
    }
    if (check === 'checking') lines.push('<div class="settings-dim">Checking…</div>');
    else lines.push('<button type="button" class="settings-refresh" data-update="check">Check for updates</button>');
  }
  return lines.join('');
}

// The CHANGELOG's markdown, as much of it as it uses: ## and ### headings,
// lists one level deep, paragraphs, **bold**, `code` and [links](https://…).
const inline = (t) => escapeHtml(t)
  .replace(/`([^`]+)`/g, '<code>$1</code>')
  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)"]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
export function renderNotes(md) {
  const out = [];
  let depth = 0; // open <ul>s
  let text = null; // the open item's or paragraph's lines, inlined together so **bold** may wrap
  let para = false;
  const flush = () => {
    if (text !== null) out.push(para ? `<p>${inline(text)}</p>` : inline(text));
    text = null;
  };
  const closeTo = (d) => { flush(); while (depth > d) { out.push('</li></ul>'); depth--; } };
  for (const line of md.split('\n')) {
    const item = line.match(/^(\s*)[-*] (.*)/);
    const head = line.match(/^(##+) (.*)/);
    if (item) {
      flush();
      const d = item[1].length >= 2 ? 2 : 1;
      if (d > depth) { out.push('<ul>'.repeat(d - depth)); depth = d; } else { closeTo(d); out.push('</li>'); }
      out.push('<li>');
      text = item[2];
      para = false;
    } else if (head) {
      closeTo(0);
      const tag = head[1].length === 2 ? 'h3' : 'h4';
      // "[0.58.0.0] - 2026-10-07": the version, then its date dimmed.
      const [, ver, date] = head[2].match(/^\[([^\]]+)\](?: - (.*))?$/) || [];
      out.push(ver ? `<${tag}>${escapeHtml(ver)}${date ? ` <span class="settings-dim">${escapeHtml(date)}</span>` : ''}</${tag}>` : `<${tag}>${inline(head[2])}</${tag}>`);
    } else if (line.trim()) {
      if (text !== null) text += ` ${line.trim()}`;
      else { text = line.trim(); para = !depth; }
    } else closeTo(0);
  }
  closeTo(0);
  return out.join('');
}

// The What's new window: GET /api/update/changelog, rendered.
export function renderNotesBody(data) {
  if (!data || data.error) {
    const url = data?.url || 'https://github.com/bill10/agent-007/blob/main/CHANGELOG.md';
    return `<p>${escapeHtml(data?.error || 'Could not load the release notes.')}</p><p><a href="${escapeHtml(url)}" target="_blank" rel="noopener">Read the CHANGELOG on GitHub</a></p>`;
  }
  return data.notes ? renderNotes(data.notes) : '<p>No release notes between these versions.</p>';
}

export function setupSettings() {
  const btn = document.getElementById('settings-btn');
  const panel = document.getElementById('settings-panel');
  const list = document.getElementById('settings-agents');
  const refresh = document.getElementById('settings-refresh');

  // The CLI lines, from the last scan and the last update check.
  let agents = null;
  let updates = {};
  const renderList = () => {
    if (!agents) return;
    list.innerHTML = renderClis(agents, updates);
    for (const b of list.querySelectorAll('[data-cli-update]')) b.onclick = () => updateCli(b.dataset.cliUpdate, b);
  };
  async function load(method = 'GET') {
    refresh.disabled = true;
    refresh.textContent = method === 'POST' ? 'Scanning…' : 'Refresh';
    try {
      const resp = await fetch('/api/agent-accounts', { method, headers: authHeaders() });
      if (resp.status === 401) return showLogin();
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      agents = (await resp.json()).agents;
      setScan(agents);
      renderList();
    } catch (err) {
      list.innerHTML = `<p class="settings-empty">Could not load: ${escapeHtml(err.message)}</p>`;
    } finally {
      refresh.disabled = false;
      refresh.textContent = 'Refresh';
    }
  }

  const place = () => {
    const r = btn.getBoundingClientRect();
    panel.style.top = `${r.bottom + 6}px`;
    // Right edge under the gear, but never off either side of a narrow screen.
    panel.style.left = `${Math.max(8, Math.min(r.right, window.innerWidth - 8) - panel.offsetWidth)}px`;
  };
  const loadStore = () => storeCall('/api/skill-store');
  const open = (show) => {
    panel.hidden = !show;
    btn.setAttribute('aria-expanded', String(show));
    if (show) { renderVoiceSettings(); place(); load(); loadStore(); loadOffice(); loadVoiceState(true); }
  };
  onReadAloudChange(() => renderVoiceSettings());
  loadVoiceState();

  // Version and Update. Polled every 2s while an update runs: the server
  // going away is the restart, and its coming back the end of it.
  const box = document.getElementById('settings-version');
  let step = null;
  let polling = false;
  async function loadVersion(fresh = false) {
    let resp;
    try { resp = await fetch(fresh ? '/api/update?fresh=1' : '/api/update', { headers: authHeaders() }); } catch { resp = null; }
    if (resp?.status === 403) { box.hidden = true; return null; }
    if (!resp?.ok) return null;
    const info = await resp.json();
    box.hidden = false;
    btn.classList.toggle('has-update', Boolean(info.latest) && info.kind !== 'npx');
    return info;
  }
  const show = (info) => {
    box.innerHTML = renderVersion(info, step, check);
    const chk = box.querySelector('[data-update="check"]');
    if (chk) chk.onclick = checkNow;
    const start = box.querySelector('[data-update="start"]');
    if (start) start.onclick = update;
    const notes = box.querySelector('[data-update="notes"]');
    if (notes) notes.onclick = showNotes;
    const reload = box.querySelector('[data-update="reload"]');
    if (reload) reload.onclick = () => location.reload();
  };
  let last = null;
  let check = null;
  async function checkNow() {
    check = 'checking';
    show(last);
    const info = await loadVersion(true);
    check = 'checked';
    show(last = info || { ...last, checkFailed: true });
  }
  async function refreshVersion() {
    const info = await loadVersion();
    if (!info) return;
    // Started from another window: follow it here too.
    if (info.updating && !step) step = 'updating';
    show(last = info);
    if (step === 'updating') poll();
  }
  async function poll() {
    if (polling) return;
    polling = true;
    const before = last?.version;
    while (step === 'updating' || step === 'restarting') {
      await new Promise(r => setTimeout(r, 2000));
      const info = await loadVersion();
      if (!info) { step = 'restarting'; if (last) show(last); continue; }
      last = info;
      if (info.finished) step = info.finished.code === 0 ? null : 'failed';
      else if (step === 'restarting' || info.version !== before) step = 'done';
      show(info);
    }
    polling = false;
  }
  async function update() {
    step = 'updating';
    show(last);
    try {
      const resp = await fetch('/api/update', { method: 'POST', headers: authHeaders() });
      if (!resp.ok) throw new Error((await resp.json().catch(() => ({}))).error || `HTTP ${resp.status}`);
    } catch (err) {
      step = 'failed';
      show({ ...last, finished: { code: 1, log: err.message } });
      return;
    }
    poll();
  }
  refreshVersion();

  // The agent CLIs' Update, polled every 2s while one runs.
  let cliPolling = false;
  async function loadCli() {
    let resp;
    try { resp = await fetch('/api/cli-updates', { headers: authHeaders() }); } catch { resp = null; }
    updates = resp?.ok ? await resp.json() : {};
    renderList();
    return resp?.ok ? updates : null;
  }
  async function pollCli() {
    if (cliPolling) return;
    cliPolling = true;
    for (;;) {
      await new Promise(r => setTimeout(r, 2000));
      const updates = await loadCli();
      if (!updates || !Object.values(updates).some(u => u.updating)) break;
    }
    cliPolling = false;
    await load('POST');   // rescan, so Accounts shows the new version
    loadCli();
  }
  async function updateCli(cli, b) {
    b.disabled = true;
    b.textContent = 'Updating…';
    const resp = await fetch(`/api/cli-updates/${encodeURIComponent(cli)}`, { method: 'POST', headers: authHeaders() }).catch(() => null);
    if (!resp?.ok) {
      const err = (await resp?.json().catch(() => ({})))?.error || 'Could not start the update.';
      b.insertAdjacentHTML('afterend', `<div class="settings-version-error">${escapeHtml(err)}</div>`);
      b.disabled = false;
      b.textContent = 'Update';
      return;
    }
    pollCli();
  }
  loadCli().then(u => { if (u && Object.values(u).some(x => x.updating)) pollCli(); });

  // One skill store: the switch, a dry run before it goes on, the last sync.
  const storeBox = document.getElementById('skill-store-settings');
  const storeOn = document.getElementById('skill-store-on');
  const storeBody = document.getElementById('skill-store-body');
  let storeHtml = null;
  const showStore = (view) => {
    storeOn.checked = !!view.enabled;
    storeOn.disabled = false;
    // Unchanged on a reopen, so the live region does not read it out again.
    const html = renderSkillStore(view);
    if (html !== storeHtml) storeBody.innerHTML = storeHtml = html;
    for (const b of storeBody.querySelectorAll('button')) b.disabled = false;
    const confirmBtn = storeBody.querySelector('[data-store="confirm"]');
    if (confirmBtn) { confirmBtn.onclick = async () => { await storeCall('/api/skill-store', { enabled: true }); storeOn.focus(); }; confirmBtn.focus(); }
    const cancel = storeBody.querySelector('[data-store="cancel"]');
    if (cancel) cancel.onclick = () => { showStore({ ...view, preview: null }); storeOn.focus(); };
  };
  async function storeCall(url, body) {
    storeOn.disabled = true;
    for (const b of storeBody.querySelectorAll('button')) b.disabled = true;
    let resp;
    try { resp = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }); } catch { resp = null; }
    if (resp?.status === 403) { storeBox.hidden = true; return; }
    storeBox.hidden = false;
    const data = await resp?.json().catch(() => null);
    showStore(resp?.ok && data ? data : { enabled: storeOn.checked, error: data?.error || 'Could not reach the server.' });
  }
  storeOn.onchange = () => {
    if (storeOn.checked) { storeOn.checked = false; storeCall('/api/skill-store/preview', {}); }
    else storeCall('/api/skill-store', { enabled: false });
  };

  // What's new: a modal <dialog>, so Esc closes it and the page behind is inert.
  const dlg = document.getElementById('whats-new');
  const dlgBody = document.getElementById('whats-new-body');
  let notesSeq = 0; // a slow earlier fetch must not overwrite a newer one
  async function showNotes() {
    const seq = ++notesSeq;
    const sub = document.getElementById('whats-new-sub');
    const dlgUpdate = dlg.querySelector('[data-update]');
    // Update only while there is one to run and none is running already.
    const label = (d) => { sub.textContent = d?.latest ? `${d.version} → ${d.latest}` : ''; dlgUpdate.hidden = !d?.latest || Boolean(step); };
    label(last);
    dlgBody.innerHTML = '<p class="settings-dim">Loading…</p>';
    dlgBody.setAttribute('aria-busy', 'true');
    dlg.showModal();
    let data = null;
    try {
      const resp = await fetch('/api/update/changelog', { headers: authHeaders() });
      if (resp.ok) data = await resp.json();
    } catch {}
    if (seq !== notesSeq) return;
    if (data) label(data); // the server's answer, in case npm moved on since the panel loaded
    dlgBody.innerHTML = renderNotesBody(data);
    dlgBody.removeAttribute('aria-busy');
    dlgBody.scrollTop = 0;
  }
  // A click on the backdrop lands on the <dialog> itself, outside its inner box.
  // Only a press that also started there: a text selection dragged out of the notes is not a click outside.
  let downOnBackdrop = false;
  dlg.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === dlg; });
  dlg.addEventListener('click', (e) => { if (e.target === dlg && downOnBackdrop) dlg.close(); });
  dlg.querySelector('[data-close]').onclick = () => dlg.close();
  dlg.querySelector('[data-update]').onclick = () => { dlg.close(); update(); };
  // Back to What's new, or to Update/Reload if a re-render took it away.
  dlg.addEventListener('close', () => (box.querySelector('[data-update="notes"]') || box.querySelector('button') || btn).focus());

  btn.onclick = () => {
    if (panel.hidden && step !== 'updating' && step !== 'restarting') {
      if (step === 'failed') step = null;
      check = null;
      refreshVersion();
    }
    open(panel.hidden);
  };
  refresh.onclick = () => load('POST');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !panel.hidden && !dlg.open) { open(false); btn.focus(); } });
  document.addEventListener('mousedown', (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) open(false); });
  window.addEventListener('resize', () => { if (!panel.hidden) place(); });
}
