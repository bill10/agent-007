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

// Agent007's terminal tab is hidden until the owner opens it (switching to
// Agent007: its explorer row). Closing it hides it again;
// the session keeps running.
export let billionTabOpen = false;
export function setBillionTabOpen(on) { billionTabOpen = !!on; }

// Agent007's tab first, then the rest in their own order.
export function billionFirst(entries) {
  return [...entries].sort(([, a], [, b]) => Number(!!b.isBillion) - Number(!!a.isBillion));
}

// The tab row, left to right: the main agent (Agent007's chat), the Jobs
// board, then the agent tabs (Agent007's own terminal first while it is open,
// then the rest in their own order). Without Agent007 there is no main tab.
export function stationOrder(entries, { billionOff: off = false, billionTabOpen: open = false } = {}) {
  const order = off ? [] : [{ kind: 'main' }];
  order.push({ kind: 'jobs' });
  for (const [id, a] of billionFirst(entries)) {
    if (a.isBillion && (!open || off)) continue;
    order.push({ kind: 'agent', id });
  }
  return order;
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
}

export function stateColor(state) {
  switch (state) {
    case 'WORKING': return 'var(--state-working)';
    case 'WAITING': return 'var(--state-waiting)';
    case 'MESSAGE': return 'var(--state-message)';
    case 'IDLE': return 'var(--state-idle)';
    case 'DISCONNECTED': return 'var(--state-disconnected)';
    default: return 'var(--state-idle)';
  }
}
