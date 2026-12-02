// The rename's move of Billion's folder carries its CLI conversation over
// (server/rename-agent007.js carryConversation): the next start resumes the
// same session in the new folder, with no HANDOVER.md. Every CLI home here is
// a made-up one under a temp HOME, so the real ~/.claude and ~/.codex are
// never read or written.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync, utimesSync, realpathSync, symlinkSync } from 'fs';
import { execFileSync } from 'child_process';
import { join } from 'path';
import { tmpdir } from 'os';
import { migrateRename, carryConversation, takeRenameStart, carriedCodexSession, RENAME_STATE_FILE } from '../server/rename-agent007.js';
import { billionCommand } from '../server/billion.js';
import { claudeSessionIdFor, codexSessionIdFor, hasClaudeTranscript } from '../server/agent-transcripts.js';
import { parseCommand } from '../lib/helpers.js';

const OLD_ID = '11111111-1111-4111-8111-111111111111';
const LAST_ID = '22222222-2222-4222-8222-222222222222';
const CODEX_ID = '019a0000-0000-7000-8000-0000000000aa';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
const mangle = (p) => p.replace(/[^A-Za-z0-9]/g, '-');

let home;
beforeEach(() => {
  // The native realpath, as the code and Claude Code itself resolve a folder:
  // on Windows the temp dir is an 8.3 short name (C:\Users\RUNNER~1\...),
  // which only the native call expands to the long name (runneradmin) that
  // Claude Code files the project under. The JS realpathSync keeps RUNNER~1,
  // so the test looked for the copy in a project dir nothing writes.
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'a007-carry-home-')));
  vi.stubEnv('HOME', home);
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, '.claude'));
  vi.stubEnv('CODEX_HOME', join(home, '.codex'));
});
afterEach(() => vi.unstubAllEnvs());

const homes = () => ({ claude: join(home, '.claude'), codex: join(home, '.codex') });

// A config dir as v0.84 left it: Billion's folder, a git repo with its marker.
function oldInstall(agent = 'claude') {
  const dir = join(home, '.agent-007');
  const folder = join(dir, 'billion');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, '.billion'), 'This folder is Billion\'s, set up by Agent 007.\n');
  writeFileSync(join(folder, 'STATE.md'), '# State\n\n- The owner wants the bake sale flyer by Friday.\n');
  git(folder, '-c', 'init.defaultBranch=main', 'init', '-q');
  git(folder, 'add', '-A');
  git(folder, '-c', 'user.name=Billion', '-c', 'user.email=b@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Billion: first run');
  writeFileSync(join(dir, 'billion-agent.json'), JSON.stringify({ agent, env: '', at: '2026-11-30T09:00:00.000Z' }));
  return { dir, folder, newFolder: join(dir, 'agent007') };
}

// Two made-up Claude Code conversations in the old folder, the later one the
// one it was in, plus a subagent's transcript and a session's own folder.
function claudeTranscripts(folder) {
  const project = join(home, '.claude', 'projects', mangle(folder));
  mkdirSync(join(project, LAST_ID, 'subagents'), { recursive: true });
  writeFileSync(join(project, `${OLD_ID}.jsonl`), `${JSON.stringify({ sessionId: OLD_ID, cwd: folder, type: 'user', message: { content: 'Draft the newsletter' } })}\n`);
  writeFileSync(join(project, `${LAST_ID}.jsonl`), `${JSON.stringify({ sessionId: LAST_ID, cwd: folder, type: 'user', message: { content: 'Plan the spring bake sale flyer' } })}\n`);
  writeFileSync(join(project, 'agent-3f2a.jsonl'), '{"isSidechain":true}\n');
  writeFileSync(join(project, LAST_ID, 'subagents', 'agent-3f2a.jsonl'), '{}\n');
  for (const f of [`${OLD_ID}.jsonl`, 'agent-3f2a.jsonl']) utimesSync(join(project, f), new Date('2026-11-20T09:00:00Z'), new Date('2026-11-20T09:00:00Z'));
  utimesSync(join(project, `${LAST_ID}.jsonl`), new Date('2026-11-30T09:05:00Z'), new Date('2026-11-30T09:05:00Z'));
  return project;
}

function codexRollout(cwd, id, when) {
  const day = join(home, '.codex', 'sessions', '2026', '11', '30');
  mkdirSync(day, { recursive: true });
  const file = join(day, `rollout-2026-11-30T09-00-00-${id}.jsonl`);
  writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload: { id, cwd, source: 'cli' } })}\n${JSON.stringify({ type: 'response_item', payload: { text: 'Plan the spring bake sale flyer' } })}\n`);
  utimesSync(file, when, when);
  return file;
}

const snapshot = (dir) => Object.fromEntries(readdirSync(dir, { recursive: true }).sort().map(f => {
  const p = join(dir, f);
  return [f, statSync(p).isFile() ? [readFileSync(p, 'utf8'), statSync(p).mtimeMs] : 'dir'];
}));

describe('the rename carries the CLI conversation over', () => {
  it('Claude Code: copies the transcripts and resumes the same session, with no HANDOVER.md', () => {
    const { dir, folder, newFolder } = oldInstall('claude');
    const oldProject = claudeTranscripts(folder);
    const before = snapshot(oldProject);
    const log = vi.fn();
    const writeHandover = vi.fn();
    const now = () => new Date('2026-12-02T10:00:00Z');
    const result = migrateRename({ dir, env: {}, log, writeHandover, now, carry: (from, to) => carryConversation({ agent: 'claude', from, to, homes: homes(), now }) });

    expect(result.carried).toEqual({ agent: 'claude', sessionId: LAST_ID });
    expect(result.handover).toBe(false);
    expect(writeHandover).not.toHaveBeenCalled();
    expect(existsSync(join(newFolder, 'HANDOVER.md'))).toBe(false);
    expect(log.mock.calls[0][0]).toMatch(/resumes the same conversation \(claude session 22222222-/);

    // Copied, never moved: the old project dir is exactly as it was.
    expect(snapshot(oldProject)).toEqual(before);
    const newProject = join(home, '.claude', 'projects', mangle(newFolder));
    for (const f of [`${OLD_ID}.jsonl`, `${LAST_ID}.jsonl`, 'agent-3f2a.jsonl', join(LAST_ID, 'subagents', 'agent-3f2a.jsonl')]) {
      expect(readFileSync(join(newProject, f), 'utf8')).toBe(readFileSync(join(oldProject, f), 'utf8'));
    }
    // The session it was in is the newest there, so a later --continue agrees.
    expect(claudeSessionIdFor(newFolder, homes())).toBe(LAST_ID);
    expect(hasClaudeTranscript(newFolder, homes())).toBe(true);

    // The next start resumes it by id, told its new name and folder.
    const owed = takeRenameStart(dir);
    expect(owed).toEqual({ resume: { agent: 'claude', sessionId: LAST_ID } });
    const cmd = billionCommand({ agent: 'claude', created: false, movedFrom: folder, hasConversation: true, claudeSessionId: owed.resume.sessionId, dir: newFolder });
    const { args } = parseCommand(cmd);
    expect(args.slice(args.indexOf('--resume'), args.indexOf('--resume') + 2)).toEqual(['--resume', LAST_ID]);
    expect(cmd).not.toContain('--continue');
    expect(args.at(-1)).toMatch(/You are now called Agent007 \(you were Billion\), and your folder moved from .*billion to .*agent007; this is your conversation from before the move, resumed/);
    expect(args.at(-1)).not.toMatch(/HANDOVER|new conversation/);

    // Once: the second start owes nothing and moves nothing.
    expect(takeRenameStart(dir)).toBe(null);
    expect(migrateRename({ dir, env: {}, log: () => {}, writeHandover, carry: () => { throw new Error('not called'); } }))
      .toEqual({ moved: [], notes: [], handover: false, carried: null });
    expect(billionCommand({ agent: 'claude', created: false, hasConversation: true, dir: newFolder })).toContain('--continue');
  });

  it('Codex: resumes the same session by id in the new folder, without copying anything', () => {
    const { dir, folder, newFolder } = oldInstall('codex');
    const rollout = codexRollout(folder, CODEX_ID, new Date('2026-11-30T09:05:00Z'));
    const before = readFileSync(rollout, 'utf8');
    const writeHandover = vi.fn();
    const now = () => new Date('2026-12-02T10:00:00Z');
    const result = migrateRename({ dir, env: {}, log: () => {}, writeHandover, now, carry: (from, to) => carryConversation({ agent: 'codex', from, to, homes: homes(), now }) });

    expect(result.carried).toEqual({ agent: 'codex', sessionId: CODEX_ID });
    expect(writeHandover).not.toHaveBeenCalled();
    expect(existsSync(join(newFolder, 'HANDOVER.md'))).toBe(false);
    expect(readFileSync(rollout, 'utf8')).toBe(before);
    expect(takeRenameStart(dir)).toEqual({ resume: { agent: 'codex', sessionId: CODEX_ID } });

    // Every start resumes it (its rollout still names the old folder) with
    // tui.resume_cwd="current", so Codex does not stop to ask which folder.
    const carried = carriedCodexSession(dir);
    expect(carried).toEqual({ id: CODEX_ID, since: Date.parse('2026-12-02T10:00:00Z') });
    expect(codexSessionIdFor(newFolder, homes(), carried.since)).toBe(null);
    const cmd = billionCommand({ agent: 'codex', created: false, movedFrom: folder, codexSessionId: carried.id, codexMoved: true, dir: newFolder });
    expect(parseCommand(cmd).args.slice(0, 4)).toEqual(['resume', CODEX_ID, '-c', 'tui.resume_cwd="current"']);

    // A conversation begun in the new folder since (a CLI switch, /new) wins.
    const NEWER = '019a0000-0000-7000-8000-0000000000bb';
    codexRollout(newFolder, NEWER, new Date('2026-12-03T10:00:00Z'));
    expect(codexSessionIdFor(newFolder, homes(), carried.since)).toBe(NEWER);
  });

  it('falls back to the handover when the conversation is no longer on disk', () => {
    const { dir, newFolder } = oldInstall('claude');
    const writeHandover = vi.fn((from) => writeFileSync(join(from, 'HANDOVER.md'), '# Handover\n'));
    const log = vi.fn();
    const result = migrateRename({ dir, env: {}, log, writeHandover, carry: (from, to) => carryConversation({ agent: 'claude', from, to, homes: homes() }) });
    expect(result.carried).toBe(null);
    expect(result.handover).toBe(true);
    expect(readFileSync(join(newFolder, 'HANDOVER.md'), 'utf8')).toBe('# Handover\n');
    expect(log.mock.calls[0][0]).toMatch(/new conversation that reads HANDOVER\.md/);
    expect(takeRenameStart(dir)).toEqual({ handover: true });
    expect(carriedCodexSession(dir)).toBe(null);
    expect(existsSync(join(home, '.claude', 'projects'))).toBe(false);
  });

  it('falls back to the handover when carrying fails', () => {
    const { dir } = oldInstall('claude');
    const writeHandover = vi.fn();
    const log = vi.fn();
    const result = migrateRename({ dir, env: {}, log, writeHandover, carry: () => { throw new Error('disk full'); } });
    expect(result.carried).toBe(null);
    expect(writeHandover).toHaveBeenCalled();
    expect(log.mock.calls.map(c => c[0]).join('\n')).toMatch(/could not carry its conversation over.*disk full/);
    expect(JSON.parse(readFileSync(join(dir, RENAME_STATE_FILE), 'utf8'))).toMatchObject({ renamePending: true, handover: true });
  });

  it('leaves a copy already in the new folder alone', () => {
    const { folder, newFolder } = oldInstall('claude');
    claudeTranscripts(folder);
    const newProject = join(home, '.claude', 'projects', mangle(newFolder));
    mkdirSync(newProject, { recursive: true });
    writeFileSync(join(newProject, `${OLD_ID}.jsonl`), '{"kept":true}\n');
    carryConversation({ agent: 'claude', from: folder, to: newFolder, homes: homes() });
    expect(readFileSync(join(newProject, `${OLD_ID}.jsonl`), 'utf8')).toBe('{"kept":true}\n');
    expect(existsSync(join(newProject, `${LAST_ID}.jsonl`))).toBe(true);
  });

  it('copies into the native form of a folder given another way, and into the form given', () => {
    // A link to the home stands in for a form the native realpath rewrites
    // (an 8.3 short name on Windows, /var for /private/var on macOS).
    const { folder, newFolder } = oldInstall('claude');
    claudeTranscripts(folder);
    const alias = join(realpathSync.native(mkdtempSync(join(tmpdir(), 'a007-carry-alias-'))), 'home');
    symlinkSync(home, alias, 'junction');
    const given = (p) => join(alias, p.slice(home.length));
    carryConversation({ agent: 'claude', from: given(folder), to: given(newFolder), homes: homes(), now: () => new Date('2026-12-02T10:00:00Z') });
    for (const form of [newFolder, given(newFolder)]) {
      expect(existsSync(join(home, '.claude', 'projects', mangle(form), `${LAST_ID}.jsonl`))).toBe(true);
    }
    expect(claudeSessionIdFor(given(newFolder), homes())).toBe(LAST_ID);
  });
});

describe('after the carry', () => {
  it('a switch away from Codex hands over the carried conversation, whose rollout names the old folder', async () => {
    const { writeHandover } = await import('../server/billion-handover.js');
    const { folder, newFolder } = oldInstall('codex');
    mkdirSync(newFolder, { recursive: true });
    codexRollout(folder, CODEX_ID, new Date('2026-11-30T09:05:00Z'));
    const none = writeHandover(newFolder, { from: 'codex', to: 'claude', homes: homes(), carried: null });
    expect(none.messages).toBe(0);
    writeHandover(newFolder, { from: 'codex', to: 'claude', homes: homes(), carried: { id: CODEX_ID } });
    expect(readFileSync(join(newFolder, 'HANDOVER.md'), 'utf8')).toContain(`${CODEX_ID}.jsonl`);
  });

  it('a switch or a conversation begun in the new folder ends the carried Codex session', async () => {
    const { endCarriedSession } = await import('../server/rename-agent007.js');
    const { dir, folder } = oldInstall('codex');
    codexRollout(folder, CODEX_ID, new Date('2026-11-30T09:05:00Z'));
    migrateRename({ dir, env: {}, log: () => {}, carry: (from, to) => carryConversation({ agent: 'codex', from, to, homes: homes() }) });
    expect(carriedCodexSession(dir)?.id).toBe(CODEX_ID);
    expect(endCarriedSession(dir)).toBe(true);
    expect(carriedCodexSession(dir)).toBe(null);
    expect(endCarriedSession(dir)).toBe(false);
    expect(JSON.parse(readFileSync(join(dir, RENAME_STATE_FILE), 'utf8')).carried).toMatchObject({ agent: 'codex', sessionId: CODEX_ID });
  });

  it('a retry after a failed folder move refreshes the copy with what the conversation added since', () => {
    const { folder, newFolder } = oldInstall('claude');
    const oldProject = claudeTranscripts(folder);
    carryConversation({ agent: 'claude', from: folder, to: newFolder, homes: homes(), now: () => new Date('2026-12-01T10:00:00Z') });
    // The move failed; the agent ran on in the old folder.
    writeFileSync(join(oldProject, `${LAST_ID}.jsonl`), `${readFileSync(join(oldProject, `${LAST_ID}.jsonl`), 'utf8')}{"type":"user","message":{"content":"later turn"}}\n`);
    utimesSync(join(oldProject, `${LAST_ID}.jsonl`), new Date('2026-12-01T11:00:00Z'), new Date('2026-12-01T11:00:00Z'));
    carryConversation({ agent: 'claude', from: folder, to: newFolder, homes: homes(), now: () => new Date('2026-12-02T10:00:00Z') });
    const copy = join(home, '.claude', 'projects', mangle(newFolder), `${LAST_ID}.jsonl`);
    expect(readFileSync(copy, 'utf8')).toBe(readFileSync(join(oldProject, `${LAST_ID}.jsonl`), 'utf8'));
  });
});
