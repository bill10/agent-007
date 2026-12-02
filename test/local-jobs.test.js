// Local jobs: a repo with no GitHub (no remote, a remote elsewhere, gh signed
// out) gets jobs that never push, finish with a summary, and are squash-merged
// into the base here with merge_job. GitHub jobs stay as they were.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { execFileSync } from 'child_process';
import { join } from 'path';
import { config, sessions, orphans } from '../server/state.js';
import {
  isLocalRepo, ghSignInState, remoteHost, dispatchOnce, addJob, allJobs, boardSettings, finishJobForAgent,
  mergeLocalJob, closeJobForAgent, checkPullRequests, checkMergedPullRequests, checkReviewCi, readJobWithDiff, jobsPayload,
} from '../server/jobs.js';
import { createLocalRepo, mergeLocalBranch, localBaseBranch, removeWorktree } from '../server/git.js';
import { moveJob } from '../server/jobs.js';
import { buildJobPrompt, isLocalJob, isLocalMerge } from '../lib/jobs.js';
import { handleMcpMessage } from '../server/mcp.js';
import { removeTempDir } from './temp-dir.js';

const noop = () => {};
const temps = [];
const tempDir = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; };
afterEach(() => { while (temps.length) removeTempDir(temps.pop()); });

const ID = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com'];
const git = (cwd, ...args) => execFileSync('git', [...ID, ...args], { cwd, encoding: 'utf8' }).trim();

// A repo on main with one commit, and a worktree on its own branch with a
// commit of its own: what a local job's worker leaves behind.
function localRepo({ branchFile = 'feature.txt', branchText = 'new feature\n' } = {}) {
  const repo = tempDir('a007-local-');
  git(repo, '-c', 'init.defaultBranch=main', 'init', '-q');
  // Windows runners default core.autocrlf to true, which would check files out
  // with CRLF; these tests read the checkout byte for byte.
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  writeFileSync(join(repo, 'shared.txt'), 'one\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'first');
  const worktree = join(tempDir('a007-local-wt-'), 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'demo/feature', worktree, 'main');
  writeFileSync(join(worktree, branchFile), branchText);
  git(worktree, 'add', '-A');
  git(worktree, 'commit', '-qm', 'add the feature');
  return { repo, worktree, branch: 'demo/feature' };
}

const tip = (repo, ref) => git(repo, 'rev-parse', ref);
const status = (dir) => git(dir, 'status', '--porcelain');

function resetBoard(repos = []) {
  config.repos = repos.map(path => ({ path }));
  config.jobs = [];
  config.jobBoard = null;
  boardSettings();
  sessions.clear();
  orphans.clear();
}

// A local card in Review on that worktree, posted by Agent007.
function reviewCard(r, over = {}) {
  resetBoard([r.repo]);
  const { job } = addJob({ title: 'Add the feature', repoPath: r.repo, postedByBillion: true }, noop);
  Object.assign(job, {
    state: 'review', local: true, localReason: 'no-remote', baseBranch: 'main',
    branchName: r.branch, worktreePath: r.worktree, agentSessionId: null, ...over,
  });
  return job;
}
const BILLION = { id: 'billion', isBillion: true, name: 'Agent007' };

describe('telling a local repo', () => {
  it('a repo with no remote is local', async () => {
    const r = localRepo();
    expect(await isLocalRepo(r.repo)).toEqual({ local: true, reason: 'no-remote' });
  });

  it('a remote not on GitHub is local; github.com with gh signed in is not', async () => {
    const r = localRepo();
    git(r.repo, 'remote', 'add', 'origin', 'git@gitlab.example.com:acme/app.git');
    const signedIn = async () => 'signed-in';
    expect(await isLocalRepo(r.repo, { signIn: signedIn, sshHost: async () => null })).toEqual({ local: true, reason: 'not-github' });
    git(r.repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/app.git');
    expect(await isLocalRepo(r.repo, { signIn: signedIn })).toEqual({ local: false });
  });

  it('github.com with gh signed out is local; gh that cannot tell keeps it a GitHub job', async () => {
    const r = localRepo();
    git(r.repo, 'remote', 'add', 'origin', 'git@github.com:acme/app.git');
    expect(await isLocalRepo(r.repo, { signIn: async () => 'signed-out' })).toEqual({ local: true, reason: 'gh-signed-out' });
    expect(await isLocalRepo(r.repo, { signIn: async () => { throw new Error('timeout'); } })).toBeNull();
  });

  it('an ssh alias for GitHub counts as GitHub; origin wins over other remotes', async () => {
    const r = localRepo();
    git(r.repo, 'remote', 'add', 'backup', 'https://gitlab.example.com/acme/app.git');
    git(r.repo, 'remote', 'add', 'origin', 'git@github.com-work:acme/app.git');
    const sshHost = async (host) => (host === 'github.com-work' ? 'github.com' : null);
    expect(await isLocalRepo(r.repo, { signIn: async () => 'signed-in', sshHost })).toEqual({ local: false });
  });

  it('a GitHub Enterprise remote is GitHub, and gh is asked about that host', async () => {
    const r = localRepo();
    git(r.repo, 'remote', 'add', 'origin', 'git@github.example-corp.com:team/app.git');
    const asked = [];
    expect(await isLocalRepo(r.repo, { signIn: async (host) => { asked.push(host); return 'signed-in'; } })).toEqual({ local: false });
    expect(asked).toEqual(['github.example-corp.com']);
  });

  it('one signed-out account beside a signed-in one is not "signed out" (older gh, text output)', async () => {
    const fail = (stderr) => Object.assign(new Error('exit 1'), { stderr });
    const gh = async (args) => {
      if (args.includes('--json')) throw fail('unknown flag: --json');
      throw fail('github.com\n  ✓ Logged in to github.com account octo (keyring)\n  X Failed to log in to github.com account old (keyring)\n  - The token in keyring is invalid. To re-authenticate, run: gh auth login');
    };
    await expect(ghSignInState({ gh })).rejects.toThrow();
    const out = async (args) => { if (args.includes('--json')) throw fail('unknown flag: --json'); throw fail('You are not logged into any GitHub hosts. To log in, run: gh auth login'); };
    expect(await ghSignInState({ gh: out })).toBe('signed-out');
  });

  it('a folder that is not a repo cannot be told', async () => {
    expect(await isLocalRepo(tempDir('a007-notrepo-'))).toBeNull();
  });

  it('reads gh sign-in from auth status', async () => {
    const gh = (out) => async () => out;
    expect(await ghSignInState({ gh: gh(JSON.stringify({ hosts: { 'github.com': [{ state: 'success', login: 'octo' }] } })) })).toBe('signed-in');
    expect(await ghSignInState({ gh: gh('{"hosts":{}}') })).toBe('signed-out');
    expect(await ghSignInState({ gh: gh(JSON.stringify({ hosts: { 'github.com': [{ state: 'error', error: 'The token in keyring is invalid.' }] } })) })).toBe('signed-out');
    expect(await ghSignInState({ gh: async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); } })).toBe('signed-out');
    await expect(ghSignInState({ gh: gh(JSON.stringify({ hosts: { 'github.com': [{ state: 'timeout' }] } })) })).rejects.toThrow();
  });

  it('takes the host off https, ssh and scp-style URLs, and none off a path', () => {
    expect(remoteHost('https://github.com/a/b.git')).toEqual({ host: 'github.com', ssh: false });
    expect(remoteHost('ssh://git@github.com/a/b.git')).toEqual({ host: 'github.com', ssh: true });
    expect(remoteHost('git@gitlab.com:a/b.git')).toEqual({ host: 'gitlab.com', ssh: true });
    expect(remoteHost('/srv/git/b.git')).toBeNull();
    expect(remoteHost('file:///srv/git/b.git')).toBeNull();
  });
});

describe('the worker prompt', () => {
  const card = (over) => ({ title: 'Fix it', detail: 'Details.', ...over });

  it('a local job that changes code never pushes, never names ship, and reviews its own diff', () => {
    for (const agent of ['claude', 'codex']) {
      const text = buildJobPrompt(card({ agent, local: true, baseBranch: 'main' }));
      expect(text).not.toMatch(/ship/i);
      expect(text).not.toMatch(/git push/);
      expect(text).not.toMatch(/GH_TOKEN|gh auth/);
      expect(text).toMatch(/This is a local job/);
      expect(text).toMatch(/Never push/);
      expect(text).toContain('`git diff main...HEAD`');
      expect(text).toMatch(/code-review/);
      expect(text).toMatch(/finish_job tool .* with a summary and\nno pr_url/);
      expect(text).toMatch(/refuses while\nanything is uncommitted/);
      expect(text).toMatch(/Do not end your turn until you have called finish_job/);
    }
  });

  it('a local job with no pull request drops the push lines too', () => {
    const text = buildJobPrompt(card({ local: true, baseBranch: 'main', requiresPr: false }));
    expect(text).not.toMatch(/git push|ship/);
    expect(text).toMatch(/does not need a pull request/);
  });

  it('a GitHub job is exactly as before', () => {
    const text = buildJobPrompt(card({}));
    expect(text).toContain('Push with `git push -u origin HEAD`.');
    expect(text).toMatch(/run \/ship/);
    expect(text).not.toMatch(/local job/);
    expect(buildJobPrompt(card({ agent: 'codex' }))).toMatch(/run \$ship/);
    // A schedule is never local: its runs are decided at their own dispatch.
    expect(isLocalJob({ type: 'scheduled', schedule: '0 9 * * 1', local: true })).toBe(false);
    expect(isLocalMerge({ local: true, requiresPr: false })).toBe(false);
  });
});

describe('dispatching', () => {
  const fakeCreateSession = (calls) => async (command, name, repoPath, branch, ownerId, meta) => {
    calls.push({ command, meta });
    const session = { id: `s${calls.length}`, name: 'Falcon', branchName: 'demo/x', worktreePath: '/wt/x', state: 'WORKING', exited: false, lastOutputAt: Date.now() };
    sessions.set(session.id, session);
    return { session };
  };

  it('decides local at dispatch: branches from the local base, no GitHub account, local prompt', async () => {
    const r = localRepo();
    resetBoard([r.repo]);
    const { job } = addJob({ title: 'Local work', repoPath: r.repo }, noop);
    const calls = [];
    await dispatchOnce(fakeCreateSession(calls), noop, { detectLocal: async () => ({ local: true, reason: 'no-remote' }) });
    expect(calls[0].meta).toMatchObject({ local: true, startPoint: 'main' });
    expect(calls[0].command).toMatch(/This is a local job/);
    expect(job).toMatchObject({ state: 'in-progress', local: true, localReason: 'no-remote', baseBranch: 'main' });
    expect(jobsPayload().jobs[0].local).toBe(true);
  });

  it('a card repointed while its repo is being checked waits for the next pass', async () => {
    const r = localRepo();
    const other = localRepo();
    resetBoard([r.repo, other.repo]);
    const { job } = addJob({ title: 'Moving', repoPath: r.repo }, noop);
    const calls = [];
    await dispatchOnce(fakeCreateSession(calls), noop, { detectLocal: async () => { job.repoPath = other.repo; return { local: true, reason: 'no-remote' }; } });
    expect(calls).toEqual([]);
    expect(job.state).toBe('todo');
  });

  it('a GitHub repo dispatches as before', async () => {
    const r = localRepo();
    resetBoard([r.repo]);
    const { job } = addJob({ title: 'GitHub work', repoPath: r.repo }, noop);
    const calls = [];
    await dispatchOnce(fakeCreateSession(calls), noop, { detectLocal: async () => ({ local: false }) });
    expect(calls[0].meta).toMatchObject({ local: false, startPoint: null });
    expect(calls[0].command).toContain('git push -u origin HEAD');
    expect(job.local).toBe(false);
  });

  it('gh that cannot tell (null) dispatches a GitHub job', async () => {
    const r = localRepo();
    resetBoard([r.repo]);
    const { job } = addJob({ title: 'Unsure', repoPath: r.repo }, noop);
    const calls = [];
    await dispatchOnce(fakeCreateSession(calls), noop, { detectLocal: async () => null });
    expect(calls[0].command).toContain('git push -u origin HEAD');
    expect(job.local).toBe(false);
  });
});

describe('finish_job on a local job', () => {
  function inProgress(r) {
    const job = reviewCard(r, { state: 'in-progress', agentSessionId: 'w1' });
    const session = { id: 'w1', name: 'Falcon' };
    sessions.set('w1', session);
    return { job, session };
  }

  it('refuses a pr_url, a missing summary, and anything uncommitted; then goes to Review with its diff', async () => {
    const r = localRepo();
    const { job, session } = inProgress(r);
    expect((await finishJobForAgent({ session, prUrl: 'https://github.com/a/b/pull/1', summary: 'x' }, noop)).error).toMatch(/local: no pull request/);
    expect((await finishJobForAgent({ session }, noop)).error).toMatch(/summary/);
    writeFileSync(join(r.worktree, 'scratch.txt'), 'notes\n');
    expect((await finishJobForAgent({ session, summary: 'Done.' }, noop)).error).toMatch(/not committed \(scratch\.txt\)/);
    expect(job.state).toBe('in-progress');
    git(r.worktree, 'add', 'scratch.txt');
    git(r.worktree, 'commit', '-qm', 'notes');
    const done = await finishJobForAgent({ session, summary: 'Added the feature; tested with npm test.' }, noop);
    expect(done.error).toBeUndefined();
    expect(job).toMatchObject({ state: 'review', resultSummary: 'Added the feature; tested with npm test.' });
    expect(job.localDiff).toMatchObject({ ahead: 2, files: 2 });
  });

  it('a second finish_job in Review refreshes the diff line after review fixes', async () => {
    const r = localRepo();
    const { job, session } = inProgress(r);
    await finishJobForAgent({ session, summary: 'Done.' }, noop);
    expect(job.localDiff.ahead).toBe(1);
    writeFileSync(join(r.worktree, 'fix.txt'), 'fix\n');
    git(r.worktree, 'add', 'fix.txt');
    git(r.worktree, 'commit', '-qm', 'review fix');
    await finishJobForAgent({ session, summary: 'Done, with the review fix.' }, noop);
    expect(job.localDiff).toMatchObject({ ahead: 2, files: 2 });
  });

  it('refuses while the worktree is off the job\'s branch', async () => {
    const r = localRepo();
    const { session } = inProgress(r);
    git(r.worktree, 'checkout', '-q', '--detach');
    expect((await finishJobForAgent({ session, summary: 'Done.' }, noop)).error).toMatch(/not on a branch/);
  });
});

describe('merge_job', () => {
  // Everything git would show if a refused merge had touched anything.
  const snapshot = (r) => ({
    main: tip(r.repo, 'main'), branch: tip(r.repo, r.branch),
    repoStatus: status(r.repo), wtStatus: status(r.worktree), head: git(r.repo, 'symbolic-ref', '-q', '--short', 'HEAD'),
  });

  it('squashes the branch onto main with the card title, and files the card as Done', async () => {
    const r = localRepo();
    git(r.worktree, 'commit', '-q', '--allow-empty', '-m', 'second commit');
    const job = reviewCard(r);
    const before = tip(r.repo, 'main');
    const result = await mergeLocalJob({ session: BILLION, id: job.id }, noop);
    expect(result.error).toBeUndefined();
    expect(result).toMatchObject({ base: 'main', ahead: 2 });
    expect(git(r.repo, 'log', '-1', '--format=%s', 'main')).toBe('Add the feature');
    expect(git(r.repo, 'rev-parse', 'main~1')).toBe(before);   // one commit, on top of the old tip
    expect(readFileSync(join(r.repo, 'feature.txt'), 'utf8')).toBe('new feature\n');   // the owner's checkout moved with it
    expect(status(r.repo)).toBe('');
    expect(job).toMatchObject({ state: 'done', mergeCommit: result.commit });
    expect(git(r.repo, 'log', '-1', '--format=%b', 'main')).toMatch(/\(card job-.*, 2 commits\)/);
  });

  it('a checkout with CRLF line endings under core.autocrlf is clean, and merges', async () => {
    const r = localRepo();
    git(r.repo, 'config', 'core.autocrlf', 'true');
    // Check both trees out again as Windows would, with CRLF on disk.
    for (const [dir, file] of [[r.repo, 'shared.txt'], [r.worktree, 'feature.txt']]) {
      writeFileSync(join(dir, file), 'x');
      git(dir, 'checkout', '--', file);
      expect(readFileSync(join(dir, file), 'utf8')).toMatch(/\r\n$/);
    }
    const job = reviewCard(r);
    const result = await mergeLocalJob({ session: BILLION, id: job.id }, noop);
    expect(result.error).toBeUndefined();
    expect(git(r.repo, 'show', 'main:feature.txt')).toBe('new feature');
    expect(status(r.repo)).toBe('');
  });

  it('refuses when the repo\'s own config sets a merge driver or filter, and changes nothing', async () => {
    const r = localRepo();
    git(r.repo, 'config', 'merge.sneaky.driver', 'touch /tmp/never-run-%A');
    const job = reviewCard(r);
    const before = snapshot(r);
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/sets merge\.sneaky\.driver/);
    expect(snapshot(r)).toEqual(before);
    git(r.repo, 'config', '--unset', 'merge.sneaky.driver');
    git(r.repo, 'config', 'filter.x.smudge', 'cat');
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/sets filter\.x\.smudge/);
  });

  it('a merged worktree is removed even when the base is not one the unpushed test knows', async () => {
    const r = localRepo();
    git(r.repo, 'branch', '-m', 'main', 'trunk');
    const job = reviewCard(r, { baseBranch: 'trunk' });
    const tipBefore = tip(r.repo, r.branch);
    const session = { repoPath: r.repo, worktreePath: r.worktree, branchName: r.branch };
    // Without the merge it is kept: its commits are on no base git can name.
    expect((await removeWorktree(session)).orphaned).toBe(true);
    const result = await mergeLocalJob({ session: BILLION, id: job.id }, noop);
    expect(result.error).toBeUndefined();
    // A commit made after the merge is never thrown away.
    writeFileSync(join(r.worktree, 'late.txt'), 'late\n');
    git(r.worktree, 'add', 'late.txt');
    git(r.worktree, 'commit', '-qm', 'late');
    expect((await removeWorktree(session, { landed: { tip: tipBefore } })).orphaned).toBe(true);
    git(r.worktree, 'reset', '-q', '--hard', tipBefore);
    expect((await removeWorktree(session, { landed: { tip: tipBefore } })).orphaned).toBe(false);
    expect(existsSync(r.worktree)).toBe(false);
  });

  it('refuses a conflict with main and changes nothing', async () => {
    const r = localRepo({ branchFile: 'shared.txt', branchText: 'branch version\n' });
    writeFileSync(join(r.repo, 'shared.txt'), 'main version\n');
    git(r.repo, 'commit', '-qam', 'main moved on');
    const job = reviewCard(r);
    const before = snapshot(r);
    const result = await mergeLocalJob({ session: BILLION, id: job.id }, noop);
    expect(result.error).toMatch(/conflicts with main .* in shared\.txt\. Nothing was merged/);
    expect(snapshot(r)).toEqual(before);
    expect(job.state).toBe('review');
  });

  it('refuses when the job\'s worktree has uncommitted changes, and changes nothing', async () => {
    const r = localRepo();
    writeFileSync(join(r.worktree, 'feature.txt'), 'edited after finishing\n');
    const job = reviewCard(r);
    const before = snapshot(r);
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/worktree has changes that are not committed \(feature\.txt\)/);
    expect(snapshot(r)).toEqual(before);
    expect(readFileSync(join(r.worktree, 'feature.txt'), 'utf8')).toBe('edited after finishing\n');
  });

  it('refuses when the owner\'s checkout of main has uncommitted changes, and changes nothing', async () => {
    const r = localRepo();
    writeFileSync(join(r.repo, 'README.md'), '# owner is editing\n');
    const job = reviewCard(r);
    const before = snapshot(r);
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/has main out with changes that are not committed \(README\.md\)/);
    expect(snapshot(r)).toEqual(before);
    expect(readFileSync(join(r.repo, 'README.md'), 'utf8')).toBe('# owner is editing\n');
  });

  it('refuses when the owner\'s checkout is on another branch, and changes nothing', async () => {
    const r = localRepo();
    git(r.repo, 'checkout', '-q', '-b', 'owner/experiment');
    const job = reviewCard(r);
    const before = snapshot(r);
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/is on owner\/experiment, not main/);
    expect(snapshot(r)).toEqual(before);
  });

  it('refuses a GitHub card, a card not in Review, and another poster\'s card', async () => {
    const r = localRepo();
    const job = reviewCard(r, { local: false });
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/not a local job/);
    Object.assign(job, { local: true, prUrl: 'https://github.com/a/b/pull/3' });
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/has a pull request/);
    Object.assign(job, { prUrl: null, state: 'in-progress' });
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop)).error).toMatch(/only a local job in Review/);
    Object.assign(job, { state: 'review', postedByBillion: false });
    expect((await mergeLocalJob({ session: BILLION, id: job.id }, noop))).toMatchObject({ forbidden: true });
    expect((await mergeLocalJob({ session: { id: 'w', name: 'Worker' }, id: job.id }, noop))).toMatchObject({ forbidden: true });
  });

  it('the owner can merge from the board', async () => {
    const r = localRepo();
    const job = reviewCard(r, { postedByBillion: false });
    expect((await mergeLocalJob({ owner: true, id: job.id }, noop)).error).toBeUndefined();
    expect(job.state).toBe('done');
  });

  it('reaches Agent007 as the merge_job MCP tool', async () => {
    const r = localRepo();
    const job = reviewCard(r);
    const reply = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'merge_job', arguments: { id: job.id } } },
      { session: BILLION, mergeJob: ({ id }) => mergeLocalJob({ id, session: BILLION }, noop) },
    );
    expect(reply.result.isError).toBe(false);
    expect(reply.result.content[0].text).toMatch(/merged into main as [0-9a-f]{7}/);
  });
});

describe('reviewing a local job', () => {
  it('read_job shows the branch, its commits ahead of the base and a diff stat', async () => {
    const r = localRepo();
    const job = reviewCard(r);
    const { job: read } = await readJobWithDiff(job.id);
    expect(read).toMatchObject({ local: true, baseBranch: 'main', branchName: r.branch });
    expect(read.localDiff).toMatchObject({ base: 'main', branch: r.branch, ahead: 1, files: 1, insertions: 1 });
    expect(read.localDiff.commits[0]).toMatch(/add the feature$/);
    expect(read.localDiff.stat).toMatch(/feature\.txt/);
    const reply = await handleMcpMessage(
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_job', arguments: { id: job.id } } },
      { session: BILLION, readJob: readJobWithDiff },
    );
    const text = reply.result.content[0].text;
    expect(text).toContain(`git diff main...${r.branch}`);
    expect(text).toMatch(/1 commit\(s\) ahead of main/);
    expect(text).toMatch(/merge_job/);
  });

  it('a local card moved to Review by hand never asks GitHub for a PR', async () => {
    const r = localRepo();
    const job = reviewCard(r, { state: 'in-progress' });
    const asked = [];
    await moveJob(job.id, 'review', noop, { findPr: async (...a) => { asked.push(a); return { pr: { url: 'https://github.com/a/b/pull/9', number: 9 } }; } });
    expect(asked).toEqual([]);
    expect(job.prUrl).toBeFalsy();
  });

  it('send-back works as today and names the kept branch', async () => {
    const r = localRepo();
    const job = reviewCard(r);
    const result = await closeJobForAgent({ session: BILLION, id: job.id, accept: false, note: 'Add a test.' }, noop);
    expect(result.error).toBeUndefined();
    expect(job.state).toBe('todo');
    expect(job.detail).toMatch(/Sent back by Agent007: Add a test\. \(its branch demo\/feature has the last worker's commits\)/);
    expect(job.localDiff).toBeNull();
    expect(tip(r.repo, r.branch)).toBeTruthy();   // the branch is still there
  });

  it('the PR, merge and CI sweeps never ask GitHub about a local job', async () => {
    const r = localRepo();
    const job = reviewCard(r, { state: 'in-progress' });
    const asked = [];
    const ask = async (...args) => { asked.push(args); return { pr: null }; };
    await checkPullRequests(noop, { findPr: ask });
    job.state = 'review';
    job.prNumber = 5;   // even with a stray number, no CI is read
    await checkMergedPullRequests(noop, { findMerged: ask, findClosed: ask, findPr: ask });
    await checkReviewCi(noop, { viewCi: ask, sweep: async () => [] });
    expect(asked).toEqual([]);
  });
});

describe('new repos', () => {
  it('add_repo create makes a local repo on main with a README and a first commit, no remote', async () => {
    const path = join(tempDir('a007-new-'), 'pantry');
    expect(await createLocalRepo(path)).toEqual({ ok: true, path });
    expect(git(path, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    expect(readFileSync(join(path, 'README.md'), 'utf8')).toBe('# pantry\n');
    expect(git(path, 'rev-list', '--count', 'HEAD')).toBe('1');
    expect(git(path, 'remote')).toBe('');
    expect(await localBaseBranch(path)).toBe('main');
    expect(await isLocalRepo(path)).toEqual({ local: true, reason: 'no-remote' });
  });

  it('refuses a folder that already has files in it, and a relative path', async () => {
    const dir = tempDir('a007-full-');
    writeFileSync(join(dir, 'notes.txt'), 'keep me\n');
    expect((await createLocalRepo(dir)).error).toMatch(/not empty/);
    expect(existsSync(join(dir, '.git'))).toBe(false);
    expect((await createLocalRepo('relative/path')).error).toMatch(/absolute/);
  });

  it('merges straight into a fresh repo with nothing configured in it', async () => {
    const path = join(tempDir('a007-new-'), 'fresh');
    await createLocalRepo(path);
    const worktree = join(tempDir('a007-fresh-wt-'), 'wt');
    git(path, 'worktree', 'add', '-q', '-b', 'demo/first', worktree, 'main');
    mkdirSync(join(worktree, 'src'));
    writeFileSync(join(worktree, 'src', 'index.js'), 'export {};\n');
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-qm', 'scaffold');
    const result = await mergeLocalBranch({ repoPath: path, base: 'main', branch: 'demo/first', worktreePath: worktree, message: 'Scaffold the app' });
    expect(result.error).toBeUndefined();
    expect(git(path, 'log', '-1', '--format=%s')).toBe('Scaffold the app');
  });
});
