// `agent007 install --voice`: everything Agent 007's voice runs on, all of it
// on this computer (docs/AGENT007.md, "Voice"). To hear the owner: whisper.cpp,
// ffmpeg and a ggml speech model (the mic, Talk to Agent007, Telegram voice
// notes). To speak: the Kokoro-82M voice model in ~/.agent-007/models/kokoro/
// (Read aloud, Talk's replies, Telegram's spoken messages; server/tts.js).
// Nothing is installed or downloaded unless the person ran the command, and
// each download shows its size and is confirmed first (--yes accepts it), then
// checked against the size and sha256 Hugging Face publishes. Everything that
// touches the machine goes through ctx, so the tests stub brew, whisper,
// Kokoro and fetch and use a temp HOME.

import { createHash } from 'crypto';
import { createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { configDir, tilde } from './settings.js';
import { KOKORO_FILES, KOKORO_MODELS, KOKORO_REPO, KOKORO_REVISION, RATE, defaultVoice, kokoroModelDir, kokoroPackage, kokoroProcess, kokoroSetup } from './tts.js';

const REPO = 'ggerganov/whisper.cpp';
export const MODELS = [
  { file: 'ggml-base.en.bin', size: '~150 MB', about: 'English' },
  { file: 'ggml-small.bin', size: '~500 MB', about: 'multilingual, more accurate' },
];
const WHISPER_NAMES = ['whisper-cli', 'whisper-cpp', 'main'];
const modelUrl = (file) => `https://huggingface.co/${REPO}/resolve/main/${file}`;
export const kokoroUrl = (file) => `https://huggingface.co/${KOKORO_REPO}/resolve/${KOKORO_REVISION}/${file}`;
const TEMPLATE = new URL('../.env.example', import.meta.url);
const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const KOKORO_JS = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf8')).optionalDependencies?.['kokoro-js'] || 'latest';
const TEST_SENTENCE = 'Testing one two three.';

// 1 s of 16 kHz mono silence: enough to prove whisper loads the model.
function silentWav() {
  const data = Buffer.alloc(32000), h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24); h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// Sets one key (WHISPER_MODEL, ALLOWED_ORIGINS) in ~/.agent-007/.env and
// nothing else: replaces the live line, else the template's commented one,
// else appends. Owner-only when this makes the file. True when it changed it.
export function setEnvLine(file, key, value) {
  const line = `${key}=${value}`;
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { text = readFileSync(TEMPLATE, 'utf8'); }
  const live = new RegExp(`^[ \\t]*${key}=.*$`, 'm'), commented = new RegExp(`^[ \\t]*#[ \\t]*${key}=.*$`, 'm');
  if (text.match(live)?.[0] === line) return false;
  text = live.test(text) ? text.replace(live, () => line)
    : commented.test(text) ? text.replace(commented, () => line)
    : `${text}${text.endsWith('\n') || !text ? '' : '\n'}${line}\n`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o600 });
  return true;
}

// The published size and sha256 of a whisper model, or null.
async function published(ctx, file) {
  try {
    const res = await ctx.fetch(`https://huggingface.co/api/models/${REPO}/tree/main`);
    const hit = (await res.json()).find(f => f.path === file)?.lfs;
    return hit ? { size: hit.size, sha256: hit.oid } : null;
  } catch { return null; }
}

// url into dest.part, checked, then renamed: a broken download never looks
// like a model. want: { size, sha256? } as published, or null.
async function download(ctx, url, dest, want) {
  const part = `${dest}.part`;
  mkdirSync(dirname(dest), { recursive: true });
  try {
    const res = await ctx.fetch(url);
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const total = want?.size || Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    let got = 0, shown = -1;
    async function* count(src) {
      for await (const chunk of src) {
        hash.update(chunk); got += chunk.length;
        const pct = total ? Math.floor(got / total * 10) * 10 : -1;
        if (ctx.tty && total > 1e6 && pct !== shown) { shown = pct; ctx.write(`\r  ${pct < 0 ? `${Math.round(got / 1e6)} MB` : `${pct}%`}`); }
        yield chunk;
      }
    }
    await pipeline(Readable.fromWeb(res.body), count, createWriteStream(part));
    if (ctx.tty && total > 1e6) ctx.write('\n');
    if (total && got !== total) throw new Error(`got ${got} of ${total} bytes`);
    if (want?.sha256 && hash.digest('hex') !== want.sha256) throw new Error('checksum does not match the one Hugging Face publishes');
    renameSync(part, dest);
    return want?.sha256 ? 'size and sha256 verified' : want?.size ? 'size verified' : 'size checked (no checksum published to verify)';
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

// Step 1. Returns the whisper binary name found (or null).
async function tools(ctx) {
  const bin = () => (ctx.env.WHISPER_CPP_BIN || '').trim() || WHISPER_NAMES.find(n => ctx.has(n));
  const missing = () => [!bin() && 'whisper-cpp', !ctx.has('ffmpeg') && 'ffmpeg'].filter(Boolean);
  if (!missing().length) { ctx.log(`✓ whisper.cpp (${bin()}) and ffmpeg are installed; skipping.`); return bin(); }
  if (ctx.platform === 'darwin') {
    if (!ctx.has('brew')) {
      ctx.err('! Homebrew is not installed, so whisper.cpp and ffmpeg cannot be installed here. Install it from https://brew.sh, then run this again.');
      return bin() || null;
    }
    const need = missing();
    ctx.log(`Installing ${need.join(' and ')} with Homebrew: brew install ${need.join(' ')}`);
    const r = await ctx.run('brew', ['install', ...need], { timeout: 20 * 60_000 });
    if (r.code) ctx.err(`! brew install failed (${(r.stderr || '').trim().split('\n').pop()}). Run it yourself: brew install ${need.join(' ')}`);
  } else if (ctx.platform === 'win32') {
    ctx.log(`Windows: install whisper.cpp and ffmpeg yourself (nothing is installed for you).
  whisper.cpp: download a release zip from https://github.com/ggml-org/whisper.cpp/releases and put whisper-cli.exe on PATH
               (or set WHISPER_CPP_BIN to its full path in ${tilde(join(configDir(ctx.env), '.env'))})
  ffmpeg:      winget install ffmpeg`);
  } else {
    const need = missing();
    if (need.includes('whisper-cpp')) ctx.log(`Linux: whisper.cpp is not on PATH. Build it (nothing is built for you):
  git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
  cmake -B build && cmake --build build -j --config Release
  sudo cp build/bin/whisper-cli /usr/local/bin/   # or set WHISPER_CPP_BIN to it`);
    if (need.includes('ffmpeg')) ctx.log('ffmpeg: sudo apt install ffmpeg   (Debian/Ubuntu)   or   sudo dnf install ffmpeg   (Fedora; needs RPM Fusion)');
  }
  return bin() || null;
}

// Step 2: the whisper model's path once it is on disk, or null.
async function model(ctx, dir) {
  const have = MODELS.find(m => existsSync(join(dir, m.file)));
  if (have) { ctx.log(`✓ Model ${tilde(join(dir, have.file))} is already there; skipping the download.`); return join(dir, have.file); }
  let pick = MODELS[0];
  if (!ctx.yes) {
    if (!ctx.tty) { ctx.err(`! Not downloading without a confirmation. Run this in a terminal, or add --yes to take ${pick.file} (${pick.size}).`); return null; }
    const a = (await ctx.ask(`Which speech model?\n${MODELS.map((m, i) => `  ${i + 1}) ${m.file} ${m.size}, ${m.about}`).join('\n')}\n[1]: `)).trim();
    pick = MODELS[Number(a) - 1] || MODELS[0];
    const ok = (await ctx.ask(`Download ${pick.file} (${pick.size}) from ${modelUrl(pick.file)} to ${tilde(dir)}? [Y/n] `)).trim().toLowerCase();
    if (ok.startsWith('n')) { ctx.log('Skipped the download.'); return null; }
  }
  ctx.log(`Downloading ${pick.file} (${pick.size}) from ${modelUrl(pick.file)}`);
  const dest = join(dir, pick.file);
  try {
    ctx.log(`✓ Downloaded to ${tilde(dest)}: ${await download(ctx, modelUrl(pick.file), dest, await published(ctx, pick.file))}.`);
    return dest;
  } catch (err) {
    ctx.err(`✗ Download failed: ${err.message}. Nothing was kept; run ${ctx.cmd('install --voice')} again.`);
    return null;
  }
}

// Each Kokoro file's published size (and sha256 for the large ones) at the
// pinned revision, by path; {} when it cannot be read.
async function kokoroPublished(ctx) {
  const out = {};
  for (const sub of ['', '/onnx']) {
    try {
      const res = await ctx.fetch(`https://huggingface.co/api/models/${KOKORO_REPO}/tree/${KOKORO_REVISION}${sub}`);
      for (const f of await res.json()) if (f.type !== 'directory') out[f.path] = { size: f.lfs?.size ?? f.size, sha256: f.lfs?.oid };
    } catch {}
  }
  return out;
}

// Step 3: the Kokoro voice model on disk, or null.
// Step 3: kokoro-js, Kokoro's runtime, when npm left it out (an optional
// dependency: onnxruntime-node's install fails where its Linux CUDA download
// does). Installed into Agent 007's folder with that download skipped: Kokoro
// runs on the CPU runtime the package ships. true when it is there.
const kokoroPkg = (ctx) => ('pkg' in ctx ? ctx.pkg : kokoroPackage());
async function kokoroRuntime(ctx) {
  if (kokoroPkg(ctx)) return true;
  if (!ctx.yes) {
    if (!ctx.tty) { ctx.err('! Not installing kokoro-js (Kokoro\'s runtime, ~380 MB with onnxruntime) without a confirmation. Run this in a terminal, or add --yes.'); return false; }
    const ok = (await ctx.ask(`Install kokoro-js ${KOKORO_JS}, Kokoro's runtime (~380 MB with onnxruntime, from npm), into ${tilde(APP_ROOT)}? [Y/n] `)).trim().toLowerCase();
    if (ok.startsWith('n')) { ctx.log('Skipped installing kokoro-js.'); return false; }
  }
  // A clone keeps its dev tools; an installed copy has none to keep.
  const clone = existsSync(join(APP_ROOT, '.git'));
  const args = ['install', '--no-save', '--no-audit', '--no-fund', ...(clone ? [] : ['--omit=dev']), `kokoro-js@${KOKORO_JS}`];
  ctx.log(`Installing kokoro-js ${KOKORO_JS} (onnxruntime's CUDA download skipped)…`);
  const r = await ctx.run('npm', args, { cwd: APP_ROOT, env: { ...ctx.env, ONNXRUNTIME_NODE_INSTALL_CUDA: 'skip' }, timeout: 15 * 60_000 });
  if (r.code || !kokoroPkg(ctx)) {
    const why = (r.stderr || '').trim().split('\n').filter(Boolean).pop() || (r.code ? `exit ${r.code}` : 'it is still not found');
    ctx.err(`✗ Could not install kokoro-js: ${why}. In ${tilde(APP_ROOT)}, run: ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm install --no-save kokoro-js@${KOKORO_JS}`);
    return false;
  }
  ctx.log(`✓ Installed kokoro-js ${KOKORO_JS}.`);
  return true;
}

async function kokoroModel(ctx) {
  const dir = kokoroModelDir(ctx.env);
  const have = KOKORO_MODELS.find(m => existsSync(join(dir, m.file)));
  if (have && KOKORO_FILES.every(f => existsSync(join(dir, f)))) { ctx.log(`✓ Kokoro's ${have.dtype} voice model is already in ${tilde(dir)}; skipping the download.`); return have; }
  let pick = have || KOKORO_MODELS[0];
  if (!ctx.yes && have) {
    // The model is there but not all its small files: fetch only those, still asked first.
    const rest = KOKORO_FILES.filter(f => !existsSync(join(dir, f)));
    if (!ctx.tty) { ctx.err(`! Not downloading the rest of Kokoro's files (${rest.join(', ')}) without a confirmation. Run this in a terminal, or add --yes.`); return null; }
    const ok = (await ctx.ask(`Kokoro's ${have.dtype} model is in ${tilde(dir)} but ${rest.join(', ')} ${rest.length === 1 ? 'is' : 'are'} missing (a few MB). Download ${rest.length === 1 ? 'it' : 'them'} from https://huggingface.co/${KOKORO_REPO}? [Y/n] `)).trim().toLowerCase();
    if (ok.startsWith('n')) { ctx.log('Skipped the Kokoro download.'); return null; }
  }
  if (!ctx.yes && !have) {
    if (!ctx.tty) { ctx.err(`! Not downloading the Kokoro voice model without a confirmation. Run this in a terminal, or add --yes to take the ${pick.dtype} model (${pick.size}).`); return null; }
    const a = (await ctx.ask(`Which Kokoro-82M voice model, for Agent007's voice?\n${KOKORO_MODELS.map((m, i) => `  ${i + 1}) ${m.dtype} ${m.size}, ${m.about}`).join('\n')}\n[1]: `)).trim();
    pick = KOKORO_MODELS[Number(a) - 1] || KOKORO_MODELS[0];
    const ok = (await ctx.ask(`Download Kokoro-82M (${pick.dtype}, ${pick.size}, Apache 2.0) from https://huggingface.co/${KOKORO_REPO} to ${tilde(dir)}? [Y/n] `)).trim().toLowerCase();
    if (ok.startsWith('n')) { ctx.log('Skipped the Kokoro download.'); return null; }
  }
  ctx.log(have ? `Downloading the rest of Kokoro-82M from https://huggingface.co/${KOKORO_REPO}` : `Downloading Kokoro-82M (${pick.dtype}, ${pick.size}) from https://huggingface.co/${KOKORO_REPO}`);
  const want = await kokoroPublished(ctx);
  try {
    let how = '';
    // Only what is not there yet: never the model again when it is.
    for (const f of [...KOKORO_FILES, pick.file].filter(f => !existsSync(join(dir, f)))) {
      if (!want[f]) throw new Error(`Hugging Face does not list ${f} (could not read the file list?)`);
      how = await download(ctx, kokoroUrl(f), join(dir, f), want[f]);
    }
    ctx.log(`✓ Downloaded to ${tilde(dir)}: ${how}.`);
    return pick;
  } catch (err) {
    ctx.err(`✗ The Kokoro download failed: ${err.message}. Nothing broken was kept; run ${ctx.cmd('install --voice')} again.`);
    return null;
  }
}

// Kokoro, for real, in its child (server/tts-worker.js), once:
// { wav, loadMs, ms } for text.
async function speakForReal(setup, text, env) {
  const proc = kokoroProcess({ env, idleMs: 60_000, log: { error: () => {} } });
  try {
    let t = Date.now();
    await proc.warm(setup);
    const loadMs = Date.now() - t;
    t = Date.now();
    const wav = await proc.speak(setup, text, defaultVoice(env));
    return { wav, loadMs, ms: Date.now() - t };
  } finally { proc.close(); }
}

// Step 4: Kokoro says the test sentence. The WAV, or null when it failed.
async function verifyKokoro(ctx) {
  const pkg = 'pkg' in ctx ? ctx.pkg : kokoroPackage();
  const setup = kokoroSetup(ctx.env, pkg);
  if (setup.missing) { ctx.err(`✗ ${setup.missing}`); return null; }
  try {
    const r = await (ctx.speak || speakForReal)(setup, TEST_SENTENCE, ctx.env);
    const seconds = (r.wav.length - 44) / 2 / RATE;
    ctx.log(`✓ Kokoro ran the model: ${seconds.toFixed(1)} s of speech in ${(r.ms / 1000).toFixed(1)} s (loaded in ${(r.loadMs / 1000).toFixed(1)} s).`);
    return r.wav;
  } catch (err) {
    ctx.err(`✗ Kokoro could not run the model: ${err.message}. Delete ${tilde(kokoroModelDir(ctx.env))} and run ${ctx.cmd('install --voice')} again.`);
    return null;
  }
}

// Step 5: whisper.cpp hears what Kokoro said (or a silent clip without it).
async function verifyWhisper(ctx, bin, modelPath, spoken) {
  const dir = join(configDir(ctx.env), 'whisper');
  const raw = join(dir, 'verify-24k.wav'), silent = join(dir, 'verify.wav'), heard = join(dir, 'verify-16k.wav');
  let wav = silent;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(silent, silentWav());
    let said = false;
    if (spoken && ctx.has('ffmpeg')) {
      writeFileSync(raw, spoken);
      // Its own output file: a failed conversion leaves the silent clip, so it
      // is never blamed on the whisper model.
      said = !(await ctx.run('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', heard])).code;
      if (said) wav = heard;
    }
    const r = await ctx.run(bin, ['-m', modelPath, '-f', wav, '-nt', '-np'], { timeout: 120_000 });
    if (r.code) throw new Error((r.stderr || '').trim().split('\n').pop() || `exit ${r.code}`);
    const text = r.stdout.replace(/\[[^\]]*\]/g, ' ').split('\n').map(l => l.trim()).filter(Boolean).join(' ');
    ctx.log(`✓ whisper.cpp ran the model${said ? ` and heard Kokoro say: "${text}"` : ' (on a silent test clip, so no words expected)'}.`);
    return true;
  } catch (err) {
    ctx.err(`✗ whisper.cpp could not run the model: ${err.message}. Check the model file is a complete ggml .bin (delete it and run ${ctx.cmd('install --voice')} again) and that ${bin} runs by itself.`);
    return false;
  } finally { for (const f of [silent, heard, raw]) rmSync(f, { force: true }); }
}

// ctx: platform, env, run, fetch, has(name), tty, yes, ask(q), log, err,
// write, cmd; for the tests also pkg (kokoro-js's path or null) and
// speak(setup, text, env) -> { wav, loadMs, ms }.
// server: { running(), restart() } for the last step. Resolves 0 when both
// hearing and speaking work.
export async function setupVoice(ctx, server = {}) {
  ctx.log('Setting up voice on this computer: whisper.cpp and ffmpeg to hear you, Kokoro-82M to speak.');
  const bin = await tools(ctx);
  const dir = join(configDir(ctx.env), 'whisper');
  const path = await model(ctx, dir);
  let code = 0, newModel = false, hears = false;
  if (path) {
    if ((newModel = setEnvLine(join(configDir(ctx.env), '.env'), 'WHISPER_MODEL', path))) ctx.log(`✓ Set WHISPER_MODEL=${tilde(path)} in ${tilde(join(configDir(ctx.env), '.env'))}.`);
    else ctx.log('✓ WHISPER_MODEL is already set to it; skipping.');
  } else {
    ctx.err(`! Hearing is not set up yet: no whisper.cpp model. Run ${ctx.cmd('install --voice')} again.`);
    code = 1;
  }
  const spoken = (await kokoroRuntime(ctx)) && (await kokoroModel(ctx)) ? await verifyKokoro(ctx) : null;
  if (!spoken) {
    ctx.err(`! Speaking is not set up yet: no working Kokoro voice model. Run ${ctx.cmd('install --voice')} again.`);
    code = 1;
  }
  if (path && !bin) {
    ctx.err(`✗ Hearing is not working yet: whisper.cpp is not installed (see above). The model and setting are in place; run ${ctx.cmd('install --voice')} again after installing it.`);
    code = 1;
  } else if (path && !(await verifyWhisper(ctx, bin, path, spoken))) code = 1;
  else if (path) hears = true;
  // A server reads WHISPER_MODEL when it starts: a newly working whisper.cpp
  // is worth the restart even while speaking still needs setting up.
  if (code && !(hears && newModel)) return code;
  if (await server.running?.()) {
    // Kokoro is found without a restart; WHISPER_MODEL is read at start.
    const now = ctx.yes || (ctx.tty && !(await ctx.ask('Agent 007 is running; restart it now so voice takes effect? [Y/n] ')).trim().toLowerCase().startsWith('n'));
    if (now) await server.restart();
    else ctx.log(`Agent 007 is running; restart it so voice takes effect: ${ctx.cmd('restart')}`);
  }
  return code;
}
