// Shared state store — all modules import from here
export const agents = new Map(); // sessionId -> agent object
export const repos = new Map();  // repoPath -> { slug, exists, agents: Set }
export const orphans = new Map(); // orphanId -> orphan data
export let activeSessionId = null;

export function setActiveSession(id) {
  activeSessionId = id;
}

// The job board shares the terminal panel with the agent tabs. activeSessionId
// is deliberately left untouched while the board is showing, so dismissing the
// board returns you to the terminal you were on.
export let boardActive = false;
export function setBoardActive(on) { boardActive = !!on; }

// What the open board covers, for the way back (terminal.js showAgentView): the
// chat or the active session's terminal, and the phone's view it was opened from.
export let boardBehind = { chat: false, view: 'terminal' };
export function setBoardBehind(behind) { boardBehind = behind; }

export const jobs = new Map(); // jobId -> job record from the server
export let boardSettings = { running: false, maxPerRepo: 2, maxWorkers: null, intervalMs: 300000, permissionMode: 'auto', gate: null };
export function setBoardSettings(s) { boardSettings = { ...boardSettings, ...s }; }

// --- Viewer identity & ownership (phase 2) ---
export let selfUserId = null;
export let authEnabled = false;
export let serverPlatform = ''; // process.platform of the server, from the welcome message

// Whether this server runs Agent007 (server/billion.js). The explorer keeps its
// row pinned even while it is stopped, so there is always a way to start it.
export let billionEnabled = false;
export let billionKnown = false;   // the welcome message has said which
// undefined (an older server's welcome, or a test's reset) leaves it unknown.
export function setBillionEnabled(on) { billionEnabled = !!on; billionKnown = on !== undefined; }
// Agent007 off: it has no tab, no phone button and no chat to open.
export const billionOff = () => billionKnown && !billionEnabled;

// Agent007's notify_owner questions, open and answered, not dismissed
// (server/owner.js), and the chat thread they sit in. The "Agent007" tab shows
// them in the terminal viewport, like the job board, and activeSessionId stays
// put meanwhile too.
export let waitingItems = [];
export function setWaitingItems(items) { waitingItems = Array.isArray(items) ? items : []; }
export let chatMessages = [];
export function setChatMessages(messages) { chatMessages = Array.isArray(messages) ? messages : []; }
// A new message goes at the end; a known one (a question answered) in place.
export function upsertChatMessage(message) {
  const at = chatMessages.findIndex(m => m.id === message.id);
  if (at === -1) chatMessages.push(message);
  else chatMessages[at] = message;
}
// The round on the Agent007 tab (server/rounds.js roundPayload) and its status
// line (server/billion-status.js statusPayload).
export let roundInfo = { on: true, max: 2, current: null, next: null };
export function setRoundInfo(info) { roundInfo = info && typeof info === 'object' ? info : roundInfo; }
export let billionStatus = null;
// A dropped socket (ws.js) sends a status with `disconnected` and no queue of
// its own: the owner's pending messages and their saved progress stay as last
// heard, shown as not active, so a short drop loses neither. The reconnect's
// replay replaces them with the server's.
export function setBillionStatus(status) {
  const next = status && typeof status === 'object' ? status : null;
  if (next?.disconnected && !Array.isArray(next.pending) && billionStatus) {
    const { pending, progress, currentRequest } = billionStatus;
    billionStatus = { ...next, pending: pending || [], progress: progress || {}, currentRequest: currentRequest ?? null };
    return;
  }
  billionStatus = next;
}
export let waitingActive = false;
export function setWaitingActive(on) { waitingActive = !!on; }

// Agent007's own terminal lives in the Agent007 tab, under its Terminal pill
// (public/modules/round.js, waiting.js), never as a tab of its own. True while
// that pill is the one on screen: the terminal there takes the keyboard, the
// mic and pasted files, as any terminal does.
export let billionTermOn = false;
export function setBillionTermOn(on) { billionTermOn = !!on; }

// The tab row: Agent007 (its chat, briefing and terminal) in the middle, the
// other agents alternating out from it in their own order: the first to its
// right, the second to its left, and so on, so the newest sit at the ends.
// Agent007's session never has a tab of its own. Without Agent007 there is no
// middle: the agents in their own order.
export function stationOrder(entries, { billionOff: off = false } = {}) {
  const ids = [...entries].filter(([, a]) => !a.isBillion).map(([id]) => ({ kind: 'agent', id }));
  if (off) return ids;
  const left = [], right = [];
  ids.forEach((e, i) => (i % 2 ? left.unshift(e) : right.push(e)));
  return [...left, { kind: 'main' }, ...right];
}

// The inverse, for a drag: the row's ids left to right ('main' for Agent007)
// back to the agents' own order. Uneven sides after a drag across Agent007
// leave the extras last; the next render rebalances them.
export function agentOrderFromRow(row) {
  const m = row.indexOf('main');
  if (m < 0) return row;
  const left = row.slice(0, m).reverse(), right = row.slice(m + 1), out = [];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    if (i < right.length) out.push(right[i]);
    if (i < left.length) out.push(left[i]);
  }
  return out;
}

// Where closing a terminal tab leaves the owner. `tabs` are the shown tabs in
// strip order before the close; the closing one is in view only when it is
// the active session and neither the board nor the chat covers it. Closing
// one out of view changes nothing on screen ('stay'). Closing the one in view
// moves to its right-hand neighbour, else its left, else the chat ('chat').
export function closeLanding({ tabs, closing, active, boardActive: board = false, chatActive = false }) {
  if (closing !== active || board || chatActive) return { to: 'stay' };
  const at = tabs.indexOf(closing);
  const rest = tabs.filter(id => id !== closing);
  if (!rest.length) return { to: 'chat' };
  const next = at === -1 ? rest[rest.length - 1] : rest[Math.min(at, rest.length - 1)];
  return { to: 'tab', id: next };
}

export function setSelf(userId, enabled, platform) {
  selfUserId = userId;
  authEnabled = !!enabled;
  if (platform) serverPlatform = platform;
}

// The shell preset offered in the spawn form follows the server's OS —
// commands run there, not in the browser.
export function shellPreset() {
  return serverPlatform === 'win32'
    ? { label: 'PowerShell', cmd: 'powershell.exe' }
    : { label: 'Bash', cmd: 'bash' };
}

// True if the current viewer may control this agent: always in single-player
// (auth off) or for unowned agents; otherwise only the owner. Server enforces
// this regardless — the client guard just avoids a broken "type → nothing" feel.
export function canControlAgent(agent) {
  if (!authEnabled) return true;
  if (!agent || !agent.ownerId) return true;
  return agent.ownerId === selfUserId;
}

// Which panel a phone shows (body[data-view], see .mobile-nav in style.css).
// Set unconditionally: desktop CSS ignores it, so no width check is needed.
// Projects is the left panel; Agents the tab row and what it shows (the chat
// with Agent007 included).
export function setView(view) {
  document.body.dataset.view = view;
  for (const b of document.querySelectorAll('.mobile-nav button')) b.setAttribute('aria-current', b.dataset.view === view);
  document.dispatchEvent(new Event('view-shown'));      // terminal.js: the top bar's two view buttons
}

export function stateColor(state) {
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
