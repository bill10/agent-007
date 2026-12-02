// "Talk to Agent007": a hands-free voice conversation in the Agent007 tab
// (server/talk.js, docs/AGENT007.md "Talk to Agent007"). One tap, then turns:
// the owner speaks, the voice detector (Silero VAD, served by this app from
// /vendor) reports each stretch of speech, the server transcribes it at once,
// and the turn ends only after a real pause (talk-turns.js: longer after an
// unfinished phrase). The turn goes to Agent007 once (an id per turn: a retry
// is never a second message), a short acknowledgment is spoken at once, then
// Agent007's tell_owner reply bound to that message, and it listens again.
// Words the owner adds before the reply continue the same turn.
//
// Only a reply whose replyTo is one of this conversation's own messages is
// spoken; replies to typed or Telegram messages stay in the thread, silent.
// Speaking while Agent007 talks stops it (and drops the pieces not yet played);
// stopping playback never cancels Agent007's work.
//
// Everything runs on the computer running Agent 007: whisper.cpp hears the
// owner, and Kokoro speaks the replies, a piece at a time (each WAV played
// while the next is fetched). Without either, the bar says so in one line
// with the setup command, and no conversation starts.
import { chatMessages, billionStatus } from './state.js';
import { stopVoice, loadVad } from './voice.js';
import { stopReading, progressPhrase, progressSpeech, voiceChoice } from './readaloud.js';
import { createTurns, pickAck } from './talk-turns.js';

const HEADERS = { 'X-Agent007-Talk': '1' };
const STORE_KEY = 'agent007-talk';              // sessionStorage: survives a server restart's reload
const OUTPUT_KEY = 'agent007-talk-output';       // localStorage: 'speaker' or 'earpiece' (iPhone)
export const IDLE_END_MS = 10 * 60 * 1000;
// Progress updates while a turn waits: the first after a short quiet, then
// each new status line as soon as nothing else is playing, never the same twice.
export const PROGRESS_QUIET_MS = 800;
const RETRY_FOR_MS = 2 * 60 * 1000;
const SAMPLE_RATE = 16000;
// The detector's bar for speech: higher while Agent007 talks, so what is left
// of its own voice after echo cancellation does not cut it off.
const SPEECH_THRESHOLD = 0.5;
const SPEECH_THRESHOLD_PLAYING = 0.8;
// The silence that ends a stretch of speech (a segment, transcribed at once).
// The turn waits longer (talk-turns.js PAUSE_MS) before it is sent.
export const SEGMENT_SILENCE_MS = 500;
// Agent007's voice while the detector thinks the owner may be speaking: low
// at once, stopped when it is sure (a few frames in).
const DUCK_VOLUME = 0.3;

// --- Pure helpers, exported for tests ---

// The receiver among the outputs iOS lists while the mic is open (the
// loudspeaker is the default, chosen with an empty id).
// ponytail: matched by label; switch to a device-type field if WebKit ever adds one.
export const earpieceId = (devices) =>
  devices.find(d => d.kind === 'audiooutput' && /receiver|earpiece|iphone/i.test(d.label) && !/speaker/i.test(d.label))?.deviceId || '';

// 16 kHz float samples → a 16-bit mono WAV file, what whisper.cpp reads.
export function encodeWav(samples, rate = SAMPLE_RATE) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

// A chat message this conversation should speak: Agent007's tell_owner reply
// to one of its own messages, not spoken yet.
export const shouldSpeak = (m, awaiting, spoken) =>
  !!m && m.from === 'agent007' && !!m.replyTo && !m.notice && !m.q && awaiting.has(m.replyTo) && !spoken.has(m.id);

// How long until this progress phrase may be spoken (0: now), or null when
// it never should: nothing to say, or what was said last.
// p: { since: when the turn was sent, said }.
export function progressWait(phrase, p, now) {
  if (!phrase || phrase === p.said) return null;
  return Math.max(0, p.since + PROGRESS_QUIET_MS - now);
}

// The one word the bar shows, from what is going on.
export function talkState(s) {
  if (!s.on) return 'off';
  if (s.starting) return 'starting';
  if (!s.connected) return 'disconnected';
  if (s.playing) return 'speaking';
  if (s.muted) return 'muted';
  if (s.hidden) return 'paused';
  if (s.uploads || s.awaiting) return 'thinking';
  return 'listening';
}

const LABELS = {
  starting: 'Starting the microphone…',
  disconnected: 'Reconnecting…',
  speaking: 'Speaking',
  muted: 'Muted',
  paused: 'Paused (tab hidden)',
  thinking: 'Thinking…',
  listening: 'Listening…',
};

// --- State ---

let on = false;
let starting = false;
let muted = false;
let hidden = false;
let connected = true;
let vad = null;
let uploads = 0;
let playing = null;       // id of the reply being spoken, 'status' for a progress update, 'ack-<n>' for an acknowledgment
let playingReply = null;  // that reply's message, to play again after a hidden tab
let playGen = 0;
let stopPlay = null;      // ends the piece playing now
let fetches = null;       // AbortController for the pieces being fetched
let replyQueue = [];
let echoOf = null;        // the reply or acknowledgment that was playing when the owner started speaking
let acks = [];            // [{ text, blob }]: what is said the moment a turn ends, in this voice
let lastAck = -1;
let lastTurn = null;      // the turn sent latest whose reply has not come: more words continue it
let sending = Promise.resolve();   // turns go one after another, so a continuation knows its turn
const continues = new Map();       // turn id → the turn it adds to
let hearing = false;      // the detector hears the owner speaking now: no update talks over them
let note = '';
let audioEl = null;
let micStream = null;     // the detector's mic: open for the whole call, muted by disabling it
let output = 'speaker';   // where replies play on an iPhone: 'speaker' or 'earpiece'
let audioCtx = null;      // the detector's, made inside the tap so iOS lets it run
let silentUrl = null;     // a silent clip, played inside the tap to unlock audioEl
let startGen = 0;         // bumped by every start and End: a start that awaited past one gives up
let idleTimer = null;
let progressTimer = null;
let progress = { since: 0, said: '' };
let resumable = false;
let startedAt = 0;
let clockTimer = null;
// Messages of this conversation still waiting for a reply, and replies spoken.
const awaiting = new Set();
const spoken = new Set();
// Turns from before a reload: their reply is still spoken if it comes, but
// they show no "Thinking…" (a turn cut off by a server
// restart may never be answered; it waits in the thread).
const restored = new Set();
const thinkingFor = () => [...awaiting].filter(id => !restored.has(id)).length;
// Progress updates and acknowledgments: never a reply.
const filler = (id) => id === 'status' || /^ack-\d+$/.test(id ?? '');
const marks = new Map();  // message id → latency marks

const restore = () => { try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null'); } catch { return null; } };
function save() {
  try {
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ on, awaiting: [...awaiting], spoken: [...spoken].slice(-50) }));
  } catch {}
}
{
  const saved = typeof sessionStorage !== 'undefined' ? restore() : null;
  if (saved) {
    for (const id of saved.awaiting || []) { awaiting.add(id); restored.add(id); }
    for (const id of saved.spoken || []) spoken.add(id);
    resumable = !!saved.on;
  }
}

export const talkOn = () => on;

// --- The bar ---

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};
const button = (cls, text, onclick) => {
  const b = el('button', `talk-btn chat-control ${cls}`, text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
};

const PHONE_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 2h2.3l1.2 3-1.5 1a8 8 0 0 0 4.8 4.8l1-1.5 3 1.2v2.3a1.5 1.5 0 0 1-1.6 1.5A11.5 11.5 0 0 1 1.7 3.6 1.5 1.5 0 0 1 3.2 2z"/></svg>';
const MIC_SVG = '<svg width="16" height="16" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.05" stroke-linecap="round" aria-hidden="true"><rect x="5" y="1.5" width="4" height="6.5" rx="2"/><path d="M2.8 6.5a4.2 4.2 0 0 0 8.4 0"/><line x1="7" y1="10.7" x2="7" y2="12.5"/>';
const MIC_ICON = `${MIC_SVG}</svg>`;
const MIC_OFF_ICON = `${MIC_SVG}<line x1="1.5" y1="1.5" x2="12.5" y2="12.5"/></svg>`;
// A loudspeaker, for the iPhone's output button.
const SPEAKER_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 6h2.5L8 3v10L4.5 10H2z"/><path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.5 3.5a6.3 6.3 0 0 1 0 9"/></svg>';
// The same handset turned down, for End.
const HANGUP_SVG = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 9.5c0-1 1-2.100 6.500-2.100s6.500 1.100 6.500 2.100v1.200a.8.8 0 0 1-.9.8l-2.300-.4a.8.8 0 0 1-.7-.8V8.900a9 9 0 0 0-4.200 0v1.400a.8.8 0 0 1-.7.8l-2.300.4a.8.8 0 0 1-.9-.8z"/></svg>';

// The phone button in the composer row: starts a conversation. Its home is
// waiting.js, beside the mic and Send.
export function talkButton() {
  const b = el('button', 'chat-mic chat-control talk-phone');
  b.id = 'chat-talk';
  b.type = 'button';
  b.innerHTML = PHONE_SVG;
  b.title = 'Talk to Agent007: a hands-free conversation (speak, hear its reply, speak again)';
  b.setAttribute('aria-label', 'Talk to Agent007');
  b.onclick = () => startTalk();
  return b;
}

// Above the composer row: the notices (setup, errors) and, during a
// conversation, the call bar that stands in for the row.
export function talkBar() {
  const bar = el('div', 'talk-bar');
  bar.id = 'talk-bar';
  const notes = el('div', 'talk-notes');
  const detail = el('span', 'talk-detail');
  const start = button('talk-start', 'Talk to Agent007', () => startTalk());
  const privacy = el('div', 'talk-privacy');
  notes.append(detail, start, privacy);
  const call = el('div', 'talk-call');
  const state = el('span', 'talk-state');
  state.setAttribute('role', 'status');
  state.setAttribute('aria-live', 'polite');
  const timer = el('span', 'talk-timer');
  timer.setAttribute('role', 'timer');
  const skip = button('talk-skip', 'Interrupt', () => interrupt());
  const mute = button('talk-mute', '', () => setMuted(!muted));
  const out = button('talk-output', '', () => setOutput(output === 'speaker' ? 'earpiece' : 'speaker'));
  const end = button('talk-end', '', () => endTalk());
  end.innerHTML = `${HANGUP_SVG}<span>End</span>`;
  end.title = 'End the conversation (Esc)';
  end.setAttribute('aria-label', 'End');
  // The buttons wrap below the state as one group when a narrow phone has no room.
  const controls = el('div', 'talk-controls');
  controls.append(skip, out, mute, end);
  call.append(state, timer, controls);
  bar.append(notes, call);
  queueMicrotask(paint);
  return bar;
}

const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
function tick() {
  const t = document.querySelector('#talk-bar .talk-timer');
  if (t) t.textContent = clock(Date.now() - startedAt);
}

function paint() {
  const bar = document.getElementById('talk-bar');
  if (!bar) return;
  const s = talkState({ on, starting, connected, playing, muted, hidden, uploads, awaiting: thinkingFor() });
  bar.dataset.state = s;
  const q = (c) => bar.querySelector(c);
  // The call bar stands in for the text box row while a conversation runs.
  const inCall = on;
  q('.talk-call').hidden = !inCall;
  const row = document.getElementById('chat-compose-row');
  const wasHidden = row?.hidden;
  if (row) row.hidden = inCall;
  if (inCall && !wasHidden) q('.talk-end').focus();
  // After hang-up focus the phone button, never the box: on a phone the box
  // would pop the keyboard over the thread.
  else if (!inCall && wasHidden) document.getElementById('chat-talk')?.focus({ preventScroll: true });
  const phone = document.getElementById('chat-talk');
  if (phone) {
    phone.title = resumable ? 'Resume talking to Agent007' : 'Talk to Agent007: a hands-free conversation (speak, hear its reply, speak again)';
    phone.setAttribute('aria-label', resumable ? 'Resume talking' : 'Talk to Agent007');
  }
  const start = q('.talk-start');
  start.hidden = !(resumable && !on);
  start.textContent = 'Resume talking';
  const stateEl = q('.talk-state');
  stateEl.textContent = inCall ? LABELS[s] : '';
  const detail = q('.talk-detail');
  detail.textContent = '';
  const working = s === 'thinking' && billionStatus?.text ? `Still working: ${billionStatus.text}` : '';
  const text = note || working;
  if (text) detail.append(text);
  detail.hidden = !detail.textContent;
  q('.talk-skip').hidden = s !== 'speaking';
  const mute = q('.talk-mute');
  mute.hidden = starting;
  const label = muted ? 'Unmute' : 'Mute';
  mute.innerHTML = `${muted ? MIC_OFF_ICON : MIC_ICON}<span></span>`;
  mute.lastChild.textContent = label;
  mute.setAttribute('aria-label', label);
  mute.setAttribute('aria-pressed', String(muted));
  const out = q('.talk-output');
  out.hidden = starting || !routable();
  const speaker = output === 'speaker';
  out.innerHTML = `${speaker ? SPEAKER_SVG : PHONE_SVG}<span>${speaker ? 'Speaker' : 'Earpiece'}</span>`;
  out.title = speaker ? 'Replies play on the loudspeaker; tap for the earpiece' : 'Replies play on the earpiece; tap for the loudspeaker';
  out.setAttribute('aria-label', `Output: ${speaker ? 'Speaker' : 'Earpiece'}`);
  const privacy = q('.talk-privacy');
  privacy.textContent = on ? 'Heard and spoken on the computer running Agent 007 (whisper.cpp, Kokoro); no audio leaves it.' : '';
  privacy.hidden = !on;
  bar.querySelector('.talk-notes').hidden = !(detail.textContent || !start.hidden || !privacy.hidden);
  clearInterval(clockTimer);
  clockTimer = null;
  if (inCall) {
    tick();
    clockTimer = setInterval(tick, 1000);
  }
}

function setNote(text) {
  note = text;
  paint();
}

// Another voice feature's one line (Read aloud's missing setup) in the same
// place, between calls; '' clears it if it is still showing that line.
let lent = '';
export function voiceNote(text) {
  if (on) return;
  if (text) { lent = text; setNote(text); } else if (note && note === lent) { lent = ''; setNote(''); }
}

// --- Start and end ---

async function serverSetup() {
  const res = await fetch('/api/talk', { headers: HEADERS });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  return res.json();
}

// The tap on "Talk to Agent007" (or "Resume talking"). Audio must be
// unlocked inside the tap, so that happens before anything awaits.
export async function startTalk() {
  if (on) return;
  unlockAudio();
  note = '';
  if (!window.isSecureContext) return setNote('Talking needs HTTPS or localhost — see docs/REMOTE.md (tailscale serve or a reverse proxy).');
  if (!navigator.mediaDevices?.getUserMedia) return setNote('This browser has no microphone API, so it cannot talk to Agent007.');
  stopVoice();
  stopReading();
  const gen = ++startGen;
  const current = () => on && gen === startGen;
  on = true;
  starting = true;
  startedAt = Date.now();
  resumable = false;
  muted = false;
  hidden = document.hidden;
  try { output = localStorage.getItem(OUTPUT_KEY) === 'earpiece' ? 'earpiece' : 'speaker'; } catch {}
  if (routable()) try { navigator.audioSession.type = 'play-and-record'; } catch {}
  save();
  paint();
  let setup;
  try { setup = await serverSetup(); } catch (err) {
    return current() && failStart(`Could not start: ${err.message}`);
  }
  if (!current()) return;
  // No fallback: without whisper.cpp or Kokoro there, one line on how.
  if (setup.stt !== 'whisper') return failStart(setup.sttMissing || 'Talking needs whisper.cpp on the computer running Agent 007: run `agent007 install --voice` there.');
  if (setup.tts !== 'kokoro') return failStart(setup.ttsMissing || 'Talking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.');
  loadAcks(setup.acks, gen);
  try {
    await startVad(current);
    if (!current()) return;
    starting = false;
    applyOutput();
    return ready();
  } catch (err) {
    console.warn('[talk] voice detector failed:', err);
    if (!current()) return;
    const v = vad;
    vad = null;
    v?.destroy?.().catch?.(() => {});
    micStream?.getTracks().forEach(t => t.stop());
    micStream = null;
    if (/NotAllowed|Permission|denied/i.test(`${err?.name} ${err?.message}`)) return failStart('Microphone access denied — allow it in your browser settings, then tap Talk to Agent007 again.');
    return failStart('The voice detector could not start in this browser.');
  }
}

function failStart(text) {
  endTalk({ keepNote: true });
  setNote(text);
}

// Leaving the tab, End, or a failure: the mic stops and nothing more is spoken.
// Replies still on their way arrive in the thread as text.
export function endTalk({ keepNote = false, notice } = {}) {
  const wasOn = on;
  on = false;
  startGen++;
  starting = false;
  muted = false;
  hearing = false;
  turns.reset();
  lastTurn = null;
  continues.clear();
  interrupt();
  clearTimeout(idleTimer);
  clearTimeout(progressTimer);
  const v = vad;
  vad = null;
  v?.destroy?.().catch?.(() => {});
  micStream?.getTracks().forEach(t => t.stop());
  micStream = null;
  if (routable()) try { navigator.audioSession.type = 'auto'; } catch {}
  const ctx = audioCtx;
  audioCtx = null;
  ctx?.close().catch(() => {});
  awaiting.clear();
  restored.clear();
  resumable = false;
  try { sessionStorage.removeItem(STORE_KEY); } catch {}
  if (!keepNote) note = notice && wasOn ? notice : '';
  paint();
}

// A tap's grace: one element, played silent inside the tap, plays later replies.
function unlockAudio() {
  if (!audioEl) {
    audioEl = new Audio();
    audioEl.preload = 'auto';
  }
  try {
    silentUrl ??= URL.createObjectURL(new Blob([encodeWav(new Float32Array(160))], { type: 'audio/wav' }));
    audioEl.src = silentUrl;
    audioEl.play().catch(() => {});
  } catch {}
  try {
    audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
    audioCtx.resume().catch(() => {});
  } catch {}
}

// --- Where replies play (iPhone) ---

// iPhone Safari (and iPad) only: the Audio Session API is its tell. Desktop
// browsers have one output here, and Android Chrome plays a call on the
// loudspeaker with no way for a page to pick the earpiece.
const routable = () => typeof navigator !== 'undefined' && 'audioSession' in navigator && !!window.matchMedia?.('(pointer: coarse)').matches;

// iOS routes by the audio session. While the mic is open it is
// play-and-record, which WebKit sends to the loudspeaker unless a page chose
// the receiver (setSinkId with the receiver's id); when the mic stops it
// falls back, so the route used to flip mid-call. The session type is pinned
// for the call, the mic stays open (mute disables it), and the choice is set
// on the one audio element replies play through.
async function applyOutput() {
  if (!on || !routable()) return;
  try { navigator.audioSession.type = 'play-and-record'; } catch {}
  let id = '';
  if (output === 'earpiece') {
    const devices = await navigator.mediaDevices.enumerateDevices?.().catch(() => []) || [];
    id = earpieceId(devices);
    if (!id || !audioEl?.setSinkId) return setNote('This browser does not let the page pick the earpiece; replies play on the speaker.');
  }
  await audioEl?.setSinkId?.(id).catch(err => console.warn('[talk] output not set', err));
}

export function setOutput(value) {
  output = value;
  try { localStorage.setItem(OUTPUT_KEY, value); } catch {}
  if (note.startsWith('This browser does not let the page pick')) note = '';
  applyOutput();
  paint();
}

function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (on) endTalk({ notice: 'Talk ended — no speech for 10 minutes.' }); }, IDLE_END_MS);
}

// --- Listening: the voice detector ---

// current: false once End (or another start) came while this one awaited.
const MIC = { channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true };
async function startVad(current) {
  const lib = await loadVad();
  let self = null;
  const v = await lib.MicVAD.new({
    getStream: async () => (micStream = await navigator.mediaDevices.getUserMedia({ audio: MIC })),
    // Mute only disables the track: stopping it would end iOS's
    // play-and-record session and move the sound to another speaker
    // mid-call. A hidden tab, End or a detector no longer ours stops it.
    pauseStream: async (stream) => {
      const keep = on && !hidden && vad === self;
      for (const t of stream.getTracks()) { if (keep) t.enabled = false; else t.stop(); }
    },
    resumeStream: async (stream) => {
      if (stream.getTracks().some(t => t.readyState === 'live')) {
        for (const t of stream.getTracks()) t.enabled = true;
        return stream;
      }
      return (micStream = await navigator.mediaDevices.getUserMedia({ audio: MIC }));
    },
    model: 'v5',
    baseAssetPath: '/vendor/vad/',
    onnxWASMBasePath: '/vendor/ort/',
    ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
    positiveSpeechThreshold: SPEECH_THRESHOLD,
    negativeSpeechThreshold: 0.35,
    redemptionMs: SEGMENT_SILENCE_MS,
    // Room for the first word of a barge-in, heard late under the raised bar.
    preSpeechPadMs: 600,
    minSpeechMs: 300,
    startOnLoad: false,
    ...(audioCtx ? { audioContext: audioCtx } : {}),
    // Maybe speech: the turn holds, and Agent007's voice drops.
    onSpeechStart: () => {
      turns.speechStart();
      if (playing && audioEl) audioEl.volume = DUCK_VOLUME;
    },
    // A real start, a few frames in, interrupts: a click or the tail of
    // Agent007's own voice past the echo canceller is not enough.
    onSpeechRealStart: () => {
      armIdle();
      hearing = true;
      turns.speechStart();
      if (playing) {
        echoOf = playing === 'status' ? null : playing;
        interrupt();
      }
    },
    onVADMisfire: () => {
      echoOf = null;
      hearing = false;
      if (audioEl) audioEl.volume = 1;
      turns.speechMisfire();
    },
    onSpeechEnd: (audio) => {
      hearing = false;
      if (!on || muted) return turns.speechMisfire();
      const echo = echoOf;
      echoOf = null;
      turns.segment(audio, echo);
    },
  });
  self = v;
  if (!current()) { v.destroy().catch(() => {}); return; }
  vad = v;
  if (!muted && !hidden) await v.start();
  // End came while the mic was being granted: this detector is not ours any more.
  if (!current() && vad !== v) v.destroy().catch(() => {});
}

function startMic() {
  if (!on || muted || hidden || starting) return;
  vad?.start().catch(err => console.warn('[talk] mic restart failed', err));
}

function stopMic() {
  hearing = false;
  // The detector says nothing when paused mid-speech: what was heard so far
  // ends the turn after the usual pause, not never.
  turns.speechMisfire();
  // A muted mic is only disabled; a hidden tab closes it (start opens it again).
  if (hidden) micStream?.getTracks().forEach(t => t.stop());
  vad?.pause().catch(() => {});
}

export function setMuted(value) {
  if (!on) return;
  muted = value;
  if (muted) stopMic(); else startMic();
  paint();
}

// Listening. Replies that came while the page reloaded (a restart) play now.
function ready() {
  armIdle();
  afterSpeech();
  talkHeardAll(chatMessages);
}

// --- Sending ---

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// POST with the same utterance id until the server answers: a lost
// connection retries, and the server keeps a retry from being a second message.
async function postOnce(url, init) {
  const until = Date.now() + RETRY_FOR_MS;
  for (let wait = 1000; on; wait = Math.min(wait * 2, 10000)) {
    try {
      const res = await fetch(url, init);
      return await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    } catch {
      if (Date.now() > until) return { error: 'Could not reach Agent 007; say it again once it is back.' };
      await sleep(wait);
    }
  }
  return null;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// One stretch of speech → its transcript (the server's whisper.cpp), sent nowhere.
async function transcribeSegment(samples, echo) {
  const headers = { ...HEADERS, 'Content-Type': 'audio/wav', 'X-Segment-Id': newId(), ...(echo ? { 'X-Echo-Of': echo } : {}) };
  const result = await postOnce('/api/talk/segment', { method: 'POST', headers, body: encodeWav(samples) });
  if (result?.error && on) setNote(result.error);
  return result || {};
}

// The owner has finished: say an acknowledgment now, and send the turn once
// (after the one before it, so words added to a turn name it).
const turns = createTurns({
  transcribe: transcribeSegment,
  newId,
  lead: SEGMENT_SILENCE_MS,
  send: ({ text, utterance }) => {
    const mark = { ended: performance.now() };
    // A reply that waited for the owner to finish goes first, no acknowledgment.
    if (replyQueue.length) playWaiting();
    else sayAck(mark);
    uploads++;
    paint();
    sending = sending.then(() => sendTurn(text, utterance, mark));
  },
  onEcho: () => setNote('That sounded like Agent007\'s own voice, so it was not sent. Say it again if it was you.'),
  onIdle: () => playWaiting(),
});

// Replies that came while the owner spoke, once they have finished.
function playWaiting() {
  if (on && replyQueue.length && !playing && !hidden && !hearing && !turns.gathering()) playNext();
}

async function sendTurn(text, utterance, mark) {
  const body = JSON.stringify({ utterance, text, ...(lastTurn ? { continues: lastTurn } : {}) });
  await submitted(postOnce('/api/talk/text', { method: 'POST', headers: { ...HEADERS, 'Content-Type': 'application/json' }, body }), mark);
}

async function submitted(request, mark) {
  const result = await request;
  uploads--;
  if (!on || !result) return paint();
  if (result.error) {
    setNote(result.empty ? '' : result.error);
    return;
  }
  if (result.echo) return setNote('That sounded like Agent007\'s own voice, so it was not sent. Say it again if it was you.');
  note = '';
  if (lastTurn && result.id !== lastTurn && !result.merged) continues.set(result.id, lastTurn);
  lastTurn = result.id;
  awaiting.add(result.id);
  save();
  mark.submitted = performance.now();
  marks.set(result.id, mark);
  // Only a status line that changes from here on is news for this turn.
  progress = { since: Date.now(), said: progressPhrase(billionStatus) };
  clearTimeout(progressTimer);
  progressTimer = setTimeout(sayProgress, PROGRESS_QUIET_MS);
  // A fast reply can beat this answer to the page.
  for (const m of chatMessages) talkHeard(m);
  paint();
}

// --- Acknowledgments ---

// The voice and speed chosen in Settings, as the audio URLs' query.
function voiceQuery() {
  const q = new URLSearchParams(voiceChoice()).toString();
  return q ? `?${q}` : '';
}

// The acknowledgments' audio, fetched once at the start so one plays the
// moment a turn ends. gen: the start this belongs to.
async function loadAcks(phrases, gen) {
  acks = (Array.isArray(phrases) ? phrases : []).map(text => ({ text, blob: null }));
  // One at a time: Kokoro makes one piece at a time anyway.
  for (const [i, a] of acks.entries()) {
    if (gen !== startGen) return;
    try {
      const res = await fetch(`/api/talk/audio/ack-${i}/0${voiceQuery()}`, { headers: HEADERS });
      if (res.ok && gen === startGen) a.blob = await res.blob();
    } catch {}
  }
}

// "Got it, one sec." the moment a turn ends, never the same one twice in a
// row, unless something is already playing.
function sayAck(mark) {
  if (!acks.length || playing || hidden) return;
  const i = pickAck(acks.length, lastAck);
  if (!acks[i].blob) return;
  lastAck = i;
  speak(`ack-${i}`, acks[i].text, null, mark);
}

// --- Replies ---

// Every chat message the page sees passes here (waiting.js, app.js).
export function talkHeard(m) {
  // A turn the owner cancelled before Agent007 got it: no reply is coming.
  if (m?.from === 'owner' && m.cancelled && awaiting.delete(m.id)) {
    save();
    if (!thinkingFor()) clearTimeout(progressTimer);
    paint();
    return;
  }
  if (!on || !shouldSpeak(m, awaiting, spoken)) return;
  spoken.add(m.id);
  // One answer answers the turns it adds to as well.
  for (let id = m.replyTo; id; id = continues.get(id)) {
    awaiting.delete(id);
    if (lastTurn === id) lastTurn = null;
  }
  save();
  const mark = marks.get(m.replyTo);
  if (mark) mark.reply = performance.now();
  if (!thinkingFor()) clearTimeout(progressTimer);
  // A progress update gives way to the answer at once; an acknowledgment,
  // a second long, is let finish.
  if (playing === 'status') interrupt();
  replyQueue.push(m);
  // Never over the owner: a reply that comes while they speak, or while a
  // turn is still being gathered, plays once the turn is sent.
  if (!playing && !hidden && !hearing && !turns.gathering()) playNext();
  else paint();
}

export function talkHeardAll(messages) {
  for (const m of messages || []) talkHeard(m);
}

// The status line: whether the page is connected, and what Agent007 is doing.
export function talkStatus(msg) {
  connected = !msg?.disconnected;
  paint();
  sayProgress();
}

function playNext() {
  const m = replyQueue.shift();
  playingReply = m || null;
  if (m) speak(m.id, m.text, m.replyTo);
  else afterSpeech();
}

// Back to listening (or thinking) once nothing is playing.
function afterSpeech() {
  if (!playing) vad?.setOptions({ positiveSpeechThreshold: SPEECH_THRESHOLD });
  paint();
  if (on && !playing) startMic();
  if (!playing) sayProgress();
}

// A short spoken update when Agent007's status line changes while a turn
// waits, as soon as nothing else is playing. Several changes while one was
// spoken: only the newest is said next.
function sayProgress() {
  clearTimeout(progressTimer);
  if (!on || !thinkingFor() || hidden) return;
  const phrase = progressSpeech(billionStatus);
  const wait = progressWait(phrase, progress, Date.now());
  if (wait === null) return;
  if (wait > 0 || playing || uploads || hearing || turns.gathering()) {
    progressTimer = setTimeout(sayProgress, wait || 250);
    return;
  }
  progress = { ...progress, said: phrase };
  speak('status', phrase);
}

// mark: an acknowledgment's turn, for the latency log.
async function speak(id, text, replyTo, mark) {
  const mine = ++playGen;
  playing = id;
  vad?.setOptions({ positiveSpeechThreshold: SPEECH_THRESHOLD_PLAYING });
  paint();
  const started = () => { if (mark) mark.ack = performance.now(); else if (replyTo) logLatency(replyTo); };
  const ack = mark && acks[lastAck]?.blob;
  try {
    if (ack) await playBlob(ack, mine, started);
    else await speakFromServer(id, mine, started);
  } finally {
    if (mine === playGen) {
      playing = null;
      playNext();
    }
  }
}

// The reply's pieces from the server (WAVs Kokoro made there), each fetched
// while the one before plays. A reply it cannot speak says why, in one line;
// a progress update the server no longer has (the status moved on) is just
// skipped. started(): its first sound.
async function speakFromServer(id, mine, started) {
  fetches = new AbortController();
  const signal = fetches.signal;
  const query = voiceQuery();
  const piece = (i) => fetch(`/api/talk/audio/${encodeURIComponent(id)}/${i}${query}`, { headers: HEADERS, signal })
    .then(async res => (res.ok ? res : { error: (await res.json().catch(() => ({}))).error || `HTTP ${res.status}`, status: res.status }))
    .catch(() => null);
  let next = piece(0);
  for (let i = 0, count = 1; i < count; i++) {
    const res = await next;
    if (mine !== playGen) return;
    if (!res || res.error) {
      if (res?.status === 503 && !filler(id)) setNote(res.error);
      // Nothing to go on for the first piece, and Kokoro gone stays gone;
      // any other failed piece is skipped and the next one asked for.
      if (i === 0 || res?.status === 503) return;
      next = i + 1 < count ? piece(i + 1) : null;
      continue;
    }
    count = Number(res.headers.get('X-Pieces')) || 1;
    next = i + 1 < count ? piece(i + 1) : null;
    await playBlob(await res.blob().catch(() => null), mine, i === 0 ? started : null);
  }
}

// started(): called as the first sound plays.
function playBlob(blob, mine, started) {
  return new Promise(resolve => {
    if (mine !== playGen || !blob) return resolve();
    const url = URL.createObjectURL(blob);
    const done = () => {
      audioEl.onended = audioEl.onerror = null;
      URL.revokeObjectURL(url);
      if (stopPlay === done) stopPlay = null;
      resolve();
    };
    stopPlay = done;
    audioEl.onended = done;
    audioEl.onerror = done;
    audioEl.volume = 1;
    audioEl.src = url;
    audioEl.play().then(() => started?.()).catch(done);
  });
}

// The owner spoke (or tapped Stop speaking): playback stops now, the pieces
// not yet played are dropped, and so are replies queued behind it. Agent007's
// work goes on; the replies stay in the thread.
export function interrupt() {
  playGen++;
  replyQueue = [];
  fetches?.abort();
  fetches = null;
  try { audioEl?.pause(); if (audioEl) audioEl.volume = 1; } catch {}
  const stop = stopPlay;
  stopPlay = null;
  stop?.();
  if (playing) {
    playing = null;
    afterSpeech();
  }
}

// End of turn → acknowledgment's first sound, and → reply on the page →
// its first sound, per turn, in the console (and window.agent007TalkLatency)
// for measuring. The turn's words were transcribed while the owner paused.
function logLatency(id) {
  const m = marks.get(id);
  if (!m || m.logged || !m.reply) return;
  m.logged = true;
  const row = {
    ackMs: m.ack ? Math.round(m.ack - m.ended) : null,
    sendMs: Math.round(m.submitted - m.ended),
    billionMs: Math.round(m.reply - m.submitted),
    speechStartMs: Math.round(performance.now() - m.reply),
    totalMs: Math.round(performance.now() - m.ended),
  };
  (window.agent007TalkLatency ||= []).push(row);
  console.info('[talk] latency', row);
}

// --- The page ---

// A hidden tab cannot show the mic is on: it stops, playback too, and both
// come back when the tab does. Replies that came meanwhile play then.
if (typeof document !== 'undefined') {
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && on) endTalk(); });
  document.addEventListener('visibilitychange', () => {
    if (!on) return;
    hidden = document.hidden;
    if (hidden) {
      stopMic();
      const current = playing && !filler(playing) ? playingReply : null;
      const kept = replyQueue;
      interrupt();
      replyQueue = current ? [current, ...kept] : kept;
      paint();
    } else if (replyQueue.length && !playing) {
      playNext();
    } else {
      afterSpeech();
    }
  });
}

// For tests.
export function _resetTalk() {
  endTalk();
  spoken.clear();
  marks.clear();
  progress = { since: 0, at: -Infinity, said: '' };
  acks = [];
  lastAck = -1;
  sending = Promise.resolve();
  connected = true;
  hidden = false;
}
export const _talkInternals = () => ({ on, playing, progress: { ...progress }, awaiting: [...awaiting], spoken: [...spoken], replyQueue: replyQueue.map(m => m.id) });
