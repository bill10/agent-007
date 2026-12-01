// The child process that holds Kokoro for server/tts.js. Forked with an IPC
// channel, it loads the model from ~/.agent-007/models/kokoro/ (never the
// network: remote models are off, and kokoro-js reads its voices from its own
// package), says one warm-up word so the first real piece is quick, then
// answers each piece with a 16-bit WAV.
//   { id, type: 'load', root, dtype }            -> { id, ms }
//   { id, type: 'speak', text, voice, speed }    -> { id, wav }
//   either                                       -> { id, error } on a failure

import { createRequire } from 'module';
import { KOKORO_REPO, wavFromFloat } from './tts.js';

const require = createRequire(import.meta.url);
let kokoro = null;

async function load({ root, dtype }) {
  // Both as CommonJS from kokoro-js's own place, so its transformers.js is the
  // one whose settings are changed here.
  const pkg = require.resolve('kokoro-js');
  const { KokoroTTS } = require(pkg);
  const { env } = createRequire(pkg)('@huggingface/transformers');
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = root.endsWith('/') ? root : `${root}/`;
  const started = performance.now();
  kokoro = await KokoroTTS.from_pretrained(KOKORO_REPO, { dtype, device: 'cpu' });
  await kokoro.generate('Ready.', { voice: 'af_heart' });
  return Math.round(performance.now() - started);
}

process.on('message', async (m) => {
  try {
    if (m.type === 'load') return process.send({ id: m.id, ms: await load(m) });
    if (m.type === 'speak') {
      if (!kokoro) throw new Error('not loaded');
      const audio = await kokoro.generate(m.text, { voice: m.voice, speed: m.speed || 1 });
      return process.send({ id: m.id, wav: wavFromFloat(audio.audio, audio.sampling_rate) });
    }
    throw new Error(`unknown message ${m.type}`);
  } catch (err) {
    process.send({ id: m.id, error: String(err?.message || err).slice(0, 300) });
  }
});
process.on('disconnect', () => process.exit(0));
