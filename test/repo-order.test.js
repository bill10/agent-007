// The explorer lists projects by when they last changed, newest first.
import { describe, it, expect, afterAll, afterEach, beforeEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { sortReposByModified, porcelainZPaths } from '../lib/helpers.js';
import { repoModifiedAt, broadcastReposList, reposListMessage } from '../server/git.js';
import { config } from '../server/state.js';
import { removeTempDir } from './temp-dir.js';

const roots = [];
function tempDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}
afterAll(() => { for (const dir of roots) removeTempDir(dir); });

const git = (dir, args, date) => execFileSync('git', ['-C', dir, '-c', 'user.name=demo', '-c', 'user.email=demo@example.com', ...args], {
  env: { ...process.env, ...(date && { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }) },
});
const secs = iso => Date.parse(iso);
const setMtime = (path, iso) => utimesSync(path, new Date(iso), new Date(iso));

describe('sortReposByModified', () => {
  const repo = (slug, modifiedAt, extra = {}) => ({ path: `/demo/${slug}`, slug, exists: true, kind: 'git', modifiedAt, ...extra });

  it('puts the most recently modified first', () => {
    const order = sortReposByModified([repo('lantern', 100), repo('orchard', 300), repo('pebble', 200)]);
    expect(order.map(r => r.slug)).toEqual(['orchard', 'pebble', 'lantern']);
  });

  it('breaks ties by name, ignoring case', () => {
    const order = sortReposByModified([repo('Zephyr', 100), repo('alder', 100), repo('Birch', 100)]);
    expect(order.map(r => r.slug)).toEqual(['alder', 'Birch', 'Zephyr']);
  });

  it('puts a missing project last, even with a time, and one with no time before it', () => {
    const order = sortReposByModified([
      repo('ghost', 999, { exists: false }), repo('untimed', null), repo('fresh', 50),
    ]);
    expect(order.map(r => r.slug)).toEqual(['fresh', 'untimed', 'ghost']);
  });

  it('orders folder projects alongside git ones by the same time', () => {
    const order = sortReposByModified([repo('ledger', 100), repo('photos', 200, { kind: 'folder' })]);
    expect(order.map(r => r.slug)).toEqual(['photos', 'ledger']);
  });

  it('leaves its input alone', () => {
    const input = [repo('a', 1), repo('b', 2)];
    sortReposByModified(input);
    expect(input.map(r => r.slug)).toEqual(['a', 'b']);
  });
});

describe('porcelainZPaths', () => {
  it('lists changed paths and skips a rename source', () => {
    expect(porcelainZPaths(' M a.txt\0R  new.txt\0old.txt\0?? dir/\0!! ignored\0')).toEqual(['a.txt', 'new.txt', 'dir/']);
    expect(porcelainZPaths('')).toEqual([]);
  });
});

describe('repoModifiedAt', () => {
  it('is the newest commit on any local branch of a git project', async () => {
    const repo = tempDir('a007-order-repo-');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'one'], '2024-01-01T00:00:00Z');
    git(repo, ['checkout', '-q', '-b', 'feature']);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'two'], '2024-06-01T00:00:00Z');
    git(repo, ['checkout', '-q', 'main']);
    // Not on the checked-out branch, still counted.
    expect(await repoModifiedAt(repo, 'git')).toBe(secs('2024-06-01T00:00:00Z'));
  });

  it('counts uncommitted work in the checkout and in its worktrees', async () => {
    const repo = tempDir('a007-order-wt-');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'one'], '2024-01-01T00:00:00Z');
    const wt = join(tempDir('a007-order-wtdir-'), 'agent');
    git(repo, ['worktree', 'add', '-q', '-b', 'agent/one', wt]);
    writeFileSync(join(repo, 'draft.md'), 'x');
    setMtime(join(repo, 'draft.md'), '2024-03-01T00:00:00Z');
    expect(await repoModifiedAt(repo, 'git')).toBe(secs('2024-03-01T00:00:00Z'));
    writeFileSync(join(wt, 'notes.md'), 'y');
    setMtime(join(wt, 'notes.md'), '2024-09-01T00:00:00Z');
    expect(await repoModifiedAt(repo, 'git')).toBe(secs('2024-09-01T00:00:00Z'));
  });

  it('is the newest top-level entry of a folder project', async () => {
    const folder = tempDir('a007-order-folder-');
    mkdirSync(join(folder, 'album'));
    writeFileSync(join(folder, 'cover.jpg'), '');
    writeFileSync(join(folder, 'album', 'deep.jpg'), '');
    setMtime(join(folder, 'album', 'deep.jpg'), '2025-01-01T00:00:00Z');   // below the top level: not looked at
    setMtime(join(folder, 'album'), '2023-01-01T00:00:00Z');
    setMtime(join(folder, 'cover.jpg'), '2023-05-01T00:00:00Z');
    setMtime(folder, '2023-02-01T00:00:00Z');
    expect(await repoModifiedAt(folder, 'folder')).toBe(secs('2023-05-01T00:00:00Z'));
  });

  it('is null for a project that is not there', async () => {
    expect(await repoModifiedAt(join(tmpdir(), 'a007-order-missing-xyz'), 'git')).toBeNull();
  });
});

describe('repos-list', () => {
  let reposBefore;
  beforeEach(() => { reposBefore = config.repos; });
  afterEach(() => { config.repos = reposBefore; });

  it('is sent newest first with modifiedAt, a missing project last', async () => {
    const older = tempDir('a007-order-older-');
    execFileSync('git', ['init', '-q', '-b', 'main', older]);
    git(older, ['commit', '-q', '--allow-empty', '-m', 'one'], '2022-01-01T00:00:00Z');
    const newer = tempDir('a007-order-newer-');
    execFileSync('git', ['init', '-q', '-b', 'main', newer]);
    git(newer, ['commit', '-q', '--allow-empty', '-m', 'one'], '2022-08-01T00:00:00Z');
    const missing = join(tmpdir(), 'a007-order-gone-xyz');
    config.repos = [{ path: missing, kind: 'git' }, { path: older, kind: 'git' }, { path: newer, kind: 'git' }];

    const sent = [];
    await broadcastReposList(m => sent.push(m));
    // Sent once at once (no times worked out yet), then with the times.
    expect(sent).toHaveLength(2);
    const repos = sent[1].repos;
    expect(repos.map(r => r.path)).toEqual([newer, older, missing]);
    expect(repos[0].modifiedAt).toBe(secs('2022-08-01T00:00:00Z'));
    expect(repos[2]).toMatchObject({ exists: false, modifiedAt: null });
    // A page connecting later gets the same order without new git calls.
    expect(reposListMessage(null).repos.map(r => r.path)).toEqual([newer, older, missing]);
  });

  it('drops the times of a run that a later run started after', async () => {
    const repo = tempDir('a007-order-race-');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    git(repo, ['commit', '-q', '--allow-empty', '-m', 'one'], '2022-01-01T00:00:00Z');
    config.repos = [{ path: repo, kind: 'git' }];
    const first = [], second = [];
    await Promise.all([
      broadcastReposList(m => first.push(m), { immediate: false }),
      broadcastReposList(m => second.push(m), { immediate: false }),
    ]);
    expect(first).toHaveLength(0);
    expect(second).toHaveLength(1);
    expect(second[0].repos[0].modifiedAt).toBe(secs('2022-01-01T00:00:00Z'));
  });

  it('does not lock the index of a checkout it looks at', async () => {
    const repo = tempDir('a007-order-lock-');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), 'a');
    git(repo, ['add', 'a.txt']);
    git(repo, ['commit', '-q', '-m', 'one'], '2022-01-01T00:00:00Z');
    // Touch the tracked file so a locking status would rewrite the index.
    setMtime(join(repo, 'a.txt'), '2023-01-01T00:00:00Z');
    const before = statSync(join(repo, '.git', 'index')).mtimeMs;
    await repoModifiedAt(repo, 'git');
    expect(statSync(join(repo, '.git', 'index')).mtimeMs).toBe(before);
  });
});
