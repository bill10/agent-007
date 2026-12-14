// The Settings panel behind the gear in the terminal header. Every setting is a
// short label and its control; what needs explaining sits behind an (i)
// (info.js). "Updates" is this copy first (GET /api/update), then each agent CLI
// (the server's last scan, GET /api/agent-accounts, with GET /api/cli-updates);
// Check looks again for all of them. "Accounts" is the CLI Agent007 runs
// on, with the switch to the other, over account.js's list of logins from the same
// scan, which the CLIs rotate through; Refresh rescans. "Voice" is
// Kokoro's voice and speed for this browser (and what is not set up yet on the
// computer running Agent 007), "Telegram" the connected chat, "Office"
// office-settings.js, "Skills" the one skill store.

import { authHeaders, showLogin, escapeHtml } from './auth.js';
import { send } from './ws.js';
import { loadVoiceState, voiceState, savedVoice, setVoice, savedSpeed, setSpeed, toggleSpeak, speakingMessage, readAloudProblem, onReadAloudChange } from './readaloud.js';
import { setScan, homeOf, tilde, renderRunningLogin, setRunningCli } from './account.js';
import { agents } from './state.js';
import { loadOffice } from './office-settings.js';
import { infoHtml, setupInfo } from './info.js';

// The two Agent007 and the board run on: named even when missing, with where
// to get them (server/command-path.js has the same hints).
const WANTED = {
  claude: 'Install Claude Code: https://docs.anthropic.com/en/docs/claude-code/setup',
  codex: 'Install Codex: npm install -g @openai/codex',
};

// One row per agent CLI under the app's own: its name and version, and for
// Claude Code and Codex (GET /api/cli-updates, server/cli-update.js, the
// owner's pages only) Update when npm has a newer one, which runs the CLI's own
// `<cli> update`. Running agents keep the old one until their next Restart.
const newer = (a, b) => {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
export const CLI_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI' };
// An update row: what, its version, and on the right what can be done or is going on.
const updateRow = (cls, name, version, act, note = '') => `<div class="update-row ${cls}">${name ? `<span class="settings-version-name">${escapeHtml(name)}</span>` : ''}`
  + `<span class="update-version">${version}</span><span class="update-act">${act}</span>${note ? `<div class="update-note">${note}</div>` : ''}</div>`;
const CHECK_FAILED = '<div class="settings-version-error">Could not reach the npm registry. Try again.</div>';
const failedNote = (log, cmd) => `<div class="settings-version-error">${escapeHtml(log || 'It stopped without saying why.')}</div><div>Run <code>${escapeHtml(cmd)}</code> in a terminal instead.</div>`;

export function renderClis(agents, updates = {}) {
  const rows = agents.map(a => {
    const name = CLI_NAMES[a.cli] || a.cli, u = updates[a.cli] || {};
    let act = '', note = '';
    if (u.updating) act = 'Updating…';
    else if (u.finished?.code === 0) act = 'Updated · Restart agents to use it';
    else if (u.finished) { act = '<span class="settings-status out">Update failed</span>'; note = failedNote(u.finished.log, `${a.cli} update`); }
    else if (u.latest && u.version && newer(u.latest, u.version)) {
      act = `<button type="button" class="settings-refresh" data-cli-update="${escapeHtml(a.cli)}" aria-label="Update ${escapeHtml(name)} to ${escapeHtml(u.latest)}">Update to ${escapeHtml(u.latest)}</button>`;
    } else if (u.latest && u.version && !u.checkFailed) act = 'Up to date';
    if (u.checkFailed && !note) note = CHECK_FAILED;
    return updateRow('settings-cli', name, escapeHtml(u.version || a.version || 'version unknown'), act, note);
  });
  for (const [cli, hint] of Object.entries(WANTED)) {
    if (!agents.some(a => a.cli === cli)) rows.push(updateRow('settings-cli', CLI_NAMES[cli], '', `<span class="settings-status out">Not installed</span>${infoHtml(`installing ${CLI_NAMES[cli]}`, `${escapeHtml(hint)}, then restart Agent 007.`)}`));
  }
  return rows.join('');
}
// Where each CLI is installed, for the section's (i).
export function renderCliPaths(agents) {
  const home = homeOf(agents);
  return agents.map(a => `<span>${escapeHtml(CLI_NAMES[a.cli] || a.cli)}: ${escapeHtml(tilde(a.path, home))}</span>`).join('');
}

// The first row of "Accounts": the CLI it runs on, that CLI's
// active login (account.js) and the switch to the other CLI, a handover
// file then a fresh conversation there (docs/AGENT007.md, "Claude Code or
// Codex"; server/ws.js billion-switch). Hidden while Agent007 is not running
// on a known CLI. Repainted with the explorer, on every agent change.
export function renderBillionSettings() {
  const box = document.getElementById('billion-settings');
  if (!box) return;
  const kind = [...agents.values()].find(a => a.isBillion)?.agent;
  box.hidden = kind !== 'claude' && kind !== 'codex';
  setRunningCli(box.hidden ? null : kind);
  if (box.hidden) { delete box.dataset.kind; box.replaceChildren(); return; }
  const [now, other, to] = kind === 'codex' ? ['Codex', 'Claude Code', 'claude'] : ['Claude Code', 'Codex', 'codex'];
  if (box.dataset.kind === kind) return;   // unchanged: keep the button (and its focus)
  box.dataset.kind = kind;
  box.innerHTML = `<div><div>Agent007 runs on <span class="agent007-cli"><strong class="settings-version-name">${now}</strong>${infoHtml('switching', `Switching stops Agent007, writes the end of its conversation to HANDOVER.md, and starts ${other} on a new conversation that reads STATE.md and HANDOVER.md first.`)}</span></div>
    <div class="agent007-login" id="billion-login" hidden></div></div>
    <button type="button" class="settings-refresh" id="billion-switch">Switch to ${other}</button>`;
  renderRunningLogin();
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
  // The state comes again with every change elsewhere: the same one is not drawn again.
  const key = JSON.stringify([!!state.on, chat]);
  if (box.dataset.key === key) return;
  box.dataset.key = key;
  const [line, about] = !state.on ? ['Off', 'To turn it on, put a bot token from @BotFather in ~/.agent-007/.env as TELEGRAM_BOT_TOKEN (agent007 init creates that file), then restart.']
    : !chat ? ['Not connected', '1. Message your bot, or add it to your group. 2. Press "Use this chat" in the Agent007 tab.']
    : [chat.name || `Chat ${chat.chatId}`, chat.fromEnv ? `Chat ${chat.chatId}, set by TELEGRAM_CHAT_ID.` : `Chat ${chat.chatId}. Change forgets it; the next chat to message the bot is offered in the Agent007 tab.`];
  box.innerHTML = `<div class="settings-section-head"><h2>Telegram</h2>${infoHtml('Telegram', escapeHtml(about))}</div><div class="settings-row"><span class="settings-telegram"></span></div>`;
  box.querySelector('.settings-telegram').textContent = line;
  if (chat && !chat.fromEnv) {
    const change = document.createElement('button');
    change.type = 'button';
    change.className = 'settings-refresh';
    change.textContent = 'Change';
    change.setAttribute('aria-label', 'Change the Telegram chat');
    change.onclick = () => send({ type: 'telegram-forget' });
    box.querySelector('.settings-row').appendChild(change);
  }
}

// "Voice": Kokoro's voice and speed for this browser and a sample. Above them, a
// half that is not set up and the command for it; the whole sentence is in the (i).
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

// "Voice input is not set up. Run `…`." for the halves that are missing, or
// null when a line is not the setup sentence and has to be shown as it came.
export function shortMissing({ sttMissing, ttsMissing }) {
  const lines = [sttMissing, ttsMissing].filter(Boolean);
  const commands = new Set(lines.map(l => l.match(/ on the computer running Agent 007: run `([^`]+)` there\.$/)?.[1]));
  const [command] = commands;
  if (commands.size !== 1 || !command) return null;
  return `${lines.length > 1 ? 'Voice' : sttMissing ? 'Voice input' : 'Speaking'} is not set up. Run \`${command}\`.`;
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
  line.textContent = missing.length ? shortMissing(state) || joinMissing(missing) : problem || '';
  const about = document.getElementById('voice-about');
  if (about) about.textContent = missing.length ? joinMissing(missing)
    : `Heard by whisper.cpp and spoken by ${state.ttsModel || 'Kokoro-82M'}, both on the computer running Agent 007.`;
  line.classList.toggle('settings-voice-missing', missing.length > 0 || !!problem);
  const sample = document.getElementById('voice-sample');
  controls.hidden = sample.hidden = !state.tts;
  if (!state.tts) return;
  const pick = document.getElementById('voice-pick');
  const speed = document.getElementById('voice-speed');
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
    return `<div><span class="settings-dim">Nothing changed yet:</span> ${escapeHtml(view.preview.summary)}</div>`
      + '<div class="skill-store-actions"><button type="button" class="settings-refresh settings-primary" data-store="confirm">Turn on</button>'
      + '<button type="button" class="settings-refresh" data-store="cancel">Cancel</button></div>';
  }
  if (!view.last) return view.enabled ? '<div>No sync yet.</div>' : '';
  const when = new Date(view.last.at);
  // The backup's path is long and rarely wanted: behind an (i) of its own.
  return `<div><span class="settings-dim">Synced${Number.isNaN(when.getTime()) ? '' : ` ${escapeHtml(when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}`}:</span> ${escapeHtml(view.summary)}`
    + `${view.last.backup ? infoHtml('the last backup', `Backup: ${escapeHtml(tilde(view.last.backup, view.home))}`) : ''}</div>`;
}

// This copy's row (GET /api/update, server/self-update.js), first in Updates, and
// where an update started from it has got to. step: null, 'updating',
// 'restarting', 'done' or 'failed'. check: null, 'checking' or 'checked' (Check,
// in the section's head).
const UPDATE_CMD = 'agent007 update';
export function renderVersion(info, step = null, check = null) {
  const version = `Version ${escapeHtml(info.version)}`;
  const row = (act, note) => updateRow('is-app', '', version, act, note);
  if (step === 'done') return row('<button type="button" class="settings-refresh settings-primary" data-update="reload">Reload to finish</button>');
  if (step === 'failed') return row('<span class="settings-status out">Update failed</span>', failedNote(info.finished?.log, UPDATE_CMD));
  if (step === 'restarting') return row('Restarting…');
  if (step === 'updating') {
    const n = info.updating?.waiting;
    return row(n ? `Waiting for ${n} busy worker${n === 1 ? '' : 's'}…` : 'Updating…');
  }
  if (info.kind === 'npx') return row('npx runs the latest each start');
  // What the last update said (it found nothing newer, say).
  const said = info.finished?.code === 0 ? escapeHtml(info.finished.log.split('\n').at(-1) || 'Up to date') : '';
  const failed = check === 'checked' && info.checkFailed ? CHECK_FAILED : '';
  if (check === 'checking') return row('Checking…', said);
  if (info.latest) {
    return row(`<button type="button" class="settings-link" data-update="notes" aria-haspopup="dialog">What’s new</button>`
      + `<button type="button" class="settings-refresh settings-primary" data-update="start">Update to ${escapeHtml(info.latest)}</button>`, said + failed);
  }
  return row(check === 'checked' && !info.checkFailed ? 'Up to date' : '', said + failed);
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
  const checkBtn = document.getElementById('settings-check');
  setupInfo();

  // The CLI lines, from the last scan and the last update check.
  let agents = null;
  let updates = {};
  const renderList = () => {
    if (!agents) return;
    list.innerHTML = renderClis(agents, updates);
    document.getElementById('settings-cli-paths').innerHTML = renderCliPaths(agents);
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
    if (resp?.status === 403) { box.hidden = checkBtn.hidden = true; return null; }
    if (!resp?.ok) return null;
    const info = await resp.json();
    box.hidden = false;
    btn.classList.toggle('has-update', Boolean(info.latest) && info.kind !== 'npx');
    return info;
  }
  const show = (info) => {
    box.innerHTML = renderVersion(info, step, check);
    const access = document.getElementById('settings-access');
    access.hidden = !info.accessEmail;
    access.textContent = info.accessEmail ? `Signed in through Cloudflare Access as ${info.accessEmail}` : '';
    const start = box.querySelector('[data-update="start"]');
    if (start) start.onclick = update;
    const notes = box.querySelector('[data-update="notes"]');
    if (notes) notes.onclick = showNotes;
    const reload = box.querySelector('[data-update="reload"]');
    if (reload) reload.onclick = () => location.reload();
  };
  let last = null;
  let check = null;
  // Check: this copy, and the CLIs with it. Versions only: a rescan (Refresh)
  // also enrols new logins for switching, which nobody asked for here.
  async function checkNow() {
    checkBtn.disabled = true;
    if (step === 'failed') step = null;
    if (last && !step) { check = 'checking'; show(last); }
    const [info] = await Promise.all([loadVersion(true), loadCli(true)]);
    checkBtn.disabled = false;
    check = 'checked';
    if (info || last) { last = info || { ...last, checkFailed: true }; show(last); }
  }
  checkBtn.onclick = checkNow;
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
  async function loadCli(fresh = false) {
    let resp;
    try { resp = await fetch(fresh ? '/api/cli-updates?fresh=1' : '/api/cli-updates', { headers: authHeaders() }); } catch { resp = null; }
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
    const was = b.textContent;
    b.disabled = true;
    b.textContent = 'Updating…';
    b.closest('.update-row').querySelector('.update-note')?.remove();
    const resp = await fetch(`/api/cli-updates/${encodeURIComponent(cli)}`, { method: 'POST', headers: authHeaders() }).catch(() => null);
    if (!resp?.ok) {
      const err = (await resp?.json().catch(() => ({})))?.error || 'Could not start the update.';
      b.closest('.update-row').insertAdjacentHTML('beforeend', `<div class="update-note settings-version-error" role="alert">${escapeHtml(err)}</div>`);
      b.disabled = false;
      b.textContent = was;
      return;
    }
    pollCli();
  }
  loadCli().then(u => { if (u && Object.values(u).some(x => x.updating)) pollCli(); });

  // One skill store: the switch, a dry run before it goes on, the last sync.
  const storeBox = document.getElementById('skill-store-settings');
  const storeOn = document.getElementById('skill-store-on');
  const storeBody = document.getElementById('skill-store-body');
  let storeKey = null;
  const showStore = (view) => {
    storeOn.checked = !!view.enabled;
    storeOn.disabled = false;
    // Unchanged on a reopen, so the live region does not read it out again.
    // (An (i) gets a new id each time it is drawn: not a change.)
    const html = renderSkillStore(view), key = html.replace(/"info-\d+"/g, '""');
    if (key !== storeKey) { storeBody.innerHTML = html; storeKey = key; }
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
