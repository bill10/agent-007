// Local audio (docs/AGENT007.md, "Voice"): Agent007's Telegram messages spoken
// by Kokoro (server/tts.js) and encoded to OGG/Opus with ffmpeg, and the
// owner's speech (the mic, Talk to Agent007, Telegram voice notes) transcribed
// with whisper.cpp. Everything runs on this
// machine; only the finished file, or the owner's note, crosses Telegram.
// Every tool is spawned with an args array, text goes in through a file, and
// temp files are removed whatever happens.

import { spawn } from 'child_process';
import { mkdtemp, writeFile, readFile, rm } from 'fs/promises';
import { existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { commandExists } from './command-path.js';
import { tts, defaultVoice, defaultSpeed, joinWavs, SETUP_COMMAND } from './tts.js';
import { plainForSpeech, speechChunks } from '../public/modules/readaloud.js';

export const MAX_VOICE_CHARS = 900;             // about a minute of speech
export const MAX_NOTE_SECONDS = 5 * 60;
export const MAX_NOTE_BYTES = 20 * 1024 * 1024; // also getFile's own limit
const WHISPER_NAMES = ['whisper-cli', 'whisper-cpp', 'main'];

// TELEGRAM_VOICE: mirror (default), always or never.
export function voiceSetting(env = process.env) {
  const v = (env.TELEGRAM_VOICE || '').trim().toLowerCase();
  return v === 'always' || v === 'never' ? v : 'mirror';
}

const URL_RE = /https?:\/\/\S+/g;
// Code blocks, inline code, URLs, and path-like words: starting with / ~/ ./,
// two slashes, a slash and a file extension, or a backslash. One slash alone
// (and/or, 24/7) is prose.
const TECHNICAL_RE = /```[\s\S]*?```|`[^`]*`|https?:\/\/\S+|(?<!\S)[~.]{0,2}\/\S+|\S+\/\S+\/\S*|\S+\/\S*\.[A-Za-z]\w*|\S*\\\S*/g;

// Why this text should stay text, or null when it can be spoken.
// ponytail: a character ratio, not a parser; good enough to keep links, code
// and paths out of the owner's ears.
export function textOnlyReason(text) {
  if (text.length > MAX_VOICE_CHARS) return 'long';
  const solid = s => s.replace(/\s/g, '').length;
  const all = solid(text);
  if (all && solid(text.replace(TECHNICAL_RE, ' ')) < all / 2) return 'mostly links, code or paths';
  return null;
}

// Voice or text for one message to the owner. lastMode is the mode of the
// owner's last message ('voice' | 'text' | undefined).
export function chooseMode(text, { env = process.env, lastMode } = {}) {
  const setting = voiceSetting(env);
  if (setting === 'never') return { mode: 'text', reason: 'TELEGRAM_VOICE=never' };
  const reason = textOnlyReason(text);
  if (reason) return { mode: 'text', reason };
  if (setting === 'always' || lastMode === 'voice') return { mode: 'voice' };
  return { mode: 'text', reason: 'the owner last wrote text' };
}

const TOOL_TIMEOUT_MS = 5 * 60 * 1000;   // the poll loop waits on this, so a hung tool must not hold it

// Runs one tool. Resolves with its output, rejects with a short reason.
function run(cmd, args) {
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: TOOL_TIMEOUT_MS });
    child.stdout?.setEncoding?.('utf8');   // a character split across reads stays whole
    child.stdout?.on('data', d => { out += d; });
    child.stderr?.on('data', d => { err += d; });
    child.on('error', e => reject(new Error(`${cmd}: ${e.message}`)));
    child.on('close', code => code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.trim().split('\n').pop() || ''}`)));
  });
}

async function inTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'agent007-voice-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

// Why Agent007 cannot speak a Telegram voice message here, or null.
// Asked of the speaker that will speak (synthesize's), so the check and the
// voice agree on kokoro-js and the model.
export function speechUnavailable(env = process.env, speaker = tts()) {
  const kokoro = speaker.setup(env);
  if (kokoro.missing) return kokoro.missing;
  if (!commandExists('ffmpeg', env)) return 'ffmpeg is not installed (`agent007 install --voice`, or brew install ffmpeg)';
  return null;
}

// text → OGG/Opus bytes for Telegram, spoken by Kokoro (server/tts.js) in
// KOKORO_VOICE at KOKORO_SPEED, a piece at a time. URLs are said as "link";
// the caption carries them.
export async function synthesize(text, env = process.env, speaker = tts()) {
  const pieces = speechChunks(plainForSpeech(text.replace(URL_RE, 'link')));
  if (!pieces.length) throw new Error('nothing to say');
  const wavs = [];
  for (const piece of pieces) {
    const r = await speaker.speak(piece, { voice: defaultVoice(env), speed: defaultSpeed(env) });
    if (r.error) throw new Error(r.error);
    wavs.push(r.wav);
  }
  return inTempDir(async dir => {
    const wav = join(dir, 'speech.wav'), ogg = join(dir, 'speech.ogg');
    await writeFile(wav, joinWavs(wavs));
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', wav, '-c:a', 'libopus', '-b:a', '32k', ogg]);
    return readFile(ogg);
  });
}

// One line: what is missing to hear the owner, and the command that sets it up.
export const hearingMissing = (what) => `Voice input needs ${what} on the computer running Agent 007: run \`${SETUP_COMMAND}\` there.`;

// { bin, model } when whisper.cpp is set up, else { missing: one line on how }.
export function whisperSetup(env = process.env) {
  const bin = (env.WHISPER_CPP_BIN || '').trim() || WHISPER_NAMES.find(n => commandExists(n, env));
  const model = (env.WHISPER_MODEL || '').trim();
  if (!bin || !commandExists(bin, env)) return { missing: hearingMissing('whisper.cpp') };
  if (!model || !existsSync(model)) return { missing: hearingMissing('a whisper.cpp model') };
  if (!commandExists('ffmpeg', env)) return { missing: hearingMissing('ffmpeg') };
  return { bin, model };
}

// OGG (or any audio ffmpeg reads) bytes → transcript text.
export function transcribe(audio, { bin, model }) {
  return inTempDir(async dir => {
    const input = join(dir, 'note.ogg'), wav = join(dir, 'note.wav');
    await writeFile(input, audio);
    await run('ffmpeg', ['-y', '-loglevel', 'error', '-protocol_whitelist', 'file', '-i', input, '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav]);
    const out = await run(bin, ['-m', model, '-f', wav, '-nt', '-np']);
    // Markers like [BLANK_AUDIO] or [Music] are not words.
    return out.replace(/\[[^\]]*\]/g, ' ').split('\n').map(l => l.trim()).filter(Boolean).join(' ');
  });
}
