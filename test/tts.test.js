// Agent007's voice on this computer (server/tts.js): Kokoro in a warm child
// process, run here with a stand-in worker script (no model, no onnxruntime),
// so the tests cover the process handling: one piece at a time, a crash that
// never reaches the server and is followed by a fresh child, an idle child
// given back, and a missing model said in one line with the setup command.
// Then the /api/voice routes, and what must be gone for good: the browser's
// speech APIs from public/, ElevenLabs and `say` from config, docs and doctor.

import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import express from 'express';
import {
  kokoroProcess, createTts, kokoroSetup, ttsState, wavFromFloat, joinWavs, kokoroModelDir, KOKORO_FILES, VOICES, SPEEDS,
  defaultVoice, defaultSpeed, _setTts,
} from '../server/tts.js';
import { speechChunks, chunkForSpeech, FIRST_CHUNK_CHARS, plainForSpeech } from '../public/modules/readaloud.js';

const dir = mkdtempSync(join(tmpdir(), 'a007-tts-'));
// The stand-in for server/tts-worker.js: the same messages, a WAV header plus
// the text as its "audio". "crash-once" exits the first time (a marker file
// remembers), "crash" every time, "slow" never answers; a model root ending
// in "hang" never finishes loading.
const WORKER = join(dir, 'fake-worker.mjs');
writeFileSync(WORKER, `
import { existsSync, writeFileSync } from 'fs';
const marker = ${JSON.stringify(join(dir, 'crashed-once'))};
process.on('message', (m) => {
  if (m.type === 'load') return m.root.endsWith('hang') ? undefined : process.send({ id: m.id, ms: 1 });
  if (m.text === 'crash') process.exit(3);
  if (m.text === 'crash-once' && !existsSync(marker)) { writeFileSync(marker, '1'); process.exit(3); }
  if (m.text === 'slow') return;
  if (m.text === 'refuse') return process.send({ id: m.id, error: 'Voice "x" not found.' });
  process.send({ id: m.id, wav: new Uint8Array(Buffer.from('RIFF' + m.voice + ':' + m.speed + ':' + m.text + ':' + process.pid)) });
});
process.on('disconnect', () => process.exit(0));
`);
const quiet = { error: () => {} };
const SETUP = { root: dir, dtype: 'fp32' };
const made = [];
const proc = (opts = {}) => { const p = kokoroProcess({ worker: WORKER, log: quiet, ...opts }); made.push(p); return p; };
afterAll(() => { for (const p of made) p.close(); });

// A config dir with Kokoro's files in place (never read by the stand-in).
function configWithModel() {
  const cfg = mkdtempSync(join(tmpdir(), 'a007-tts-cfg-'));
  const d = kokoroModelDir({ AGENT007_CONFIG_DIR: cfg });
  mkdirSync(join(d, 'onnx'), { recursive: true });
  for (const f of [...KOKORO_FILES, 'onnx/model.onnx']) writeFileSync(join(d, f), '{}');
  return { AGENT007_CONFIG_DIR: cfg };
}

describe('the Kokoro child process', () => {
  it('loads once and says each piece, kept warm between them', async () => {
    const p = proc();
    const a = await p.speak(SETUP, 'Hello.', 'af_heart', 1);
    const b = await p.speak(SETUP, 'Again.', 'bm_george', 1.2);
    expect(a.toString()).toMatch(/^RIFFaf_heart:1:Hello\.:\d+$/);
    expect(b.toString()).toMatch(/^RIFFbm_george:1\.2:Again\.:\d+$/);
    expect(a.toString().split(':').pop()).toBe(b.toString().split(':').pop());   // one child
    expect(p.starts()).toBe(1);
    expect(p.running()).toBe(true);
  });

  it('is restarted after a crash: the piece it cut off is said by a fresh child, and the server never sees it', async () => {
    const p = proc();
    const before = (await p.speak(SETUP, 'First.', 'af_heart')).toString().split(':').pop();
    const after = (await p.speak(SETUP, 'crash-once', 'af_heart')).toString();
    expect(after).toMatch(/:crash-once:/);
    expect(after.split(':').pop()).not.toBe(before);
    expect(p.starts()).toBe(2);
  });

  it('a piece that crashes it every time fails (after one fresh try), and the next piece starts it again', async () => {
    const p = proc();
    await expect(p.speak(SETUP, 'crash', 'af_heart')).rejects.toThrow(/Kokoro stopped/);
    expect(p.running()).toBe(false);
    expect((await p.speak(SETUP, 'Fine now.', 'af_heart')).toString()).toMatch(/Fine now\./);
    expect(p.starts()).toBe(3);
  });

  it('a piece that takes too long stops the child; the next piece gets a fresh one', async () => {
    const p = proc({ timeoutMs: 1500 });
    await expect(p.speak(SETUP, 'slow', 'af_heart')).rejects.toThrow(/stopped/);
    expect((await p.speak(SETUP, 'Quick.', 'af_heart')).toString()).toMatch(/Quick\./);
    expect(p.starts()).toBe(2);
  });

  it('a load that never finishes is timed out too, so pieces behind it are not held forever', async () => {
    const p = proc({ timeoutMs: 1500 });
    await expect(p.speak({ root: `${dir}/hang`, dtype: 'fp32' }, 'Hi.', 'af_heart')).rejects.toThrow(/stopped/);
    expect(p.running()).toBe(false);
    expect((await p.speak(SETUP, 'Quick.', 'af_heart')).toString()).toMatch(/Quick\./);
  });

  it('gives its memory back after the idle time with nothing to say', async () => {
    const p = proc({ idleMs: 50 });
    await p.speak(SETUP, 'Hi.', 'af_heart');
    expect(p.running()).toBe(true);
    await new Promise(r => setTimeout(r, 150));
    expect(p.running()).toBe(false);
  });
});

describe('the speaker', () => {
  it('without the model says so in one line with the setup command, and starts nothing', async () => {
    const env = { AGENT007_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'a007-tts-empty-')) };
    const line = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    expect(kokoroSetup(env, '/pkg')).toEqual({ missing: line });
    expect(kokoroSetup(env, null).missing).toBe('Speaking needs Kokoro\'s runtime (the kokoro-js package) on the computer running Agent 007: run `agent007 install --voice` there.');
    const t = createTts({ env, pkg: '/pkg', worker: WORKER, log: quiet });
    made.push(t);
    expect(await t.speak('Hello.')).toEqual({ error: line, status: 503, noTts: true });
    expect(t.running()).toBe(false);
    expect(ttsState(env, '/pkg')).toMatchObject({ tts: null, ttsMissing: line, voices: VOICES, speeds: SPEEDS });
  });

  it('with the model: checks the piece, voice and speed, then says it in the default or chosen voice', async () => {
    const env = { ...configWithModel(), KOKORO_VOICE: 'am_michael', KOKORO_SPEED: '1.1' };
    const t = createTts({ env, pkg: '/pkg', worker: WORKER, log: quiet });
    made.push(t);
    expect(ttsState(env, '/pkg')).toMatchObject({ tts: 'kokoro', ttsModel: 'Kokoro-82M fp32', defaultVoice: 'am_michael', defaultSpeed: 1.1 });
    expect((await t.speak('  ')).status).toBe(400);
    expect((await t.speak('x'.repeat(601))).status).toBe(413);
    expect(await t.speak('Hi.', { voice: 'nobody' })).toMatchObject({ status: 400, error: 'No such voice.' });
    expect(await t.speak('Hi.', { speed: 7 })).toMatchObject({ status: 400, error: 'No such speed.' });
    expect((await t.speak('Hi.')).wav.toString()).toMatch(/^RIFFam_michael:1\.1:Hi\./);
    expect((await t.speak('Hi.', { voice: 'bf_emma', speed: '1.5' })).wav.toString()).toMatch(/^RIFFbf_emma:1\.5:Hi\./);
    expect(await t.speak('refuse')).toMatchObject({ status: 500, error: 'Could not say that.' });
    // A page that went away while its piece waited is skipped.
    expect(await t.speak('Gone.', { gone: () => true })).toMatchObject({ status: 499 });
  });

  it('says pieces one at a time, in order, and refuses a flood', async () => {
    const env = configWithModel();
    let n = 0;
    const t = createTts({ env, pkg: '/pkg', worker: WORKER, log: quiet, now: () => 1 });
    made.push(t);
    const all = await Promise.all(['one', 'two', 'three'].map(x => t.speak(x).then(r => ({ x, at: ++n, r }))));
    expect(all.map(a => a.x)).toEqual(['one', 'two', 'three']);
    expect(all.every(a => a.r.wav)).toBe(true);
    const flood = await Promise.all(Array.from({ length: 12 }, (_, i) => t.speak(`piece ${i}`)));
    expect(flood.filter(r => r.status === 429).length).toBeGreaterThan(0);
  });

  it('KOKORO_VOICE and KOKORO_SPEED fall back to the defaults when not one of Kokoro\'s', () => {
    expect(defaultVoice({})).toBe('af_heart');
    expect(defaultVoice({ KOKORO_VOICE: 'bm_george' })).toBe('bm_george');
    expect(defaultVoice({ KOKORO_VOICE: 'Ava (Premium)' })).toBe('af_heart');
    expect(defaultSpeed({ KOKORO_SPEED: '1.3' })).toBe(1.3);
    expect(defaultSpeed({ KOKORO_SPEED: '205' })).toBe(1);
  });

  it('WAVs: 16-bit mono at 24 kHz, and several joined as one', () => {
    const a = wavFromFloat(new Float32Array([0, 1, -1]));
    expect(a.subarray(0, 4).toString()).toBe('RIFF');
    expect(a.readUInt32LE(24)).toBe(24000);
    expect(a.readInt16LE(46)).toBe(32767);
    expect(a.readInt16LE(48)).toBe(-32767);
    const both = joinWavs([a, wavFromFloat(new Float32Array(5))]);
    expect(both.readUInt32LE(40)).toBe(16);
    expect(both.length).toBe(44 + 16);
  });
});

describe('chunking', () => {
  it('the first piece is short, so speech starts fast; the rest are longer, on sentence ends', () => {
    const text = 'Merged PR 42. ' + 'The release notes are written and the tests pass on every platform we ship to. '.repeat(6);
    const pieces = speechChunks(text);
    expect(pieces[0]).toBe('Merged PR 42.');
    expect(pieces[0].length).toBeLessThanOrEqual(FIRST_CHUNK_CHARS);
    expect(pieces.slice(1).every(p => p.length <= 250)).toBe(true);
    expect(pieces.join(' ').replace(/\s+/g, ' ')).toBe(text.trim());
    expect(speechChunks('Done.')).toEqual(['Done.']);
    expect(speechChunks('   ')).toEqual([]);
  });

  it('cuts on sentences, then clauses, then words, and puts short neighbours back together', () => {
    expect(chunkForSpeech('One. Two. Three.', 10)).toEqual(['One. Two.', 'Three.']);
    expect(chunkForSpeech('alpha, beta, gamma delta', 12)).toEqual(['alpha, beta,', 'gamma delta']);
    expect(chunkForSpeech('a'.repeat(25), 10)).toEqual(['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
    expect(plainForSpeech('See [the PR](https://x.co/1) **now**')).toBe('See the PR now.');
  });
});

describe('the /api/voice routes', () => {
  let base, server;
  const env = configWithModel();
  beforeAll(async () => {
    _setTts(createTts({ env, pkg: '/pkg', worker: WORKER, log: quiet }));
    const { setupRoutes } = await import('../server/http.js');
    const app = express();
    setupRoutes(app, mkdtempSync(join(tmpdir(), 'a007-tts-static-')), { broadcast: () => {} });
    server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => { _setTts(null); return new Promise(r => { server.close(r); server.closeAllConnections(); }); });
  const H = { 'X-Agent007-Voice': '1', 'Content-Type': 'application/json' };

  it('say what is set up: Kokoro with its voices and speeds, and whisper.cpp or the line on how', async () => {
    const state = await fetch(`${base}/api/voice`).then(r => r.json());
    expect(state).toMatchObject({ tts: 'kokoro', voices: VOICES, speeds: SPEEDS, defaultVoice: 'af_heart' });
    if (!state.stt) expect(state.sttMissing).toMatch(/^Voice input needs .* on the computer running Agent 007: run `agent007 install --voice` there\.$/);
  });

  it('speak a piece as a WAV, only with the app\'s own header', async () => {
    const body = JSON.stringify({ text: 'Hello there.', voice: 'bf_emma', speed: 1.2 });
    expect((await fetch(`${base}/api/voice/speak`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })).status).toBe(403);
    const res = await fetch(`${base}/api/voice/speak`, { method: 'POST', headers: H, body });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/wav');
    expect(await res.text()).toMatch(/^RIFFbf_emma:1\.2:Hello there\./);
    const bad = await fetch(`${base}/api/voice/speak`, { method: 'POST', headers: H, body: JSON.stringify({ text: 'x', voice: 'Samantha' }) });
    expect(bad.status).toBe(400);
  });

  it('transcribe only with the app\'s own header', async () => {
    const res = await fetch(`${base}/api/voice/transcribe`, { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Segment-Id': 'seg-0123456789' }, body: 'RIFF' });
    expect(res.status).toBe(403);
  });
});

describe('gone for good', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = (d, ext) => readdirSync(join(root, d), { recursive: true }).map(f => join(root, d, f)).filter(f => ext.test(f) && statSync(f).isFile());

  it('no SpeechRecognition or speechSynthesis anywhere in public/', () => {
    const hits = files('public', /\.(js|html|css)$/).filter(f => /SpeechRecognition|speechSynthesis|SpeechSynthesisUtterance/i.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });

  it('no ElevenLabs or macOS `say` in the code, config, docs or doctor', () => {
    expect(existsSync(join(root, 'server/elevenlabs.js'))).toBe(false);
    const checked = [
      ...files('server', /\.js$/), ...files('public', /\.js$/), join(root, 'bin/agent-007.js'), join(root, 'lib/helpers.js'),
      join(root, '.env.example'), join(root, 'README.md'), join(root, 'docs/AGENT007.md'), join(root, 'docs/FEATURES.md'),
    ];
    const hits = checked.filter(f => /eleven ?labs|ELEVENLABS_|SAY_VOICE|SAY_RATE|macOS `say`/i.test(readFileSync(f, 'utf8')));
    expect(hits.map(f => f.slice(root.length))).toEqual([]);
  });
});
