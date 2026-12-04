// Read aloud: Agent007's messages spoken by Kokoro on the computer running
// Agent 007 (server/tts.js), and only by it: no browser voice, so it sounds the
// same everywhere and nothing leaves that computer. A speaker button on each
// message speaks it (tap again to stop), and "Read new messages aloud" speaks
// each new one as it arrives, queued so two never overlap. Each piece of a
// message is fetched as a WAV (POST /api/voice/speak) and played through one
// audio element, the next fetched while one plays; the first piece is short,
// so the voice starts quickly. Without Kokoro set up, a tap says so in one
// line with the setup command, and nothing is spoken. Browsers only let a page
// play sound after a tap on it, so an auto-read left on across a reload waits
// for one tap on "Resume reading".
//
// The text preparation is pure and exported for tests (server/talk.js and
// server/voice.js use it too): markdown stripped, URLs read as "link", Q51 as
// "question 51", a question's choices read at the end, and long text cut into
// sentence-sized pieces.

import { authHeaders } from './auth.js';

const AUTO_KEY = 'agent007-read-aloud';
const VOICE_KEY = 'agent007-voice';          // a Kokoro voice id, from Settings
const SPEED_KEY = 'agent007-voice-speed';    // Kokoro's speed, from Settings
// With user accounts on, /api/voice is behind login: the bearer token too.
const headers = () => ({ ...authHeaders(), 'X-Agent007-Voice': '1', 'Content-Type': 'application/json' });

// Kokoro's pieces: a short first one, made in a fraction of a second, then
// longer ones (fewer seams in the voice), each made while the one before plays.
export const FIRST_CHUNK_CHARS = 80;
const CHUNK_CHARS = 250;
const PIECE_TIMEOUT_MS = 20_000;   // a piece that has not come by then is skipped

// --- Pure text preparation ---

// Markdown and links into what a person would say.
export function plainForSpeech(text) {
  let t = String(text ?? '');
  t = t.replace(/```[\s\S]*?(```|$)/g, ' (code block) ');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');           // images: alt text
  t = t.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1');         // [text](url): text
  t = t.replace(/<(https?:\/\/[^>\s]+)>/g, 'link');
  t = t.replace(/\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi, 'link');
  t = t.replace(/`([^`]*)`/g, '$1');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');                  // headings
  t = t.replace(/^\s{0,3}>\s?/gm, '');                       // quotes
  t = t.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');           // list markers
  t = t.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '');     // rules
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2');
  t = t.replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/gm, '$1$2');
  t = t.replace(/~~(.+?)~~/g, '$1');
  t = t.replace(/\bQ(\d+)\b/g, 'question $1');
  t = t.replace(/(^|\s)#(\d+)\b/g, '$1number $2');
  t = t.replace(/\s+->\s+|\s+→\s+/g, ' to ');
  // A line break is a pause: end the line as a sentence if it isn't one.
  t = t.split('\n').map(line => line.trim()).filter(Boolean)
    .map(line => /[.!?:;,]$/.test(line) ? line : `${line}.`).join(' ');
  return t.replace(/\s+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').replace(/\.{2,}/g, '.').trim();
}

// What the speaker button reads for one chat message: a question says its
// number first and its choices last, while it is still open.
export function speakableText(m) {
  if (!m) return '';
  const parts = [];
  if (m.q) parts.push(`Question ${m.q.n}.`);
  parts.push(plainForSpeech(m.text));
  const q = m.q;
  if (q && q.status === 'open' && Array.isArray(q.choices) && q.choices.length) {
    const choices = q.choices.map(c => plainForSpeech(c).replace(/\.$/, ''));
    const rec = q.recommended ? `; recommended: ${plainForSpeech(q.recommended).replace(/\.$/, '')}` : '';
    parts.push(`Choices: ${choices.join(', ')}${rec}.`);
  }
  return parts.filter(Boolean).join(' ');
}

// Cut text into pieces of at most max characters, on sentence ends where it
// can, then on commas, then on spaces.
export function chunkForSpeech(text, max = CHUNK_CHARS) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const pieces = [];
  const split = (s, re) => s.split(re).map(x => x.trim()).filter(Boolean);
  for (const sentence of split(t, /(?<=[.!?])\s+/)) {
    if (sentence.length <= max) { pieces.push(sentence); continue; }
    for (const clause of split(sentence, /(?<=[,;:])\s+/)) {
      if (clause.length <= max) { pieces.push(clause); continue; }
      let line = '';
      for (const word of clause.split(' ')) {
        if (line && line.length + 1 + word.length > max) { pieces.push(line); line = ''; }
        line = line ? `${line} ${word}` : word;
        while (line.length > max) { pieces.push(line.slice(0, max)); line = line.slice(max); }
      }
      if (line) pieces.push(line);
    }
  }
  // Short neighbours back together, so the voice doesn't pause every few words.
  const chunks = [];
  for (const piece of pieces) {
    const last = chunks.at(-1);
    if (last !== undefined && last.length + 1 + piece.length <= max) chunks[chunks.length - 1] = `${last} ${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

// A Talk to Agent007 progress update: Agent007's status line (else the last
// line of its progress box) cut to its first few words, with code, URLs,
// paths, flags and file names left out, and a raw tool call said as what it
// does (or not at all). '' when nothing sayable is left.
const PROGRESS_WORDS = 8;
const TOOL_WORDS = {
  bash: 'Running a command', read: 'Reading files', edit: 'Editing files', write: 'Writing a file',
  grep: 'Searching', glob: 'Searching', websearch: 'Searching the web', webfetch: 'Reading a web page',
};
export function progressPhrase(status, max = PROGRESS_WORDS) {
  const steps = status?.progress?.[status?.currentRequest];
  const lastStep = Array.isArray(steps) ? steps.at(-1) : '';
  const raw = String(status?.text || (typeof lastStep === 'string' ? lastStep : lastStep?.text) || '');
  const tool = raw.match(/^\s*(?:mcp__[\w-]+?__)?(\w+)\s*\(/);
  if (tool) return TOOL_WORDS[tool[1].toLowerCase()] || '';
  const t = raw
    .replace(/```[\s\S]*?(```|$)|`[^`]*`?/g, ' ')
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ')
    .replace(/\S*[/\\]\S*/g, ' ')                        // paths
    .replace(/(^|\s)--?[a-z][\w-]*/gi, ' ')                // flags
    .replace(/\b[\w-]+\.[a-z][a-z0-9]{0,4}\b/g, ' ')        // file.ext
    .split(/[.;:!?()\n—–]|\s-\s/)[0];
  const words = t.split(/\s+/).map(w => w.replace(/^[,"']+|[,"']+$/g, '')).filter(Boolean);
  if (!words.some(w => /[a-z]{2}/i.test(w))) return '';
  return words.slice(0, max).join(' ');
}

// The step log heading for one pending message. `queued`: it still waits in
// Agent007's queue, not given to Agent007 yet, and the heading says what
// Agent007 is busy with instead (its status line, as progressPhrase says it).
// `first`: Agent007 has it and it is the one being answered. waiting.js shows it and progressSpeech says it,
// so they cannot differ. A dropped link keeps the message; what Agent007 is
// doing is unknown until it reconnects.
export function progressHeading(status, first, queued = false) {
  if (status?.disconnected) return 'Reconnecting… your message is kept';
  if (queued) {
    const doing = progressPhrase(status);
    return doing ? `Waiting for Agent007 to finish: ${doing}` : 'Waiting for Agent007 to finish its current step';
  }
  return first ? 'Agent007 is working on this' : 'Agent007 has this, and is answering your earlier message first';
}

// What a progress update says: for a message still queued, why it waits;
// else Agent007's status line, else the heading of the request it is on, else
// nothing.
export function progressSpeech(status) {
  if (status?.currentRequest && status.requestQueued) return progressHeading(status, true, true);
  return progressPhrase(status) || (status?.currentRequest ? progressHeading(status, true) : '');
}

// Kokoro's pieces of a text: the first at most FIRST_CHUNK_CHARS (on a
// sentence or clause end where it can), the rest at most CHUNK_CHARS.
export function speechChunks(text, first = FIRST_CHUNK_CHARS, rest = CHUNK_CHARS) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const head = chunkForSpeech(t, first)[0];
  if (!head) return [];
  return [head, ...chunkForSpeech(t.slice(head.length), rest)];
}

// --- The voice: what the server can do, and this browser's choice ---

const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, value); } catch {} },
};

let server = null;       // GET /api/voice's answer, once it came
let loading = null;

// What the computer running Agent 007 can do (whisper.cpp, Kokoro, the voices).
export function loadVoiceState(fresh = false) {
  if (loading && !fresh) return loading;
  loading = fetch('/api/voice', { headers: { ...authHeaders(), 'X-Agent007-Voice': '1' } })
    .then(res => (res.ok ? res.json() : null))
    .catch(() => null)
    .then(state => {
      if (state) server = state;
      else loading = null;   // asked again next time
      changed();
      return server;
    });
  return loading;
}
export const voiceState = () => server;
// One line on why Kokoro cannot speak, or null when it can (or is not known yet).
export const speechMissing = () => (server && !server.tts ? server.ttsMissing : null);

export const savedVoice = () => store.get(VOICE_KEY) || '';
export function setVoice(id) { store.set(VOICE_KEY, id || null); changed(); }
export function savedSpeed() { const n = Number(store.get(SPEED_KEY)); return n > 0 ? n : null; }
export function setSpeed(n) { store.set(SPEED_KEY, n ? String(n) : null); changed(); }
// The voice and speed to ask Kokoro for: this browser's pick if the server
// still offers it, else nothing (the server's default).
export function voiceChoice() {
  const voice = savedVoice(), speed = savedSpeed();
  return {
    ...(voice && (!server || server.voices?.some(v => v.id === voice)) ? { voice } : {}),
    ...(speed && (!server || server.speeds?.includes(speed)) ? { speed } : {}),
  };
}

// --- The speaker ---

export const readAloudSupported = () => typeof window !== 'undefined' && typeof window.Audio === 'function' && typeof window.fetch === 'function';

// A tenth of a second of silence, played inside a tap so the element may play later.
let silentUrl = null;
function silentClip() {
  if (silentUrl) return silentUrl;
  const n = 2400, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 24000, true); v.setUint32(28, 48000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, n * 2, true);
  try { silentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' })); } catch { silentUrl = ''; }
  return silentUrl;
}

let speakingId = null;      // the message being spoken now
let queue = [];             // [{ id, text }] waiting their turn
let gen = 0;                // bumped on every stop, so a stale end does nothing
let unlocked = false;       // the page has had a tap that let it play sound
let player = null;          // the one audio element the pieces play through
let fetches = null;         // AbortController for the pieces being fetched
let problem = null;         // one line on why the last message could not be read
const listeners = new Set();

export const autoReadOn = () => store.get(AUTO_KEY) === '1';
export const speakingMessage = () => speakingId;
export const queuedCount = () => queue.length;
export const readAloudProblem = () => problem;
// Auto-read is on but nothing here has been tapped since the page loaded.
export const needsResume = () => autoReadOn() && !unlocked;

export function onReadAloudChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function changed() { for (const fn of listeners) { try { fn(); } catch (e) { console.warn('[read aloud]', e); } } }

// Inside a tap: the audio element plays a silent clip, which lets it play the
// pieces that come later (iOS asks for this).
function unlock() {
  unlocked = true;
  if (typeof window === 'undefined' || typeof window.Audio !== 'function') return;
  player ??= new window.Audio();
  try {
    player.src = silentClip();
    const p = player.play();
    p?.catch?.(() => {});
  } catch {}
}

function fail(line) {
  problem = line;
  console.warn('[read aloud]', line);
}

// One piece as a WAV Blob, or { error, noTts }.
async function fetchPiece(text, signal) {
  try {
    const res = await fetch('/api/voice/speak', {
      method: 'POST', headers: headers(), signal,
      body: JSON.stringify({ text, ...voiceChoice() }),
    });
    if (res.ok) return await res.blob();
    const body = await res.json().catch(() => ({}));
    return { error: body.error || `HTTP ${res.status}`, noTts: !!body.noTts };
  } catch (err) {
    return { error: err?.name === 'AbortError' ? 'stopped' : 'Could not reach Agent 007.' };
  }
}

let stopPiece = null;       // ends the piece playing (stopReading's pause fires no event)

function playBlob(blob, mine) {
  return new Promise(resolve => {
    if (mine !== gen || !player) return resolve(false);
    const url = URL.createObjectURL(blob);
    const done = (ok) => {
      if (stopPiece !== done) return;
      stopPiece = null;
      player.onended = player.onerror = null;
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    stopPiece = done;
    player.onended = () => done(true);
    player.onerror = () => done(false);
    player.src = url;
    const p = player.play();
    if (p?.catch) p.catch(() => done(false));
  });
}

// Speak one message now, after anything already speaking is stopped.
async function speakNow(id, text) {
  const mine = ++gen;
  if (speechMissing()) { fail(speechMissing()); speakingId = null; queue = []; changed(); return; }
  const pieces = speechChunks(text);
  if (!pieces.length) { next(); return; }
  speakingId = id;
  problem = null;
  fetches = new AbortController();
  const signal = fetches.signal;
  const timed = (piece) => {
    const timer = AbortSignal.any && AbortSignal.timeout ? AbortSignal.any([signal, AbortSignal.timeout(PIECE_TIMEOUT_MS)]) : signal;
    return fetchPiece(piece, timer);
  };
  changed();
  let nextPiece = timed(pieces[0]);
  let misses = 0;
  for (let i = 0; i < pieces.length; i++) {
    const got = await nextPiece;
    if (mine !== gen) return;
    nextPiece = i + 1 < pieces.length ? timed(pieces[i + 1]) : null;
    if (!(got instanceof Blob)) {
      if (got.noTts) {
        server = { ...(server || {}), tts: null, ttsMissing: got.error };
        fail(got.error);
        queue = [];
        break;
      }
      if (++misses >= 2) { fail(`Read aloud stopped: ${got.error}`); break; }
      continue;
    }
    if (!(await playBlob(got, mine))) {
      if (mine !== gen) return;
      if (++misses >= 2) { fail('Read aloud stopped: this browser could not play the audio.'); break; }
      continue;
    }
    misses = 0;
  }
  if (mine !== gen) return;
  finish();
}

function finish() {
  gen++;
  speakingId = null;
  fetches?.abort();          // a piece fetched ahead that will not be played
  fetches = null;
  next();
}

function next() {
  const item = queue.shift();
  if (item) speakNow(item.id, item.text);
  else changed();
}

// Stop speaking and drop the queue.
export function stopReading() {
  gen++;
  queue = [];
  speakingId = null;
  fetches?.abort();
  fetches = null;
  try { player?.pause(); } catch {}
  stopPiece?.(false);
  changed();
}

// The speaker button: speak this message, or stop it if it is the one
// speaking. A tap lets the page play sound, so it unlocks auto-read too.
export function toggleSpeak(id, text) {
  unlock();
  if (speakingId === id) { stopReading(); return; }
  stopReading();
  problem = null;
  // Said missing before: ask again, it may have been set up since.
  if (speechMissing()) {
    const mine = gen;
    loadVoiceState(true).then(() => { if (mine === gen) speakNow(id, text); });
    return;
  }
  if (!server) loadVoiceState();
  speakNow(id, text);
}

// A new Agent007 message arrived while the tab is open: speak it after
// whatever is speaking, if auto-read is on. Before the page's first tap it
// waits in the queue behind "Resume reading".
export function readNew(id, text) {
  if (!autoReadOn() || !readAloudSupported() || speechMissing()) return;
  if (speakingId === id || queue.some(q => q.id === id)) return;
  queue.push({ id, text });
  if (needsResume()) { changed(); return; }
  if (speakingId === null) next();
  else changed();
}

// The toggle in the tab's header. Turning it on is a tap, so it can play,
// and it says so out loud, which also shows the voice works.
export function setAutoRead(on) {
  if (on && speechMissing()) {
    fail(speechMissing());
    changed();
    loadVoiceState(true);    // so the next tap finds it if it was set up since
    return;
  }
  store.set(AUTO_KEY, on ? '1' : null);
  if (on) {
    unlock();
    if (speakingId === null && !queue.length) speakNow('__auto__', 'Reading new messages aloud.');
    else changed();
  } else {
    stopReading();
  }
}

// "Resume reading" after a reload: the tap that lets the page play again.
export function resumeReading() {
  unlock();
  if (speakingId !== null) { changed(); return; }
  if (queue.length) next();
  else speakNow('__auto__', 'Reading new messages aloud.');
}

// For tests.
export function _resetReadAloud() {
  gen++;
  speakingId = null;
  queue = [];
  unlocked = false;
  player = null;
  problem = null;
  server = null;
  loading = null;
  fetches = null;
}
export function _setVoiceState(state) { server = state; loading = Promise.resolve(state); }
