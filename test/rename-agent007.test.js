// The rename of the main agent from Billion to Agent007 (server/rename-agent007.js):
// the one-time migration of an older install's config dir (fresh install, old
// install, already migrated), and the old names still read for one release.
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, chmodSync } from 'fs';
import { execFileSync } from 'child_process';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  migrateRename, takeRenameStart, envValue, deprecatedEnvNotices, readablePath, defaultAgentDir,
  renameChatMessages, RENAME_STATE_FILE,
} from '../server/rename-agent007.js';
import { billionEnabled, billionAgent, billionAgentWarning, ensureBillionRepo, billionCommand } from '../server/billion.js';
import { autoSwitchOn } from '../server/billion-limit.js';
import { handleMcpMessage, toolsFor } from '../server/mcp.js';
import { readMap } from '../server/skill-families.js';

const tempDir = () => mkdtempSync(join(tmpdir(), 'a007-rename-'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
const OLD_MARKER_TEXT = 'This folder is Billion\'s, set up by Agent 007.\n';

// A config dir as v0.83 left it: Billion's folder (a git repo with its marker,
// a CLAUDE.md headed "# Billion", a STATE.md with a made-up note), its saved
// files, a chat thread and a skill-families.json with a "billion" key.
function oldInstall() {
  const dir = tempDir();
  const folder = join(dir, 'billion');
  mkdirSync(folder);
  writeFileSync(join(folder, '.billion'), OLD_MARKER_TEXT);
  writeFileSync(join(folder, 'CLAUDE.md'), '# Billion\n\n@CHARTER.md\n\n## Owner\'s rules\n\n- Projects folder for new repos: ~/code\n');
  writeFileSync(join(folder, 'STATE.md'), '# State\n\n- The owner wants the bake sale flyer by Friday.\n');
  git(folder, '-c', 'init.defaultBranch=main', 'init', '-q');
  git(folder, 'add', '-A');
  git(folder, '-c', 'user.name=Billion', '-c', 'user.email=b@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Billion: first run');
  writeFileSync(join(dir, 'billion-agent.json'), JSON.stringify({ agent: 'codex', env: '', at: '2026-11-30T09:00:00.000Z' }));
  writeFileSync(join(dir, 'billion-tools.json'), '[]\n');
  writeFileSync(join(dir, 'billion-charter.md'), '# Billion\'s charter\n');
  writeFileSync(join(dir, 'billion-turn.json'), '{"replyTo":"m1"}');
  mkdirSync(join(dir, 'billion-hook', '7007'), { recursive: true });
  writeFileSync(join(dir, 'billion-hook', '7007', 'hook.json'), '{}');
  writeFileSync(join(dir, 'chat.json'), JSON.stringify([
    { id: 'm1', at: '2026-11-30T09:01:00.000Z', from: 'owner', via: 'app', text: 'Plan the spring bake sale flyer' },
    { id: 'm2', at: '2026-11-30T09:02:00.000Z', from: 'billion', text: 'On it: a draft by Thursday.', replyTo: 'm1' },
  ]));
  writeFileSync(join(dir, 'skill-families.json'), JSON.stringify({ summaries: { data: 'Data work' }, billion: ['marketing'] }));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ version: 1, repos: [{ path: '/tmp/made-up-repo' }] }));
  return { dir, folder };
}

describe('migrateRename', () => {
  it('does nothing on a fresh install', () => {
    const dir = tempDir();
    const log = vi.fn();
    const writeHandover = vi.fn();
    expect(migrateRename({ dir, env: {}, log, writeHandover })).toEqual({ moved: [], notes: [], handover: false, carried: null });
    expect(readdirSync(dir)).toEqual([]);
    expect(log).not.toHaveBeenCalled();
    expect(writeHandover).not.toHaveBeenCalled();
    expect(takeRenameStart(dir)).toBe(null);
  });

  it('moves an old install to the new names, keeping the chat, settings and the agent\'s folder', () => {
    const { dir, folder } = oldInstall();
    const log = vi.fn();
    // The handover is written while the folder is still where the CLI's conversation is.
    const writeHandover = vi.fn((from) => writeFileSync(join(from, 'HANDOVER.md'), '# Handover\n'));
    const result = migrateRename({ dir, env: {}, log, writeHandover, now: () => new Date('2026-12-01T10:00:00Z') });

    expect(writeHandover).toHaveBeenCalledWith(folder);
    expect(result.handover).toBe(true);
    expect(result.moved).toEqual([
      'billion/ -> agent007/',
      'billion-agent.json -> agent007-agent.json',
      'billion-tools.json -> agent007-tools.json',
      'billion-charter.md -> agent007-charter.md',
      'billion-turn.json -> agent007-turn.json',
      'billion-hook -> agent007-hook',
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/Renamed Billion to Agent007 in .*billion\/ -> agent007\/.*new conversation that reads HANDOVER\.md/);

    // The agent's folder, its history and memory with it.
    const moved = join(dir, 'agent007');
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(moved, 'STATE.md'), 'utf8')).toContain('bake sale flyer');
    expect(readFileSync(join(moved, 'HANDOVER.md'), 'utf8')).toBe('# Handover\n');
    expect(existsSync(join(moved, '.billion'))).toBe(false);
    expect(readFileSync(join(moved, '.agent007'), 'utf8')).toBe('This folder is Agent007\'s, set up by Agent 007.\n');
    expect(readFileSync(join(moved, 'CLAUDE.md'), 'utf8')).toMatch(/^# Agent007\n\n@CHARTER\.md\n[\s\S]*~\/code/);
    expect(git(moved, 'log', '--format=%s')).toBe('Agent 007: rename Billion to Agent007\nBillion: first run');
    expect(git(moved, 'status', '--porcelain', '--untracked-files=no')).toBe('');
    expect(ensureBillionRepo(moved)).toEqual({ created: false });

    // Saved files under their new names, contents as they were.
    expect(JSON.parse(readFileSync(join(dir, 'agent007-agent.json'), 'utf8')).agent).toBe('codex');
    expect(readFileSync(join(dir, 'agent007-hook', '7007', 'hook.json'), 'utf8')).toBe('{}');
    for (const old of ['billion-agent.json', 'billion-tools.json', 'billion-charter.md', 'billion-turn.json', 'billion-hook']) {
      expect(existsSync(join(dir, old))).toBe(false);
    }
    // The chat thread: every message kept, the agent's now from agent007.
    expect(JSON.parse(readFileSync(join(dir, 'chat.json'), 'utf8'))).toEqual([
      { id: 'm1', at: '2026-11-30T09:01:00.000Z', from: 'owner', via: 'app', text: 'Plan the spring bake sale flyer' },
      { id: 'm2', at: '2026-11-30T09:02:00.000Z', from: 'agent007', text: 'On it: a draft by Thursday.', replyTo: 'm1' },
    ]);
    expect(JSON.parse(readFileSync(join(dir, 'skill-families.json'), 'utf8'))).toEqual({ summaries: { data: 'Data work' }, agent007: ['marketing'] });
    expect(readMap(join(dir, 'skill-families.json')).agent007).toEqual(['marketing']);
    // Untouched: what never named it.
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).repos).toEqual([{ path: '/tmp/made-up-repo' }]);

    // The next start owes the handover once.
    expect(JSON.parse(readFileSync(join(dir, RENAME_STATE_FILE), 'utf8'))).toMatchObject({ at: '2026-12-01T10:00:00.000Z', renamePending: true, handover: true });
    expect(takeRenameStart(dir)).toEqual({ handover: true });
    expect(takeRenameStart(dir)).toBe(null);
  });

  it('does nothing on a second start (already migrated)', () => {
    const { dir } = oldInstall();
    migrateRename({ dir, env: {}, log: () => {}, writeHandover: () => {} });
    takeRenameStart(dir);
    const snapshot = () => Object.fromEntries(['chat.json', 'skill-families.json', RENAME_STATE_FILE, 'agent007/CLAUDE.md', 'agent007/.agent007']
      .map(f => [f, readFileSync(join(dir, f), 'utf8')]));
    const before = snapshot();
    const head = git(join(dir, 'agent007'), 'rev-parse', 'HEAD');
    const log = vi.fn();
    const writeHandover = vi.fn();
    expect(migrateRename({ dir, env: {}, log, writeHandover })).toEqual({ moved: [], notes: [], handover: false, carried: null });
    expect(log).not.toHaveBeenCalled();
    expect(writeHandover).not.toHaveBeenCalled();
    expect(snapshot()).toEqual(before);
    expect(git(join(dir, 'agent007'), 'rev-parse', 'HEAD')).toBe(head);
    expect(takeRenameStart(dir)).toBe(null);
  });

  it('leaves the old name alone where the new one already exists', () => {
    const { dir, folder } = oldInstall();
    mkdirSync(join(dir, 'agent007'));
    writeFileSync(join(dir, 'agent007-agent.json'), JSON.stringify({ agent: 'claude', env: '' }));
    const writeHandover = vi.fn();
    const { moved } = migrateRename({ dir, env: {}, log: () => {}, writeHandover });
    expect(moved).not.toContain('billion/ -> agent007/');
    expect(moved).not.toContain('billion-agent.json -> agent007-agent.json');
    expect(writeHandover).not.toHaveBeenCalled();
    expect(readFileSync(join(folder, '.billion'), 'utf8')).toBe(OLD_MARKER_TEXT);
    expect(JSON.parse(readFileSync(join(dir, 'agent007-agent.json'), 'utf8')).agent).toBe('claude');
  });

  it('keeps a folder AGENT007_DIR or BILLION_DIR points at where it is, renaming only its marker', () => {
    for (const key of ['AGENT007_DIR', 'BILLION_DIR']) {
      const { dir, folder } = oldInstall();
      const writeHandover = vi.fn();
      const result = migrateRename({ dir, env: { [key]: folder }, log: () => {}, writeHandover });
      expect(result.handover).toBe(false);
      expect(writeHandover).not.toHaveBeenCalled();
      expect(existsSync(join(dir, 'agent007'))).toBe(false);
      expect(readFileSync(join(folder, '.agent007'), 'utf8')).toMatch(/Agent007's/);
      expect(readFileSync(join(folder, 'CLAUDE.md'), 'utf8')).toMatch(/^# Agent007\n/);
    }
  });

  it('still moves the folder when the handover cannot be written, and owes none', () => {
    const { dir } = oldInstall();
    const log = vi.fn();
    const result = migrateRename({ dir, env: {}, log, writeHandover: () => { throw new Error('no transcript'); } });
    expect(result.moved).toContain('billion/ -> agent007/');
    expect(result.handover).toBe(false);
    expect(log.mock.calls.map(c => c[0]).join('\n')).toMatch(/could not write HANDOVER\.md.*no transcript/);
    // Still a new conversation told its new name, just without the handover.
    expect(takeRenameStart(dir)).toEqual({ handover: false });
    expect(takeRenameStart(dir)).toBe(null);
  });

  // chmod makes no folder read-only on Windows.
  it.skipIf(process.platform === 'win32')('puts the previous HANDOVER.md back when the folder cannot move', () => {
    const { dir, folder } = oldInstall();
    writeFileSync(join(folder, 'HANDOVER.md'), '# From the last CLI switch\n');
    // The handover is written, then the move fails (as EBUSY would on Windows):
    // a config dir made read-only refuses the rename.
    const log = vi.fn();
    const result = migrateRename({ dir, env: {}, log, writeHandover: (f) => {
      writeFileSync(join(f, 'HANDOVER.md'), '# Rename\n');
      chmodSync(dir, 0o500);
    } });
    chmodSync(dir, 0o700);
    expect(result.moved).not.toContain('billion/ -> agent007/');
    expect(readFileSync(join(folder, 'HANDOVER.md'), 'utf8')).toBe('# From the last CLI switch\n');
    expect(takeRenameStart(dir)).toBe(null);
  });

  it('commits the marker in a folder without CLAUDE.md, and puts the files back when the commit fails', () => {
    const { dir, folder } = oldInstall();
    git(folder, 'rm', '-q', 'CLAUDE.md');
    git(folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'drop rules');
    const failing = vi.fn((cwd, args) => { if (args.includes('commit')) throw new Error('commit refused'); execFileSync('git', args, { cwd, stdio: 'ignore' }); });
    const log = vi.fn();
    migrateRename({ dir, env: {}, log, git: failing });
    const moved = join(dir, 'agent007');
    expect(log.mock.calls.map(c => c[0]).join('\n')).toMatch(/commit refused/);
    expect(readFileSync(join(moved, '.billion'), 'utf8')).toBe(OLD_MARKER_TEXT);
    expect(existsSync(join(moved, '.agent007'))).toBe(false);
    expect(git(moved, 'status', '--porcelain')).toBe('');
    // Next start, with git working: done, and committed.
    expect(migrateRename({ dir, env: {}, log: () => {} }).notes).toContain('its marker .billion is now .agent007');
    expect(git(moved, 'log', '-1', '--format=%s')).toBe('Agent 007: rename Billion to Agent007');
    expect(git(moved, 'status', '--porcelain')).toBe('');
  });

  it('leaves a CLAUDE.md with uncommitted edits alone, and renames a heading with no newline after it', () => {
    const { dir, folder } = oldInstall();
    writeFileSync(join(folder, 'CLAUDE.md'), '# Billion\n\n- A rule the owner has not committed yet\n');
    migrateRename({ dir, env: {}, log: () => {} });
    const moved = join(dir, 'agent007');
    expect(readFileSync(join(moved, 'CLAUDE.md'), 'utf8')).toMatch(/^# Billion\n/);
    expect(git(moved, 'show', 'HEAD:CLAUDE.md')).toMatch(/^# Billion\n/);

    const second = oldInstall();
    writeFileSync(join(second.folder, 'CLAUDE.md'), '# Billion');
    git(second.folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'short');
    migrateRename({ dir: second.dir, env: {}, log: () => {} });
    expect(readFileSync(join(second.dir, 'agent007', 'CLAUDE.md'), 'utf8')).toBe('# Agent007');
  });

  it('logs a chat.json it cannot read and leaves it for the fallback', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'chat.json'), '{ not json');
    const log = vi.fn();
    migrateRename({ dir, env: {}, log });
    expect(readFileSync(join(dir, 'chat.json'), 'utf8')).toBe('{ not json');
    expect(log.mock.calls[0][0]).toMatch(/could not rewrite chat\.json/);
  });
});

describe('the old names, read for one release', () => {
  it('reads a config-dir file or the agent\'s folder under its old name while only that exists', () => {
    const dir = tempDir();
    expect(readablePath(dir, 'agent007-agent.json')).toBe(join(dir, 'agent007-agent.json'));
    expect(defaultAgentDir(dir)).toBe(join(dir, 'agent007'));
    writeFileSync(join(dir, 'billion-agent.json'), '{}');
    mkdirSync(join(dir, 'billion'));
    expect(readablePath(dir, 'agent007-agent.json')).toBe(join(dir, 'billion-agent.json'));
    expect(defaultAgentDir(dir)).toBe(join(dir, 'billion'));
    writeFileSync(join(dir, 'agent007-agent.json'), '{}');
    mkdirSync(join(dir, 'agent007'));
    expect(readablePath(dir, 'agent007-agent.json')).toBe(join(dir, 'agent007-agent.json'));
    expect(defaultAgentDir(dir)).toBe(join(dir, 'agent007'));
  });

  it('takes a chat message from "billion" as from agent007', () => {
    const msgs = [{ id: 'a', from: 'owner' }, { id: 'b', from: 'billion', text: 'hi' }];
    expect(renameChatMessages(msgs)).toEqual([{ id: 'a', from: 'owner' }, { id: 'b', from: 'agent007', text: 'hi' }]);
    const current = [{ id: 'a', from: 'agent007' }];
    expect(renameChatMessages(current)).toBe(current);
  });

  it('takes the old env vars as deprecated aliases, the new name winning', () => {
    expect(envValue({ BILLION_DIR: '/x' }, 'AGENT007_DIR')).toBe('/x');
    expect(envValue({ BILLION_DIR: '/x', AGENT007_DIR: '/y' }, 'AGENT007_DIR')).toBe('/y');
    expect(billionEnabled({ BILLION: '0' })).toBe(false);
    expect(billionEnabled({ BILLION: '0', AGENT007: '1' })).toBe(true);
    expect(autoSwitchOn({ BILLION_AUTO_SWITCH: '0' })).toBe(false);
    const file = join(tempDir(), 'none.json');
    expect(billionAgent({ BILLION_AGENT: 'codex' }, file)).toBe('codex');
    expect(billionAgentWarning({ BILLION_AGENT: 'gemini' })).toMatch(/^BILLION_AGENT=gemini is not claude or codex/);
    expect(deprecatedEnvNotices({})).toEqual([]);
    expect(deprecatedEnvNotices({ BILLION_AGENT: 'codex', BILLION: '1', AGENT007: '1' })).toEqual([
      'BILLION is the old name of AGENT007, which is also set and wins; remove BILLION from your settings.',
      'BILLION_AGENT is now AGENT007_AGENT; it still works for this release, but rename it in your settings.',
    ]);
  });

  it('accepts a folder still marked .billion as the agent\'s', () => {
    const { folder } = oldInstall();
    expect(ensureBillionRepo(folder)).toEqual({ created: false });
  });

  it('answers billion_ready as agent007_ready, for a conversation from before the rename', () => {
    const names = toolsFor({ isBillion: true }).map(t => t.name);
    expect(names).toContain('agent007_ready');
    expect(names).toContain('billion_ready');
    expect(toolsFor({}).map(t => t.name)).not.toContain('billion_ready');
    const callTool = (name, args, ctx) => handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { session: { isBillion: true }, ...ctx }).result;
    const ctx = { billionReady: () => ({ waiting: 2 }) };
    expect(callTool('billion_ready', {}, ctx)).toEqual(callTool('agent007_ready', {}, ctx));
    expect(callTool('billion_ready', {}, ctx).content[0].text).toMatch(/Inbox open\. 2 message/);
  });

  it('starts the first conversation after the move fresh, saying its new name and pointing at HANDOVER.md', () => {
    const cmd = billionCommand({ agent: 'claude', created: false, handover: true, renamed: true, hasConversation: true, dir: '/made/up/agent007' });
    expect(cmd).not.toMatch(/--continue/);
    expect(cmd).toMatch(/You are now called Agent007 \(you were Billion\)/);
    expect(cmd).toMatch(/HANDOVER\.md/);
    const without = billionCommand({ agent: 'claude', created: false, handover: false, renamed: true, hasConversation: false, dir: '/made/up/agent007' });
    expect(without).toMatch(/You are now called Agent007/);
    expect(without).toMatch(/could not be handed over/);
    expect(without).not.toMatch(/HANDOVER\.md/);
    const codex = billionCommand({ agent: 'codex', created: false, handover: true, renamed: true, codexSessionId: '019a0000-0000-7000-8000-000000000000', dir: '/made/up/agent007' });
    expect(codex).not.toMatch(/ resume /);
    expect(codex).toMatch(/You are now called Agent007/);
  });
});
