// Voice input: dictate into the active terminal, heard on the computer
// running Agent 007. The voice detector (Silero VAD, served by this app from
// /vendor, the same one Talk to Agent007 uses) finds each stretch of speech in
// the browser, and whisper.cpp transcribes it there (POST /api/voice/transcribe):
// no audio goes anywhere else. Each transcript is sent as pty-input (exactly
// like typing); nothing is auto-submitted — the user still presses Enter. The
// same mic, with the same limits, can dictate into another target instead:
// the Agent007 tab's text box passes its own (see waiting.js), and one mic runs
// at a time, whichever target it serves. Without whisper.cpp (or its model)
// there, the mic says so in one line with the setup command and does nothing
// else. Transcripts are keystrokes: a raw-mode program at the prompt (a pager,
// a y/n confirmation) reacts to them like typing, so the mic is deliberately
// bounded — it stops after a minute with nothing heard, on session switch or
// end, on a hidden tab, and at an absolute session cap.
import { agents, activeSessionId, canControlAgent } from './state.js';
import { send } from './ws.js';
import { authHeaders } from './auth.js';

const LISTENING_LABEL = 'Listening…';
const TRANSCRIBING_LABEL = 'Transcribing…';
const FLASH_HIDE_MS = 6000;
// A minute with no delivered speech stops the mic, and so does the absolute
// cap: ambient noise can still be "speech" to the detector.
export const SILENCE_MS = 60 * 1000;
export const SESSION_MAX_MS = 5 * 60 * 1000;
// With user accounts on, /api/voice is behind login: the bearer token too.
const headers = () => ({ ...authHeaders(), 'X-Agent007-Voice': '1' });
const SAMPLE_RATE = 16000;
// The silence that ends a stretch of speech, which is then transcribed at once.
const SEGMENT_SILENCE_MS = 700;
const MIC = { channelCount: 1, echoCancellation: true, autoGainControl: true, noiseSuppression: true };

// User intent: mic toggled on.
let listening = false;
let vad = null;
let stream = null;
let sessionStart = 0;
let silenceTimer = null;
let capTimer = null;
let flashTimer = null;
let uploads = 0;
// Bumped on every toggle; async steps compare against it so a stop → quick
// re-toggle can't leave two detectors running or deliver stale speech.
let voiceGen = 0;
// True once beginListening() turned the recording signals on — gates the
// "Voice input stopped" announcement so a cancelled start doesn't announce a
// stop for a session that never started.
let signalsOn = false;
// Where the mic's speech goes: TERMINAL, or a target another module passed
// to toggleVoice. Kept after a stop so its last notice can still be shown.
let target = null;

// --- Pure helpers, exported for tests ---

// Collapse whitespace and separate consecutive utterances with a space.
export function normalizeTranscript(text) {
  const t = String(text).replace(/\s+/g, ' ').trim();
  return t ? t + ' ' : '';
}

// Append a finalized transcript chunk to text already in a box, with one
// space between them.
export function appendTranscript(current, text) {
  const before = String(current ?? '');
  if (!text) return before;
  return before && !/\s$/.test(before) ? `${before} ${text}` : before + text;
}

// Map a getUserMedia rejection name to actionable guidance. Only permission
// errors should point at browser settings — a mic held by another app or
// missing hardware needs different advice.
export function mediaErrorMessage(name) {
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'No microphone found';
  if (name === 'NotReadableError' || name === 'TrackStartError') return 'Microphone is in use by another app';
  if (name === 'AbortError') return 'Microphone could not start — try again';
  if (name === 'SecurityError') return 'Microphone blocked by browser or system policy';
  return 'Microphone access denied — allow it in your browser settings, then click the mic again';
}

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

// --- The voice detector, shared with Talk to Agent007 ---

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`could not load ${src}`));
    document.head.appendChild(s);
  });
}

// The detector's scripts, from this app (never a CDN). Resolves window.vad.
export async function loadVad() {
  if (!window.ort) await loadScript('/vendor/ort/ort.wasm.min.js');
  if (!window.vad) await loadScript('/vendor/vad/bundle.min.js');
  return window.vad;
}

// What the computer running Agent 007 can hear with: { stt, sttMissing }.
async function hearing() {
  try {
    const res = await fetch('/api/voice', { headers: headers() });
    if (res.ok) return await res.json();
  } catch {}
  return null;
}

// --- The indicator ---

function micBtn() { return target ? target.button() : null; }

// Screen-reader announcements go to an always-rendered visually-hidden live
// region — the visual pill toggles display:none, which most screen readers
// won't announce. Only discrete transitions (started / stopped / errors) are
// announced.
function announce(text) {
  const el = document.getElementById('voice-status');
  if (el) el.textContent = text;
}

// Indicator pill: cached last-rendered state so repeated updates skip
// redundant style work. kind: 'live' shows the recording dot; 'notice' and
// 'error' hide it (the mic is off — a pulsing red dot would be an inverted
// privacy signal).
let indicatorLast = null;

function indicator(t = target) {
  return t ? t.indicator() : null;
}

function showIndicator(text, kind = 'live') {
  const el = indicator();
  if (!el) return;
  const key = `${target.name}:${kind}:${text}`;
  if (key === indicatorLast) return;
  indicatorLast = key;
  el.querySelector('.voice-indicator-text').textContent = text;
  el.classList.toggle('error', kind === 'error');
  el.classList.toggle('notice', kind === 'notice');
  el.style.display = 'flex';
}

function hideIndicator(t = target) {
  const el = indicator(t);
  if (!el) return;
  indicatorLast = null;
  el.style.display = 'none';
}

// Flash a transient message in the pill, then hide it unless dictation runs.
function flashIndicator(text, kind) {
  showIndicator(text, kind);
  announce(text);
  clearTimeout(flashTimer);
  const t = target;
  flashTimer = setTimeout(() => { if (!listening || target !== t) hideIndicator(t); }, FLASH_HIDE_MS);
}

function showError(text) { flashIndicator(text, 'error'); }

const liveLabel = () => (uploads ? TRANSCRIBING_LABEL : LISTENING_LABEL);

// --- Targets ---

// Send one finalized transcript chunk to the active pty. Returns false when
// it cannot be delivered (no session, ended session, view-only, socket down)
// so the caller can stop instead of silently losing speech.
export function deliverToActivePty(text) {
  if (!activeSessionId) return false;
  const agent = agents.get(activeSessionId);
  if (!agent || agent.state === 'DISCONNECTED' || !canControlAgent(agent)) return false;
  return send({ type: 'pty-input', sessionId: activeSessionId, data: text });
}

// The terminal: the mic's original target. Other targets have the same shape:
// name, button(), indicator() (a pill holding .voice-indicator-text),
// unavailable() (why the mic can't start, or null), deliver(text) (false when
// the speech can't land), refocus() and the notice for a failed delivery.
const TERMINAL = {
  name: 'terminal',
  button: () => document.getElementById('btn-voice'),
  indicator: () => document.getElementById('voice-indicator'),
  unavailable() {
    const agent = activeSessionId ? agents.get(activeSessionId) : null;
    if (!agent || agent.state === 'DISCONNECTED') return 'No running agent selected — open an agent first';
    if (!canControlAgent(agent)) return 'This agent is view-only';
    return null;
  },
  deliver: (text) => deliverToActivePty(text),
  refocus: () => refocusTerminal(),
  undelivered: 'Voice input stopped — transcript could not be delivered',
};

// Which target the mic serves now ('terminal' or another target's name), or
// null when it is off.
export function voiceTarget() {
  return listening && target ? target.name : null;
}

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

// No delivered speech for SILENCE_MS: the mic stops.
function armSilence() {
  clearTimeout(silenceTimer);
  silenceTimer = setTimeout(() => { if (listening) stopVoice({ notice: 'Voice input paused — no speech detected' }); }, SILENCE_MS);
}

// One stretch of speech → whisper.cpp there → the target.
async function transcribe(samples, gen) {
  uploads++;
  if (listening) showIndicator(liveLabel(), 'live');
  let result = null;
  try {
    const res = await fetch('/api/voice/transcribe', {
      method: 'POST',
      headers: { ...headers(), 'Content-Type': 'audio/wav', 'X-Segment-Id': newId() },
      body: encodeWav(samples),
    });
    result = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  } catch {
    result = { error: 'Could not reach Agent 007' };
  } finally {
    uploads--;
  }
  if (!listening || gen !== voiceGen) return;
  if (result.noWhisper) { stopVoice(); showError(result.error); return; }
  if (result.error) { showIndicator(result.error, 'notice'); return; }
  const text = normalizeTranscript(result.text || '');
  if (text) {
    if (!target.deliver(text)) {
      console.warn(`[voice] transcript could not be delivered to the ${target.name}`);
      const why = target.undelivered;
      stopVoice();
      showError(why);
      return;
    }
    // Only delivered speech holds the mic open: noise must not keep it hot.
    armSilence();
  }
  showIndicator(liveLabel(), 'live');
}

// Toggle the mic for a target (the terminal by default). Pressing another
// target's mic while this one listens moves the mic over.
export function toggleVoice(to = TERMINAL) {
  if (listening && target === to) { stopVoice(); to.refocus(); return; }
  if (listening) stopVoice();
  // A notice still showing on the other target's pill goes with the switch.
  if (target && target !== to) hideIndicator(target);
  const previous = target;
  target = to;

  // Refused before listening: the error shows on this target, but the mic
  // stays with the one it served, so that target's own stops still apply.
  const refuse = (text) => { showError(text); target = previous || to; };
  if (!window.isSecureContext) {
    refuse('Voice input needs HTTPS or localhost — see docs/REMOTE.md (tailscale serve or a reverse proxy)');
    return;
  }
  const why = to.unavailable();
  if (why) {
    refuse(why);
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    refuse('Could not start voice input — no microphone API in this browser');
    return;
  }

  listening = true;
  sessionStart = Date.now();
  const gen = ++voiceGen;
  const btn = micBtn();
  // aria-pressed reflects toggle intent now; the .listening recording pulse
  // and the live dot wait until the mic is actually granted — signalling
  // "recording" while a permission prompt sits open would be a lie.
  if (btn) btn.setAttribute('aria-pressed', 'true');
  showIndicator('Starting the microphone…', 'notice');
  announce('Starting voice input');
  startListening(gen);
  to.refocus();
}

async function startListening(gen) {
  const current = () => listening && gen === voiceGen;
  const state = await hearing();
  if (!current()) return;
  if (!state) { stopVoice(); showError('Could not reach Agent 007'); return; }
  if (state.stt !== 'whisper') { stopVoice(); showError(state.sttMissing); return; }
  let v;
  try {
    const lib = await loadVad();
    if (!current()) return;
    v = await lib.MicVAD.new({
      getStream: async () => (stream = await navigator.mediaDevices.getUserMedia({ audio: MIC })),
      pauseStream: async (s) => { for (const t of s.getTracks()) t.stop(); },
      resumeStream: async () => (stream = await navigator.mediaDevices.getUserMedia({ audio: MIC })),
      model: 'v5',
      baseAssetPath: '/vendor/vad/',
      onnxWASMBasePath: '/vendor/ort/',
      ortConfig: (ort) => { ort.env.logLevel = 'error'; ort.env.wasm.numThreads = 1; },
      positiveSpeechThreshold: 0.5,
      negativeSpeechThreshold: 0.35,
      redemptionMs: SEGMENT_SILENCE_MS,
      preSpeechPadMs: 300,
      minSpeechMs: 250,
      startOnLoad: false,
      onSpeechEnd: (audio) => { if (current()) transcribe(audio, gen); },
    });
    if (!current()) { v.destroy().catch?.(() => {}); stream?.getTracks().forEach(t => t.stop()); return; }
    vad = v;
    await v.start();
  } catch (err) {
    console.warn('[voice] microphone unavailable:', err && (err.name || err.message));
    if (!current()) return;
    stopVoice();
    showError(/NotAllowed|Permission|denied|NotFound|NotReadable|Abort|Security/i.test(`${err?.name}`) ? mediaErrorMessage(err.name) : 'Could not start voice input');
    return;
  }
  if (!current()) return;
  // The permission prompt may have sat open for minutes: that does not count.
  sessionStart = Date.now();
  beginListening();
}

// The mic is granted and the detector runs — only now do the recording
// signals (pulse, live dot, announcement) turn on.
function beginListening() {
  signalsOn = true;
  const btn = micBtn();
  if (btn) btn.classList.add('listening');
  showIndicator(LISTENING_LABEL, 'live');
  announce('Voice input started');
  armSilence();
  clearTimeout(capTimer);
  capTimer = setTimeout(() => { if (listening) stopVoice({ notice: 'Voice input stopped — session limit reached' }); }, SESSION_MAX_MS);
}

// Land keyboard focus in the active terminal so the Enter that submits the
// dictated prompt reaches the pty — not the mic button or whatever element
// happened to hold focus when Cmd+D fired.
function refocusTerminal() {
  const btn = micBtn();
  if (btn) btn.blur();
  const agent = activeSessionId ? agents.get(activeSessionId) : null;
  if (agent && agent.term) agent.term.focus();
}

// Stop dictation. opts.notice flashes an explanation when the stop wasn't
// user-initiated (session switch, agent ended, silence cap) — without it,
// in-flight speech would vanish with no cue. opts.only: stop only if the mic
// serves that target ('terminal' for the terminal's own stops, so switching
// agents behind the Agent007 tab leaves its mic alone).
export function stopVoice(opts = {}) {
  if (opts.only && target?.name !== opts.only) return;
  const wasListening = listening;
  const wasSignalling = signalsOn;
  listening = false;
  signalsOn = false;
  voiceGen++;
  clearTimeout(silenceTimer);
  clearTimeout(capTimer);
  const btn = micBtn();
  if (btn) { btn.classList.remove('listening'); btn.setAttribute('aria-pressed', 'false'); }
  hideIndicator();
  const v = vad;
  vad = null;
  v?.destroy?.().catch?.(() => {});
  stream?.getTracks().forEach(t => t.stop());
  stream = null;
  if (wasListening) {
    if (opts.notice) flashIndicator(opts.notice, 'notice');
    // Only announce a stop for a session whose start was announced.
    else if (wasSignalling) announce('Voice input stopped');
  }
}

export function setupVoice() {
  const btn = TERMINAL.button();
  if (!btn) return;
  // Leave the button visible even when whisper.cpp is missing: clicking
  // explains how to set it up instead of silently hiding the feature.
  btn.onclick = () => toggleVoice();
  // A hidden tab can't see the pulsing mic — don't keep capturing audio.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && listening) stopVoice();
  });
}

// For tests.
export function _resetVoice() {
  stopVoice();
  target = null;
  uploads = 0;
  clearTimeout(flashTimer);
}
