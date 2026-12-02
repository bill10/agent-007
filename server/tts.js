// Agent007's voice, made on this computer: Kokoro-82M (open weights, Apache
// 2.0) through the kokoro-js package (transformers.js on onnxruntime-node).
// Read aloud, Talk to Agent007 and Telegram's spoken messages all use it
// (docs/AGENT007.md, "Voice"). The model is read from
// ~/.agent-007/models/kokoro/, where `agent007 install --voice` puts it
// (server/voice-setup.js); nothing is fetched at runtime, and the voices ship
// inside kokoro-js. The setup is checked on every ask, so installing it takes
// effect without a restart.
//
// Kokoro runs in a child process (server/tts-worker.js), loaded once and kept
// warm: a crash there never takes the server down (the next piece starts a
// fresh one), its synchronous phonemizer never stalls this event loop, and
// the memory it holds is given back after IDLE_MS with nothing to say.

import { fork } from 'child_process';
import { existsSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { configDir } from './settings.js';

const require = createRequire(import.meta.url);
const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const here = dirname(fileURLToPath(import.meta.url));

export const SETUP_COMMAND = 'agent007 install --voice';

// onnx-community's ONNX export of Kokoro-82M v1.0 at a fixed revision, so a
// download is always the files this code was tried with.
export const KOKORO_REPO = 'onnx-community/Kokoro-82M-v1.0-ONNX';
export const KOKORO_REVISION = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
export const KOKORO_FILES = ['config.json', 'tokenizer.json', 'tokenizer_config.json'];
// What `install --voice` offers, the first the default; the first on disk is
// used. On Apple Silicon full precision is the faster one: onnxruntime's CPU
// kernels for 8-bit weights are slower there than plain float32.
export const KOKORO_MODELS = [
  { file: 'onnx/model.onnx', dtype: 'fp32', size: '~330 MB', about: 'full precision, the fastest on Apple Silicon' },
  { file: 'onnx/model_quantized.onnx', dtype: 'q8', size: '~90 MB', about: '8-bit, smaller, about half as fast' },
];

// Kokoro's English voices graded C and up, the first the default.
export const VOICES = [
  { id: 'af_heart', name: 'Heart', accent: 'American', gender: 'female' },
  { id: 'af_bella', name: 'Bella', accent: 'American', gender: 'female' },
  { id: 'af_nicole', name: 'Nicole', accent: 'American', gender: 'female' },
  { id: 'af_aoede', name: 'Aoede', accent: 'American', gender: 'female' },
  { id: 'af_kore', name: 'Kore', accent: 'American', gender: 'female' },
  { id: 'af_sarah', name: 'Sarah', accent: 'American', gender: 'female' },
  { id: 'af_nova', name: 'Nova', accent: 'American', gender: 'female' },
  { id: 'af_alloy', name: 'Alloy', accent: 'American', gender: 'female' },
  { id: 'am_michael', name: 'Michael', accent: 'American', gender: 'male' },
  { id: 'am_fenrir', name: 'Fenrir', accent: 'American', gender: 'male' },
  { id: 'am_puck', name: 'Puck', accent: 'American', gender: 'male' },
  { id: 'bf_emma', name: 'Emma', accent: 'British', gender: 'female' },
  { id: 'bf_isabella', name: 'Isabella', accent: 'British', gender: 'female' },
  { id: 'bm_george', name: 'George', accent: 'British', gender: 'male' },
  { id: 'bm_fable', name: 'Fable', accent: 'British', gender: 'male' },
];
// Reading speeds (1 is Kokoro's own pace).
export const SPEEDS = [0.9, 1, 1.1, 1.2, 1.3, 1.5];
export const RATE = 24000;

// One piece of text: the pages send a sentence or two; Kokoro takes up to 510 phonemes.
export const MAX_PIECE_CHARS = 600;
export const PIECES_PER_MINUTE = 240;
const QUEUE_MAX = 8;
const PIECE_TIMEOUT_MS = 60_000;   // one piece, a cold load included
export const IDLE_MS = 10 * 60_000;
export const WORKER = join(here, 'tts-worker.js');

export const kokoroDir = (env = process.env) => join(configDir(env), 'models', 'kokoro');
export const kokoroModelDir = (env = process.env) => join(kokoroDir(env), ...KOKORO_REPO.split('/'));

const isVoice = (v) => VOICES.some(x => x.id === v);
// KOKORO_VOICE and KOKORO_SPEED: the voice Telegram speaks with, and what
// Read aloud and Talk use until a browser picks its own in Settings.
export function defaultVoice(env = process.env) {
  const v = (env.KOKORO_VOICE || '').trim();
  return isVoice(v) ? v : VOICES[0].id;
}
export function defaultSpeed(env = process.env) {
  const n = Number((env.KOKORO_SPEED || '').trim());
  return SPEEDS.includes(n) ? n : 1;
}

// Where kokoro-js is installed, or null (only a missing `npm install` leaves it out).
export function kokoroPackage() {
  try { return require.resolve('kokoro-js'); } catch {}
  // Node remembers a miss for the life of the process: one installed since
  // (install --voice, with this server running) is found on disk. The worker
  // is a fresh process, so it loads it.
  const installed = join(APP_ROOT, 'node_modules', 'kokoro-js', 'package.json');
  return existsSync(installed) ? installed : null;
}

// kokoro-js is an optional dependency: a failed onnxruntime-node install (its
// Linux CUDA download) never blocks installing Agent 007; install --voice
// installs it, with that download skipped.
export const runtimeLine = (what) => `${what} needs Kokoro's runtime (the kokoro-js package) on the computer running Agent 007: run \`${SETUP_COMMAND}\` there.`;
export const missingLine = (what) => `${what} needs the Kokoro voice model on the computer running Agent 007: run \`${SETUP_COMMAND}\` there.`;

// { root, dtype } when kokoro-js and a model are here, else { missing }:
// one line saying what and how.
export function kokoroSetup(env = process.env, pkg = kokoroPackage()) {
  if (!pkg) return { missing: runtimeLine('Speaking') };
  const dir = kokoroModelDir(env);
  const pick = KOKORO_MODELS.find(m => existsSync(join(dir, m.file)));
  if (!pick || KOKORO_FILES.some(f => !existsSync(join(dir, f)))) return { missing: missingLine('Speaking') };
  return { root: kokoroDir(env), dtype: pick.dtype };
}

// What the pages show in Settings and use to speak.
export function ttsState(env = process.env, pkg) {
  const s = kokoroSetup(env, ...(pkg !== undefined ? [pkg] : []));
  return {
    tts: s.missing ? null : 'kokoro',
    ...(s.missing ? { ttsMissing: s.missing } : { ttsModel: `Kokoro-82M ${s.dtype}` }),
    voices: VOICES, defaultVoice: defaultVoice(env), speeds: SPEEDS, defaultSpeed: defaultSpeed(env),
  };
}

// 16-bit PCM mono WAV from float samples (-1..1).
export function wavFromFloat(samples, rate = RATE) {
  const n = samples.length, buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i] || 0)) * 32767), 44 + i * 2);
  return buf;
}

// Several WAVs from wavFromFloat as one (same rate), for Telegram.
export function joinWavs(wavs, rate = RATE) {
  const data = Buffer.concat(wavs.map(w => w.subarray(44)));
  const head = wavFromFloat([], rate);
  head.writeUInt32LE(36 + data.length, 4);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// The child that holds Kokoro: started on the first ask (or by warm()), one
// request at a time, stopped after idleMs with nothing asked. A crash fails
// what it was doing and the next ask starts a fresh child; a piece the crash
// cut off is tried once more in that fresh child.
// opts: { worker (a fake in the tests), env, idleMs, timeoutMs, log }
export function kokoroProcess({ worker = WORKER, env = process.env, idleMs = IDLE_MS, timeoutMs = PIECE_TIMEOUT_MS, log = console } = {}) {
  let child = null, loaded = null, key = '', seq = 0, idle = null, tail = '', starts = 0;
  const waiting = new Map();
  const failAll = (why, crashed = false) => {
    for (const [, w] of waiting) w.reject(Object.assign(new Error(why), { crashed }));
    waiting.clear();
  };
  function stop() {
    clearTimeout(idle); idle = null;
    if (!child) return;
    const c = child;
    child = null; loaded = null;
    c.removeAllListeners('exit');
    c.kill();
    failAll('stopped');
  }
  function ask(msg) {
    const id = ++seq, c = child;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      try { c.send({ ...msg, id }); } catch (err) { waiting.delete(id); reject(err); }
    });
  }
  function start(setup) {
    const want = `${setup.root}|${setup.dtype}`;
    if (child && want === key) return loaded;
    stop();
    key = want; tail = ''; starts++;
    // Its stderr kept short: a crash in the phonemizer prints its whole source.
    const c = fork(worker, [], { env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
    child = c;
    c.stderr?.setEncoding('utf8');
    c.stderr?.on('data', d => { tail = (tail + d).slice(-4000); });
    c.on('message', m => {
      const w = waiting.get(m?.id);
      if (!w) return;
      waiting.delete(m.id);
      m.error ? w.reject(new Error(m.error)) : w.resolve(m);
    });
    c.on('exit', (code, signal) => {
      if (child !== c) return;
      child = null; loaded = null;
      const last = tail.trim().split('\n').filter(l => l.length < 400).pop() || '';
      log.error(`Voice: Kokoro stopped (${signal || `exit ${code}`})${last ? `: ${last}` : ''}; the next piece starts it again.`);
      failAll('Kokoro stopped', true);
    });
    const load = ask({ type: 'load', root: setup.root, dtype: setup.dtype });
    loaded = load;
    // A failed load (a broken model file) is not kept: the next ask starts afresh.
    load.catch(err => {
      if (!err.crashed) log.error(`Voice: Kokoro could not load the model: ${err.message}`);
      if (loaded === load) stop();
    });
    return load;
  }
  const rest = () => { clearTimeout(idle); idle = setTimeout(stop, idleMs); idle.unref?.(); };
  async function once(setup, text, voice, speed) {
    // The timer covers the load too: a worker stuck loading would hold every
    // piece queued behind it.
    const timer = setTimeout(() => { if (child) { log.error('Voice: Kokoro took too long; restarting it.'); stop(); } }, timeoutMs);
    try {
      await start(setup);
      const { wav } = await ask({ type: 'speak', text, voice, speed });
      return Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
    } finally { clearTimeout(timer); }
  }
  return {
    running: () => !!child,
    starts: () => starts,
    warm(setup) { const l = start(setup); rest(); return l; },
    async speak(setup, text, voice, speed = 1) {
      clearTimeout(idle);
      try {
        try { return await once(setup, text, voice, speed); } catch (err) {
          if (!err.crashed) throw err;
          return await once(setup, text, voice, speed);
        }
      } finally { rest(); }
    },
    close: stop,
  };
}

// The one speaker: a piece at a time, a few waiting at most, a per-minute cap.
// speak() never rejects: { wav } or { error, status, noTts? }.
export function createTts({ env = process.env, pkg, now = Date.now, log = console, ...procOpts } = {}) {
  const proc = kokoroProcess({ env, log, ...procOpts });
  const setupOf = (e = env) => kokoroSetup(e, ...(pkg !== undefined ? [pkg] : []));
  let chain = Promise.resolve(), queued = 0;
  const recent = [];
  return {
    state: () => ttsState(env, pkg),
    setup: setupOf,
    // Load Kokoro now, when it is set up, so the first piece is quick.
    warm() { const s = setupOf(); if (!s.missing) proc.warm(s).catch(() => {}); },
    running: proc.running,
    starts: proc.starts,
    async speak(text, { voice, speed, gone = () => false } = {}) {
      text = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
      if (!text) return { error: 'Nothing to say.', status: 400 };
      if (text.length > MAX_PIECE_CHARS) return { error: `A piece can be up to ${MAX_PIECE_CHARS} characters.`, status: 413 };
      const v = voice == null || voice === '' ? defaultVoice(env) : voice;
      if (!isVoice(v)) return { error: 'No such voice.', status: 400 };
      const sp = speed == null || speed === '' ? defaultSpeed(env) : Number(speed);
      if (!SPEEDS.includes(sp)) return { error: 'No such speed.', status: 400 };
      const setup = setupOf();
      if (setup.missing) return { error: setup.missing, status: 503, noTts: true };
      const t = now();
      while (recent.length && t - recent[0] > 60_000) recent.shift();
      if (recent.length >= PIECES_PER_MINUTE || queued >= QUEUE_MAX) return { error: 'Too much to say at once; wait a moment.', status: 429 };
      recent.push(t);
      queued++;
      const job = chain.then(async () => {
        try {
          if (gone()) return { error: 'Gone.', status: 499 };
          return { wav: await proc.speak(setup, text, v, sp) };
        } catch (err) {
          log.error('Voice: Kokoro could not say a piece:', err.message);
          return { error: 'Could not say that.', status: 500 };
        } finally { queued--; }
      });
      chain = job;
      return job;
    },
    close: proc.close,
  };
}

// The server's speaker, made on first use.
let shared = null;
export function tts() {
  shared ??= createTts();
  return shared;
}
// For the tests: swap it (null makes a fresh one next time).
export function _setTts(t) { shared?.close?.(); shared = t; }
