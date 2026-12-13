// `agent007 start | stop | status | restart | logs | update` (install and
// uninstall are start's and stop's other names).
//
// start writes a per-user service: a LaunchAgent plist on macOS, a systemd
// --user unit on Linux. It runs this copy's bin/agent-007.js with an absolute
// node and the PATH of the person's login shell, captured now: a service
// starts with a bare PATH, where claude, codex, gh and an nvm node are not.
// stop, then start, re-captures it. Everything that touches the machine goes
// through ctx (defaultContext below), so the tests stub launchctl, systemctl,
// git and npm and never write outside a temp HOME.

import { execFile, spawn } from 'child_process';
import {
  closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync,
} from 'fs';
import { homedir, userInfo } from 'os';
import { createInterface } from 'readline';
import { commandExists } from './command-path.js';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { carryOverEnv, configDir, tilde } from './settings.js';
import { setupVoice } from './voice-setup.js';
import { setupRemote, setupProxy } from './remote-setup.js';
import { parsePublicUrl } from './state.js';
import { tailscaleBin } from './tailscale.js';
import { callServer, pidAlive, readServerFile } from './control.js';

export const LABEL = 'com.bill10.agent-007';
export const UNIT = 'agent-007.service';
const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/[\\/]$/, '');
const BIN = fileURLToPath(new URL('../bin/agent-007.js', import.meta.url));
const PKG_NAME = '@bill10/agent-007';
const LOG_MAX_BYTES = 5 * 1024 * 1024;
const MANAGER_MS = 15_000;
// What a service keeps of the environment it was started from.
const SERVICE_ENV = ['PORT', 'HOST', 'AGENT007_CONFIG_DIR', 'AGENT007_USERS_PATH'];

export const serviceKind = (platform = process.platform) => ({ darwin: 'launchd', linux: 'systemd' })[platform] || null;

export function serviceFilePath(kind, home = homedir()) {
  if (kind === 'launchd') return join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  if (kind === 'systemd') return join(home, '.config', 'systemd', 'user', UNIT);
  return null;
}

export const logPath = (env = process.env) => join(configDir(env), 'logs', 'server.log');

// 'checkout' (a git clone), 'npx' (a throwaway copy) or 'npm' (an install).
export function installKind({ root = PKG_ROOT, env = process.env, exists = existsSync } = {}) {
  if (env.npm_command === 'exec' || /[\\/]_npx[\\/]/.test(root)) return 'npx';
  return exists(join(root, '.git')) ? 'checkout' : 'npm';
}

// --- The definition ---

// The login shell's PATH, between markers: an interactive shell may print a
// banner or a prompt theme's noise around it. -i as well as -l, since nvm and
// friends are often set up in .zshrc / .bashrc only. null when it fails.
// Started from a bare environment, as at login, so this terminal's own PATH
// (npm run's node_modules/.bin, say) does not come along.
export async function loginShellPath(run, { SHELL, HOME, USER } = {}) {
  const env = { HOME, USER, SHELL, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' };
  const r = await run(SHELL || '/bin/sh', ['-ilc', 'printf "\\n__A007_PATH__%s__A007_PATH__\\n" "$PATH"'], { timeout: 10_000, env });
  return /__A007_PATH__(.*?)__A007_PATH__/.exec(r.stdout || '')?.[1] || null;
}

// node's own folder first, so `node` in a hook or an npm script is this one.
export function mergePath(execPath, ...paths) {
  const dirs = [dirname(execPath), ...paths.flatMap(p => (p || '').split(':'))].filter(Boolean);
  return [...new Set(dirs)].join(':');
}

export function serviceDefinition({ kind, execPath, bin = BIN, root = PKG_ROOT, path, home, launchEnv, env = launchEnv }) {
  const log = logPath(env);
  const vars = { PATH: path, HOME: home, AGENT007_SERVICE: kind, AGENT007_LOG: log };
  // Only what was set: the server reads the settings files itself, so a value
  // there is not frozen into the service.
  for (const key of SERVICE_ENV) if (launchEnv[key]) vars[key] = launchEnv[key];
  // A checkout runs where `npm start` would, so its ./.env still applies; an
  // install runs in the config dir, whose .env is read anyway.
  const cwd = installKind({ root, env: launchEnv }) === 'checkout' ? root : configDir(env);
  return { args: [execPath, bin], env: vars, cwd, log };
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export function plist({ args, env, cwd, log }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map(a => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join('\n')}
  </dict>
  <key>WorkingDirectory</key><string>${xml(cwd)}</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

// systemd expands %specifiers everywhere and $VARS in ExecStart.
const sdPct = (s) => String(s).replace(/%/g, '%%');
const sdQuote = (s, dollar) => `"${sdPct(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\$/g, dollar ? '$$$$' : '$')}"`;
const unsd = (s) => s.replace(/\\(.)/g, '$1').replace(/%%/g, '%').replace(/\$\$/g, '$');

export function systemdUnit({ args, env, cwd, log }) {
  return `[Unit]
Description=Agent 007
After=network-online.target

[Service]
ExecStart=${args.map(a => sdQuote(a, true)).join(' ')}
WorkingDirectory=${sdPct(cwd)}
${Object.entries(env).map(([k, v]) => `Environment=${sdQuote(`${k}=${v}`)}`).join('\n')}
Restart=always
RestartSec=5
StandardOutput=append:${sdPct(log)}
StandardError=append:${sdPct(log)}

[Install]
WantedBy=default.target
`;
}

// { args, env } back out of either file, for doctor.
export function parseServiceFile(text) {
  if (text.includes('<plist')) {
    const array = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] || '';
    const dict = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(text)?.[1] || '';
    return {
      args: [...array.matchAll(/<string>([\s\S]*?)<\/string>/g)].map(m => unxml(m[1])),
      env: Object.fromEntries([...dict.matchAll(/<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g)].map(m => [unxml(m[1]), unxml(m[2])])),
    };
  }
  const exec = /^ExecStart=(.*)$/m.exec(text)?.[1] || '';
  const env = {};
  for (const m of text.matchAll(/^Environment="((?:[^"\\]|\\.)*)"$/gm)) {
    const kv = unsd(m[1]);
    env[kv.slice(0, kv.indexOf('='))] = kv.slice(kv.indexOf('=') + 1);
  }
  return { args: [...exec.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => unsd(m[1])), env };
}

// What launchctl print / systemctl show say about it.
export function parseServiceState(kind, out = '') {
  if (kind === 'launchd') {
    const state = /^\s*state = (\S+)/m.exec(out)?.[1] || null;
    const pid = /^\s*pid = (\d+)/m.exec(out)?.[1];
    return { running: state === 'running', state, pid: pid ? Number(pid) : null };
  }
  const kv = Object.fromEntries(out.split('\n').filter(l => l.includes('=')).map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  return { running: kv.ActiveState === 'active', state: kv.ActiveState || null, pid: Number(kv.MainPID) || null };
}

// The installed definition, for doctor. null when there is none.
export function installedService({ platform = process.platform, home = homedir() } = {}) {
  const file = serviceFilePath(serviceKind(platform), home);
  try { return file ? { file, text: readFileSync(file, 'utf8') } : null; } catch { return null; }
}

// --- The service manager ---

const launchdTarget = (ctx) => `gui/${ctx.uid}/${LABEL}`;

// Whether this login has a service manager to talk to: a container, or a shell
// without a user session, has none.
const managerUsable = async (ctx, kind) => (await (kind === 'launchd'
  ? ctx.run('launchctl', ['print', `gui/${ctx.uid}`], { timeout: MANAGER_MS })
  : ctx.run('systemctl', ['--user', 'show-environment'], { timeout: MANAGER_MS }))).code === 0;

async function managerInstall(ctx, kind, file) {
  const { run } = ctx;
  if (kind === 'launchd') {
    // bootout returns before launchd has let go of a KeepAlive job, and a
    // bootstrap into that gap fails with EIO (5): wait, then retry on 5 only.
    await run('launchctl', ['bootout', launchdTarget(ctx)], { timeout: MANAGER_MS });
    for (let i = 0; i < 30 && (await run('launchctl', ['print', launchdTarget(ctx)], { timeout: MANAGER_MS })).code === 0; i++) await ctx.sleep(500);
    let r;
    for (let i = 0; i < 5; i++) {
      r = await run('launchctl', ['bootstrap', `gui/${ctx.uid}`, file], { timeout: MANAGER_MS });
      if (r.code !== 5) break;
      await ctx.sleep(1000);
    }
    if (r.code) throw new Error(`launchctl bootstrap failed (${r.code}): ${(r.stderr || r.stdout).trim()}`);
    return;
  }
  for (const args of [['daemon-reload'], ['enable', UNIT], ['restart', UNIT]]) {
    const r = await run('systemctl', ['--user', ...args], { timeout: MANAGER_MS });
    if (r.code) throw new Error(`systemctl --user ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}`);
  }
  // Without linger, systemd stops a user's services at logout.
  const user = ctx.user;
  const linger = async () => (await run('loginctl', ['show-user', user, '-p', 'Linger', '--value'], { timeout: MANAGER_MS })).stdout.trim() === 'yes';
  if (!(await linger())) {
    await run('loginctl', ['enable-linger', user], { timeout: MANAGER_MS });
    if (!(await linger())) ctx.err(`! Linger is off for ${user}, so Agent 007 stops when you log out. Fix: sudo loginctl enable-linger ${user}`);
  }
}

async function managerUninstall(ctx, kind) {
  if (kind === 'launchd') return ctx.run('launchctl', ['bootout', launchdTarget(ctx)], { timeout: MANAGER_MS });
  return ctx.run('systemctl', ['--user', 'disable', '--now', UNIT], { timeout: MANAGER_MS });
}

async function managerState(ctx, kind) {
  const r = kind === 'launchd'
    ? await ctx.run('launchctl', ['print', launchdTarget(ctx)], { timeout: MANAGER_MS })
    : await ctx.run('systemctl', ['--user', 'show', UNIT, '-p', 'ActiveState', '-p', 'MainPID'], { timeout: MANAGER_MS });
  return r.code ? { running: false, state: null, pid: null } : parseServiceState(kind, r.stdout);
}

function managerRestart(ctx, kind) {
  return kind === 'launchd'
    ? ctx.run('launchctl', ['kickstart', '-k', launchdTarget(ctx)], { timeout: MANAGER_MS })
    : ctx.run('systemctl', ['--user', 'restart', UNIT], { timeout: MANAGER_MS });
}

// --- The running server ---

// The server this config dir has, and what it says about itself; null when none answers.
async function liveServer(ctx) {
  const info = ctx.readServer();
  const status = info && pidAlive(info.pid) ? await ctx.callServer('/control/status', { info }) : null;
  return status && { info, status };
}

// Polls until no board worker is mid-step. Returns the last status, or null
// once the server stops answering.
export async function waitForIdle({ getStatus, sleep, log, intervalMs = 5000 }) {
  let last = 0;
  for (;;) {
    const s = await getStatus();
    if (!s || !s.workers) return s;
    if (s.workers !== last) {
      log(`${s.workers} worker${s.workers === 1 ? ' is' : 's are'} mid-run. Waiting for the board to go idle (Ctrl-C to cancel; --now restarts anyway, and they resume after but lose the step they were on)...`);
    }
    last = s.workers;
    await sleep(intervalMs);
  }
}

// A new server (another pid) answering, or null after timeoutMs.
async function waitForNewServer(ctx, oldPid, timeoutMs = 60_000) {
  for (const end = ctx.now() + timeoutMs; ctx.now() < end; await ctx.sleep(500)) {
    const live = await liveServer(ctx);
    if (live && live.status.pid !== oldPid) return live.status;
  }
  return null;
}

export function formatUptime(sec) {
  const d = Math.floor(sec / 86400); const h = Math.floor(sec / 3600) % 24; const m = Math.floor(sec / 60) % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m` : `${sec}s`;
}

// --- Commands ---

// What start returns where there is no service to run it (Windows, an npx
// copy): bin/agent-007.js then runs the server in this terminal.
export const FOREGROUND = 'foreground';

const localUrl = (port) => `http://localhost:${port}`;

// Whether this command runs under process `pid` (a terminal inside the app):
// stopping that server would take this command down before the service is up.
async function runsUnder(ctx, pid) {
  for (let p = ctx.pid, i = 0; p > 1 && i < 30; i++) {
    p = Number((await ctx.run('ps', ['-o', 'ppid=', '-p', String(p)], { timeout: MANAGER_MS })).stdout.trim());
    if (p === pid) return true;
  }
  return false;
}

// Stops a server that runs in a terminal, as Ctrl-C there would. True once its port is free.
async function stopTerminalCopy(ctx, { pid, port }) {
  ctx.log(`Agent 007 is running in a terminal (pid ${pid}); stopping it there so the service can take over.`);
  try { ctx.kill(pid, 'SIGTERM'); } catch (err) { if (err.code !== 'ESRCH') return false; }
  for (const end = ctx.now() + 20_000; ctx.now() < end; await ctx.sleep(250)) {
    if (!(await liveServer(ctx)) && (await ctx.portState(port, ctx.host)) === 'free') return true;
  }
  return false;
}

// Registers the service and starts it. `live` is the server running now, if any;
// ctx.port, ctx.host and ctx.env are what it is to run with (see start).
async function startService(ctx, live, { 'dry-run': dryRun, now } = {}) {
  const kind = serviceKind(ctx.platform);
  const file = serviceFilePath(kind, ctx.home);
  const s = live?.status;
  const sameHost = !ctx.env.HOST || !live?.info.host || live.info.host === ctx.env.HOST;
  if (s?.service && s.port === ctx.port && sameHost && existsSync(file)) {
    ctx.log(`Agent 007 is already running as a service at ${localUrl(s.port)} (pid ${s.pid}).`);
    const [node, bin] = parseServiceFile(readFileSync(file, 'utf8')).args;
    if (bin && bin !== ctx.bin) ctx.log(`It runs the copy at ${tilde(bin)}. To run this one instead: ${ctx.cmd('stop')}, then ${ctx.cmd('start')}.`);
    else if (node && node !== ctx.execPath) ctx.log(`It runs on ${tilde(node)}, not this terminal's node (${tilde(ctx.execPath)}). To switch: ${ctx.cmd('stop')}, then ${ctx.cmd('start')}.`);
    else if (s.version !== ctx.version()) ctx.log(`It runs version ${s.version}; this copy is ${ctx.version()}. Switch to it with ${ctx.cmd('restart')}.`);
    return 0;
  }
  if (!dryRun) {
    if (s && await runsUnder(ctx, s.pid)) {
      ctx.err(`This terminal runs inside the Agent 007 that would have to stop first (pid ${s.pid}). Run ${ctx.cmd('start')} in a terminal outside the app.`);
      return 1;
    }
    if (s?.port !== ctx.port) {
      const state = await ctx.portState(ctx.port, ctx.host);
      if (state !== 'free') {
        ctx.err(`Port ${ctx.port} is in use${state === 'agent-007' ? ' by an Agent 007 this config does not know' : state === 'other' ? ' by another program' : ` (${state})`}, so the service could not start. Stop that first, or start with --port.`);
        return 1;
      }
    }
  }
  const loginPath = await loginShellPath(ctx.run, ctx.env);
  if (!loginPath) ctx.err(`! Could not read your login shell's PATH (${ctx.env.SHELL || '/bin/sh'}); using this terminal's.`);
  const def = serviceDefinition({ kind, execPath: ctx.execPath, bin: ctx.bin, root: ctx.root, path: mergePath(ctx.execPath, loginPath || ctx.env.PATH), home: ctx.home, launchEnv: ctx.env });
  const text = kind === 'launchd' ? plist(def) : systemdUnit(def);
  if (dryRun) {
    if (s) ctx.log(`Would stop the Agent 007 running ${s.service ? 'as a service' : 'in a terminal'} now (pid ${s.pid}, port ${s.port}).`);
    ctx.log(`Would write ${file}:\n\n${text}`);
    ctx.log(kind === 'launchd'
      ? `Then: launchctl bootout ${launchdTarget(ctx)}; launchctl bootstrap gui/${ctx.uid} ${file}`
      : `Then: systemctl --user daemon-reload; systemctl --user enable ${UNIT}; systemctl --user restart ${UNIT}; loginctl enable-linger ${ctx.user}`);
    ctx.log(`Agent 007 would then run at ${localUrl(ctx.port)}.`);
    return 0;
  }
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(dirname(def.log), { recursive: true });
  // The service does not run here, so this folder's ./.env (ALLOWED_ORIGINS
  // for remote access, say) would stop applying. Key names only: values may be secrets.
  if (resolve(def.cwd) !== resolve(ctx.cwd)) {
    const shared = join(configDir(ctx.env), '.env');
    const copied = carryOverEnv(join(ctx.cwd, '.env'), shared);
    if (copied.length) ctx.log(`Copied ${copied.join(', ')} from ${tilde(join(ctx.cwd, '.env'))} to ${tilde(shared)}: the service runs in ${tilde(def.cwd)}, where that .env is not read.`);
  }
  if (s) {
    if (!now) await waitForIdle({ getStatus: () => ctx.callServer('/control/status', { info: live.info }), sleep: ctx.sleep, log: ctx.log });
    if (!s.service && !(await stopTerminalCopy(ctx, s))) {
      ctx.err(`It did not stop. Stop it in its terminal (Ctrl-C), then run ${ctx.cmd('start')} again.`);
      return 1;
    }
  }
  writeFileSync(file, text);
  try {
    await managerInstall(ctx, kind, file);
  } catch (err) {
    ctx.err(`Wrote ${file}, but it did not start: ${err.message}\nAgent 007 is not running now. To run it in this terminal: ${ctx.cmd('')}`);
    return 1;
  }
  ctx.log(`Installed ${tilde(file)}.\nAgent 007 now starts when you log in and comes back if it stops.`);
  const up = await waitForNewServer(ctx, s?.pid ?? null);
  ctx.log(up ? `Running at ${localUrl(up.port)} (pid ${up.pid}).` : `Not answering yet at ${localUrl(ctx.port)}; see ${ctx.cmd('logs')}.`);
  ctx.log(`Log: ${tilde(def.log)}\nCheck on it with ${ctx.cmd('status')}; stop and remove it with ${ctx.cmd('stop')}.`);
  return up ? 0 : 1;
}

async function stop(ctx) {
  const kind = serviceKind(ctx.platform);
  const file = serviceFilePath(kind, ctx.home);
  if (!file || !existsSync(file)) {
    ctx.log('No Agent 007 service is installed.');
    const live = await liveServer(ctx);
    if (live) ctx.log(`One is running in a terminal (pid ${live.status.pid}); stop it there with Ctrl-C.`);
    return 0;
  }
  const live = await liveServer(ctx);
  if (live?.status.service && await runsUnder(ctx, live.status.pid)) {
    ctx.err(`This terminal runs inside the Agent 007 it would stop (pid ${live.status.pid}). Run ${ctx.cmd('stop')} in a terminal outside the app.`);
    return 1;
  }
  // Kept nowhere else: say them back.
  const { PORT, HOST, AGENT007_USERS_PATH } = parseServiceFile(readFileSync(file, 'utf8')).env;
  const again = [HOST && `HOST=${HOST}`, AGENT007_USERS_PATH && `AGENT007_USERS_PATH='${AGENT007_USERS_PATH}'`, ctx.cmd(`start${PORT ? ` --port ${PORT}` : ''}`)].filter(Boolean).join(' ');
  await managerUninstall(ctx, kind);
  rmSync(file, { force: true });
  if (kind === 'systemd') await ctx.run('systemctl', ['--user', 'daemon-reload'], { timeout: MANAGER_MS });
  ctx.log(`Stopped and removed ${tilde(file)}. Your boards, settings and logs in ${tilde(configDir(ctx.env))} are kept. Start it again with: ${again}`);
  return 0;
}

// Which remote access a running server is in, and what its proxy last sent
// (server/proxy.js). Tailscale is doctor's to check: it asks tailscale itself.
export function remoteLines(s, now = Date.now()) {
  const p = s.proxy;
  const seen = p && `last forwarded request ${formatUptime(Math.round((now - p.at) / 1000))} ago: ${p.proto} from ${p.ip}${p.email ? `, Cloudflare Access user ${p.email}` : ''}`;
  if (s.publicUrl) return [`  remote: reverse proxy at ${s.publicUrl} (PUBLIC_URL)`, `  proxy headers: ${seen || 'none since the start; open the address, then run status again'}`];
  return [`  remote: no PUBLIC_URL (local only, or Tailscale, which doctor checks)`, ...(seen ? [`  proxy headers: ${seen}`] : [])];
}

async function status(ctx) {
  const kind = serviceKind(ctx.platform);
  const file = serviceFilePath(kind, ctx.home);
  const installed = !!file && existsSync(file);
  const live = await liveServer(ctx);
  const lines = [];
  if (live) {
    const s = live.status;
    lines.push(`Agent 007 ${s.version} is running ${s.service ? `as a service (${s.service})` : 'in a terminal'}.`,
      `  pid ${s.pid}, port ${s.port}, up ${formatUptime(s.uptime)}`,
      `  workers running: ${s.workers}`, ...remoteLines(s, ctx.now()));
  } else if (installed) {
    const st = await managerState(ctx, kind);
    lines.push(`Agent 007 is not answering. ${kind} says: ${st.state || 'not loaded'}${st.pid ? ` (pid ${st.pid})` : ''}.`);
  } else {
    lines.push('Agent 007 is not running.');
  }
  lines.push(installed ? `  service: installed (${tilde(file)})` : kind ? `  service: not installed (${ctx.cmd('start')} runs it at login)` : '  service: not supported on this platform');
  lines.push(installed || live?.status.service ? `  log: ${tilde(logPath(ctx.env))}` : '  log: the terminal it runs in');
  ctx.log(lines.join('\n'));
  return live ? 0 : 3;
}

async function restart(ctx, { now = false } = {}) {
  const kind = serviceKind(ctx.platform);
  const file = serviceFilePath(kind, ctx.home);
  const live = await liveServer(ctx);
  if (!live) {
    if (file && existsSync(file)) {
      ctx.log('Agent 007 is not answering; restarting the service.');
      await managerRestart(ctx, kind);
      const up = await waitForNewServer(ctx, null);
      ctx.log(up ? `Running again (pid ${up.pid}, version ${up.version}).` : `Still not answering; see ${ctx.cmd('logs')}.`);
      return up ? 0 : 1;
    }
    ctx.err('Agent 007 is not running.');
    return 1;
  }
  const { info } = live;
  if (!now) {
    const s = await waitForIdle({ getStatus: () => ctx.callServer('/control/status', { info }), sleep: ctx.sleep, log: ctx.log });
    if (!s) { ctx.err('Agent 007 stopped while waiting.'); return 1; }
  }
  if (!(await ctx.callServer('/control/restart', { method: 'POST', info }))) {
    ctx.err('Agent 007 did not take the restart request.');
    return 1;
  }
  const up = await waitForNewServer(ctx, live.status.pid);
  if (!up) { ctx.err(`Agent 007 has not come back yet; see ${live.status.service ? ctx.cmd('logs') : 'its terminal'}.`); return 1; }
  ctx.log(`Restarted: pid ${live.status.pid} → ${up.pid}, version ${live.status.version} → ${up.version}.`);
  return 0;
}

// The last `lines` lines, then (follow) whatever is added, until Ctrl-C.
async function logs(ctx, { follow = false, lines = '50' } = {}) {
  const file = logPath(ctx.env);
  if (!existsSync(file)) {
    ctx.err(`No log at ${tilde(file)} yet. The service writes there; a server in a terminal logs to that terminal.`);
    return 1;
  }
  const read = (from, to) => {
    const buf = Buffer.alloc(to - from);
    const fd = openSync(file, 'r');
    try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
    return buf.toString('utf8');
  };
  let size = statSync(file).size;
  const n = Math.max(1, Number(lines) || 50);
  const tail = read(Math.max(0, size - 256 * 1024), size).split('\n');
  if (tail.at(-1) === '') tail.pop();
  ctx.write(tail.slice(-n).join('\n') + (tail.length ? '\n' : ''));
  if (!follow) return 0;
  for (;;) {
    await ctx.sleep(500);
    let now;
    try { now = statSync(file).size; } catch { continue; }
    if (now < size) size = 0; // capped (copied to server.log.1 and emptied)
    if (now > size) { ctx.write(read(size, now)); size = now; }
  }
}

// What update does in a checkout, from what git says.
export function checkoutDecision({ dirty, upstream, ahead, behind }) {
  if (dirty) return { error: `You have local changes:\n${dirty}\nCommit or stash them, then run update again.` };
  if (!upstream) return { error: 'This branch tracks no remote branch, so there is nothing to pull. Check out one that does (git switch main), then run update again.' };
  if (ahead && behind) return { error: `This branch and ${upstream} have diverged (${ahead} local commit${ahead === 1 ? '' : 's'}, ${behind} new upstream). Merge or rebase by hand, then run update again.` };
  if (!behind) return { upToDate: true };
  return { pull: true };
}

async function updateCheckout(ctx) {
  const git = (...args) => ctx.run('git', ['-C', ctx.root, ...args], { timeout: 120_000 });
  const dirty = (await git('status', '--porcelain', '--untracked-files=no')).stdout.trim();
  const up = await git('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}');
  const upstream = up.code ? null : up.stdout.trim();
  let ahead = 0; let behind = 0;
  if (!dirty && upstream) {
    const f = await git('fetch', '--quiet');
    if (f.code) return { error: `git fetch failed: ${(f.stderr || f.stdout).trim()}` };
    [ahead, behind] = (await git('rev-list', '--left-right', '--count', 'HEAD...@{u}')).stdout.trim().split(/\s+/).map(Number);
  }
  const decision = checkoutDecision({ dirty, upstream, ahead, behind });
  if (!decision.pull) return decision;
  const lock = async () => (await git('rev-parse', 'HEAD:package-lock.json')).stdout.trim();
  const lockBefore = await lock();
  const pull = await git('pull', '--ff-only');
  if (pull.code) return { error: `git pull --ff-only failed: ${(pull.stderr || pull.stdout).trim()}` };
  if ((await lock()) !== lockBefore) {
    ctx.log('package-lock.json changed; running npm install...');
    const npm = await ctx.run('npm', ['install'], { cwd: ctx.root, timeout: 600_000 });
    if (npm.code) return { error: `npm install failed: ${(npm.stderr || npm.stdout).trim().split('\n').slice(-5).join('\n')}` };
  }
  return { updated: true };
}

async function updateNpm(ctx) {
  const rootG = (await ctx.run('npm', ['root', '-g'], { timeout: 30_000 })).stdout.trim();
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  if (!rootG || !real(ctx.root).startsWith(real(rootG))) {
    return { error: `This copy is in ${ctx.root}, not npm's global folder (${rootG || 'unknown'}). Update it where it was installed (npm install ${PKG_NAME}@latest there).` };
  }
  const { toNpm, fromNpm, versionAtLeast } = await import('./doctor.js');
  const before = ctx.version();
  const latest = await ctx.latest();
  if (!latest) return { error: `Could not reach the npm registry to find the latest version, so ${before} may or may not be current. Check the network and run agent007 update again.` };
  if (versionAtLeast(toNpm(before), latest)) return { upToDate: true };
  const want = fromNpm(latest);
  ctx.log(`npm install -g ${PKG_NAME}@${latest} ...`);
  const r = await ctx.run('npm', ['install', '-g', `${PKG_NAME}@${latest}`, '--prefer-online'], { timeout: 600_000 });
  if (r.code) return { error: `npm install -g failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-5).join('\n')}` };
  if (ctx.version() !== want) return { error: `npm installed ${ctx.version()}, not ${want}, so this was not updated. Retry: npm install -g ${PKG_NAME}@${latest} --prefer-online` };
  return { updated: true };
}

async function update(ctx, opts = {}) {
  const how = installKind({ root: ctx.root, env: ctx.env });
  if (how === 'npx') {
    ctx.log(`npx runs the latest version each time it starts, so there is nothing to update. Restart it to pick up a new one: Ctrl-C, then npx ${PKG_NAME}@latest.`);
    return 0;
  }
  const before = ctx.version();
  const result = how === 'checkout' ? await updateCheckout(ctx) : await updateNpm(ctx);
  if (result.error) { ctx.err(result.error); return 1; }
  if (result.upToDate) {
    ctx.log(`Already up to date (${before}).`);
    return 0;
  }
  ctx.log(`Updated ${before} → ${ctx.version()}.`);
  const file = serviceFilePath(serviceKind(ctx.platform), ctx.home);
  if (!(await liveServer(ctx)) && !(file && existsSync(file))) {
    ctx.log(`Agent 007 is not running; start it with ${ctx.cmd('start')}.`);
    return 0;
  }
  return restart(ctx, opts);
}

// The environment a service is to run with: this command's, plus what the copy
// it replaces ran with and nobody asked to change. A terminal copy says what it
// uses; a service's is in its file. Login (AGENT007_USERS_PATH) must not be lost.
function keepSettings(ctx, kind, live) {
  const file = serviceFilePath(kind, ctx.home);
  const saved = existsSync(file) ? parseServiceFile(readFileSync(file, 'utf8')).env : {};
  const s = live?.status;
  const was = s && !s.service
    ? { HOST: live.info.host !== ctx.host && live.info.host, AGENT007_USERS_PATH: s.usersPath !== join(ctx.home, '.agent-007', 'users.json') && s.usersPath }
    : configDir(saved) === configDir(ctx.env) ? saved : {};
  if (s) was.PORT = s.port !== ctx.port && String(s.port);
  const env = { ...ctx.env };
  for (const key of ['PORT', 'HOST', 'AGENT007_USERS_PATH']) if (!env[key] && was[key]) env[key] = was[key];
  if (env.AGENT007_USERS_PATH) env.AGENT007_USERS_PATH = resolve(ctx.cwd, env.AGENT007_USERS_PATH);
  return env;
}

// start (and install, the same command): the service, plus what the flags add
// (see bin/agent-007.js HELP). Asks nothing by itself; only --voice's downloads
// do. --public-url is remote access through the owner's own proxy: PUBLIC_URL,
// then the service, and never Tailscale.
async function start(ctx, opts = {}) {
  const { voice, remote, all, yes } = opts;
  const dry = Boolean(opts['dry-run']);
  const proxy = opts['public-url'];
  if ([voice, remote, all].filter(Boolean).length > 1) { ctx.err('Use one of --voice, --remote or --all.'); return 2; }
  if (proxy !== undefined && (voice || remote)) { ctx.err('--public-url sets up remote access through your own proxy; use it alone or with --all, not with --voice or --remote (Tailscale).'); return 2; }

  const live = await liveServer(ctx);
  const kind = serviceKind(ctx.platform);
  const npx = installKind({ root: ctx.root, env: ctx.env }) === 'npx';
  const canServe = Boolean(kind) && !npx && (dry || Boolean(live?.status.service) || await managerUsable(ctx, kind));
  const env = canServe ? keepSettings(ctx, kind, live) : ctx.env;
  // Remote access must point at the port it is really on.
  ctx = { ...ctx, env, port: canServe ? Number(env.PORT) || ctx.port : live?.status.port ?? ctx.port, host: env.HOST || ctx.host, yes: Boolean(yes), 'dry-run': dry };

  if (proxy !== undefined) {
    const bad = setupProxy(ctx, proxy);
    if (bad) return bad;
  }
  let code = 0;
  if (canServe) code = await startService(ctx, live, opts);
  else if (live) ctx.log(`Agent 007 is already running ${live.status.service ? 'as a service' : 'in a terminal'} at ${localUrl(ctx.port)} (pid ${live.status.pid}).`);
  const up = dry ? null : await liveServer(ctx);
  // Not started, but still running as it was: what was asked for can be added to that one.
  if (code && !up) return code;
  if (up) ctx = { ...ctx, port: up.status.port };
  if (live?.status.publicUrl && proxy === undefined && up && !up.status.publicUrl) ctx.err(`! The copy in the terminal had PUBLIC_URL=${live.status.publicUrl}, which the service does not. To keep it: ${ctx.cmd(`start --public-url ${live.status.publicUrl}`)}`);

  // A server this command just started has no step worth waiting for.
  const fresh = Boolean(up) && up.status.pid !== live?.status.pid;
  const server = { running: async () => Boolean(await liveServer(ctx)), restart: () => restart(ctx, { now: opts.now || fresh }) };
  // One that was already running read PUBLIC_URL when it started.
  if (proxy !== undefined && live && up && up.status.publicUrl !== parsePublicUrl(proxy)) code = (await server.restart()) || code;
  if (voice || all) {
    if (dry) ctx.log('Would set up voice: whisper.cpp, ffmpeg, a speech model and the Kokoro voice, asking before each download.');
    else code = (await setupVoice(ctx, server)) || code;
  }
  if (remote || (all && proxy === undefined)) {
    const failed = await setupRemote(ctx, server);
    code = failed || code;
    if (!dry) {
      ctx.log(`${failed ? 'Remote access is not set up. ' : ''}On this computer: ${localUrl(ctx.port)}`);
      // Only a token's hash is kept, so the link itself cannot be shown again.
      if (!failed && up?.status.usersPath) {
        ctx.log(`Login is on: on a new device, add the /?token=... from your sign-in link to that address (${ctx.cmd('adduser "Name"')} makes a new one).`);
      }
    }
  }
  if (canServe || live) return code;
  ctx.log(npx
    ? `An npx copy is temporary, so it runs in this terminal, not as a service. For one that starts at login: npm i -g ${PKG_NAME}, then agent007 start.`
    : kind ? `This login has no ${kind} user session to run a service in, so Agent 007 runs in this terminal and stops when it closes.`
    : `There is no service on ${ctx.platform} yet, so Agent 007 runs in this terminal and stops when it closes.`);
  return dry ? code : FOREGROUND;
}

const COMMANDS = { start, install: start, stop, uninstall: stop, status, restart, logs, update };
export const SERVICE_COMMANDS = Object.keys(COMMANDS);

// --- The real machine ---

// Never rejects: { code, stdout, stderr }, code -1 when it could not run.
function run(cmd, args, { timeout, cwd, env } = {}) {
  return new Promise((done) => {
    // npm is npm.cmd on Windows, which only a shell runs.
    execFile(cmd, args, { timeout, cwd, env: env && Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, shell: process.platform === 'win32' && cmd === 'npm' }, (err, stdout, stderr) => {
      done({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout: stdout || '', stderr: stderr || (err && typeof err.code !== 'number' ? err.message : '') });
    });
  });
}

// Like run, but echoes the child's output as it arrives (onData) and still returns it. A timeout
// or Ctrl-C kills the child; the result says which (timedOut / interrupted).
export function stream(cmd, args, { timeout = 0, onData = () => {} } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false, interrupted = false;
    const onInt = () => { interrupted = true; child.kill(); };
    process.once('SIGINT', onInt);
    const timer = timeout ? setTimeout(() => { timedOut = true; child.kill(); }, timeout) : null;
    const done = (code, extra = '') => {
      clearTimeout(timer);
      process.off('SIGINT', onInt);
      resolve({ code, stdout, stderr: stderr + extra, timedOut, interrupted });
    };
    child.stdout.on('data', (d) => { stdout += d; onData(String(d)); });
    child.stderr.on('data', (d) => { stderr += d; onData(String(d)); });
    child.on('error', (e) => done(-1, e.message));
    child.on('close', (code) => done(code ?? -1));
  });
}

export function defaultContext({ launchEnv = process.env, cmd = (sub) => `agent007 ${sub}` } = {}) {
  return {
    run,
    stream,
    platform: process.platform,
    home: homedir(),
    uid: process.getuid?.() ?? 0,
    user: launchEnv.USER || userInfo().username,
    env: launchEnv,
    cwd: process.cwd(),
    execPath: process.execPath,
    pid: process.pid,
    kill: (pid, signal) => process.kill(pid, signal),
    root: PKG_ROOT,
    bin: BIN,
    port: Number(process.env.PORT || 7007),
    host: process.env.HOST || '127.0.0.1',
    portState: async (...a) => (await import('./doctor.js')).portState(...a),
    readServer: () => readServerFile(),
    callServer,
    version: () => readFileSync(join(PKG_ROOT, 'VERSION'), 'utf8').trim(),
    // The registry's `latest`, asked directly: npm's own packument cache can lag it by minutes.
    latest: async () => (await import('./doctor.js')).npmLatest(),
    sleep: (ms) => new Promise(r => setTimeout(r, ms)),
    now: Date.now,
    log: (s) => console.log(s),
    err: (s) => console.error(s),
    write: (s) => process.stdout.write(s),
    tty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    ask: (q) => new Promise(r => { const rl = createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, a => { rl.close(); r(a); }); }),
    fetch: (...a) => fetch(...a),
    has: (n) => commandExists(n, launchEnv),
    tailscaleBin: () => tailscaleBin(launchEnv),
    cmd,
  };
}

export function runCommand(name, opts, ctx = defaultContext()) {
  return COMMANDS[name](ctx, opts);
}

// A service's log, kept to LOG_MAX_BYTES and one older copy. Copy then
// truncate, not rename: launchd and systemd keep writing to the open file.
export function capLog(file, max = LOG_MAX_BYTES) {
  try {
    if (statSync(file).size <= max) return false;
    // ponytail: lines written between the copy and the truncate are lost; a few, once per 5 MB.
    copyFileSync(file, `${file}.1`);
    truncateSync(file, 0);
    return true;
  } catch { return false; }
}
