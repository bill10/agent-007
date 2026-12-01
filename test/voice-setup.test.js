import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createHash } from 'crypto';
import { setupVoice, setEnvLine } from '../server/voice-setup.js';
import { KOKORO_FILES, kokoroModelDir } from '../server/tts.js';
import { runCommand } from '../server/service.js';
import { removeTempDir } from './temp-dir.js';

const BODY = Buffer.from('fake ggml model bytes');
const SHA = createHash('sha256').update(BODY).digest('hex');
const KBODY = Buffer.from('fake kokoro bytes');
const KSHA = createHash('sha256').update(KBODY).digest('hex');
// Hugging Face's file lists: whisper.cpp's, and Kokoro's at its pinned revision (top and onnx/).
function listing(url) {
  const u = String(url);
  if (u.includes('Kokoro') && u.endsWith('/onnx')) return [{ type: 'file', path: 'onnx/model.onnx', lfs: { size: KBODY.length, oid: KSHA } }, { type: 'file', path: 'onnx/model_quantized.onnx', lfs: { size: KBODY.length, oid: KSHA } }];
  if (u.includes('Kokoro')) return [...KOKORO_FILES.map(path => ({ type: 'file', path, size: KBODY.length })), { type: 'directory', path: 'onnx' }];
  return [{ path: 'ggml-base.en.bin', lfs: { size: BODY.length, oid: SHA } }];
}
const realFetch = (url) => (String(url).includes('/api/') ? Response.json(listing(url)) : new Response(String(url).includes('Kokoro') ? KBODY : BODY));

// Never real brew, whisper, Kokoro or network, and a temp HOME.
function fakeCtx(over = {}) {
  const home = mkdtempSync(join(tmpdir(), 'a007-voice-'));
  const out = [], calls = [], asked = [];
  const present = new Set(over.present || []);
  const cfg = join(home, '.agent-007');
  const ctx = {
    home, out, calls, asked, cfg,
    platform: 'darwin', tty: true, yes: false,
    env: { HOME: home, PATH: '/usr/bin', AGENT007_CONFIG_DIR: cfg },
    cwd: home,
    has: (n) => present.has(n),
    run: async (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'brew') { present.add('whisper-cli'); present.add('ffmpeg'); }
      return { code: 0, stdout: cmd === 'whisper-cli' ? ' [BLANK_AUDIO] hello there\n' : '', stderr: '', ...(await over.answer?.(cmd, args)) };
    },
    fetch: async (url) => realFetch(url),
    pkg: '/fake/kokoro-js',
    spoke: [],
    // 2 s of Kokoro's 24 kHz speech.
    speak: async (setup, said) => { ctx.spoke.push(said); return { wav: Buffer.alloc(44 + 96000), loadMs: 900, ms: 300 }; },
    ask: async (q) => { asked.push(q); return (over.answers || []).shift() ?? ''; },
    log: (s) => out.push(s), err: (s) => out.push(`ERR ${s}`), write: () => {},
    cmd: (s) => `agent007 ${s}`,
    ...over,
  };
  delete ctx.present; delete ctx.answers; delete ctx.answer;
  return ctx;
}
const text = (c) => c.out.join('\n');
const models = (c) => existsSync(join(c.cfg, 'whisper')) ? readdirSync(join(c.cfg, 'whisper')) : [];
const kokoro = (c) => { const d = kokoroModelDir(c.env); return existsSync(d) ? [...readdirSync(d).filter(f => f !== 'onnx'), ...(existsSync(join(d, 'onnx')) ? readdirSync(join(d, 'onnx')).map(f => `onnx/${f}`) : [])].sort() : []; };
const putKokoro = (c) => { const d = kokoroModelDir(c.env); mkdirSync(join(d, 'onnx'), { recursive: true }); for (const f of [...KOKORO_FILES, 'onnx/model.onnx']) writeFileSync(join(d, f), KBODY); };

describe('setupVoice', () => {
  it('macOS: brew, both downloads after confirming (each showing its size), .env line, Kokoro speaks and whisper hears it', async () => {
    const c = fakeCtx({ present: ['brew'], answers: ['', '', '', ''] });
    expect(await setupVoice(c)).toBe(0);
    expect(c.calls[0]).toBe('brew install whisper-cpp ffmpeg');
    expect(c.asked[1]).toMatch(/~150 MB.*huggingface\.co\/ggerganov\/whisper\.cpp/);
    expect(c.asked[2]).toMatch(/Kokoro-82M voice model[\s\S]*fp32 ~330 MB[\s\S]*q8 ~90 MB/);
    expect(c.asked[3]).toMatch(/Download Kokoro-82M \(fp32, ~330 MB, Apache 2\.0\) from https:\/\/huggingface\.co\/onnx-community\/Kokoro-82M-v1\.0-ONNX to .*models[\\/]kokoro/);
    expect(models(c)).toEqual(['ggml-base.en.bin']);
    expect(kokoro(c)).toEqual([...KOKORO_FILES, 'onnx/model.onnx'].sort());
    expect(readFileSync(join(c.cfg, '.env'), 'utf8')).toContain(`\nWHISPER_MODEL=${join(c.cfg, 'whisper', 'ggml-base.en.bin')}\n`);
    expect(c.spoke).toEqual(['Testing one two three.']);
    // No `say`: what Kokoro said goes to whisper through ffmpeg.
    expect(c.calls.some(x => x.startsWith('say'))).toBe(false);
    expect(c.calls.some(x => x.startsWith('ffmpeg ') && x.includes('-ar 16000'))).toBe(true);
    expect(text(c)).toMatch(/size and sha256 verified[\s\S]*Kokoro ran the model: 2\.0 s of speech in 0\.3 s \(loaded in 0\.9 s\)[\s\S]*heard Kokoro say: "hello there"/);
    removeTempDir(c.home);
  });

  it('a corrupt Kokoro download keeps nothing; a model that will not run says how to start over', async () => {
    const bad = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true, fetch: async (url) => (String(url).includes('Kokoro') && !String(url).includes('/api/') ? new Response('nope') : realFetch(url)) });
    expect(await setupVoice(bad)).toBe(1);
    expect(text(bad)).toMatch(/✗ The Kokoro download failed: .*Nothing broken was kept/);
    expect(kokoro(bad).filter(f => f.endsWith('.part'))).toEqual([]);
    expect(kokoro(bad)).not.toContain('onnx/model.onnx');
    const broken = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true, speak: async () => { throw new Error('protobuf parsing failed'); } });
    expect(await setupVoice(broken)).toBe(1);
    expect(text(broken)).toMatch(/✗ Kokoro could not run the model: protobuf parsing failed\. Delete .*models[\\/]kokoro.* and run agent007 install --voice again/);
    // Hearing still works on its own, on a silent clip.
    expect(text(broken)).toMatch(/silent test clip/);
    const nopkg = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true, pkg: null });
    expect(await setupVoice(nopkg)).toBe(1);
    expect(text(nopkg)).toMatch(/✗ Could not install kokoro-js: it is still not found\. In .*, run: ONNXRUNTIME_NODE_INSTALL_CUDA=skip npm install --no-save kokoro-js@1\.2\.1/);
    removeTempDir(bad.home); removeTempDir(broken.home); removeTempDir(nopkg.home);
  });

  it('skips what is already done and asks nothing', async () => {
    const c = fakeCtx({ present: ['brew', 'whisper-cli', 'ffmpeg'] });
    mkdirSync(join(c.cfg, 'whisper'), { recursive: true });
    writeFileSync(join(c.cfg, 'whisper', 'ggml-base.en.bin'), BODY);
    writeFileSync(join(c.cfg, '.env'), `WHISPER_MODEL=${join(c.cfg, 'whisper', 'ggml-base.en.bin')}\n`);
    putKokoro(c);
    expect(await setupVoice(c)).toBe(0);
    expect(c.asked).toEqual([]);
    expect(c.calls.some(x => x.startsWith('brew'))).toBe(false);
    expect(text(c)).toMatch(/are installed[\s\S]*already there[\s\S]*already set[\s\S]*Kokoro's fp32 voice model is already in/);
    removeTempDir(c.home);
  });

  it('declining the download keeps nothing; no TTY without --yes does not download', async () => {
    const no = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', 'n', '', 'n'] });
    expect(await setupVoice(no)).toBe(1);
    expect(models(no)).toEqual([]);
    expect(kokoro(no)).toEqual([]);
    const quiet = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], tty: false });
    expect(await setupVoice(quiet)).toBe(1);
    expect(quiet.asked).toEqual([]);
    expect(models(quiet)).toEqual([]);
    expect(kokoro(quiet)).toEqual([]);
    expect(text(quiet)).toMatch(/Not downloading the Kokoro voice model without a confirmation.*--yes/);
    removeTempDir(no.home); removeTempDir(quiet.home);
  });

  it('--yes takes the default model without asking', async () => {
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true });
    expect(await setupVoice(c)).toBe(0);
    expect(c.asked).toEqual([]);
    expect(models(c)).toEqual(['ggml-base.en.bin']);
    expect(kokoro(c)).toContain('onnx/model.onnx');
    removeTempDir(c.home);
  });

  it('a failed or corrupt download leaves no partial file', async () => {
    for (const fetch of [
      async (u) => String(u).includes('Kokoro') ? realFetch(u) : String(u).includes('/api/') ? Response.json([]) : new Response('x', { status: 503 }),
      async (u) => String(u).includes('Kokoro') ? realFetch(u) : String(u).includes('/api/') ? Response.json([{ path: 'ggml-base.en.bin', lfs: { size: 3, oid: 'bad' } }]) : new Response('abc'),
      async (u) => String(u).includes('Kokoro') ? realFetch(u) : String(u).includes('/api/') ? Response.json([{ path: 'ggml-base.en.bin', lfs: { size: 99, oid: SHA } }]) : new Response(BODY),
    ]) {
      const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true, fetch });
      expect(await setupVoice(c)).toBe(1);
      expect(text(c)).toMatch(/✗ Download failed/);
      expect(models(c)).toEqual([]);
      expect(existsSync(join(c.cfg, '.env'))).toBe(false);
      removeTempDir(c.home);
    }
  });

  it('macOS without Homebrew prints the link and installs nothing', async () => {
    const c = fakeCtx({ yes: true });
    await setupVoice(c);
    expect(text(c)).toContain('https://brew.sh');
    expect(c.calls.some(x => x.startsWith('brew'))).toBe(false);
    removeTempDir(c.home);
  });

  it('Linux and Windows print instructions and install nothing', async () => {
    const lin = fakeCtx({ platform: 'linux', yes: true });
    expect(await setupVoice(lin)).toBe(1);
    expect(text(lin)).toMatch(/git clone[\s\S]*cmake[\s\S]*apt install ffmpeg[\s\S]*dnf install ffmpeg/);
    const win = fakeCtx({ platform: 'win32', yes: true });
    await setupVoice(win);
    expect(text(win)).toMatch(/releases[\s\S]*winget install ffmpeg/);
    expect(lin.calls.concat(win.calls)).toEqual([]);
    removeTempDir(lin.home); removeTempDir(win.home);
  });

  it('offers a restart when the server runs', async () => {
    let restarted = 0;
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', '', '', '', 'y'] });
    await setupVoice(c, { running: async () => true, restart: async () => { restarted++; } });
    expect(c.asked.at(-1)).toMatch(/restart it now/);
    expect(restarted).toBe(1);
    const n = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', '', '', '', 'n'] });
    await setupVoice(n, { running: async () => true, restart: async () => { restarted++; } });
    expect(restarted).toBe(1);
    expect(text(n)).toContain('agent007 restart');
    removeTempDir(c.home); removeTempDir(n.home);
  });

  it('without kokoro-js (left out by npm), asks, then installs it into Agent 007\'s folder with onnxruntime\'s CUDA download skipped', async () => {
    const runs = [];
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', '', 'y', '', ''], pkg: null });
    c.run = async (cmd, args, opts = {}) => { runs.push({ cmd, args, opts }); if (cmd === 'npm') c.pkg = '/now/kokoro-js'; return { code: 0, stdout: cmd === 'whisper-cli' ? 'hello\n' : '', stderr: '' }; };
    expect(await setupVoice(c)).toBe(0);
    expect(c.asked[2]).toMatch(/Install kokoro-js 1\.2\.1, Kokoro's runtime \(~380 MB with onnxruntime, from npm\), into .*\? \[Y\/n\]/);
    const npm = runs.find(r => r.cmd === 'npm');
    expect(npm.args).toEqual(expect.arrayContaining(['install', '--no-save', 'kokoro-js@1.2.1']));
    expect(npm.opts.env.ONNXRUNTIME_NODE_INSTALL_CUDA).toBe('skip');
    expect(text(c)).toMatch(/✓ Installed kokoro-js 1\.2\.1[\s\S]*Kokoro ran the model/);
    // Declined: nothing installed, and it says speaking is not set up.
    const no = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', '', 'n'], pkg: null });
    expect(await setupVoice(no)).toBe(1);
    expect(no.calls.some(x => x.startsWith('npm'))).toBe(false);
    expect(text(no)).toMatch(/Skipped installing kokoro-js[\s\S]*Speaking is not set up yet/);
    removeTempDir(c.home); removeTempDir(no.home);
  });

  it('a failed ffmpeg conversion falls back to the silent clip, never blaming the whisper model', async () => {
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], yes: true, answer: (cmd) => (cmd === 'ffmpeg' ? { code: 1 } : {}) });
    expect(await setupVoice(c)).toBe(0);
    expect(c.calls.find(x => x.startsWith('whisper-cli'))).toMatch(/verify\.wav /);
    expect(text(c)).toMatch(/silent test clip/);
    removeTempDir(c.home);
  });

  it('a newly working whisper.cpp still offers the restart when the Kokoro download is declined', async () => {
    let restarted = 0;
    // whisper model: default, yes; Kokoro: default, no; restart: yes.
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: ['', '', '', 'n', 'y'] });
    expect(await setupVoice(c, { running: async () => true, restart: async () => { restarted++; } })).toBe(1);
    expect(c.asked.at(-1)).toMatch(/restart it now/);
    expect(restarted).toBe(1);
    removeTempDir(c.home);
  });

  it('with the Kokoro model there but a small file missing, asks first and downloads only that file, never the model again', async () => {
    const c = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], answers: [''] });
    mkdirSync(join(c.cfg, 'whisper'), { recursive: true });
    writeFileSync(join(c.cfg, 'whisper', 'ggml-base.en.bin'), BODY);
    writeFileSync(join(c.cfg, '.env'), `WHISPER_MODEL=${join(c.cfg, 'whisper', 'ggml-base.en.bin')}\n`);
    putKokoro(c);
    const d = kokoroModelDir(c.env);
    const { rmSync } = await import('fs');
    rmSync(join(d, 'tokenizer.json'));
    writeFileSync(join(d, 'onnx', 'model.onnx'), 'the model already here');
    const got = [];
    c.fetch = async (url) => { if (!String(url).includes('/api/')) got.push(String(url).split('/').pop()); return realFetch(url); };
    expect(await setupVoice(c)).toBe(0);
    expect(c.asked).toEqual([expect.stringMatching(/tokenizer\.json is missing \(a few MB\)\. Download it/)]);
    expect(got).toEqual(['tokenizer.json']);
    expect(readFileSync(join(d, 'onnx', 'model.onnx'), 'utf8')).toBe('the model already here');
    const quiet = fakeCtx({ present: ['whisper-cli', 'ffmpeg'], tty: false });
    putKokoro(quiet);
    rmSync(join(kokoroModelDir(quiet.env), 'config.json'));
    await setupVoice(quiet);
    expect(text(quiet)).toMatch(/Not downloading the rest of Kokoro's files \(config\.json\) without a confirmation/);
    expect(existsSync(join(kokoroModelDir(quiet.env), 'config.json'))).toBe(false);
    removeTempDir(c.home); removeTempDir(quiet.home);
  });
});

describe('setEnvLine', () => {
  it('edits only the WHISPER_MODEL line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a007-env-'));
    const f = join(dir, '.env');
    writeFileSync(f, 'PORT=8000\n# WHISPER_MODEL=/old\nHOST=0.0.0.0\n');
    expect(setEnvLine(f, 'WHISPER_MODEL', '/m.bin')).toBe(true);
    expect(readFileSync(f, 'utf8')).toBe('PORT=8000\nWHISPER_MODEL=/m.bin\nHOST=0.0.0.0\n');
    writeFileSync(f, 'A=1\nWHISPER_MODEL=/old\nB=2');
    setEnvLine(f, 'WHISPER_MODEL', '/m.bin');
    expect(readFileSync(f, 'utf8')).toBe('A=1\nWHISPER_MODEL=/m.bin\nB=2');
    writeFileSync(f, 'A=1');
    setEnvLine(f, 'WHISPER_MODEL', '/m.bin');
    expect(readFileSync(f, 'utf8')).toBe('A=1\nWHISPER_MODEL=/m.bin\n');
    removeTempDir(dir);
  });

  it('creates the file from the template', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a007-env-'));
    const f = join(dir, 'sub', '.env');
    setEnvLine(f, 'WHISPER_MODEL', '/m.bin');
    const t = readFileSync(f, 'utf8');
    expect(t).toContain('\nWHISPER_MODEL=/m.bin\n');
    expect(t).toContain('# WHISPER_CPP_BIN=');
    removeTempDir(dir);
  });
});

describe('install modes', () => {
  const base = (over) => fakeCtx({ present: ['whisper-cli', 'ffmpeg'], root: '/opt/app', bin: '/opt/app/bin/agent-007.js', execPath: '/opt/node', port: 7007, host: '127.0.0.1',
    uid: 501, user: 'ada', portState: async () => 'free', readServer: () => null, callServer: async () => null, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })(), version: () => '1', tailscaleBin: () => null, ...over });

  it('--voice never touches the service', async () => {
    const c = base({ yes: false });
    const code = await runCommand('install', { voice: true, yes: true }, c);
    expect(code).toBe(0);
    expect(c.calls.filter(x => /launchctl|systemctl|loginctl/.test(x))).toEqual([]);
    expect(existsSync(join(c.home, 'Library', 'LaunchAgents'))).toBe(false);
    expect(existsSync(join(c.home, '.config', 'systemd'))).toBe(false);
    removeTempDir(c.home);
  });

  it('--voice and --all together are refused', async () => {
    const c = base();
    expect(await runCommand('install', { voice: true, all: true }, c)).toBe(2);
    removeTempDir(c.home);
  });

  it('plain install asks only with a TTY; "n" or no TTY installs no voice', async () => {
    const quiet = base({ platform: 'linux', tty: false, run: async (cmd, args) => { quiet.calls.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; } });
    await runCommand('install', {}, quiet);
    expect(quiet.asked).toEqual([]);
    const no = base({ platform: 'linux', answers: ['n'] });
    await runCommand('install', {}, no);
    expect(no.asked).toHaveLength(1);
    expect(no.asked[0]).toBe('Set up voice too? Downloads whisper.cpp, a ~150 MB speech model and the ~330 MB Kokoro voice, asking before each. [y/N] ');
    expect(models(no)).toEqual([]);
    removeTempDir(quiet.home); removeTempDir(no.home);
  });

  it('plain install: "y" sets voice up; --all does both without the question', async () => {
    const y = base({ platform: 'linux', answers: ['y', '', '', '', ''] });
    await runCommand('install', {}, y);
    expect(models(y)).toEqual(['ggml-base.en.bin']);
    const all = base({ platform: 'linux' });
    await runCommand('install', { all: true, yes: true }, all);
    expect(all.asked).toEqual([]);
    expect(models(all)).toEqual(['ggml-base.en.bin']);
    expect(all.calls.some(x => x.startsWith('systemctl'))).toBe(true);
    // --all goes on to remote access, which says what to do without Tailscale.
    expect(text(all)).toMatch(/Tailscale is not installed/);
    removeTempDir(y.home); removeTempDir(all.home);
  });

  it('plain install offers remote access only where Tailscale is installed', async () => {
    const ts = base({ platform: 'linux', answers: ['n', 'n'], tailscaleBin: () => '/usr/bin/tailscale' });
    await runCommand('install', {}, ts);
    expect(ts.asked[1]).toMatch(/^Set up remote access with Tailscale too\? .*\[y\/N\] $/);
    expect(ts.calls.some(x => x.includes('tailscale'))).toBe(false);
    const none = base({ platform: 'linux', answers: ['n', 'n'] });
    await runCommand('install', {}, none);
    expect(none.asked).toHaveLength(1);
    removeTempDir(ts.home); removeTempDir(none.home);
  });
});
