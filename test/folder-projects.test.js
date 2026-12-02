// A project can be a plain folder, not only a git repo (kind 'folder'): its
// agent works in the folder itself, one at a time, with no worktree, branch,
// diff, merge or pull request.
import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, existsSync, realpathSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { createSession, killSession, sessions } from '../server.js';
import { addRepo, recheckRepoKinds, folderIsGit, repoKind, isFolderProject, folderBusy, removeWorktree } from '../server/git.js';
import { createSessionFromConfig } from '../server/pty.js';
import { addJob, allJobs, deleteJob, noteFolder, repoAtCap, dispatchOnce } from '../server/jobs.js';
import { buildJobPrompt, jobRequiresPr, isLocalJob } from '../lib/jobs.js';
import { config, WORKTREE_DIR } from '../server/state.js';
import { removeTempDir } from './temp-dir.js';

const roots = [];
function tempDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}
// A folder like ~/demo/photos: big files nobody wants in git.
function plainFolder() {
  const dir = join(tempDir('a007-folder-'), 'photos');
  mkdirSync(dir);
  return dir;
}
function gitInit(dir) {
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  execFileSync('git', ['-C', dir, '-c', 'user.name=demo', '-c', 'user.email=demo@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']);
}
const worktreeCount = () => (existsSync(WORKTREE_DIR) ? readdirSync(WORKTREE_DIR).filter(n => !n.startsWith('.')).length : 0);

let reposBefore;
beforeEach(() => { reposBefore = config.repos.slice(); });
afterEach(async () => {
  for (const [id, s] of [...sessions]) if (s.folder || isFolderProject(s.repoPath)) await killSession(id);
  for (const job of allJobs().filter(j => j.title.startsWith('folder test'))) await deleteJob(job.id, null);
  config.repos = reposBefore;
});
afterAll(() => { for (const dir of roots) removeTempDir(dir); });

describe('adding a project', () => {
  it('takes a plain folder as kind "folder" and a repo as kind "git"', async () => {
    const folder = plainFolder();
    const added = await addRepo(folder);
    expect(added).toMatchObject({ ok: true, path: folder, slug: 'photos', kind: 'folder' });
    expect(config.repos.find(r => r.path === folder)).toMatchObject({ kind: 'folder' });
    expect(isFolderProject(folder)).toBe(true);

    const repo = tempDir('a007-folder-repo-');
    gitInit(repo);
    expect(await addRepo(repo)).toMatchObject({ ok: true, kind: 'git' });
    expect(repoKind(repo)).toBe('git');
  });

  it('still refuses a path that is not there, or a file', async () => {
    expect((await addRepo(join(tmpdir(), 'a007-no-such-folder-xyz'))).error).toMatch(/does not exist/);
    expect((await addRepo('relative/photos')).error).toMatch(/absolute/);
  });

  it('refuses a folder too broad to edit in place', async () => {
    expect((await addRepo('/')).error).toMatch(/too broad/);
  });

  it('never reads a git failure as "plain folder": the saved kind stays, a new one is refused', async () => {
    const repo = tempDir('a007-folder-broken-');
    gitInit(repo);
    await addRepo(repo);
    // A broken .git: git fails, but not with "not a git repository".
    removeTempDir(join(repo, '.git'));
    writeFileSync(join(repo, '.git'), 'nonsense\n');
    expect(await folderIsGit(repo)).toBeNull();
    expect(await recheckRepoKinds()).toEqual([]);
    expect(await addRepo(repo)).toMatchObject({ ok: true, kind: 'git' });
    config.repos = config.repos.filter(r => r.path !== repo);
    expect((await addRepo(repo)).error).toMatch(/Could not tell/);
  });

  it('reads a record from before kinds existed as git', () => {
    config.repos.push({ path: '/demo/old-repo' });
    expect(repoKind('/demo/old-repo')).toBe('git');
  });
});

describe('a folder that becomes git', () => {
  it('is a git project after the start-up re-check, and back to a folder if .git goes', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    const sent = [];
    expect(await recheckRepoKinds(m => sent.push(m))).toEqual([]);
    gitInit(folder);
    expect(await recheckRepoKinds(m => sent.push(m))).toEqual([folder]);
    expect(repoKind(folder)).toBe('git');
    expect(sent.find(m => m.type === 'repos-list').repos.find(r => r.path === folder).kind).toBe('git');
    removeTempDir(join(folder, '.git'));
    expect(await recheckRepoKinds()).toEqual([folder]);
    expect(repoKind(folder)).toBe('folder');
  });

  it('is a git project from its next agent when it is git init-ed while the server runs', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    gitInit(folder);
    const { session, error } = await createSession('cat', null, folder, null, null);
    expect(error).toBeUndefined();
    expect(repoKind(folder)).toBe('git');
    expect(session.folder).toBeFalsy();
    expect(session.worktreePath).toBeTruthy();
    expect(session.branchName).toBeTruthy();
    await killSession(session.id, { force: true });
  });
});

describe('an agent in a plain folder', () => {
  it('runs in the folder itself, with no worktree or branch', async () => {
    const folder = plainFolder();
    const before = worktreeCount();
    const { session, error } = await createSession('cat', null, folder, 'ignored-branch', null);
    expect(error).toBeUndefined();
    expect(session).toMatchObject({ folder: true, cwd: folder, repoPath: folder, repoSlug: 'photos', worktreePath: null, branchName: null });
    expect(worktreeCount()).toBe(before);
    // Nothing to keep or clean up on close: the folder stays as it is.
    expect(await removeWorktree(session)).toEqual({ orphaned: false });
    await killSession(session.id);
    expect(existsSync(folder)).toBe(true);
    expect(sessions.has(session.id)).toBe(false);
  });

  it('is the only one: a second start is refused until the first is closed', async () => {
    const folder = plainFolder();
    const first = await createSession('cat', 'Raven', folder, null, null);
    expect(first.error).toBeUndefined();
    expect(folderBusy(folder)).toBe('Raven');

    const second = await createSession('cat', null, folder, null, null);
    expect(second.folderBusy).toBe(true);
    expect(second.error).toMatch(/photos is a plain folder \(no git\), and Raven is already working in it/);

    await killSession(first.session.id);
    expect(folderBusy(folder)).toBeNull();
    const third = await createSession('cat', null, folder, null, null);
    expect(third.error).toBeUndefined();
    expect(third.session.cwd).toBe(folder);
  });

  it('stays a folder agent when it is respawned in place (an account switch, a Restart)', async () => {
    const folder = plainFolder();
    const { session } = await createSession('cat', null, folder, null, null);
    const again = createSessionFromConfig({ ...session, sessionId: session.id, command: 'cat', rotationRestart: true }, () => {});
    expect(again.error).toBeUndefined();
    expect(again.session).toMatchObject({ folder: true, cwd: folder });
    try { again.session.pty.kill(); } catch {}
    clearInterval(again.session.stateCheckInterval);
  });

  it('lets two starts at the same moment through one at a time', async () => {
    const folder = plainFolder();
    const results = await Promise.all([createSession('cat', null, folder, null, null), createSession('cat', null, folder, null, null)]);
    expect(results.filter(r => r.session)).toHaveLength(1);
    expect(results.filter(r => r.folderBusy)).toHaveLength(1);
  });
});

describe('a board card in a plain folder', () => {
  it('needs no PR, is never local, and its prompt names no git steps', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    const { job } = addJob({ title: 'folder test: sort the beach photos', repoPath: folder }, null);
    expect(job.folder).toBe(true);
    expect(jobRequiresPr(job)).toBe(false);
    job.local = true;
    expect(isLocalJob(job)).toBe(false);
    const prompt = buildJobPrompt(job);
    expect(prompt).toMatch(/plain folder, not a git repo/);
    expect(prompt).toMatch(/finish_job/);
    expect(prompt).not.toMatch(/\/ship|git push|worktree on your own branch/);
  });

  it('waits while any agent works in the folder, a hand-started one too', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    expect(repoAtCap(folder)).toBe(false);
    const { session } = await createSession('cat', null, folder, null, null);
    expect(repoAtCap(folder)).toBe(true);
    // The dispatcher's recheck of the agent it just started for the card.
    expect(repoAtCap(folder, { except: session.id })).toBe(false);
    await killSession(session.id);
    expect(repoAtCap(folder)).toBe(false);
  });

  it('drops a spawn that came out the other kind, and sends the card again as its new kind', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    const { job } = addJob({ title: 'folder test: kind flip', repoPath: folder }, null);
    expect(job.folder).toBe(true);
    const killed = [];
    // As if the folder was git init-ed after the card was read: a worktree agent.
    const spawnGit = async () => ({ session: { id: 'flip-1', name: 'Flip', folder: false, worktreePath: '/wt/flip', branchName: 'b', state: 'WORKING', exited: false } });
    const out = await dispatchOnce(spawnGit, null, { killSession: async (id) => { killed.push(id); }, memory: () => null, detectLocal: async () => null });
    expect(out).toEqual([]);
    expect(killed).toEqual(['flip-1']);
    expect(job.state).toBe('todo');
  });

  it('follows the folder when it becomes git', async () => {
    const folder = plainFolder();
    await addRepo(folder);
    const { job } = addJob({ title: 'folder test: tidy', repoPath: folder }, null);
    expect(job.folder).toBe(true);
    gitInit(folder);
    await addRepo(folder);
    expect(noteFolder(job)).toBe(true);
    expect(job.folder).toBe(false);
    expect(jobRequiresPr(job)).toBe(true);
  });
});
