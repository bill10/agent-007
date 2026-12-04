// The "Agent007" tab: the owner's chat with Agent007, the web twin of the
// Telegram channel. One thread of the owner's messages, Agent007's tell_owner
// replies and its notify_owner questions (answered with a tap, or a typed line
// once the owner picks the question with Reply),
// a strip pinning the open questions that opens them as a panel grouped by
// project or by type, and a text box that is typed into
// Agent007's terminal as [Owner via app] (server/owner.js ownerSays). Shares the
// terminal viewport with the terminals and the job board, like Jobs does.
// Agent007's messages can be read aloud (readaloud.js: a speaker button on
// each, and the bar's speaker turns on reading new messages aloud; the voice
// is picked in Settings), and the box has its own
// mic (voice.js with the CHAT_VOICE target), all in the browser and free.
// "Talk to Agent007" (talk.js) is a hands-free voice conversation over the same thread.
import { agents, activeSessionId, setActiveSession, waitingItems, chatMessages, waitingActive, setWaitingActive, setView, upsertChatMessage, billionEnabled, billionOff, billionStatus, billionTermOn, setBillionTermOn } from './state.js';
import { viewSwitched, updateTabs, fitActiveTerminal, sessionChanged, updateTopbarAgent } from './terminal.js';
import { send, connected } from './ws.js';
import { hideJobBoard, showJobBoard, attachmentName, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES } from './jobs.js';
import { stopVoice, toggleVoice, appendTranscript } from './voice.js';
import { renderRound, renderBillionStatus, initSubTabs, subTab, setSubTab } from './round.js';
import { patchChildren, rev, atBottom } from './dom-patch.js';
import {
  readAloudSupported, speakableText, toggleSpeak, readNew, speakingMessage, stopReading,
  autoReadOn, setAutoRead, needsResume, resumeReading, queuedCount, onReadAloudChange, readAloudProblem, progressHeading,
} from './readaloud.js';
import { talkBar, talkButton, talkHeard, talkOn, endTalk, voiceNote } from './talk.js';
import { renderMarkdown } from './markdown.js';

const errors = new Map();   // question id -> { error, status }: why the last tap did not go through
const pending = new Map();  // question id -> its status when tapped, waiting for the server to move it on
const cancelling = new Set();  // owner message ids whose Cancel is on its way to the server
let armed = null;           // the queued message whose Cancel was tapped once: a second tap cancels it
let armTimer = null;
const ARM_MS = 4000;
let sending = null;         // the nonce of the text box's message on its way
let sendError = '';
let replyTo = null;         // the question the owner picked to answer with the box
let quoting = null;         // the message the owner picked to quote: { id, text }; one or the other, never both
let undoTimer = null;
let undoSoonest = Infinity;   // ms until the first Undo link on screen goes
const SEND_TIMEOUT_MS = 20 * 1000;
// The last message sent from the box that neither came back in the thread nor
// was refused: { nonce, key }. Sent again unchanged, it goes with the same
// nonce, which the server takes as the message already in (never a second).
let unsettled = null;
let lastShown = null;       // the newest message when the thread was last drawn
// Files pasted, dropped or picked for the next message: { name, size, type,
// data (base64, once read), reading, url (a thumbnail's object URL) }.
let attached = [];

// A server restart reloads the page (ws.js). The box's text, its files and a
// send still unsettled ride across it in sessionStorage, taken once at load.
const DRAFT_KEY = 'agent007-chat-draft';
const restored = (() => {
  try {
    const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null');
    sessionStorage.removeItem(DRAFT_KEY);
    return draft && typeof draft === 'object' ? draft : null;
  } catch { return null; }
})();
if (restored) {
  unsettled = restored.unsettled || null;
  if (typeof restored.quote?.id === 'string' && typeof restored.quote.text === 'string') quoting = { id: restored.quote.id, text: restored.quote.text };
  for (const f of Array.isArray(restored.files) ? restored.files : []) {
    if (typeof f?.name !== 'string' || typeof f.data !== 'string') continue;
    const entry = { name: f.name, size: Number(f.size) || 0, type: String(f.type || ''), data: f.data };
    try {
      if (/^image\//.test(entry.type) && URL.createObjectURL) entry.url = URL.createObjectURL(new Blob([Uint8Array.from(atob(f.data), c => c.charCodeAt(0))], { type: entry.type }));
    } catch {}
    attached.push(entry);
  }
}
globalThis.addEventListener?.('pagehide', saveDraft);
function saveDraft() {
  const input = document.getElementById('chat-input');
  const text = input ? input.value : (restored?.text || '');
  const files = attached.filter(a => a.data).map(({ name, size, type, data }) => ({ name, size, type, data }));
  // Files can pass the storage quota; then the text goes alone.
  const quote = quoting || undefined;
  for (const draft of text || files.length || unsettled || quote ? [{ text, files, unsettled, quote }, { text, unsettled, quote }] : []) {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft)); return; } catch {}
  }
  try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
}
const newNonce = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
// What the message is about counts too: the same words with another quote or
// answer are a new message, never the earlier send.
const draftKey = (text) => [text, `re:${answerTarget()?.id || ''}:${quoting?.id || ''}`, ...attached.map(a => `${a.name}:${a.size}`)].join('\0');

export const openCount = () => waitingItems.filter(item => item.status === 'open').length;

// focus: under the Terminal pill, the terminal takes the keyboard (a click on
// the tab, not the tab row's arrow keys).
export function showWaiting({ focus = false } = {}) {
  if (billionOff()) return showJobBoard();
  hideJobBoard();
  viewSwitched();
  const agent = activeSessionId ? agents.get(activeSessionId) : null;
  if (agent) agent.termEl.style.display = 'none';
  document.getElementById('terminal-empty').style.display = 'none';
  document.getElementById('waiting-board').style.display = 'flex';
  // The terminal's mic types into a terminal, and its button would sit on
  // Send; the box has a mic of its own. Agent007's terminal under the
  // Terminal pill keeps it (paintBillionTerm stops one meant for another).
  if (subTab() !== 'terminal') stopVoice({ only: 'terminal' });
  setWaitingActive(true);
  updateTopbarAgent();
  paintBillionTerm({ focus });
  // A reload comes back here, not to the terminal that was open before.
  localStorage.removeItem('agent007-active-tab');
  setView(document.body.dataset.view);
  renderWaiting({ toBottom: true });
  if (window._onBoardVisibilityChanged) window._onBoardVisibilityChanged();
}

export function hideWaiting() {
  leftChat();
  const board = document.getElementById('waiting-board');
  if (board) board.style.display = 'none';
  setWaitingActive(false);
  paintBillionTerm();
  setView(document.body.dataset.view);
}

// Leaving the Agent007 view (another tab, or the phone's other panels): the
// box's mic and any reading stop, since their buttons are out of sight.
export function leftChat() {
  stopVoice({ only: 'chat', notice: 'Voice input stopped — left the Agent007 tab' });
  if (speakingMessage() !== null || queuedCount()) stopReading();
  if (talkOn()) endTalk({ notice: 'Talk ended — you left the Agent007 tab.' });
}

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

// Blocking, then normal, then low; oldest first within each, since a question
// left waiting grows more urgent. Items without urgency read as normal.
const RANK = { blocking: 0, low: 2 };
const byAge = (a, b) => String(a.at).localeCompare(String(b.at));
const byUrgency = (a, b) => (RANK[a.urgency] ?? 1) - (RANK[b.urgency] ?? 1) || byAge(a, b);

// What the text box answers: only the question the owner picked with Reply,
// while it is open. Otherwise the box is a plain message to Agent007.
export function answerTarget() {
  return waitingItems.find(item => item.id === replyTo && item.status === 'open') || null;
}

// Reply on a question, in the thread or the Open questions panel: the box answers it.
export function replyToQuestion(id) {
  replyTo = id;
  quoting = null;
  renderComposer();
  document.getElementById('chat-input')?.focus();
}

// --- Quote: any bubble's words over the box, "re: “…”", sent with the message ---
//
// The server records the quoted message's id and words (server/owner.js
// "Quotes") and gives Agent007 the words on a line of their own. Quoting and
// answering a question are one at a time: picking either drops the other.
const QUOTE_CHIP_CHARS = 120;
// Under the box while it holds a slash command; with a quote it is a message.
const SLASH_HINT = 'Runs in Agent007\'s terminal. A picker can\'t open here: give the argument, e.g. /model opus. Start with // to send it as a message.';
const QUOTED_SLASH_HINT = 'Sent to Agent007 as a message with the quote, not run as a command. Drop the quote (×) to run it.';
// One line of plain words: Agent007's markdown marks (bold, code, headings,
// quotes) dropped, as server/owner.js plainWords does.
const flatWords = (m) => String(m?.text || m?.files?.map(f => f.name).join(', ') || '')
  .replace(/^[ \t]*(?:#{1,6}|>+)[ \t]+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
const clip = (words, n) => (words.length > n ? `${words.slice(0, n).trimEnd()}…` : words);

export function quoteMessage(id) {
  const m = chatMessages.find(x => x.id === id);
  const words = flatWords(m);
  if (!words) return;
  quoting = { id, text: clip(words, QUOTE_CHIP_CHARS) };
  replyTo = null;
  renderComposer();
  document.getElementById('chat-input')?.focus();
}

// The bubble's quiet Quote, beside its time. Shown on hover or focus where
// there is a pointer that hovers; always on a phone.
function quoteButton(m) {
  const btn = el('button', 'chat-quote', 'Quote');
  btn.type = 'button';
  btn.title = 'Quote this message in your reply';
  btn.setAttribute('aria-label', `Quote ${m.from === 'owner' ? 'your message' : 'Agent007\'s message'}: ${clip(flatWords(m), 60)}`);
  btn.onclick = () => quoteMessage(m.id);
  return btn;
}

// The owner's message that quotes another: the words on top, a link to the
// quoted bubble (scrolled to and flashed) while it is still in the thread.
function quotedLine(m) {
  const words = String(m.quoted || '').trim();
  if (!words) return null;
  const there = chatMessages.some(x => x.id === m.quotes);
  if (!there) return reLine(words);
  const line = el('button', 'chat-re chat-re-line chat-re-jump', `re: “${words}”`);
  line.type = 'button';
  line.title = 'Show the quoted message';
  line.setAttribute('aria-label', `Show the quoted message: ${words}`);
  line.onclick = () => flashRow(document.querySelector(`.chat-msg[data-id="${CSS.escape(m.quotes)}"]`));
  return line;
}

const billionEntry = () => [...agents.entries()].find(([, a]) => a.isBillion) || [];
// A stopped Agent007 keeps its entry here so it can be started.
const billionRunning = () => { const [, a] = billionEntry(); return !!a && a.state !== 'DISCONNECTED'; };

// --- The Terminal pill: Agent007's own terminal, its one home ---

// The Agent007 tab on its Terminal pill: the chat notice's button and a switch to Agent007's session all land here.
// focus: the terminal takes the keyboard once it shows.
export function openBillionTerminal({ focus = true } = {}) {
  if (billionOff()) { showJobBoard(); updateTabs(); return; }
  if (!waitingActive) showWaiting();
  setSubTab('terminal', { focus });
  // A phone shows the Agents panel, where the Agent007 tab is.
  setView('terminal');
  updateTabs();
}

let termShown = null;   // the Agent007 session on screen under the pill, or null
let termToken = 0;      // so a focus queued by an earlier show never lands late

// Shows or hides Agent007's terminal to match the tab and its pill. Safe to
// call any time (a state change, a restart, a notice): it moves nothing that
// is already where it belongs. Its terminal lives in the pill's panel; a
// stopped Agent007 shows Start there instead of a dead terminal.
export function paintBillionTerm({ focus = false } = {}) {
  const host = document.getElementById('billion-term');
  if (!host) return;
  const on = waitingActive && subTab() === 'terminal';
  setBillionTermOn(on);
  const [id, agent] = billionEntry();
  const running = billionRunning();
  // The chat's own mic and paste: the terminal's voice button stays away,
  // and from a stopped Agent007, which it could not type into.
  document.body.classList.toggle('billion-chat', waitingActive && !(on && running));
  for (const a of agents.values()) if (a.isBillion && a.termEl && a.termEl.parentNode !== host) host.prepend(a.termEl);
  const show = on && running ? id : null;
  if (agent?.termEl) agent.termEl.style.display = show ? 'block' : 'none';
  // As the chat notice: nothing until the server has said Agent007 runs here.
  renderTermOff(on && !running && !!noticeText());
  // The chat box is out of sight under the Terminal pill: its mic stops.
  if (on) stopVoice({ only: 'chat', notice: 'Voice input stopped — left the chat' });
  const before = activeSessionId;
  if (show && activeSessionId !== id) {
    stopVoice({ only: 'terminal', notice: 'Voice input stopped — switched agents' });
    setActiveSession(id);
  } else if (on && !show) {
    // Start on screen, no terminal: the mic, pastes and drops must not reach
    // a terminal out of sight (another agent's, or a stopped Agent007's).
    stopVoice({ only: 'terminal' });
    setActiveSession(null);
  } else if (!show && termShown) {
    // Left the terminal: dictation must not keep typing into it unseen, and
    // the board's mic and pastes must not land in it either.
    stopVoice({ only: 'terminal', notice: 'Voice input stopped — left Agent007\'s terminal' });
    if (activeSessionId === termShown) setActiveSession(null);
  }
  const fresh = show !== termShown;
  termShown = show;
  if (fresh) fitActiveTerminal();
  // The Projects panel lights the open terminal's row.
  if (activeSessionId !== before) sessionChanged();
  if (show && (fresh || focus)) {
    const token = ++termToken;
    // Twice, so the browser has laid the shown terminal out before it is fit.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (termShown !== id || token !== termToken) return;
      fitActiveTerminal();
      agent.term.scrollToBottom();
      if (focus) agent.term.focus();
    }));
  }
}

// The Terminal pill while Agent007 is stopped (or its CLI can't start): why,
// and Start. Drawn only when it changes, so its button keeps focus.
// Start shows Starting… until Agent007's terminal arrives, or for a while
// if it never does (its CLI missing: the notice then says why).
const START_WAIT_MS = 15 * 1000;
let startTimer = null;
function renderTermOff(visible) {
  const host = document.getElementById('billion-term');
  let off = document.getElementById('billion-term-off');
  if (!visible) {
    if (off) { off.hidden = true; startDone(off); }
    return;
  }
  if (!off) {
    off = el('div', 'billion-term-off');
    off.id = 'billion-term-off';
    const text = el('p', 'billion-term-off-text');
    const btn = el('button', 'billion-term-off-btn', 'Start Agent007');
    btn.type = 'button';
    btn.onclick = () => {
      if (!send({ type: 'billion-start' })) return;
      btn.disabled = true;
      btn.textContent = 'Starting…';
      clearTimeout(startTimer);
      startTimer = setTimeout(() => startDone(off), START_WAIT_MS);
    };
    off.append(text, btn);
    host.append(off);
  }
  off.hidden = false;
  const text = noticeText();
  const line = off.querySelector('.billion-term-off-text');
  if (line.textContent !== text) line.textContent = text;
}
function startDone(off) {
  clearTimeout(startTimer);
  const btn = off.querySelector('.billion-term-off-btn');
  btn.disabled = false;
  btn.textContent = 'Start Agent007';
}

// Why Agent007 cannot talk yet, by session (server/billion.js setBillionNotice):
// its CLI is missing, or logged out and waiting at its sign-in.
const notices = new Map();
export function setBillionNotice(sessionId, notice) {
  if (notice) notices.set(sessionId, notice);
  else notices.delete(sessionId);
  // A notice is the server's answer to a Start that could not start it.
  const off = document.getElementById('billion-term-off');
  if (notice && off) startDone(off);
  renderComposer();
  paintBillionTerm();
}

function noticeText() {
  const [id] = billionEntry();
  return (id && notices.get(id)) || (!billionRunning() && billionEnabled ? 'Agent007 is not running.' : '');
}

// The bar above the text box: what stands between the owner and Agent007, and
// the button that gets past it: the one Start a stopped Agent007 has, with the
// Terminal view's.
function renderNotice() {
  const bar = document.getElementById('chat-notice');
  if (!bar) return;
  const running = billionRunning();
  const text = noticeText();
  bar.hidden = !text;
  // "Say something to Agent007" contradicts a notice saying it can't hear.
  const empty = document.querySelector('#waiting-list .waiting-empty');
  if (empty) empty.hidden = !!text;
  bar.innerHTML = '';
  if (!text) return;
  const btn = el('button', 'chat-notice-btn', running ? "Open Agent007's terminal" : 'Start Agent007');
  btn.type = 'button';
  btn.onclick = running ? () => openBillionTerminal() : () => send({ type: 'billion-start' });
  bar.append(el('span', 'chat-notice-text', text), btn);
}

// Telegram's chat offers (server/owner.js telegramPayload): with no chat
// connected, each chat that messages the bot is offered here, and "Use this
// chat" connects it. connectedTo: the chat just picked, shown for a moment.
let telegram = { offers: [] };
let connectedTimer = null;
export function setTelegramState(state) {
  telegram = state;
  clearTimeout(connectedTimer);
  if (state.connectedTo) connectedTimer = setTimeout(() => { telegram = { ...telegram, connectedTo: '' }; renderTelegram(); }, 8000);
  renderTelegram();
}

function renderTelegram() {
  const bar = document.getElementById('chat-telegram');
  if (!bar) return;
  bar.innerHTML = '';
  for (const offer of telegram.offers || []) {
    const row = el('div', 'chat-notice');
    const use = el('button', 'chat-notice-btn', 'Use this chat');
    use.type = 'button';
    use.onclick = () => send({ type: 'telegram-use', chatId: offer.chatId });
    const no = el('button', 'chat-link', 'Dismiss');
    no.type = 'button';
    no.setAttribute('aria-label', `Dismiss the Telegram chat ${offer.name}`);
    no.onclick = () => send({ type: 'telegram-dismiss', chatId: offer.chatId });
    row.append(el('span', 'chat-notice-text', `Telegram: a message from ${offer.name} (chat ${offer.chatId}). Use it for Agent007?`), use, no);
    bar.appendChild(row);
  }
  if (telegram.connected && telegram.connectedTo) bar.appendChild(el('div', 'chat-notice', `Telegram connected: ${telegram.connectedTo}`));
  bar.hidden = !bar.childElementCount;
}

// A tap on a question's choice.
function answer(q, choice) {
  request(q, { type: 'waiting-answer', id: q.id, answer: choice });
}

// Undo on "you answered: ...": the question opens again.
function undo(q) {
  request(q, { type: 'waiting-reopen', id: q.id });
}

function request(q, msg) {
  if (pending.has(q.id)) return;
  errors.delete(q.id);
  if (send(msg)) pending.set(q.id, q.status);
  else errors.set(q.id, { error: 'Not connected to the server; try again in a moment.', status: q.status });
  renderWaiting();
}

export function handleWaitingError(msg) {
  pending.delete(msg.id);
  const status = waitingItems.find(item => item.id === msg.id)?.status;
  errors.set(msg.id, { error: msg.error, status });
  renderWaiting();
}

function errorLine(q) {
  if (!errors.has(q.id)) return null;
  const error = el('p', 'waiting-error', errors.get(q.id).error);
  error.setAttribute('role', 'alert');
  return error;
}

const UNDO_MS = 60 * 1000;
const undoLeft = (q) => (q.answeredVia === 'app' || q.answeredVia === 'telegram') ? Date.parse(q.answeredAt) + UNDO_MS - Date.now() : 0;

function submit() {
  const input = document.getElementById('chat-input');
  const text = input?.value.trim() || '';
  if ((!text && !attached.length) || sending) return;
  if (attached.some(a => a.reading)) {
    sendError = 'Still reading an attached file; send again in a moment.';
    return renderComposer();
  }
  const target = answerTarget();
  const key = draftKey(text);
  const nonce = unsettled?.key === key ? unsettled.nonce : newNonce();
  const files = attached.length ? { files: attached.map(a => ({ name: a.name, type: a.type, data: a.data })) } : {};
  const about = target ? { answers: target.id } : quoting ? { quotes: quoting.id } : {};
  if (!send({ type: 'chat-send', nonce, text, ...about, ...files })) {
    sendError = 'Not connected to the server; try again in a moment.';
  } else {
    sending = nonce;
    unsettled = { nonce, key, ...(about.quotes ? { quote: about.quotes } : {}) };
    sendError = '';
    awaitAnswer(nonce);
  }
  renderComposer();
}

// A slow link is not a lost message: while the socket is up the box waits on,
// for the late chat-sent or the message itself in the thread. Only a dropped
// socket frees it, text kept; the thread the reconnect sends settles it.
function awaitAnswer(nonce) {
  setTimeout(() => {
    if (sending !== nonce) return;
    if (connected()) return awaitAnswer(nonce);
    sending = null;
    sendError = 'Not sent: connection dropped.';
    renderComposer();
  }, SEND_TIMEOUT_MS);
}

// The server took the box's message, or said why not. The text leaves the box
// only once it is in the thread, so a refusal never loses it. Late is fine.
export function handleChatSent(msg) {
  if (!unsettled || msg.nonce !== unsettled.nonce) return;
  settle(msg.error || '');
}

function settle(error) {
  const sentQuote = unsettled?.quote;
  sending = null;
  unsettled = null;
  sendError = error;
  const input = document.getElementById('chat-input');
  if (!error) {
    if (input) {
      input.value = '';
      fitInput(input);
    }
    for (const a of attached) if (a.url) URL.revokeObjectURL(a.url);
    attached = [];
    // Only the quote that went: one picked while it was sending stays for the next.
    if (quoting && quoting.id === sentQuote) quoting = null;
  }
  renderComposer();
}

// After a reload: was the send the connection dropped under in the thread?
export function settleFromThread() {
  if (!unsettled || sending) return;
  if (chatMessages.some(m => m.utterance === `chat-${unsettled.nonce}`)) settle('');
  else {
    sendError = 'Not sent: connection dropped.';
    renderComposer();
  }
}

const sizeText = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`);
const isImage = (type) => /^image\//.test(type || '');

// Pasted, dropped or picked: chips above the box until Send, under the job
// form's limits (the server checks them again).
export function attachFiles(files, fallbackName) {
  sendError = '';
  for (const file of files) {
    const name = attachmentName(file, fallbackName);
    const others = attached.filter(a => a.name !== name);
    const refuse = file.size > MAX_ATTACHMENT_BYTES ? `${name} is too large (max 10MB)`
      : others.length >= MAX_ATTACHMENTS ? `At most ${MAX_ATTACHMENTS} files per message`
      : others.reduce((n, a) => n + a.size, 0) + file.size > MAX_ATTACHMENT_TOTAL_BYTES ? 'Attachments add up to more than 50MB'
      : '';
    if (refuse) { sendError = refuse; continue; }
    const entry = { name, size: file.size, type: file.type || '', reading: true };
    if (isImage(file.type) && URL.createObjectURL) entry.url = URL.createObjectURL(file);
    removeAttached(attached.find(a => a.name === name));
    attached.push(entry);
    const reader = new FileReader();
    reader.onload = () => { entry.data = String(reader.result).split(',')[1]; delete entry.reading; };
    reader.onerror = reader.onabort = () => {
      removeAttached(entry);
      sendError = `Could not read ${name}`;
      renderComposer();
    };
    reader.readAsDataURL(file);
  }
  renderComposer();
}

// Tests only: a send left in flight and its files, gone.
export function _resetComposer() {
  sending = null;
  unsettled = null;
  sendError = '';
  quoting = null;
  replyTo = null;
  for (const a of attached) if (a.url) URL.revokeObjectURL(a.url);
  attached = [];
}

function removeAttached(entry) {
  if (!entry) return;
  if (entry.url) URL.revokeObjectURL(entry.url);
  attached = attached.filter(a => a !== entry);
}

function renderAttached() {
  const box = document.getElementById('chat-files');
  box.hidden = !attached.length;
  box.innerHTML = '';
  for (const a of attached) {
    const chip = el('span', 'chat-file-chip');
    chip.title = `${a.name}, ${sizeText(a.size)}`;
    if (a.url) {
      const img = el('img', 'chat-file-thumb');
      img.src = a.url;
      img.alt = a.name;
      chip.appendChild(img);
    } else chip.append(el('span', 'chat-file-name', a.name), el('span', 'chat-file-size', sizeText(a.size)));
    const x = el('button', 'chat-file-remove', '\u00d7');
    x.type = 'button';
    x.setAttribute('aria-label', `Remove ${a.name}`);
    x.onclick = () => { removeAttached(a); renderComposer(); };
    chip.appendChild(x);
    box.appendChild(chip);
  }
}

// The step log under a pending owner message: each step Agent007's status
// (kind 'status') or a tool it used (kind 'tool', a fixed phrase the server
// picked), with its time. The server sends only those summaries; textContent
// (el) keeps them inert. Older chat.json steps are bare strings.
export function stepList(lines) {
  return (Array.isArray(lines) ? lines : [])
    .map(line => (typeof line === 'string' ? { text: line } : line))
    .filter(step => typeof step?.text === 'string' && step.text.trim())
    .map(step => ({ text: step.text, at: typeof step.at === 'string' ? step.at : null, kind: step.kind === 'tool' ? 'tool' : 'status' }));
}

// "12 s", "3 min 4 s", "1 h 5 min": how long a step has been going.
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} h${Math.floor(s / 60) % 60 ? ` ${Math.floor(s / 60) % 60} min` : ''}`;
}

// The running timers tick once a second, in place, so the thread is not
// redrawn for them; the ticker stops when none is on screen.
let timerTick = null;
function tickTimers() {
  const timers = document.querySelectorAll('.chat-step-timer[data-since]');
  for (const t of timers) t.textContent = elapsed(Date.now() - Date.parse(t.dataset.since));
  if (!timers.length) { clearInterval(timerTick); timerTick = null; }
}
export function _resetStepTimers() { clearInterval(timerTick); timerTick = null; }
function runningTimer(since) {
  const t = el('span', 'chat-step-timer', elapsed(Date.now() - Date.parse(since)));
  t.dataset.since = since;
  if (!timerTick) timerTick = setInterval(tickTimers, 1000);
  return t;
}

// A step's words, with a line break allowed after each slash: a step can name
// a path ("Reading ~/projects/lantern/CHANGELOG.md"), which on a phone would
// otherwise break mid-name. Text nodes only, never HTML.
export function stepText(text) {
  const span = el('span', 'chat-step-text');
  String(text).split(/(?<=\/)/).forEach((part, i) => {
    if (i) span.append(document.createElement('wbr'));
    span.append(document.createTextNode(part));
  });
  return span;
}

function stepItem(step, current, timer = true) {
  const li = el('li', `chat-step ${step.kind}${current ? ' current' : ''}`);
  if (step.at && !Number.isNaN(Date.parse(step.at))) {
    const at = el('time', 'chat-step-at', new Date(step.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    at.dateTime = step.at;
    li.append(at);
  }
  li.append(stepText(step.text));
  if (timer && current && step.at && !Number.isNaN(Date.parse(step.at))) li.append(runningTimer(step.at));
  return li;
}

// The placeholder reply: while Agent007 works on the owner's message, a bubble
// on Agent007's side of the thread says what it is doing now, quietly (its
// newest step, a running timer, the steps so far folded as Work details).
// When the reply comes, that same bubble becomes it: both are keyed
// turn:<the owner's message id>, so the thread swaps one for the other where
// it stands. One placeholder, for the message being answered, or, while
// Agent007 is busy with something else, the oldest still queued (it says what
// Agent007 must finish first); a later message waits in its own bubble's meta
// line. None for a message
// whose turn ended with no reply (noReply, server/billion-turns.js) or while
// Agent007 is stopped (it is then not in billionStatus.pending).
export function placeholderTarget(pendingIds, currentRequest) {
  const m = chatMessages.find(x => x.id === currentRequest && x.from === 'owner');
  if (!m || !pendingIds.has(m.id) || m.cancelled || m.noReply) return null;
  return m;
}

const turnKey = id => `turn:${id}`;
const placeholderRev = id => rev(['placeholder', id, reText(id)]);

// Where each owner message stands, worked out once per thread (each redraw
// would otherwise scan the whole thread per reply): its index, and the index
// of the next owner message after it.
let threadIndex = { of: null, at: new Map(), nextOwner: [] };
function indexThread() {
  if (threadIndex.of === chatMessages && threadIndex.length === chatMessages.length) return threadIndex;
  const at = new Map();
  const nextOwner = new Array(chatMessages.length);
  let next = Infinity;
  for (let i = chatMessages.length - 1; i >= 0; i--) {
    const m = chatMessages[i];
    nextOwner[i] = next;
    if (m.from === 'owner') at.set(m.id, i);
    if (m.from === 'owner' && !m.cancelled) next = i;
  }
  threadIndex = { of: chatMessages, length: chatMessages.length, at, nextOwner };
  return threadIndex;
}

// "re: <the owner's words>" on the placeholder and its reply when another of
// the owner's messages came between the one they answer and them (the
// placeholder stands at the end; a reply at `upTo`), so the owner never has
// to work out which message they belong to. The words, or ''.
function reText(ownerId, upTo = chatMessages.length) {
  const { at, nextOwner } = indexThread();
  const answered = at.get(ownerId);
  if (answered === undefined || !(nextOwner[answered] < upTo)) return '';
  const owner = chatMessages[answered];
  return String(owner.text || owner.files?.[0]?.name || '').replace(/\s+/g, ' ').trim();
}

function reLine(words) {
  if (!words) return null;
  const line = el('span', 'chat-re chat-re-line', `re: “${words}”`);
  line.title = words;
  return line;
}

// The bubble itself, filled in place by paintPlaceholder: a polite live region
// for its one line, so a screen reader hears each new step once, and never the
// timer ticking.
function placeholderShell(m, detailsOpen) {
  const row = el('div', 'chat-msg theirs placeholder');
  row.dataset.key = turnKey(m.id);
  row.dataset.for = m.id;
  // Its markup is not the reply's: patchChildren carries focus and scroll
  // across only between items of the same shape.
  row.dataset.shape = 'placeholder';
  row.dataset.rev = placeholderRev(m.id);
  const box = el('div', 'chat-bubble');
  const line = el('p', 'chat-typing');
  line.setAttribute('role', 'status');
  line.setAttribute('aria-live', 'polite');
  line.setAttribute('aria-atomic', 'true');
  const dots = el('span', 'chat-dots');
  dots.setAttribute('aria-hidden', 'true');
  dots.append(el('span'), el('span'), el('span'));
  line.append(dots, el('span', 'sr-only', 'Agent007: '), el('span', 'chat-typing-text'));
  // How long the whole turn has taken, outside the live region.
  const meta = el('span', 'chat-typing-meta');
  meta.setAttribute('aria-hidden', 'true');
  const details = el('details', 'chat-work-details');
  details.open = detailsOpen;
  details.hidden = true;
  details.append(el('summary'), el('ol', 'chat-progress-steps chat-step-log'));
  // The timer sits at the end of the line, beside the live region, not in it.
  const head = el('div', 'chat-typing-row');
  head.append(line, meta);
  const re = reLine(reText(m.id));
  if (re) box.append(re);
  box.append(head, details);
  row.append(box);
  return row;
}

// What the placeholder says: reconnecting, else (still queued) what Agent007
// must finish first, else the newest step, else that Agent007 has it. Changed in place only when it changed.
function paintPlaceholder(row, m) {
  const s = billionStatus;
  const steps = stepList(s?.progress?.[m.id] || m.workDetails);
  const away = !!s?.disconnected;
  row.classList.toggle('active', !!s?.working && !away);
  // Stuck on a question in its terminal (Claude Code's Notification hook):
  // said here too, since nothing moves until someone answers it.
  const words = away ? 'Reconnecting… your message is kept'
    : m.queued ? progressHeading(s, false, true)
    : s?.question && s.text ? s.text : steps.at(-1)?.text || 'Working on it';
  const text = row.querySelector('.chat-typing-text');
  if (text.dataset.words !== words) {
    text.dataset.words = words;
    text.replaceChildren(...stepText(words).childNodes);
  }
  // The timer runs from when Agent007 was given the message: the whole turn,
  // so a long one looks long (each step's own time is in Work details).
  const since = away ? '' : m.deliveredAt || m.at || '';
  const meta = row.querySelector('.chat-typing-meta');
  if (meta.dataset.since !== since) {
    meta.dataset.since = since;
    meta.replaceChildren(...(since && !Number.isNaN(Date.parse(since)) ? [runningTimer(since)] : []));
  }
  const details = row.querySelector('.chat-work-details');
  const key = rev([steps, away]);
  if (details.dataset.rev !== key) {
    details.dataset.rev = key;
    details.hidden = !steps.length;
    details.querySelector('summary').textContent = `Work details (${steps.length} step${steps.length === 1 ? '' : 's'})`;
    details.querySelector('ol').replaceChildren(...steps.map((step, i) => stepItem(step, !away && i === steps.length - 1, false)));
  }
}

function workDetails(lines) {
  const steps = stepList(lines);
  if (!steps.length) return null;
  const details = el('details', 'chat-work-details');
  details.append(el('summary', null, `Work details (${steps.length} step${steps.length === 1 ? '' : 's'})`));
  const list = el('ol', 'chat-progress-steps chat-step-log');
  for (const step of steps) list.append(stepItem(step, false));
  details.append(list);
  return details;
}

// The owner's files in their bubble: images as thumbnails that open full size,
// others as a download link. Served from the config dir by server/http.js.
function sentFiles(m) {
  const box = el('div', 'chat-files');
  for (const f of m.files) {
    const url = `/api/chat/${encodeURIComponent(m.id)}/files/${encodeURIComponent(f.name)}`;
    const link = el('a', isImage(f.type) ? 'chat-file-image' : 'chat-file-chip');
    link.href = url;
    link.title = `${f.name}, ${sizeText(f.size || 0)}`;
    if (isImage(f.type)) {
      link.target = '_blank';
      link.rel = 'noopener';
      const img = el('img', 'chat-file-thumb');
      img.src = url;
      img.alt = f.name;
      img.loading = 'lazy';
      link.appendChild(img);
    } else {
      link.download = f.name;
      link.append(el('span', 'chat-file-name', f.name), el('span', 'chat-file-size', sizeText(f.size || 0)));
    }
    box.appendChild(link);
  }
  return box;
}

function fitInput(input) {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 140)}px`;
}

function time(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? hm : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${hm}`;
}

function qLabel(q) {
  const n = el('span', 'waiting-card-n', `Q${q.n}`);
  if (q.urgency === 'blocking') {
    n.prepend(el('b', 'waiting-urgent', '!'), ' ');
    n.title = 'blocking: a worker or merge is waiting';
  } else if (q.urgency === 'low') {
    n.classList.add('low');
    n.title = 'optional';
  }
  return n;
}

const VIA = { telegram: 'on Telegram', terminal: 'in the terminal' };

// Under a question: its choices while open (recommended first), then what
// became of it.
function questionFoot(q) {
  if (q.status === 'answered') {
    const line = el('p', 'chat-answered', `${q.answeredBy || 'you'} answered: ${q.answer}${VIA[q.answeredVia] ? ` (${VIA[q.answeredVia]})` : ''}`);
    const left = undoLeft(q);
    if (left > 0) {
      const btn = el('button', 'chat-link chat-undo', 'Undo');
      btn.type = 'button';
      btn.setAttribute('aria-label', `Undo the answer to Q${q.n}`);
      btn.disabled = pending.has(q.id);
      btn.onclick = () => undo(q);
      line.append(' ', btn);
      undoSoonest = Math.min(undoSoonest, left);
    }
    const error = errorLine(q);
    if (!error) return line;
    const foot = el('div', 'chat-q-foot');
    foot.append(line, error);
    return foot;
  }
  if (q.status === 'dismissed') return el('p', 'chat-answered', 'dismissed');
  if (q.status === 'consolidated') return el('p', 'chat-answered', 'consolidated: the next briefing came first');
  const foot = el('div', 'chat-q-foot');
  if (Array.isArray(q.choices) && q.choices.length) foot.appendChild(choiceButtons(q));
  foot.appendChild(replyButton(q, () => replyToQuestion(q.id)));
  const dismiss = el('button', 'waiting-dismiss', 'Dismiss');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', `Dismiss Q${q.n}`);
  dismiss.onclick = () => send({ type: 'waiting-dismiss', id: q.id });
  foot.appendChild(dismiss);
  const error = errorLine(q);
  if (error) foot.appendChild(error);
  return foot;
}

// A question's choices, recommended first: one tap answers it.
function choiceButtons(q) {
  const choices = el('div', 'waiting-choices');
  const ordered = [...q.choices].sort((a, b) => (b === q.recommended) - (a === q.recommended));
  for (const choice of ordered) {
    const btn = el('button', `waiting-choice${choice === q.recommended ? ' recommended' : ''}`, choice);
    btn.type = 'button';
    if (choice === q.recommended) {
      btn.appendChild(el('span', 'waiting-choice-tag', 'recommended'));
      btn.setAttribute('aria-label', `${choice} (recommended)`);
    }
    btn.disabled = pending.has(q.id);
    btn.onclick = () => answer(q, choice);
    choices.appendChild(btn);
  }
  return choices;
}

function replyButton(q, onclick) {
  const reply = el('button', 'chat-link chat-reply', 'Reply');
  reply.type = 'button';
  reply.setAttribute('aria-label', `Answer Q${q.n} by typing`);
  reply.onclick = onclick;
  return reply;
}

// The owner's messages still waiting for a reply of their own (server/billion-status.js).
const waitingOnBillion = () => {
  const answered = new Set(chatMessages.filter(m => m.from === 'agent007' && m.replyTo).map(m => m.replyTo));
  return (Array.isArray(billionStatus?.pending) ? billionStatus.pending : []).filter(id => !answered.has(id));
};

// An unanswered message's meta line: the one being answered says nothing (its
// placeholder reply speaks), one whose turn ended with no reply says so, and
// one behind it waits.
function waitingWords(m, answering) {
  if (answering) return '';
  if (m.noReply) return 'no reply';
  return 'waiting for Agent007…';
}

// Cancel on the owner's message still waiting to be typed into Agent007's
// terminal (server/owner.js cancelOwnerMessage): tap, then tap again within
// ARM_MS, so a stray tap on a phone takes nothing back.
function cancelButton(m) {
  const sure = armed === m.id;
  const btn = el('button', 'chat-link chat-cancel', sure ? 'Tap again to cancel' : '× Cancel');
  btn.type = 'button';
  btn.disabled = cancelling.has(m.id);
  btn.setAttribute('aria-label', sure ? 'Confirm: cancel this message so Agent007 never gets it' : 'Cancel this message before Agent007 gets it');
  btn.onclick = () => {
    clearTimeout(armTimer);
    if (!sure) {
      armed = m.id;
      armTimer = setTimeout(() => { armed = null; renderWaiting(); }, ARM_MS);
    } else {
      armed = null;
      if (send({ type: 'chat-cancel', id: m.id })) cancelling.add(m.id);
    }
    renderWaiting();
  };
  return btn;
}

// The server's answer to a Cancel. Delivery won the race when typing had
// started: the message stands, and its bubble has already lost the button.
export function handleChatCancelled(msg) {
  cancelling.delete(msg.id);
  if (msg.delivered) toast('Already sent to Agent007');
  else if (msg.error) toast(msg.error);
  renderWaiting();
}

function bubble(m, detailsOpen, pendingIds, target, index) {
  const mine = m.from === 'owner';
  const reWords = !mine && m.replyTo ? reText(m.replyTo, index) : '';
  const unanswered = mine && !m.cancelled && pendingIds.has(m.id);
  const queued = mine && m.queued && !m.cancelled;
  const answering = unanswered && target === m.id;
  const row = el('div', `chat-msg ${mine ? 'mine' : 'theirs'}${unanswered ? ' pending' : ''}${queued ? ' queued' : ''}${m.cancelled ? ' cancelled' : ''}`);
  row.dataset.id = m.id;
  // Keyed, so a redraw keeps an unchanged bubble (and its own scroll) as it is.
  // A reply takes the key of its placeholder, so it replaces it in place.
  row.dataset.key = !mine && m.replyTo ? turnKey(m.replyTo) : m.id;
  const quotable = !m.cancelled && !!flatWords(m);
  row.dataset.rev = rev([m, pending.get(m.q?.id), errors.get(m.q?.id), unanswered, answering, reWords,
    queued && [armed === m.id, cancelling.has(m.id)], m.quotes && chatMessages.some(x => x.id === m.quotes), quotable]);
  const box = el('div', 'chat-bubble');
  if (m.q) {
    row.dataset.q = m.q.id;
    row.classList.add(m.q.status === 'open' ? 'open' : 'closed');
    box.appendChild(qLabel(m.q));
  }
  if (m.re) box.appendChild(el('span', 'chat-re', `re Q${m.re}`));
  const re = mine ? quotedLine(m) : reLine(reWords);
  if (re) box.appendChild(re);
  if (m.text || !m.files?.length) box.appendChild(chatText(m));
  if (m.files?.length) box.appendChild(sentFiles(m));
  const meta = [m.notice && 'System update', m.command && 'Command', m.screen && 'Agent007\'s terminal', m.voice && '(voice)', mine && m.via === 'telegram' && (m.name ? `${m.name} on Telegram` : 'Telegram'), time(m.at), m.cancelled ? 'Cancelled — Agent007 never got it' : queued ? 'queued' : unanswered && waitingWords(m, answering)].filter(Boolean);
  const metaLine = el('span', 'chat-meta', meta.join(' · '));
  if (mine) {
    // One row: Quote, then the time on the right.
    const foot = el('div', 'chat-own-foot');
    if (quotable) foot.append(quoteButton(m));
    foot.append(metaLine);
    box.appendChild(foot);
    if (queued) {
      const foot = el('div', 'chat-q-foot chat-cancel-foot');
      foot.appendChild(cancelButton(m));
      box.appendChild(foot);
    }
  } else {
    if (m.q) box.appendChild(questionFoot(m.q));
    box.appendChild(replyFoot(m, metaLine, detailsOpen, quotable));
  }
  row.appendChild(box);
  return row;
}

// The words of a message: Agent007's as markdown (markdown.js escapes every
// character first, so no HTML in them ever runs), the owner's and a copy of
// Agent007's terminal as typed.
function chatText(m) {
  if (m.from === 'owner' || m.screen) return el('p', 'chat-text', m.text);
  const box = el('div', 'chat-text md');
  box.innerHTML = renderMarkdown(m.text);
  return box;
}

// Under Agent007's message, one row: Work details on the left; the time and
// the Read aloud speaker on the right. Opened, the steps drop below the row.
function replyFoot(m, metaLine, detailsOpen, quotable) {
  const foot = el('div', 'chat-foot');
  const details = m.replyTo ? workDetails(m.workDetails) : null;
  if (details) { details.open = detailsOpen; foot.append(details); }
  const end = el('div', 'chat-foot-end');
  if (quotable) end.append(quoteButton(m));
  end.append(metaLine);
  if (!m.screen && readAloudSupported()) end.append(speakButton(m));
  foot.append(end);
  return foot;
}

const SPEAKER_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 6h2.5l3.5-3v10l-3.5-3h-2.5z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5"/><path d="M12.8 3.5a6 6 0 0 1 0 9"/></svg>';
const STOP_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1" fill="currentColor"/></svg>';
// 16px with a 1.05 stroke draws a 1.2px line, the weight of the header's
// gear and theme icons (14px at 1.2).
const MIC_SVG = '<svg width="16" height="16" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.05" stroke-linecap="round" aria-hidden="true"><rect x="5" y="1.5" width="4" height="6.5" rx="2"/><path d="M2.8 6.5a4.2 4.2 0 0 0 8.4 0"/><line x1="7" y1="10.7" x2="7" y2="12.5"/></svg>';
const CLIP_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 7.5l-5.6 5.6a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5l5.5-5.5"/></svg>';

// An Agent007 message's speaker: reads it aloud, and while it does, stops it.
function speakButton(m) {
  const btn = el('button', 'chat-speak');
  btn.type = 'button';
  btn.dataset.id = m.id;
  btn.onclick = () => {
    const now = chatMessages.find(x => x.id === m.id) || m;
    toggleSpeak(m.id, speakableText(now));
  };
  paintSpeakButton(btn);
  return btn;
}

function paintSpeakButton(btn) {
  const speaking = btn.dataset.id === speakingMessage();
  const label = speaking ? 'Stop reading' : 'Read aloud';
  if (btn.dataset.state === label) return;
  btn.dataset.state = label;
  btn.classList.toggle('speaking', speaking);
  btn.setAttribute('aria-pressed', String(speaking));
  btn.setAttribute('aria-label', label);
  btn.title = label;
  btn.innerHTML = speaking ? STOP_SVG : SPEAKER_SVG;
}

// The bar's read-aloud controls: the speaker that turns "read new messages
// aloud" on and off, and the one-tap "Resume reading" after a reload.
function renderReadHead() {
  const toggle = document.getElementById('chat-autoread');
  if (!toggle) return;
  const on = autoReadOn();
  toggle.setAttribute('aria-pressed', String(on));
  toggle.classList.toggle('on', on);
  const resume = document.getElementById('chat-resume');
  const waiting = needsResume();
  resume.hidden = !waiting;
  const queued = queuedCount();
  resume.textContent = queued ? `Resume reading (${queued} new)` : 'Resume reading';
}

// A password manager or AutoFill can pin its own overlay (the page's
// address, in tiny type) to a form field. None of these fields is a login.
function noAutofill(field) {
  for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) field.setAttribute(a, 'true');
  field.setAttribute('autocomplete', 'off');
}

// Read aloud's one line on why it could not read (Kokoro not set up, with
// the command), shown where Talk shows its own, above the text box.
let readProblem = null;
function paintReadAloud() {
  for (const btn of document.querySelectorAll('.chat-speak')) paintSpeakButton(btn);
  renderReadHead();
  const problem = readAloudProblem();
  if (problem !== readProblem) { readProblem = problem; voiceNote(problem || ''); }
}
onReadAloudChange(paintReadAloud);

// A message arrived over the socket. A new one from Agent007 is read aloud
// when "Read new messages aloud" is on and the tab is showing.
export function handleChatMessage(message) {
  const isNew = !chatMessages.some(m => m.id === message.id);
  if (unsettled && message.utterance === `chat-${unsettled.nonce}`) settle('');
  upsertChatMessage(message);
  renderWaiting();
  talkHeard(message);
  // While talking, the conversation speaks its own replies; read-aloud waits.
  if (isNew && message.from !== 'owner' && !message.screen && waitingActive && !talkOn()) readNew(message.id, speakableText(message));
}

// The box's mic: the terminal mic's logic and limits (voice.js), with speech
// appended to the box as text. Nothing is sent: the owner taps Send. In
// "Answers Q3" mode the dictated text answers Q3, like typed text.
export const CHAT_VOICE = {
  name: 'chat',
  button: () => document.getElementById('chat-mic'),
  indicator: () => document.getElementById('chat-voice'),
  unavailable: () => (talkOn() ? 'You are talking to Agent007 — End it to dictate'
    : waitingActive && document.getElementById('chat-input') ? null : 'Open the Agent007 tab to dictate'),
  deliver(text) {
    const input = document.getElementById('chat-input');
    if (!input || !waitingActive) return false;
    input.value = appendTranscript(input.value, text);
    fitInput(input);
    return true;
  },
  // A keyboard, not a phone's: the box takes focus so Enter sends. On a
  // phone that would pop the keyboard over the thread.
  refocus() {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    document.getElementById('chat-input')?.focus();
  },
  undelivered: 'Voice input stopped — the text box is gone',
};

export const toggleChatVoice = () => toggleVoice(CHAT_VOICE);

let toastTimer = null;
const TOAST_MS = 1800;
function toast(text) {
  const note = document.getElementById('chat-toast');
  if (!note) return;
  note.textContent = text;
  note.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { note.hidden = true; }, TOAST_MS);
}

// The Chat view's end of the bar: the open questions chip, Resume reading
// when the browser wants a tap first, and the speaker that turns reading new
// messages aloud on and off. Built once.
function readHead() {
  const head = el('div', 'chat-head');
  head.id = 'chat-head';
  if (!readAloudSupported()) return head;
  const resume = el('button', 'chat-resume billion-bar-control', 'Resume reading');
  resume.id = 'chat-resume';
  resume.type = 'button';
  resume.title = 'The browser lets a page speak only after a tap: tap to go on reading new messages aloud';
  resume.hidden = true;
  resume.onclick = () => resumeReading();
  const toggle = el('button', 'chat-autoread billion-bar-control');
  toggle.id = 'chat-autoread';
  toggle.type = 'button';
  // Named for what it does; aria-pressed says whether it is on. The word
  // shows beside the icon where the bar has room (style.css).
  toggle.setAttribute('aria-label', 'Read new messages aloud');
  toggle.title = 'Read new messages aloud';
  toggle.innerHTML = SPEAKER_SVG;
  toggle.appendChild(el('span', 'chat-autoread-label', 'Read aloud'));
  // While something is being read, a tap means "be quiet": it stops the
  // speech and leaves reading new messages aloud off.
  toggle.onclick = () => {
    const speaking = speakingMessage() !== null || queuedCount() > 0;
    if (speaking) stopReading();
    setAutoRead(speaking ? false : !autoReadOn());
    toast(`Read aloud: ${autoReadOn() ? 'on' : 'off'}`);
  };
  head.append(resume, toggle);
  return head;
}

// The bar's controls, the thread's scroller, the jump and the text box, built once:
// the box lives outside what re-renders, so a broadcast never eats a draft.
function shell() {
  const board = document.getElementById('waiting-board');
  const list = document.getElementById('waiting-list');
  if (!board || !list) return null;
  if (!document.getElementById('chat-compose')) {
    // The open questions chip opens the Open questions panel.
    const strip = el('button', 'chat-strip billion-bar-control');
    strip.id = 'chat-strip';
    strip.type = 'button';
    strip.setAttribute('aria-controls', 'chat-questions');
    strip.hidden = true;
    strip.onclick = () => setQuestionsOpen(!panelOpen);
    const head = readHead();
    head.prepend(strip);
    const bar = document.getElementById('billion-bar');
    if (bar) bar.appendChild(head);
    else board.prepend(head);
    // The panel covers the thread only, so the box stays below it.
    const body = el('div', 'chat-body');
    board.insertBefore(body, list);
    body.append(list, questionsPanel());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && waitingActive && document.getElementById('chat-questions')?.hidden === false) {
        e.preventDefault();
        setQuestionsOpen(false);
      }
    });

    // A short-lived line over the thread saying what a tap just did.
    const note = el('div', 'chat-toast');
    note.id = 'chat-toast';
    note.setAttribute('role', 'status');
    note.hidden = true;
    body.appendChild(note);

    const jump = el('button', 'chat-jump', 'New messages ↓');
    jump.id = 'chat-jump';
    jump.type = 'button';
    jump.hidden = true;
    jump.onclick = () => { list.scrollTop = list.scrollHeight; jump.hidden = true; };
    list.onscroll = () => { if (atBottom(list)) jump.hidden = true; };

    const form = el('form', 'chat-compose');
    form.id = 'chat-compose';
    const target = el('div', 'chat-target');
    target.id = 'chat-target';
    target.hidden = true;
    const row = el('div', 'chat-compose-row');
    row.id = 'chat-compose-row';
    const input = el('textarea', 'chat-control');
    input.id = 'chat-input';
    input.rows = 1;
    input.setAttribute('aria-label', 'Message Agent007');
    noAutofill(input);
    if (restored?.text) input.value = restored.text;
    input.oninput = () => { fitInput(input); renderSlashHint(); };
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        submit();
      }
    };
    const clip = el('button', 'chat-mic chat-control chat-attach');
    clip.id = 'chat-attach';
    clip.type = 'button';
    clip.innerHTML = CLIP_SVG;
    clip.title = 'Attach files (or paste a screenshot, or drop files here)';
    clip.setAttribute('aria-label', 'Attach files');
    const pick = el('input');
    pick.type = 'file';
    pick.multiple = true;
    pick.hidden = true;
    pick.id = 'chat-attach-input';
    clip.onclick = () => pick.click();
    pick.onchange = () => { attachFiles(pick.files); pick.value = ''; };
    const chips = el('div', 'chat-files-pending');
    chips.id = 'chat-files';
    chips.hidden = true;
    const mic = el('button', 'chat-mic chat-control');
    mic.id = 'chat-mic';
    mic.type = 'button';
    mic.innerHTML = MIC_SVG;
    mic.title = 'Dictate a reply (it is not sent until you tap Send)';
    mic.setAttribute('aria-label', 'Dictate a reply');
    mic.setAttribute('aria-pressed', 'false');
    mic.onclick = () => toggleChatVoice();
    const voice = el('div', 'chat-voice');
    voice.id = 'chat-voice';
    voice.style.display = 'none';
    voice.setAttribute('aria-hidden', 'true');
    voice.append(el('span', 'voice-indicator-dot'), el('span', 'voice-indicator-text'));
    const btn = el('button', 'waiting-send chat-control', 'Send');
    btn.id = 'chat-send';
    btn.type = 'submit';
    const tg = el('div', 'chat-telegram');
    tg.id = 'chat-telegram';
    tg.setAttribute('role', 'status');
    tg.hidden = true;
    const notice = el('div', 'chat-notice');
    notice.id = 'chat-notice';
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    const error = el('p', 'waiting-error');
    error.id = 'chat-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    form.onsubmit = (e) => { e.preventDefault(); submit(); };
    row.append(input, clip, pick, mic, talkButton(), btn);
    const slash = el('p', 'chat-slash-hint', SLASH_HINT);
    slash.id = 'chat-slash-hint';
    slash.hidden = true;
    form.append(tg, notice, target, chips, voice, talkBar(), row, slash, error);
    board.append(jump, form);
    if (input.value) fitInput(input);
    board.addEventListener('paste', (e) => {
      // Under the Terminal pill a paste is the terminal's (terminal.js).
      if (billionTermOn) return;
      const files = [...(e.clipboardData?.files || [])];
      if (!files.length) return;
      e.preventDefault();
      attachFiles(files, 'screenshot');
    });
    dropTarget(board);
  }
  return list;
}

// Files dropped anywhere on the tab attach to the box. Stopped here, so the
// terminal viewport's own drop (an upload to the selected agent) never sees them.
function dropTarget(board) {
  let depth = 0;
  // Under the Terminal pill a drop is the terminal's, as on any terminal tab.
  const hasFiles = (e) => !billionTermOn && [...(e.dataTransfer?.types || [])].includes('Files');
  board.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    depth++;
    board.classList.add('dropping');
  });
  board.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
  });
  board.addEventListener('dragleave', (e) => {
    if (billionTermOn) return;
    e.stopPropagation();
    if (--depth <= 0) { depth = 0; board.classList.remove('dropping'); }
  });
  board.addEventListener('drop', (e) => {
    if (billionTermOn) return;
    e.preventDefault();
    e.stopPropagation();
    depth = 0;
    board.classList.remove('dropping');
    if (e.dataTransfer?.files?.length) attachFiles(e.dataTransfer.files);
  });
}


// Under the box while it holds a slash command (server/owner.js, slashCommand).
function renderSlashHint() {
  const hint = document.getElementById('chat-slash-hint');
  const text = document.getElementById('chat-input')?.value.trim() || '';
  if (!hint) return;
  hint.hidden = answerTarget() || !/^\/(?!\/)[^\s\x00-\x1f\x7f][^\x00-\x1f\x7f]*$/.test(text);
  // With a quote it is a message about the quote, never a command (server/owner.js ownerSays).
  hint.textContent = quoting ? QUOTED_SLASH_HINT : SLASH_HINT;
}

export function renderComposer() {
  const input = document.getElementById('chat-input');
  if (!input) return;
  const target = answerTarget();
  const chip = document.getElementById('chat-target');
  chip.hidden = !target;
  chip.innerHTML = '';
  if (target) {
    chip.append(el('span', null, `Answers Q${target.n}: `), el('span', 'chat-target-text', target.text));
    const x = el('button', 'chat-target-x', '×');
    x.type = 'button';
    x.title = 'Send as a message instead';
    x.setAttribute('aria-label', `Don't answer Q${target.n}; send as a message`);
    x.onclick = () => { replyTo = null; renderComposer(); };
    chip.appendChild(x);
  } else if (quoting) {
    chip.hidden = false;
    chip.append(el('span', null, 're: '), el('span', 'chat-target-text', `“${quoting.text}”`));
    const x = el('button', 'chat-target-x', '×');
    x.type = 'button';
    x.title = 'Drop the quote';
    x.setAttribute('aria-label', 'Drop the quote');
    x.onclick = () => { quoting = null; renderComposer(); document.getElementById('chat-input')?.focus(); };
    chip.appendChild(x);
  }
  const running = billionRunning();
  input.placeholder = !running ? 'Start Agent007 to send'
    : target ? `Answer Q${target.n}`
    // A phone's box is too narrow for the hint; typing / still shows how.
    : window.matchMedia?.(PHONE).matches ? 'Message Agent007' : 'Message Agent007, or /command to run one';
  document.getElementById('chat-send').disabled = !!sending;
  document.getElementById('chat-send').textContent = sending ? 'Sending' : 'Send';
  renderAttached();
  renderSlashHint();
  const error = document.getElementById('chat-error');
  error.textContent = sendError;
  error.hidden = !sendError;
  renderNotice();
  renderTelegram();
}

// The chip: how many questions are open, "!" when one is blocking.
function renderStrip() {
  const strip = document.getElementById('chat-strip');
  const open = openItems();
  strip.hidden = !open.length;
  strip.innerHTML = '';
  if (!open.length) return;
  const many = open.length === 1 ? '' : 's';
  strip.setAttribute('aria-expanded', String(panelOpen));
  const blocking = open.some(q => q.urgency === 'blocking');
  strip.setAttribute('aria-label', `${open.length} open question${many}${blocking ? ', blocking' : ''}: ${panelOpen ? 'hide' : 'show'} them by ${groupBy}`);
  strip.classList.toggle('blocking', blocking);
  if (blocking) strip.appendChild(el('b', 'waiting-urgent', '!'));
  const label = el('span', 'chat-strip-label');
  label.append('open', el('span', 'chat-wide', ` question${many}`));
  strip.append(el('span', 'chat-strip-count', String(open.length)), label);
}

// --- The Open questions panel: open questions by project or by type, answered
// in place. Opened from the bar's chip or the tab's badge; open or closed, the
// grouping and each section's open or closed are kept per browser.
const PANEL_KEY = 'agent007-questions-open';
const BY_KEY = 'agent007-questions-by';
const SECTION_KEY = (by, name) => `agent007-questions-section:${by}:${name}`;
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch {} },
};
let panelOpen, groupBy;
const PHONE = '(max-width: 700px)';

const openItems = () => waitingItems.filter(item => item.status === 'open').sort(byUrgency);

// One group per project (or type) with something open, its questions most
// urgent then oldest. Grouped in that order, so each group lands where its
// most urgent question falls: blocking groups first, then by oldest.
export function questionGroups(items = waitingItems, by = groupBy) {
  const groups = new Map();
  for (const item of items.filter(i => i.status === 'open').sort(byUrgency)) {
    const name = (by === 'type' ? item.type || 'other' : item.project || 'general');
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  return [...groups].map(([name, list]) => ({ name, items: list }));
}

const asGrouping = (by) => (by === 'type' ? 'type' : 'project');

export function setGroupBy(by) {
  groupBy = asGrouping(by);
  store.set(BY_KEY, groupBy);
  renderWaiting();
}

// What a page load reads back from this browser; a test calls it to stand in for a refresh.
export function _reloadQuestionPrefs() {
  panelOpen = store.get(PANEL_KEY) === '1';
  groupBy = asGrouping(store.get(BY_KEY));
}
_reloadQuestionPrefs();

export function setQuestionsOpen(open, { focus = true } = {}) {
  panelOpen = open;
  store.set(PANEL_KEY, open ? '1' : '0');
  renderWaiting();
  if (focus) document.getElementById(open ? 'chat-questions-close' : 'chat-strip')?.focus();
}

// The thread's bubble for a question: scrolled to and flashed.
function jumpTo(id) {
  flashRow(document.querySelector(`.chat-msg[data-q="${CSS.escape(id)}"]`));
}

function flashRow(row) {
  if (!row) return;
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.remove('flash');
  void row.offsetWidth;   // restart the animation
  row.classList.add('flash');
}

function age(iso) {
  const mins = (Date.now() - Date.parse(iso)) / 60000;
  if (Number.isNaN(mins)) return '';
  return mins < 1 ? 'now' : mins < 60 ? `${Math.floor(mins)}m` : mins < 1440 ? `${Math.floor(mins / 60)}h` : `${Math.floor(mins / 1440)}d`;
}

function questionRow(q) {
  const row = el('div', 'chat-questions-row');
  row.dataset.q = q.id;
  const line = el('button', 'chat-questions-line');
  line.type = 'button';
  line.title = `${q.text}\n\nShow in the thread`;
  line.append(qLabel(q), el('span', 'chat-questions-text', String(q.text).split('\n')[0]), el('span', 'chat-questions-age', age(q.at)));
  line.onclick = () => { setQuestionsOpen(false, { focus: false }); jumpTo(q.id); };
  const actions = el('div', 'chat-questions-actions');
  if (Array.isArray(q.choices) && q.choices.length) actions.appendChild(choiceButtons(q));
  // Full screen on a phone, over the box: it closes so the box can be typed in.
  actions.appendChild(replyButton(q, () => {
    if (window.matchMedia?.(PHONE).matches) setQuestionsOpen(false, { focus: false });
    replyToQuestion(q.id);
  }));
  row.append(line, actions);
  const error = errorLine(q);
  if (error) row.appendChild(error);
  return row;
}

// A section: an <h3> (so screen readers can jump between sections) wrapping a
// button (name, count, "!" when a blocking question is inside, chevron),
// closed until tapped open. The button controls the body holding the rows.
function questionSection(name, items) {
  const key = SECTION_KEY(groupBy, name);
  const open = store.get(key) === '1';
  const section = el('section', 'chat-questions-group');
  section.classList.toggle('open', open);
  const head = el('button', 'chat-questions-project');
  head.type = 'button';
  head.setAttribute('aria-expanded', String(open));
  const body = el('div', 'chat-questions-body');
  body.id = `qsec-${groupBy}-${encodeURIComponent(name).replace(/%/g, '_')}`;
  body.hidden = !open;
  head.setAttribute('aria-controls', body.id);
  const blocking = items.some(q => q.urgency === 'blocking');
  head.setAttribute('aria-label', `${name}, ${items.length} open${blocking ? ', blocking' : ''}`);
  head.append(el('span', 'chat-questions-name', name), el('span', 'chat-questions-count', String(items.length)));
  if (blocking) head.appendChild(el('b', 'waiting-urgent chat-questions-urgent', '!')).setAttribute('aria-hidden', 'true');
  head.appendChild(el('span', 'chat-questions-chevron', '▾')).setAttribute('aria-hidden', 'true');
  head.onclick = () => {
    store.set(key, open ? '0' : '1');
    renderWaiting();
    document.querySelector(`.chat-questions-project[data-name="${CSS.escape(name)}"]`)?.focus({ preventScroll: true });
  };
  head.dataset.name = name;
  section.dataset.key = name;
  section.dataset.rev = rev([open, items, items.map(q => [pending.get(q.id), errors.get(q.id)])]);
  section.append(el('h3', 'chat-questions-heading'), body);
  section.firstChild.appendChild(head);
  if (open) for (const q of items) body.appendChild(questionRow(q));
  return section;
}

function renderPanel() {
  const panel = document.getElementById('chat-questions');
  const groups = questionGroups();
  const shown = panelOpen && groups.length > 0;
  panel.hidden = !shown;
  document.getElementById('waiting-board').classList.toggle('questions-open', shown);
  for (const b of panel.querySelectorAll('.chat-questions-by button')) b.setAttribute('aria-pressed', String(b.value === groupBy));
  const body = document.getElementById('chat-questions-body');
  // In place, never emptied, so the reader keeps their place in a long list.
  patchChildren(body, shown ? groups.map(({ name, items }) => questionSection(name, items)) : []);
}

function questionsPanel() {
  const panel = el('div', 'chat-questions');
  panel.id = 'chat-questions';
  panel.setAttribute('role', 'region');
  panel.setAttribute('aria-label', 'Open questions');
  panel.hidden = true;
  const head = el('div', 'chat-questions-head');
  const close = el('button', 'chat-questions-close chat-control', '×');
  close.id = 'chat-questions-close';
  close.type = 'button';
  close.title = 'Back to the chat (Esc)';
  close.setAttribute('aria-label', 'Close open questions');
  close.onclick = () => setQuestionsOpen(false);
  // by project | by type
  const by = el('div', 'chat-questions-by');
  by.setAttribute('role', 'group');
  by.setAttribute('aria-label', 'Group questions');
  for (const value of ['project', 'type']) {
    const b = el('button', '', `by ${value}`);
    b.type = 'button';
    b.value = value;
    b.onclick = () => setGroupBy(value);
    by.appendChild(b);
  }
  head.append(el('h2', 'chat-questions-title', 'Open questions'), by, close);
  const body = el('div', 'chat-questions-body');
  body.id = 'chat-questions-body';
  panel.append(head, body);
  return panel;
}

// toBottom: the tab was just opened, so start at the newest.
export function renderWaiting({ toBottom = false } = {}) {
  // Settled: the server moved it on, so it is no longer ours to wait for.
  // A pending tap or Undo is settled when the question's status changes; an
  // error line stays until it does.
  for (const [id, status] of pending) {
    if (waitingItems.find(item => item.id === id)?.status !== status) pending.delete(id);
  }
  for (const [id, { status }] of errors) {
    if (waitingItems.find(item => item.id === id)?.status !== status) errors.delete(id);
  }
  if (replyTo && !answerTarget()) replyTo = null;
  // The quoted message left the thread (the cap): the server could not quote it.
  if (quoting && chatMessages.length && !chatMessages.some(m => m.id === quoting.id)) quoting = null;
  if (!waitingActive) return;
  const list = shell();
  if (!list) return;
  const follow = toBottom || atBottom(list);
  const keep = list.scrollTop;
  clearTimeout(undoTimer);
  undoSoonest = Infinity;
  // Updated in place rather than emptied and refilled, so a broadcast never
  // moves a reader who has scrolled up the thread.
  // Keyed by data-key, so Work details opened on the placeholder stay open on the reply.
  const expanded = new Set([...list.children].filter(row => row.querySelector('.chat-work-details[open]')).map(row => row.dataset.key));
  threadIndex.of = null;   // worked out afresh for this redraw
  // A placeholder about to become its reply: focus inside it moves to the
  // reply's own Work details (or its bubble), not to whatever element sits
  // at the same place in the reply's different markup.
  const oldPlaceholder = list.querySelector('.chat-msg.placeholder');
  const focusIn = oldPlaceholder?.contains(document.activeElement) ? oldPlaceholder.dataset.key : null;
  const pendingIds = new Set(waitingOnBillion());
  const target = placeholderTarget(pendingIds, billionStatus?.currentRequest ?? pendingIds.values().next().value);
  const nodes = chatMessages.map((m, i) => bubble(m, expanded.has(m.id) || expanded.has(turnKey(m.replyTo)), pendingIds, target?.id, i));
  // The placeholder goes last, where the reply will land; kept as the same
  // node while it stands, so its live region is not re-created per step.
  let placeholder = null;
  if (target) {
    placeholder = [...list.children].find(row => row.classList.contains('placeholder') && row.dataset.key === turnKey(target.id) && row.dataset.rev === placeholderRev(target.id))
      || placeholderShell(target, expanded.has(turnKey(target.id)));
    nodes.push(placeholder);
  }
  if (!chatMessages.length) {
    const empty = el('p', 'waiting-empty', 'Nothing here yet. Say something to Agent007.');
    empty.dataset.key = 'empty';
    empty.hidden = !!noticeText();
    nodes.push(empty);
  }
  patchChildren(list, nodes);
  if (focusIn && !list.querySelector('.chat-msg.placeholder')?.contains(document.activeElement)) {
    const reply = [...list.children].find(row => row.dataset.key === focusIn && !row.classList.contains('placeholder'));
    const to = reply?.querySelector('.chat-work-details summary') || reply?.querySelector('.chat-speak');
    to?.focus({ preventScroll: true });
  }
  if (placeholder) {
    paintPlaceholder(placeholder, target);
    // Its step log follows the newest step.
    const log = placeholder.querySelector('.chat-step-log');
    log.scrollTop = log.scrollHeight;
  }
  // Drawn again when an Undo link's minute is up, so it goes.
  if (undoSoonest < Infinity) undoTimer = setTimeout(() => renderWaiting(), Math.min(undoSoonest, UNDO_MS) + 50);
  const jump = document.getElementById('chat-jump');
  if (follow) {
    list.scrollTop = list.scrollHeight;
    // On a phone the panel is shown after this runs, at height 0 until then.
    if (toBottom) requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; });
    jump.hidden = true;
  } else {
    list.scrollTop = keep;
    if (chatMessages.at(-1)?.id !== lastShown) jump.hidden = false;
  }
  lastShown = chatMessages.at(-1)?.id ?? null;
  renderStrip();
  renderPanel();
  renderComposer();
  renderReadHead();
  initSubTabs(() => renderWaiting({ toBottom: true }), (which, opts) => paintBillionTerm(opts));
  renderRound();
  renderBillionStatus();
}
