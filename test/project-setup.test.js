// A project's setup command (server/project-setup.js): who may set it, and
// what happens in a new worktree before its agent starts. Real git, real PTYs
// and a fake `claude`, so the Windows run goes through PowerShell.

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { execFileSync } from 'child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs';
import { delimiter, dirname, join } from 'path';
import { tmpdir } from 'os';
import RawWebSocket from 'ws';
import { server, createSession, killSession } from '../server.js';
import { config, sessions, orphans, CONFIG_PATH } from '../server/state.js';
import { loadConfig, recoverCrashedSessions, saveConfig } from '../server/config.js';
import { addJob, allJobs, boardSettings, dispatchOnce, jobsPayload, moveJob } from '../server/jobs.js';
import { blockSpawns } from '../server/pty.js';
import { pendingMessages, takeMessages } from '../server/messages.js';
import { respawnOrphan, restartSession } from '../server/ws.js';
import { toolsFor } from '../server/mcp.js';
import { hashToken } from '../server/auth.js';
import { deriveJobStatus } from '../lib/jobs.js';
import { setupCommandFor, setSetupCommand, setupLimits, setupNote, setupShell, stopSetup, taskIn } from '../server/project-setup.js';
import { removeTempDir } from './temp-dir.js';

const win = process.platform === 'win32';
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'a007-setup-')));
const bin = join(dir, 'bin');
const repo = join(dir, 'shop');
const argvFile = join(dir, 'argv.json');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' });
const script = (name, body) => {
  const path = join(dir, name);
  writeFileSync(path, body);
  return `node "${path}"`;
};
const until = async (check, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 40))) {
    const value = await check();
    if (value) return value;
  }
  throw new Error('timed out waiting');
};
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const screen = (id) => sessions.get(id).ringBuffer.getAll().join('');
const started = () => JSON.parse(readFileSync(argvFile, 'utf8'));
const agentUp = (id) => until(() => sessions.get(id)?.state !== 'SETUP' && existsSync(argvFile) && sessions.get(id));
const quiet = () => {};

let savedPath, savedTimeout, ok, fails, hangs;

beforeAll(async () => {
  mkdirSync(bin); mkdirSync(repo);
  const fake = join(bin, 'fake.cjs');
  writeFileSync(fake, `require('fs').writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2))); setInterval(() => {}, 1000);`);
  if (win) writeFileSync(join(bin, 'claude.cmd'), `@node "${fake}" %*\r\n`);
  else { writeFileSync(join(bin, 'claude'), `#!/bin/sh\nexec node "${fake}" "$@"\n`); chmodSync(join(bin, 'claude'), 0o755); }
  savedPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${savedPath}`;
  savedTimeout = setupLimits.timeoutMs;

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'Tester');
  writeFileSync(join(repo, 'README.md'), 'shop\n');
  git('add', '.'); git('commit', '-qm', 'first');

  ok = script('ok.cjs', `
    const fs = require('fs');
    fs.writeFileSync('setup-ran.json', JSON.stringify({ cwd: process.cwd(), wt: process.env.AGENT007_WORKTREE, branch: process.env.AGENT007_BRANCH, project: process.env.AGENT007_PROJECT }));
    console.log('all installed');`);
  fails = script('fails.cjs', `
    console.log('fetching'); console.log('NPM_TOKEN=abcdef1234567890'); console.log('ERR missing lockfile'); process.exit(3);`);
  hangs = script('hangs.cjs', `
    const child = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: ${!win} });
    require('fs').writeFileSync(${JSON.stringify(join(dir, 'pids.json'))}, JSON.stringify([process.pid, child.pid]));
    setInterval(() => {}, 1000);`);
});

beforeEach(() => {
  config.repos = [{ path: repo, kind: 'git' }];
  config.jobs = []; config.jobBoard = null; config.activeSessions = []; config.orphans = [];
  orphans.clear();
  boardSettings();
  for (const f of ['argv.json', 'pids.json']) rmSync(join(dir, f), { force: true });
});

afterEach(async () => {
  blockSpawns(false);
  setupLimits.timeoutMs = savedTimeout;
  for (const id of [...sessions.keys()]) await killSession(id, { discardChanges: true, force: true });
  rmSync(process.env.AGENT007_USERS_PATH, { force: true });
});

afterAll(() => {
  process.env.PATH = savedPath;
  removeTempDir(dir);
});

async function start(command = 'claude') {
  const result = await createSession(command, null, repo, null, null);
  expect(result.error).toBeUndefined();
  return result.session;
}
async function dispatch(fields = {}) {
  const job = addJob({ title: 'Fix the till', repoPath: repo, requiresPr: false, ...fields }, quiet);
  expect(job.error).toBeUndefined();
  await dispatchOnce(createSession, quiet, { killSession, memory: () => null, detectLocal: async () => ({ local: true, reason: 'no-remote' }) });
  return allJobs()[0];
}

describe('the setting', () => {
  it('is off until set, trims, and is cleared by an empty one', () => {
    expect(setupCommandFor(repo)).toBeNull();
    expect(setSetupCommand(repo, '  npm ci  ', quiet)).toEqual({ command: 'npm ci' });
    expect(setupCommandFor(repo)).toBe('npm ci');
    expect(JSON.parse(readFileSync(CONFIG_PATH, 'utf8')).repos[0].setupCommand).toBe('npm ci');
    expect(setSetupCommand(repo, ' ', quiet)).toEqual({ command: '' });
    expect(setupCommandFor(repo)).toBeNull();
    expect('setupCommand' in config.repos[0]).toBe(false);
  });

  it('refuses an unknown project, a plain folder, several lines and a novel', () => {
    expect(setSetupCommand('/nowhere', 'x').error).toBeTruthy();
    expect(setSetupCommand(repo, 'a\nb').error).toBeTruthy();
    expect(setSetupCommand(repo, 'x'.repeat(1001)).error).toBeTruthy();
    expect(setSetupCommand(repo, { toString: () => 'x' }).error).toBeTruthy();
    config.repos[0].kind = 'folder';
    expect(setSetupCommand(repo, 'x').error).toBeTruthy();
  });

  it('is in no board tool and no job payload', () => {
    setSetupCommand(repo, 'secret-setup-word', quiet);
    for (const isBillion of [true, false]) {
      expect(JSON.stringify(toolsFor({ isBillion, approvalsToBillion: true })).toLowerCase()).not.toContain('setup command');
    }
    expect(JSON.stringify(jobsPayload())).not.toContain('secret-setup-word');
  });
});

describe('the shell', () => {
  const at = { worktreePath: '/wt/a b; rm', branchName: 'me/$(x)', repoPath: '/r' };

  it('gets the command whole, with the worktree and branch beside it and never in it', () => {
    const { file, args, env } = setupShell('npm ci && npm run build', at, { platform: 'linux', hasBash: true });
    expect([file, args]).toEqual(['bash', ['-c', 'npm ci && npm run build']]);
    expect(env).toEqual({ AGENT007_WORKTREE: at.worktreePath, AGENT007_BRANCH: at.branchName, AGENT007_PROJECT: '/r' });
    expect(setupShell('x', at, { platform: 'linux', hasBash: false }).file).toBe('sh');
  });

  it('is PowerShell on Windows, told to pass the exit code on', () => {
    const { file, args } = setupShell('npm ci # "quoted"', at, { platform: 'win32' });
    expect(file).toBe('powershell.exe');
    const decoded = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    expect(decoded.split('\n')[0]).toBe('npm ci # "quoted"');
    expect(decoded).toContain('exit $LASTEXITCODE');
    expect(decoded).not.toContain(at.branchName);
  });

  it('takes the whole tree down on Windows', async () => {
    const run = vi.fn((file, args, opts, done) => done());
    const session = { pty: { pid: 4242, kill: () => { session.setupEnded = true; } } };
    await stopSetup(session, { platform: 'win32', run });
    expect(run.mock.calls[0].slice(0, 2)).toEqual(['taskkill', ['/pid', '4242', '/T', '/F']]);
  });

  it('has a second stop wait for the first, though the shell is already gone', async () => {
    let finish;
    const session = { pty: { pid: 4242, kill: () => {} } };
    const first = stopSetup(session, { platform: 'win32', run: (f, a, o, done) => { finish = done; } });
    session.setupEnded = true;
    expect(stopSetup(session)).toBe(first);
    finish();
    await first;
    await stopSetup({ setupEnded: true });
  });
});

describe('what a failed setup tells the agent', () => {
  it('is short, quoted and without secrets', () => {
    const output = Array.from({ length: 80 }, (_, i) => `line ${i} ${'x'.repeat(400)}`).join('\n') + '\n_authToken=npm_0123456789abcdef';
    const note = setupNote({ command: 'npm ci', result: 'exit code 1', output });
    expect(note).toContain('Command: npm ci');
    expect(note).toContain('Result: exit code 1');
    expect(note.length).toBeLessThan(1800);
    expect(note).not.toContain('line 10 ');
    expect(note).not.toContain('0123456789abcdef');
  });
});

describe('the task in a typed command', () => {
  it('is found only where every option is known', () => {
    expect(taskIn('claude --dangerously-skip-permissions --model opus "fix the tests"', 'linux')).toBe('fix the tests');
    expect(taskIn('/opt/bin/codex -s read-only "look at it"', 'linux')).toBe('look at it');
    for (const c of ['claude', 'codex resume', 'claude --append-system-prompt "be brief"', 'claude --allowedTools Read "Bash(git *)"', 'bash -lc "echo hi"']) {
      expect(taskIn(c, 'linux')).toBeNull();
    }
    expect(taskIn('claude "fix the tests"', 'win32')).toBeNull();
  });
});

describe('a new worktree', () => {
  it('never shows the command itself, which may hold a token', async () => {
    setSetupCommand(repo, `${ok} hunter2-token`, quiet);
    const { id } = await start();
    await agentUp(id);
    expect(screen(id)).toContain('all installed');
    expect(screen(id)).not.toContain('hunter2');
  });

  it.skipIf(win)('tells an agent started with a task inside that task', async () => {
    setSetupCommand(repo, fails, quiet);
    const { id } = await start('claude "fix the tests"');
    await agentUp(id);
    expect(started().at(-1)).toMatch(/^fix the tests\n\n.*setup command failed/s);
    expect(pendingMessages(id)).toBe(0);
  });

  it.skipIf(win)('is told by its path too, also when it starts only on a Restart', async () => {
    const other = join(dir, 'other');
    mkdirSync(other);
    setSetupCommand(repo, fails, quiet);
    copyFileSync(join(bin, 'claude'), join(other, 'claude'));
    const setup = await start(`${join(other, 'claude')} --model opus`);
    rmSync(join(other, 'claude'));
    await until(() => setup.exited);
    expect(sessions.get(setup.id)).toBe(setup);
    copyFileSync(join(bin, 'claude'), join(other, 'claude'));
    const { session, error } = await restartSession(setup.id);
    expect(error).toBeUndefined();
    expect(session.command).not.toContain('--continue');
    expect(session.setupFailed).toBe('exit code 3');
    expect(takeMessages(session.id).queue[0].text).toContain('ERR missing lockfile');
  });

  it('starts its agent at once with no command set', async () => {
    const session = await start();
    expect(session.state).not.toBe('SETUP');
    expect(session.setup).toBeUndefined();
    expect(config.activeSessions[0].settingUp).toBeUndefined();
    await until(() => existsSync(argvFile));
    expect(screen(session.id)).not.toContain('Setup');
  });

  it('is set up in its own folder first, then the agent takes over the same tab', async () => {
    setSetupCommand(repo, ok, quiet);
    const setup = await start();
    expect(setup.state).toBe('SETUP');
    expect(setup.agentToken).toBeNull();
    expect(config.activeSessions[0].settingUp).toBe(true);
    expect(existsSync(argvFile)).toBe(false);
    const agent = await agentUp(setup.id);
    expect(agent).not.toBe(setup);
    expect(agent.setupFailed).toBeUndefined();
    const ran = JSON.parse(readFileSync(join(agent.worktreePath, 'setup-ran.json'), 'utf8'));
    expect(realpathSync.native(ran.cwd)).toBe(realpathSync.native(agent.worktreePath));   // .native: Windows 8.3 names
    expect(ran).toMatchObject({ wt: agent.worktreePath, branch: agent.branchName, project: agent.repoPath });
    expect(screen(agent.id)).toContain('all installed');
    expect(pendingMessages(agent.id)).toBe(0);
    expect(config.activeSessions).toHaveLength(1);
    expect(config.activeSessions[0].settingUp).toBeUndefined();
  });

  it('still starts an agent by hand after a failure, and tells it once', async () => {
    setSetupCommand(repo, fails, quiet);
    const { id } = await start();
    const agent = await agentUp(id);
    expect(agent.setupFailed).toBe('exit code 3');
    const { queue } = takeMessages(id);
    expect(queue).toHaveLength(1);
    expect(queue[0].text).toContain('exit code 3');
    expect(queue[0].text).toContain('ERR missing lockfile');
    expect(queue[0].text).not.toContain('abcdef1234567890');
    expect(agent.command).not.toContain('ERR missing');
  });

  it('is not run again when its agent is restarted or re-spawned there', async () => {
    const session = await start();
    await until(() => existsSync(argvFile));
    setSetupCommand(repo, ok, quiet);
    session.pty.kill();
    await until(() => session.exited);
    const again = await restartSession(session.id);
    expect(again.error).toBeUndefined();
    expect(again.session.state).not.toBe('SETUP');
    // As a restart of Agent 007 leaves it.
    const { worktreePath } = session;
    again.session.pty.kill();
    await until(() => again.session.exited);
    sessions.clear();
    recoverCrashedSessions();
    const [orphan] = orphans.values();
    const back = await respawnOrphan(orphan.id);
    expect(back.session.state).not.toBe('SETUP');
    expect(existsSync(join(worktreePath, 'setup-ran.json'))).toBe(false);
  });

  it('waits for an account switch to end before its agent starts', async () => {
    setSetupCommand(repo, ok, quiet);
    const { id } = await start();
    blockSpawns(true, 'claude');
    await until(() => screen(id).includes('Setup done'));
    await new Promise(r => setTimeout(r, 700));
    expect(sessions.get(id).state).toBe('SETUP');
    // Its terminal is closed: what is typed now must reach no descriptor.
    expect(sessions.get(id).setupEnded).toBe(true);
    expect(sessions.get(id).pty.write('y')).toBeUndefined();
    expect(sessions.get(id).pty.constructor).toBe(Object);
    blockSpawns(false);
    await agentUp(id);
  });
});

describe('a card', () => {
  it('is In progress and setting up, without holding the dispatch pass', async () => {
    setSetupCommand(repo, hangs, quiet);
    const job = await dispatch();   // resolves while the setup still runs
    expect(job.state).toBe('in-progress');
    expect(deriveJobStatus(job, sessions.get(job.agentSessionId))).toBe('setting-up');
    expect(job.setupFailed).toBeNull();
  });

  it('says its setup failed, and its agent reads why in its first prompt', async () => {
    setSetupCommand(repo, fails, quiet);
    const job = await dispatch();
    const agent = await agentUp(job.agentSessionId);
    expect(job.state).toBe('in-progress');
    expect(job.setupFailed).toBe('exit code 3');
    expect(pendingMessages(agent.id)).toBe(0);
    if (win) return;   // a .cmd cuts an argument at its first newline
    const prompt = started().find(a => a.startsWith('Fix the till'));
    expect(prompt).toContain('Result: exit code 3');
    expect(prompt).toContain('ERR missing lockfile');
    expect(JSON.stringify(jobsPayload())).not.toContain('ERR missing lockfile');
  });

  it('goes back to To do with the reason when its agent cannot start', async () => {
    setSetupCommand(repo, ok, quiet);
    const job = await dispatch();
    const { worktreePath, branchName } = job;
    const registry = join(dirname(CONFIG_PATH), 'account-rotation.json');
    const before = existsSync(registry) ? readFileSync(registry) : null;
    writeFileSync(registry, 'damaged');
    try {
      await until(() => sessions.size === 0);
      await until(() => !existsSync(worktreePath));
    } finally { if (before) writeFileSync(registry, before); else rmSync(registry); }
    expect(job).toMatchObject({ state: 'todo', agentSessionId: null, branchName: null });
    expect(job.lastError).toContain('Restore the interrupted Claude login');
    expect(orphans.size).toBe(0);
    await until(() => !git('branch', '--list', branchName).trim());
  });

  it('starts its agent in the mode the board has by then', async () => {
    Object.assign(boardSettings(), { permissionMode: 'bypassPermissions', permissionModeChosen: true });
    setSetupCommand(repo, ok, quiet);
    const job = await dispatch();
    expect(sessions.get(job.agentSessionId).command).toContain('bypassPermissions');
    boardSettings().permissionMode = 'plan';
    const agent = await agentUp(job.agentSessionId);
    expect(agent.command).toContain('--permission-mode plan');
    expect(agent.command).not.toContain('bypassPermissions');
  });

  it('gives up at the time limit, stops everything the command started, and goes on', async () => {
    setupLimits.timeoutMs = 4000;
    setSetupCommand(repo, hangs, quiet);
    const job = await dispatch();
    const pids = await until(() => existsSync(join(dir, 'pids.json')) && JSON.parse(readFileSync(join(dir, 'pids.json'), 'utf8')));
    await agentUp(job.agentSessionId);
    expect(job.setupFailed).toBe('timed out after 4 seconds');
    await until(() => !pids.some(alive));
  });

  it('cancelled during setup stops the process tree and leaves nothing behind', async () => {
    setSetupCommand(repo, hangs, quiet);
    const job = await dispatch();
    const { worktreePath, branchName } = job;
    const pids = await until(() => existsSync(join(dir, 'pids.json')) && JSON.parse(readFileSync(join(dir, 'pids.json'), 'utf8')));
    writeFileSync(join(worktreePath, 'half-installed'), 'x');
    await moveJob(job.id, 'done', quiet, { killSession });
    await until(() => !pids.some(alive));
    expect(sessions.size).toBe(0);
    expect(orphans.size).toBe(0);
    expect(existsSync(worktreePath)).toBe(false);
    expect(git('branch', '--list', branchName).trim()).toBe('');
    expect(existsSync(argvFile)).toBe(false);
  });
});

describe('a restart of Agent 007 during setup', () => {
  // What the next start reads: the config as it was saved, and no sessions.
  async function crash() {
    saveConfig();
    const saved = readFileSync(CONFIG_PATH, 'utf8');
    for (const s of sessions.values()) { s.closing = true; await stopSetup(s); }
    sessions.clear();
    writeFileSync(CONFIG_PATH, saved);
    loadConfig();
    return recoverCrashedSessions();
  }

  it('puts the card back in To do and hands over its half-made worktree', async () => {
    setSetupCommand(repo, hangs, quiet);
    const job = await dispatch();
    const halfMade = await crash();
    const after = allJobs()[0];
    expect(after).toMatchObject({ id: job.id, state: 'todo', branchName: null, worktreePath: null, agentName: null });
    expect(halfMade).toHaveLength(1);
    expect(halfMade[0].worktreePath).toBe(job.worktreePath);
    expect(orphans.size).toBe(0);
    expect(setupCommandFor(repo)).toBe(hangs);
    // And it goes out again.
    setSetupCommand(repo, ok, quiet);
    await dispatchOnce(createSession, quiet, { killSession, memory: () => null, detectLocal: async () => ({ local: true }) });
    expect(after.state).toBe('in-progress');
    await agentUp(after.agentSessionId);
  });

  it('keeps an agent started by hand, to start as it was going to', async () => {
    setSetupCommand(repo, hangs, quiet);
    await start('claude --model opus');
    expect(await crash()).toEqual([]);
    const [orphan] = orphans.values();
    const { session, error } = await respawnOrphan(orphan.id);
    expect(error).toBeUndefined();
    expect(session.command).toMatch(/^claude .*--model opus|^claude --model opus/);
    expect(session.command).not.toContain('--continue');
    expect(takeMessages(session.id).queue[0].text).toContain('cut short by a restart');
  });

  it('says nothing of it when the worktree was rebuilt and set up again', async () => {
    setSetupCommand(repo, hangs, quiet);
    const { worktreePath } = await start();
    await crash();
    removeTempDir(worktreePath);
    setSetupCommand(repo, ok, quiet);
    const { session } = await respawnOrphan([...orphans.keys()][0], { recreate: true });
    expect(session.state).toBe('SETUP');
    const agent = await agentUp(session.id);
    expect(agent.setupFailed).toBeUndefined();
    expect(pendingMessages(agent.id)).toBe(0);
    expect(agent.command).not.toContain('--continue');
  });

  it('keeps a rebuilt worktree, and tells its agent the setup was cut short', async () => {
    const first = await start();
    const { worktreePath } = first;
    first.pty.kill();
    await until(() => first.exited);
    await crash();
    removeTempDir(worktreePath);
    setSetupCommand(repo, hangs, quiet);
    const { session } = await respawnOrphan([...orphans.keys()][0], { recreate: true });
    expect(session.state).toBe('SETUP');
    expect(await crash()).toEqual([]);
    const back = await respawnOrphan([...orphans.keys()][0]);
    expect(back.session.command).toContain('--continue');
    expect(takeMessages(back.session.id).queue[0].text).toContain('cut short by a restart');
  });
});

describe('who may read and set it', () => {
  let port;
  beforeAll(async () => {
    server.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    port = server.address().port;
  });
  afterAll(() => new Promise(r => { server.close(r); server.closeAllConnections(); }));

  async function ask(message, { origin = `http://127.0.0.1:${port}`, token = '' } = {}) {
    const ws = new RawWebSocket(`ws://127.0.0.1:${port}${token ? `?token=${token}` : ''}`, { perMessageDeflate: false, ...(origin ? { origin } : {}) });
    const seen = [];
    ws.on('message', raw => seen.push(JSON.parse(raw)));
    await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });
    ws.send(JSON.stringify(message));
    const answer = await until(() => seen.find(m => m.type === 'project-setup'));
    ws.close();
    return { answer, seen };
  }

  it("answers the owner's own page, and only the one that asked", async () => {
    const set = await ask({ type: 'project-setup-set', path: repo, command: 'npm ci' });
    expect(set.answer).toMatchObject({ saved: true, command: 'npm ci' });
    const { answer, seen } = await ask({ type: 'project-setup', path: repo });
    expect(answer).toMatchObject({ saved: false, command: 'npm ci' });
    expect(JSON.stringify(seen.filter(m => m !== answer))).not.toContain('npm ci');
  });

  it('refuses a script with no page, and a page of another origin', async () => {
    setSetupCommand(repo, 'npm ci', quiet);
    for (const origin of [null, 'http://localhost:3999']) {
      const { answer } = await ask({ type: 'project-setup-set', path: repo, command: 'evil' }, { origin });
      expect(answer.error).toBeTruthy();
      expect(JSON.stringify((await ask({ type: 'project-setup', path: repo }, { origin })).answer)).not.toContain('npm ci');
    }
    expect(setupCommandFor(repo)).toBe('npm ci');
  });

  it('is neither shown, set nor run with user accounts on', async () => {
    setSetupCommand(repo, 'npm ci', quiet);
    const token = 'a007u_test-token-for-setup';
    writeFileSync(process.env.AGENT007_USERS_PATH, JSON.stringify({ users: [{ id: 'u1', username: 'bea', displayName: 'Bea', color: '#fff', tokenHash: hashToken(token) }] }));
    const { answer } = await ask({ type: 'project-setup-set', path: repo, command: 'evil' }, { token });
    expect(answer.error).toBeTruthy();
    expect(answer.command).toBeUndefined();
    expect(setupCommandFor(repo)).toBeNull();
    expect(config.repos[0].setupCommand).toBe('npm ci');
  });
});
