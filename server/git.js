// Git operations — exec, worktree management, file tree scanning, diffs

import { execFile as execFileCb } from 'child_process';
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'fs';
import { rm } from 'fs/promises';
import { mkdirSync } from 'fs';
import { basename, isAbsolute, join, parse, resolve, sep } from 'path';
import { homedir, tmpdir } from 'os';
import { realpathSync } from 'fs';
import { createHash, randomUUID } from 'crypto';
import {
  config, orphans, sessions, knownConflictKeys,
  codenamePool, cocktailPool, colorCycler,
  GIT_AUTO_TIMEOUT, GIT_USER_TIMEOUT, WORKTREE_DIR,
} from './state.js';
import { saveConfig, syncOrphansToConfig } from './config.js';
import { parseGitStatus, buildFileTree, repoDirName, ptyEnv, sortReposByModified, porcelainZPaths } from '../lib/helpers.js';

// Deleted worktrees wait here, under WORKTREE_DIR, until emptyTrash removes them.
const TRASH_DIR = '.trash';

// --- Git Exec ---
// Repo hooks and core.fsmonitor live in the shared .git, which a worker can write,
// and they run as the server. Switch both off for every server-run git command
// (nothing here relies on a hook). NUL on Windows, where /dev/null is not a path.
export const GIT_SAFE_ARGS = ['-c', `core.hooksPath=${process.platform === 'win32' ? 'NUL' : '/dev/null'}`, '-c', 'core.fsmonitor=false'];

// The server's own env minus its secrets (ptyEnv), so whatever git spawns gets
// what a worker gets.
export function gitEnv(extra) {
  return { ...ptyEnv(process.env), ...extra, LC_ALL: 'C', LANGUAGE: '', GIT_TERMINAL_PROMPT: '0' };
}

export function gitExec(args, opts = {}) {
  const timeout = opts.timeout || GIT_AUTO_TIMEOUT;
  const cwd = opts.cwd;
  // LC_ALL=C so stderr stays English. createWorktree decides whether to retry by
  // matching git's message, and distro git ships translated message catalogs — a
  // non-English operator would otherwise turn every branch collision into a hard
  // spawn failure.
  // GIT_TERMINAL_PROMPT=0 so a command that needs credentials fails fast instead
  // of blocking on a prompt nobody can answer. Only the pre-spawn fetch talks to
  // a network today, but a server must never be one auth prompt away from
  // hanging, so it is set for every git call.
  const env = gitEnv(opts.env);
  return new Promise((resolve, reject) => {
    execFileCb('git', [...GIT_SAFE_ARGS, ...args], { timeout, maxBuffer: opts.maxBuffer || 1024 * 1024, cwd, env }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        err.stdout = stdout;   // merge-tree reports its conflicts there, with exit 1
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

// --- Path Validation ---
// Whether a folder is inside a git work tree. A plain folder is a project too
// (kind 'folder'): its agents work in it directly, with no worktree or branch.
// null when git could not say (no git on PATH, a timeout, a repo it refuses
// as another user's): never read as "plain folder", or a real repo's agents
// would edit its checkout directly.
export const NOT_A_REPO_RE = /not a git repository/i;
export async function folderIsGit(dir) {
  try { await gitExec(['-C', dir, 'rev-parse', '--git-dir']); return true; } catch (err) {
    return NOT_A_REPO_RE.test(String(err?.stderr || '')) ? false : null;
  }
}

function safeRealpath(p) { try { return realpathSync(p); } catch { return p; } }

export async function validateRepoPath(repoPath) {
  if (!repoPath || typeof repoPath !== 'string') return { valid: false, error: 'Path is required' };
  // isAbsolute rather than a leading-slash test: an absolute Windows path is
  // `C:\repo` or `\\server\share`, neither of which starts with a slash, so the
  // old check rejected every path on Windows. The point of the guard is to stop
  // a relative path resolving against the server's own cwd, which isAbsolute
  // enforces on both platforms.
  if (!isAbsolute(repoPath)) return { valid: false, error: 'Path must be absolute' };
  if (!existsSync(repoPath)) return { valid: false, error: 'Directory does not exist' };
  let resolvedPath;
  try { resolvedPath = realpathSync(repoPath); } catch { return { valid: false, error: 'Cannot resolve path' }; }
  try { if (!statSync(resolvedPath).isDirectory()) return { valid: false, error: 'Not a folder' }; } catch { return { valid: false, error: 'Cannot read path' }; }
  const isGit = await folderIsGit(resolvedPath);
  if (isGit === null) {
    // Unclear: keep what the board already knows about it, else refuse.
    const known = (config.repos || []).find(r => r.path === resolvedPath);
    if (known) return { valid: true, resolvedPath, kind: known.kind === 'folder' ? 'folder' : 'git' };
    return { valid: false, error: 'Could not tell whether this folder is a git repository (git failed); try again' };
  }
  if (!isGit) {
    // Agents edit a plain folder in place, so not one that holds everything.
    if (resolvedPath === safeRealpath(homedir()) || resolvedPath === parse(resolvedPath).root) {
      return { valid: false, error: 'That folder is too broad to be a project: pick a folder inside it' };
    }
    return { valid: true, resolvedPath, kind: 'folder' };
  }
  try {
    await gitExec(['-C', resolvedPath, 'rev-parse', 'HEAD']);
  } catch {
    try {
      await gitExec(['-C', resolvedPath, 'commit', '--allow-empty', '-m', 'Initial commit']);
      console.log(`Created initial commit for empty repo: ${resolvedPath}`);
    } catch (err) {
      return { valid: false, error: 'Repository has no commits and could not create one' };
    }
  }
  return { valid: true, resolvedPath, kind: 'git' };
}

// 'git' or 'folder' for a project on the board, as last worked out (addRepo,
// recheckRepoKinds). A record from before kinds existed was always git.
export function repoKind(repoPath) {
  const repo = (config.repos || []).find(r => r.path === repoPath);
  return repo?.kind === 'folder' ? 'folder' : 'git';
}

export function isFolderProject(repoPath) {
  return !!repoPath && repoKind(repoPath) === 'folder';
}

// Plain folders an agent is being started in right now (server.js
// createSession), so two starts at once cannot both pass folderBusy.
export const folderClaims = new Set();

// Agents in a plain folder share its files with no isolation, so only one runs
// there at a time. The name of the one that does (or 'another agent' for one
// still starting), else null.
export function folderBusy(repoPath, { except = null } = {}) {
  if (folderClaims.has(repoPath)) return 'another agent';
  for (const s of sessions.values()) {
    if (s.id !== except && s.folder && s.repoPath === repoPath && (!s.exited || s.accountRotating)) return s.name;
  }
  return null;
}

// At start: a folder that was `git init`-ed since it was added becomes a git
// project, and a repo whose .git went away a plain folder. A missing folder
// keeps the kind it had. Returns the paths whose kind changed.
export async function recheckRepoKinds(broadcast) {
  const changed = [];
  let dirty = false;
  for (const repo of config.repos || []) {
    if (!repo?.path || !existsSync(repo.path)) continue;
    const isGit = await folderIsGit(repo.path);
    if (isGit === null) continue;   // git could not say: keep the saved kind
    const kind = isGit ? 'git' : 'folder';
    if (repoKind(repo.path) !== kind) changed.push(repo.path);
    if (repo.kind !== kind) { repo.kind = kind; dirty = true; }
  }
  if (dirty) {
    saveConfig(broadcast);
    sendReposList(broadcast);
  }
  return changed;
}

// --- Repo Management ---

// How long to wait for the pre-spawn fetch. Longer than GIT_AUTO_TIMEOUT because
// this one talks to the network, but bounded: a slow or unreachable remote must
// delay a spawn, never block it. On timeout we fall back to local refs.
//
// This sits inside the spawn path, so it has to fit the client's spawn budget
// (see the spawn-form timeout in public/app.js) with room left for the worktree
// add and the PTY spawn. Raise one without the other and a slow fetch makes the
// UI report a timeout for a spawn that is still on its way to succeeding.
const FETCH_TIMEOUT = 10000;

// Whether any of the repo's remotes points at GitHub: github.com, or a GitHub
// Enterprise host with "github" in its name. A PR job in a repo without one can
// never open its pull request. null when git itself could not answer.
// ponytail: matches on the URL text; a GHE host named otherwise reads as none.
export async function hasGithubRemote(repoPath) {
  try {
    return /github/i.test(await gitExec(['-C', repoPath, 'remote', '-v']));
  } catch {
    return null;
  }
}

// Whether the repo has a remote named origin. Ask before `fetch origin` or
// `ls-remote origin`: without one, git reads "origin" as a local path and
// spawns `git-upload-pack 'origin'` through sh just to fail. That is a wasted
// process everywhere, and on Windows it starts the MSYS runtime each time,
// which on CI runners can hang ~10s per spawn and break for every later sh.
async function hasOrigin(repoPath) {
  try {
    await gitExec(['-C', repoPath, 'config', '--get', 'remote.origin.url']);
    return true;
  } catch {
    return false;
  }
}

// The repo's base branch, by name (no `origin/` prefix). Asks the remote's own
// HEAD first, so a repo whose default is `develop` or `trunk` is handled without
// a hardcoded list; falls back to the two common names, then null.
export async function resolveBaseBranch(repoPath) {
  try {
    const ref = await gitExec(['-C', repoPath, 'symbolic-ref', 'refs/remotes/origin/HEAD']);
    const name = ref.trim().replace('refs/remotes/origin/', '');
    if (name) return name;
  } catch (_) {}
  for (const candidate of ['main', 'master']) {
    try {
      await gitExec(['-C', repoPath, 'rev-parse', '--verify', candidate]);
      return candidate;
    } catch (_) {}
  }
  return null;
}

// What a new agent's branch should start FROM.
//
// `worktree add -b <name>` with no start-point uses HEAD of the main checkout —
// whatever the user happens to have checked out there. That is wrong twice over:
// a local base branch that has fallen behind silently starts the agent on
// superseded code, and a user sitting on an unrelated feature branch hands the
// agent that branch's half-finished work, which then rides along in its PR.
//
// So: refresh the remote refs, then branch from `origin/<base>` — what a person
// does by hand with `git fetch && git checkout -b feature origin/main`.
//
// Every step degrades instead of failing. No network, no remote, or a repo that
// has never been pushed falls back to the local base branch, and a repo with
// neither falls back to null, which means "use HEAD" — the old behaviour, which
// is still correct for a brand-new repo with a single branch.
async function resolveStartPoint(repoPath, explicit) {
  // An explicitly requested start-point is the user's call, but it arrives from
  // a WebSocket message and lands in a git argument list, so it is checked
  // twice before use.
  //
  // A leading dash is refused outright: `worktree add <path> -b <name> --detach`
  // parses that as an OPTION, not a commit-ish (git says "options '-b', '-B',
  // and '--detach' cannot be used together"), and a `--` delimiter does not
  // protect this position. No legitimate value is affected — a git ref name
  // cannot begin with a dash.
  //
  // Then it must actually resolve. Without that a typo fails later inside
  // `worktree add` with a message about a branch the user never typed; here it
  // fails immediately, naming what they asked for.
  if (explicit) {
    if (explicit.startsWith('-')) {
      return { error: `Invalid start point "${explicit}" — a branch, tag or commit cannot start with "-"` };
    }
    try {
      await gitExec(['-C', repoPath, 'rev-parse', '--verify', '--quiet', `${explicit}^{commit}`]);
    } catch (_) {
      return { error: `Start point "${explicit}" not found in this repository` };
    }
    return { ref: explicit };
  }

  try {
    if (await hasOrigin(repoPath)) await gitExec(['-C', repoPath, 'fetch', 'origin', '--quiet'], { timeout: FETCH_TIMEOUT });
  } catch (_) {
    // Offline, no remote, or auth prompt suppressed. Local refs may be stale,
    // which is still better than HEAD of an unrelated branch.
  }

  const base = await resolveBaseBranch(repoPath);
  if (!base) return { ref: null };
  for (const ref of [`origin/${base}`, base]) {
    try {
      await gitExec(['-C', repoPath, 'rev-parse', '--verify', ref]);
      return { ref };
    } catch (_) {}
  }
  return { ref: null };
}

// --- Local jobs ---
//
// A job whose repo has no GitHub (server/jobs.js isLocalRepo) never pushes and
// never opens a pull request: its worker commits on its branch, and the branch
// is squash-merged into the base here, in the owner's checkout (merge_job).

// A local job's base: the repo's own default branch, never a remote's, since
// nothing is fetched. origin's default by name when there is a local branch of
// it, else main or master, else the branch the checkout has out. null for a
// repo with no commits.
export async function localBaseBranch(repoPath) {
  const has = async (b) => {
    try { await gitExec(['-C', repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${b}^{commit}`]); return true; } catch { return false; }
  };
  let named = null;
  try { named = (await gitExec(['-C', repoPath, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).trim().replace(/^origin\//, ''); } catch {}
  for (const b of [named, 'main', 'master']) if (b && !b.startsWith('-') && await has(b)) return b;
  const head = await currentBranch(repoPath);
  return head && !head.startsWith('-') && await has(head) ? head : null;
}

// The branch a checkout has out, or null (detached, or not a repo).
export async function currentBranch(dir) {
  try { return (await gitExec(['-C', dir, 'symbolic-ref', '--short', '-q', 'HEAD'])).trim() || null; } catch { return null; }
}

// Paths with changes not committed in a checkout: tracked ones, and new files
// unless untracked is false (.gitignore'd ones never count). null when git
// cannot say, which every caller treats as "not clean".
export async function uncommittedFiles(dir, { untracked = true } = {}) {
  try {
    const out = await gitExec(['-C', dir, 'status', '--porcelain=v1', '-z', `--untracked-files=${untracked ? 'normal' : 'no'}`]);
    const parts = out.split('\0');
    const files = [];
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (!entry) continue;
      files.push(entry.slice(3));
      if (entry[0] === 'R' || entry[0] === 'C') i++;   // -z puts a rename's old path next
    }
    return files;
  } catch { return null; }
}

const listFiles = (files, max = 5) => (files.length > max ? `${files.slice(0, max).join(', ')} and ${files.length - max} more` : files.join(', '));

// A local branch against its base, for the card and read_job: how many commits
// it is ahead, their subjects (newest first, up to 30), the diff stat and its
// totals. null when either branch is missing or git fails.
export async function localBranchDiff({ repoPath, base, branch }) {
  if (!repoPath || !base || !branch || base.startsWith('-') || branch.startsWith('-')) return null;
  const run = (args) => gitExec(['-C', repoPath, ...args]);
  try {
    const range = `refs/heads/${base}..refs/heads/${branch}`;
    const ahead = parseInt((await run(['rev-list', '--count', range])).trim(), 10);
    const commits = (await run(['log', '--oneline', '--no-decorate', '--no-color', '-n', '30', range])).split('\n').filter(Boolean);
    const three = `refs/heads/${base}...refs/heads/${branch}`;
    const lines = (await run(['diff', '--stat=100', '--no-color', three])).trimEnd().split('\n').filter(Boolean);
    const short = (await run(['diff', '--shortstat', three])).trim();
    const num = (re) => Number((re.exec(short) || [])[1] || 0);
    return {
      base, branch,
      ahead: Number.isFinite(ahead) ? ahead : 0,
      commits,
      stat: (lines.length > 60 ? [...lines.slice(0, 59), `… and ${lines.length - 60} more files`, lines.at(-1)] : lines).join('\n'),
      files: num(/(\d+) files? changed/),
      insertions: num(/(\d+) insertions?\(\+\)/),
      deletions: num(/(\d+) deletions?\(-\)/),
    };
  } catch { return null; }
}

// Fallback identity for a commit the board makes in a repo with no user.name
// or user.email set anywhere, so the merge is not refused for that alone.
async function commitIdentityEnv(repoPath) {
  const cfg = async (key) => { try { return (await gitExec(['-C', repoPath, 'config', key])).trim(); } catch { return ''; } };
  const env = {};
  if (!await cfg('user.name')) Object.assign(env, { GIT_AUTHOR_NAME: 'Agent 007', GIT_COMMITTER_NAME: 'Agent 007' });
  if (!await cfg('user.email')) Object.assign(env, { GIT_AUTHOR_EMAIL: 'agent-007@localhost', GIT_COMMITTER_EMAIL: 'agent-007@localhost' });
  return env;
}

// A local job's branch squashed onto its base in the owner's checkout (the
// repo's own folder), as one commit with `message` as its subject.
//
// It refuses, and changes nothing, when: the base or the branch is gone; the
// job's worktree has changes not committed (new files included: only what is
// committed is merged); the branch has nothing the base lacks; the branch
// conflicts with the base; the owner's checkout is on another branch, has
// tracked changes not committed, or is in the middle of a merge. Never
// stashes, resets, discards or forces: the commit is built off to the side
// (merge-tree, commit-tree) and the checkout only fast-forwards to it, which
// git itself refuses if the base moved meanwhile or a file is in the way.
//
// The merge and the checkout run no program a worker could have set up: a
// worker can write the repo's own .git/config, and a custom merge driver or
// filter named there (picked by the branch's .gitattributes) would run as the
// server. So any merge driver or filter set in the repo's own config (local
// or worktree scope; the owner's global and system config are theirs) refuses.
// body: a string, or (ahead) => string for the commit's second paragraph.
// Returns { commit, short, ahead, base, tip } or { error }.
export async function mergeLocalBranch({ repoPath, base, branch, worktreePath, message, body }) {
  const nothing = 'Nothing was merged.';
  if (!base || !branch || base.startsWith('-') || branch.startsWith('-')) return { error: `This job has no branch to merge. ${nothing}` };
  const at = async (ref, cwd = repoPath) => {
    try { return (await gitExec(['-C', cwd, 'rev-parse', '--verify', '--quiet', ref])).trim() || null; } catch { return null; }
  };
  const baseTip = await at(`refs/heads/${base}^{commit}`);
  const tip = await at(`refs/heads/${branch}^{commit}`);
  if (!baseTip) return { error: `The base branch ${base} is gone from ${repoPath}. ${nothing}` };
  if (!tip) return { error: `The job's branch ${branch} is gone from ${repoPath}. ${nothing}` };

  if (worktreePath && existsSync(worktreePath)) {
    const dirty = await uncommittedFiles(worktreePath);
    if (dirty === null) return { error: `git could not read the job's worktree at ${worktreePath}. ${nothing}` };
    if (dirty.length) {
      return { error: `The job's worktree has changes that are not committed (${listFiles(dirty)}). ${nothing} Send it back (close_job accept: false) so a worker commits or drops them.` };
    }
    // The worktree's HEAD is the work; a branch ref behind it would merge less.
    if (await at('HEAD', worktreePath) !== tip) {
      return { error: `The job's worktree is not at the tip of ${branch} (a detached HEAD, or commits on another branch). ${nothing} Send it back so a worker puts its commits on ${branch}.` };
    }
  }

  let ahead = 0;
  try { ahead = parseInt((await gitExec(['-C', repoPath, 'rev-list', '--count', `${baseTip}..${tip}`])).trim(), 10) || 0; } catch {}
  if (!ahead) return { error: `${branch} has no commits that ${base} lacks. ${nothing} If that is the right result, close_job accept: true files it.` };

  const programs = await repoMergePrograms(repoPath);
  if (programs === null) return { error: `git could not read ${repoPath}'s config. ${nothing}` };
  if (programs.length) {
    return { error: `The repo's own git config sets ${listFiles(programs)}, which a merge would run. ${nothing} Ask the owner to check those settings in ${repoPath}/.git/config (a worker can write that file) and merge by hand.` };
  }

  let tree;
  try {
    tree = (await gitExec(['-C', repoPath, 'merge-tree', '--write-tree', '--name-only', '--no-messages', baseTip, tip])).split('\n')[0].trim();
  } catch (err) {
    if (/usage: git merge-tree|unknown option.*write-tree/i.test(String(err.stderr || ''))) {
      return { error: `merge_job needs Git 2.38 or later (git merge-tree --write-tree), and this machine's git is older. ${nothing} Update git, or merge ${branch} into ${base} by hand.` };
    }
    if (err.code === 1 && err.stdout) {
      const files = [...new Set(String(err.stdout).split('\n').slice(1).map(l => l.trim()).filter(Boolean))];
      return { error: `${branch} conflicts with ${base} (${base} has moved on since the job began) in ${listFiles(files, 8)}. ${nothing} Send it back (close_job accept: false) asking for the work on top of the current ${base}, with the conflicts resolved.`, conflict: files };
    }
    return { error: `git could not merge it: ${String(err.stderr || err.message).trim().slice(0, 300)}. ${nothing}` };
  }
  if (tree === await at(`${baseTip}^{tree}`)) return { error: `${base} already has every change on ${branch}. ${nothing} close_job accept: true files it.` };

  // The owner's checkout: it fast-forwards with its files, so it must have the
  // base out and nothing of the owner's in the way.
  const head = await currentBranch(repoPath);
  if (head !== base) {
    return { error: `The checkout at ${repoPath} is on ${head || 'a detached HEAD'}, not ${base}. ${nothing} Ask the owner to check out ${base} there first; never switch it yourself.` };
  }
  const dirty = await uncommittedFiles(repoPath, { untracked: false });
  if (dirty === null) return { error: `git could not read the checkout at ${repoPath}. ${nothing}` };
  if (dirty.length) {
    return { error: `The checkout at ${repoPath} has ${base} out with changes that are not committed (${listFiles(dirty)}). ${nothing} Ask the owner to commit or put those aside first; never discard them yourself.` };
  }
  for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    if (await at(marker)) return { error: `The checkout at ${repoPath} is in the middle of a ${marker.split('_')[0].toLowerCase().replace('cherry', 'cherry-pick')}. ${nothing} Ask the owner to finish or abort it first.` };
  }

  let commit;
  try {
    const args = ['-C', repoPath, 'commit-tree', tree, '-p', baseTip, '-m', message];
    const text = typeof body === 'function' ? body(ahead) : body;
    if (text) args.push('-m', text);
    commit = (await gitExec(args, { env: await commitIdentityEnv(repoPath) })).trim();
  } catch (err) {
    return { error: `git could not make the merge commit: ${String(err.stderr || err.message).trim().slice(0, 300)}. ${nothing}` };
  }
  try {
    await gitExec(['-C', repoPath, 'merge', '--ff-only', '--quiet', commit], { timeout: GIT_USER_TIMEOUT });
  } catch (err) {
    return { error: `${base} could not be moved to the merge (it may have moved meanwhile, or a new file in ${repoPath} is in the way): ${String(err.stderr || err.message).trim().slice(0, 300)}. ${nothing} Try merge_job again.` };
  }
  return { commit, short: commit.slice(0, 7), ahead, base, tip };
}

// Merge drivers and filters set in the repo's own config (local or worktree
// scope), as "merge.x.driver" names; null when git cannot read the config.
async function repoMergePrograms(repoPath) {
  try {
    const out = await gitExec(['-C', repoPath, 'config', '--show-scope', '--get-regexp', '^(merge\\..+\\.driver|filter\\..+\\.(clean|smudge|process))$']);
    return out.split('\n').filter(Boolean).map(line => line.split(/\s+/))
      .filter(([scope]) => scope === 'local' || scope === 'worktree').map(([, key]) => key);
  } catch (err) {
    return err.code === 1 ? [] : null;   // exit 1: no such setting
  }
}

// A brand-new local repo for add_repo's create: the folder (absent or empty),
// `git init` on main, a README and a first commit. No remote: one is added
// only if the owner wants the project on GitHub.
export async function createLocalRepo(repoPath) {
  if (!repoPath || typeof repoPath !== 'string' || !isAbsolute(repoPath)) return { error: 'Path must be absolute' };
  if (existsSync(repoPath)) {
    let entries;
    try { entries = readdirSync(repoPath); } catch { return { error: `${repoPath} exists and is not a folder` }; }
    if (entries.length) return { error: `${repoPath} already exists and is not empty. To put an existing repo on the board, call add_repo without create.` };
  }
  try {
    mkdirSync(repoPath, { recursive: true });
    await gitExec(['init', '--quiet', '-b', 'main', repoPath]);
    writeFileSync(join(repoPath, 'README.md'), `# ${basename(repoPath)}\n`);
    await gitExec(['-C', repoPath, 'add', 'README.md']);
    await gitExec(['-C', repoPath, 'commit', '--quiet', '-m', 'Initial commit'], { env: await commitIdentityEnv(repoPath) });
  } catch (err) {
    return { error: `Could not create the repo at ${repoPath}: ${String(err.stderr || err.message).trim().slice(0, 300)}` };
  }
  return { ok: true, path: repoPath };
}

// The `${gitUser}` half of every branch this app creates, e.g. `bill/vesper`.
// Falls back to `agent` when the repo has no user.name configured.
async function branchPrefix(repoPath) {
  try {
    const name = (await gitExec(['-C', repoPath, 'config', 'user.name'])).trim().toLowerCase().replace(/\s+/g, '-');
    // An UNSET user.name exits non-zero and lands in the catch, but one set to
    // the empty string exits 0 with empty output. Without this the prefix is
    // '', every candidate becomes `/vesper`, and git rejects all of them
    // ("not a valid branch name") — so every spawn in that repo fails after
    // walking the whole pool.
    return name || 'agent';
  } catch (_) {
    return 'agent';
  }
}

export async function addRepo(repoPath, broadcast) {
  const validation = await validateRepoPath(repoPath);
  if (!validation.valid) return { error: validation.error };
  const resolved = validation.resolvedPath;
  const kind = validation.kind;
  const existing = config.repos.find(r => r.path === resolved);
  if (existing) {
    // Worked out again on every add (each spawn passes through here), so a
    // folder `git init`-ed while the server runs is a repo from its next agent.
    if (existing.kind !== kind) {
      existing.kind = kind;
      saveConfig(broadcast);
      sendReposList(broadcast);
    }
    return { ok: true, path: resolved, slug: basename(resolved), kind };
  }
  config.repos.push({ path: resolved, kind, addedAt: new Date().toISOString() });
  saveConfig(broadcast);
  sendReposList(broadcast);
  return { ok: true, path: resolved, slug: basename(resolved), kind };
}

export function removeRepo(repoPath, broadcast) {
  config.repos = config.repos.filter(r => r.path !== repoPath);
  saveConfig(broadcast);
  sendReposList(broadcast);
}

// --- Project order: last modified, newest first ---
// The explorer lists projects by when they last changed. Worked out only when
// the list is already being sent (a repo added or removed, an agent started or
// stopped, a commit noticed), never on a timer of its own.
const modifiedCache = new Map();   // repo path -> ms since epoch, or null

const lstatMs = p => { try { return lstatSync(p).mtimeMs; } catch { return null; } };
const newest = times => times.reduce((max, t) => (Number.isFinite(t) && (max === null || t > max) ? t : max), null);

// Caps keep a huge checkout cheap: uncommitted work is a tiebreaker, not the
// main signal, so a sample of it is enough.
const MAX_WORKTREES_STAT = 30;
const MAX_CHANGED_FILES_STAT = 300;
// Room for a checkout with thousands of untracked files: past this the call
// fails and that worktree's uncommitted work is not counted.
const STATUS_MAX_BUFFER = 16 * 1024 * 1024;

// The newest of: a commit on any local branch (agents' worktree branches
// included), and the mtime of a changed file in the main checkout or any
// worktree. A folder project: the newest of its top-level entries (and the
// folder itself, which a deletion touches). Missing: null.
export async function repoModifiedAt(repoPath, kind) {
  if (!existsSync(repoPath)) return null;
  if (kind === 'folder') {
    let names = [];
    try { names = readdirSync(repoPath); } catch {}
    return newest([lstatMs(repoPath), ...names.map(n => lstatMs(join(repoPath, n)))]);
  }
  const times = [];
  // No optional locks: a plain `git status` takes index.lock to refresh the
  // index, which would make an agent's own `git add` or commit fail mid-run.
  const quiet = { env: { GIT_OPTIONAL_LOCKS: '0' } };
  try {
    const out = await gitExec(['-C', repoPath, 'for-each-ref', '--sort=-committerdate', '--count=1', '--format=%(committerdate:unix)', 'refs/heads'], quiet);
    const secs = parseInt(out.trim(), 10);
    if (Number.isFinite(secs)) times.push(secs * 1000);
  } catch {}
  let trees = [repoPath];
  try {
    const out = await gitExec(['-C', repoPath, 'worktree', 'list', '--porcelain'], quiet);
    trees = out.split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9)).filter(p => existsSync(p));
  } catch {}
  for (const tree of trees.slice(0, MAX_WORKTREES_STAT)) {
    try {
      const out = await gitExec(['-C', tree, 'status', '--porcelain=v1', '-z', '--untracked-files=normal'], { ...quiet, maxBuffer: STATUS_MAX_BUFFER });
      for (const file of porcelainZPaths(out).slice(0, MAX_CHANGED_FILES_STAT)) times.push(lstatMs(join(tree, file)));
    } catch {}
  }
  return newest(times);
}

function reposPayload() {
  return sortReposByModified((config.repos || []).map(r => ({
    path: r.path,
    slug: basename(r.path),
    exists: existsSync(r.path),
    kind: r.kind === 'folder' ? 'folder' : 'git',
    modifiedAt: modifiedCache.get(r.path) ?? null,
  })));
}

// What a newly connected page is sent: the times last worked out, so it needs
// no git call. A project not yet timed (the first page after a start) has its
// time worked out and broadcast straight after.
export function reposListMessage(broadcast) {
  if (broadcast && (config.repos || []).some(r => !modifiedCache.has(r.path))) refreshReposList(broadcast);
  return { type: 'repos-list', repos: reposPayload() };
}

// Sends the list at once with the times last worked out (so an add or a
// removal shows straight away, and its caller never waits on git), then works
// the times out again and sends the list once more. `immediate: false` skips
// the first send. The returned promise settles after the second send.
let reposListRun = 0;
export async function broadcastReposList(broadcast, { immediate = true } = {}) {
  if (!broadcast) return;
  if (immediate) broadcast({ type: 'repos-list', repos: reposPayload() });
  const run = ++reposListRun;
  const repos = [...(config.repos || [])];
  const times = await Promise.all(repos.map(r => repoModifiedAt(r.path, r.kind === 'folder' ? 'folder' : 'git')));
  // A run that started earlier but finished later holds older times.
  if (run !== reposListRun) return;
  modifiedCache.clear();
  repos.forEach((r, i) => modifiedCache.set(r.path, times[i]));
  broadcast({ type: 'repos-list', repos: reposPayload() });
}

function sendReposList(broadcast) {
  broadcastReposList(broadcast).catch(err => console.error('Project list refresh failed:', err.message));
}

// Agent start/stop and commits come in bursts (a board dispatching several
// workers, an agent committing then pushing), so they share one refresh.
const REPOS_REFRESH_DELAY_MS = 1000;
let reposRefreshTimer = null;
export function refreshReposList(broadcast) {
  if (!broadcast || reposRefreshTimer) return;
  reposRefreshTimer = setTimeout(() => {
    reposRefreshTimer = null;
    broadcastReposList(broadcast, { immediate: false }).catch(err => console.error('Project list refresh failed:', err.message));
  }, REPOS_REFRESH_DELAY_MS);
  reposRefreshTimer.unref?.();
}

// --- Worktree Management ---
// Only a BRANCH collision is worth retrying under a different cocktail. The
// worktree-dir collision (`fatal: '<path>' already exists`) also contains the
// words "already exists" but no other name can fix it, so matching the looser
// substring would walk the entire pool for nothing.
//
// Two messages, because git checks the branch then locks the ref: the common one
// comes from the existence check, and the second from losing the lock race after
// passing that check. Both mean the same thing — the name is taken, try another.
const BRANCH_EXISTS_RE = /a branch named .* already exists|cannot lock ref '[^']*': reference already exists/;

// Branch names that exist on the remote. Needed because a finished job deletes
// its LOCAL branch but deliberately leaves the remote one alone — that is the
// open PR. So `worktree add -b` will happily hand out a name whose remote
// counterpart still exists, and the new agent's first `git push -u` then fails
// non-fast-forward (or, worse, force-pushes over someone's open PR).
//
// Best-effort: on a timeout, no remote, or no network this returns null and the
// caller uses a fresh random name and still checks local collisions atomically.
async function remoteBranchNames(repoPath) {
  if (!await hasOrigin(repoPath)) return null;
  try {
    const out = await gitExec(['-C', repoPath, 'ls-remote', '--heads', 'origin']);
    const names = new Set();
    for (const line of out.split('\n')) {
      const match = line.match(/refs\/heads\/(.+)$/);
      if (match) names.add(match[1].trim());
    }
    return names;
  } catch {
    return null;
  }
}

// `git worktree add` is not safe to run twice at once in one repo: each run
// reads every .git/worktrees/<name>/ entry, and trips over the other's
// half-written one ("fatal: failed to read .git/worktrees/agent1/commondir").
// Windows' slower file writes make that window wide enough to hit on a board
// that dispatches several jobs into one repo. So adds into one repo take turns;
// different repos still run in parallel. Turns are per git common dir, not per
// path: a repo reached by two paths (a symlink, or registered through one of
// its own linked worktrees) shares one .git/worktrees/.
// ponytail: in-process only; a `git worktree add` run from outside the server can still collide.
const worktreeAddTurns = new Map();
const commonDirs = new Map();
async function gitCommonDir(repoPath) {
  if (!commonDirs.has(repoPath)) {
    try {
      const dir = (await gitExec(['-C', repoPath, 'rev-parse', '--git-common-dir'])).trim();
      commonDirs.set(repoPath, realpathSync(resolve(repoPath, dir)));
    } catch {
      return repoPath;   // not a repo (yet): the add itself will report why
    }
  }
  return commonDirs.get(repoPath);
}
export async function inWorktreeAddTurn(repoPath, fn) {
  const key = await gitCommonDir(repoPath);
  const run = (worktreeAddTurns.get(key) || Promise.resolve()).then(fn);
  const settled = run.catch(() => {});
  worktreeAddTurns.set(key, settled);
  settled.then(() => { if (worktreeAddTurns.get(key) === settled) worktreeAddTurns.delete(key); });
  return run;
}

// Ask git for a name rather than tracking which names are free.
//
// `worktree add -b` creates the ref atomically: it either succeeds, or it tells us
// the branch is taken and leaves nothing behind (no partial worktree dir to clean
// up — verified). So we walk candidates until one lands. That also settles
// concurrent spawns for free: two agents opening with the same cocktail can't both
// win, and the loser simply takes the next candidate instead of erroring.
//
// `customBranch` never retries — the user asked for that specific name, so a
// collision is an error to report, not a cue to silently pick something else.
// local: a local job's (server/jobs.js isLocalRepo). Its repo has no GitHub
// remote to collide with and nothing it pushes to, so no remote is asked.
export async function createWorktree(repoPath, agentName, customBranch, { suffixOnCollision = false, startPoint = null, local = false } = {}) {
  const dirName = repoDirName(repoPath);
  const gitUser = await branchPrefix(repoPath);
  const worktreePath = join(WORKTREE_DIR, dirName, agentName);
  mkdirSync(join(WORKTREE_DIR, dirName), { recursive: true });

  // Resolved once: the fetch inside it must not run per candidate name.
  const resolved = await resolveStartPoint(repoPath, startPoint);
  if (resolved.error) return { error: resolved.error };
  const start = resolved.ref;

  const attempt = async (cocktail) => {
    const branchName = `${gitUser}/${cocktail}`;
    const args = ['-C', repoPath, 'worktree', 'add', worktreePath, '-b', branchName];
    if (start) args.push(start);
    try {
      await inWorktreeAddTurn(repoPath, () => gitExec(args));
      return { worktreePath, branchName, cocktail, startPoint: start };
    } catch (err) {
      const msg = err.stderr || err.message || '';
      if (BRANCH_EXISTS_RE.test(msg)) return { branchTaken: true, branchName };
      return { error: `Failed to create worktree: ${msg}` };
    }
  };

  if (customBranch) {
    // suffixOnCollision is for names DERIVED from something else — the job
    // board builds a branch from the job title, and two jobs may reasonably
    // share a title ("fix flaky test"). A hard failure there would strand the
    // job forever. After the readable base, use a fresh per-attempt suffix
    // rather than a fixed ordinal namespace that recurring jobs can exhaust.
    //
    // A name the USER typed still fails loudly: they asked for that specific
    // branch, so a collision is something to report, not to silently rename.
    if (suffixOnCollision) {
      const MAX_TRIES = 10;
      const remote = local ? new Set() : await remoteBranchNames(repoPath);
      for (let n = 0; n < MAX_TRIES; n++) {
        const candidate = n === 0 && remote !== null ? customBranch : `${customBranch}-${randomUUID()}`;
        // Skip names already taken on the remote, not just locally.
        if (remote && remote.has(`${gitUser}/${candidate}`)) continue;
        const result = await attempt(candidate);
        if (result.branchTaken) continue;
        return result;
      }
      return { error: `Could not find a free branch name based on "${customBranch}"` };
    }
    const result = await attempt(customBranch);
    if (result.branchTaken) {
      return { error: `Branch "${result.branchName}" already in use — choose a different agent name` };
    }
    return result;
  }

  // Bounded so a repo that somehow rejects everything fails loudly instead of
  // spawning git in a loop. Either bound can end the walk, so report what actually
  // happened rather than assuming we spent the whole budget.
  const MAX_TRIES = 100;
  let tries = 0;
  for (const cocktail of cocktailPool.candidates(repoPath)) {
    if (tries >= MAX_TRIES) break;
    tries++;
    const result = await attempt(cocktail);
    if (result.branchTaken) { cocktailPool.reject(repoPath, cocktail); continue; }
    return result;
  }
  return { error: `Could not find a free branch name after ${tries} attempts` };
}

// Work in a worktree that exists nowhere else: `uncommitted` (anything in
// `status --porcelain`, or a status git could not read) and `unpushed` (commits
// whose content is in neither the remote branch nor the base branch: a count,
// or -1 when git cannot decide). removeWorktree orphans on either; the
// remove-repo dialog warns on either, so both read it from here.
export async function worktreeRisk(session) {
  let uncommitted = false;
  try {
    const status = await gitExec(['-C', session.worktreePath, 'status', '--porcelain']);
    uncommitted = !!status.trim();
  } catch { uncommitted = true; }
  // Fully pushed to its upstream? Then nothing is at risk locally — the
  // commits are on the remote. This is exactly the state right after
  // `gh pr create`, so a finished job's worktree and local branch can be
  // removed even though the branch is not merged into the base branch. The
  // pull request is unaffected: it references the remote branch, not this
  // worktree. Without this check the base-branch test below calls every
  // PR-ready branch "unpushed" and orphans it, which would leave one stale
  // worktree per completed job.
  let fullyPushed = false;
  try {
    const local = (await gitExec(['-C', session.worktreePath, 'rev-parse', 'HEAD'])).trim();
    const upstream = (await gitExec(['-C', session.worktreePath, 'rev-parse', '@{u}'])).trim();
    fullyPushed = !!local && local === upstream;
  } catch {}
  // No upstream git can resolve locally (a branch pushed to a raw URL,
  // `git push -u https://…`, records the URL as branch.<name>.remote and
  // creates no remote-tracking ref), or one that is stale: a push from
  // inside the worktree after a rebase or a force-with-lease can leave the
  // shared repo's refs/remotes/origin/<branch> on an old SHA. Ask the
  // remote itself; anything short of a matching SHA stays not-pushed.
  if (!fullyPushed) fullyPushed = await matchesRemote(session);
  // Not on the remote branch (deleted after its PR merged, or never pushed):
  // then it is safe only when the base branch already has its content.
  const unpushed = fullyPushed ? 0 : await commitsNotInBase(session);
  return { uncommitted, unpushed };
}

async function commitOf(dir, ref) {
  try { return (await gitExec(['-C', dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim() || null; } catch { return null; }
}

// What a branch is measured against: { name, ref }. The base branch as origin
// has it (agents branch from origin), or this machine's when there is no such
// ref; for a local job (`local`) always this machine's, the one it merges into.
// null when the repo has no base branch to name.
async function baseRefFor({ repoPath, local = false, baseBranch = null }) {
  const name = local ? baseBranch || await localBaseBranch(repoPath) : await resolveBaseBranch(repoPath);
  if (!name || name.startsWith('-')) return null;
  const remote = `refs/remotes/origin/${name}`;
  return { name, ref: !local && await commitOf(repoPath, remote) ? remote : `refs/heads/${name}` };
}

// How many of the branch's commits are not on the base branch: 0 when none
// are, or when every file the branch changed has held exactly the branch's
// version on the base branch since the fork; -1 when git cannot say. Measured
// against `origin/<base>`, not the local base branch: agents branch from
// origin, so a local main that has fallen behind counted every commit main
// gained since as the branch's own, and a run that produced nothing came out
// "unpushed".
// The file test is what a squash or rebase merge leaves: the branch's commits
// never reach main as they are, but its files do, byte for byte. Blob ids,
// never patch-ids (which ignore whitespace, so two different edits can match)
// and never a trial merge (which runs the repo's own merge drivers).
// fetch: refresh origin/<base> before the file test, so a PR merged a moment
// ago is seen and a cached ref the remote has since moved off cannot clear a
// branch; a failed fetch keeps it. Off for the doctor, which never talks to
// the network.
export async function commitsNotInBase({ repoPath, branchName, worktreePath }, { fetch = true } = {}) {
  if (!branchName || branchName.startsWith('-')) return -1;
  // No base branch to compare against means no way to know whether the
  // branch holds commits nobody else has. Keep it: `branch -D` in
  // removeWorktree is the one step that can destroy work.
  const against = await baseRefFor({ repoPath });
  if (!against) return -1;
  const { name: base, ref: baseRef } = against;
  const sha = (ref) => commitOf(repoPath, ref);
  const remoteBase = `refs/remotes/origin/${base}`;
  const branchRef = `refs/heads/${branchName}`;
  const tip = await sha(branchRef);
  if (!await sha(baseRef) || !tip) return -1;
  // The worktree's HEAD is what removal throws away. An agent that detached
  // it and committed there has commits the branch does not reach.
  if (worktreePath) {
    try {
      if ((await gitExec(['-C', worktreePath, 'rev-parse', 'HEAD'])).trim() !== tip) return -1;
    } catch { return -1; }
  }
  const ahead = async () => {
    try {
      const n = parseInt((await gitExec(['-C', repoPath, 'rev-list', '--count', `${baseRef}..${branchRef}`])).trim(), 10);
      return Number.isFinite(n) ? n : -1;
    } catch { return -1; }
  };
  // 0: every commit is on the base as it is (merged, or none made).
  let n = await ahead();
  if (n <= 0) return n;
  if (fetch && baseRef === remoteBase) {
    if (!await fetchBase(repoPath, base)) return n;
    n = await ahead();
    if (n <= 0) return n;
  }
  if (await filesLanded(repoPath, baseRef, branchRef)) return 0;
  // A local job is squash-merged into the LOCAL base (mergeLocalBranch), which
  // origin/<base> lacks when the repo has a remote but gh is signed out.
  // Content on this machine's base is not lost either.
  const localBase = `refs/heads/${base}`;
  if (baseRef !== localBase && await sha(localBase) && await filesLanded(repoPath, localBase, branchRef)) return 0;
  return n;
}

// One fetch of origin/<base> per repo at a time, shared by every caller in
// that window: the startup pass checks many orphans of one repo in a row.
const baseFetches = new Map();
const BASE_FETCH_REUSE_MS = 30_000;
function fetchBase(repoPath, base) {
  const key = `${repoPath}\0${base}`;
  const cached = baseFetches.get(key);
  if (cached && Date.now() - cached.at < BASE_FETCH_REUSE_MS) return cached.done;
  const done = gitExec(['-C', repoPath, 'fetch', '--quiet', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], { timeout: FETCH_TIMEOUT })
    .then(() => true, () => false);
  // A failure is reused too: offline, every worktree of the repo would
  // otherwise wait out its own timeout in a row.
  baseFetches.set(key, { at: Date.now(), done });
  return done;
}

// Every path the branch changed since the fork (added, modified or deleted)
// has, in some commit on the base since then, exactly the branch's mode and
// blob, or none for a deletion. Only a definite yes returns true.
const MAX_LANDED_PATHS = 1000;
async function filesLanded(repoPath, baseRef, branchRef) {
  try {
    const mergeBase = (await gitExec(['-C', repoPath, 'merge-base', baseRef, branchRef])).trim();
    if (!mergeBase) return false;
    const wanted = parseRaw(await gitExec(['-C', repoPath, 'diff', '--raw', '--no-renames', '--no-abbrev', '-z', mergeBase, branchRef]));
    // Commits but no net change: nothing to match, so keep. Net is the test:
    // a file the branch added and deleted again is not looked for, as a
    // squash merge would not carry it either.
    if (!wanted.size) return false;
    if (wanted.size > MAX_LANDED_PATHS) return false;
    // -m: a merge commit on the base counts by what it brought in, too.
    const seen = new Set();
    const log = await gitExec(['-C', repoPath, 'log', '-m', '--raw', '--no-renames', '--no-abbrev', '-z', '--format=', `${mergeBase}..${baseRef}`, '--', ...[...wanted.keys()].map(p => `:(literal)${p}`)], { maxBuffer: 16 * 1024 * 1024, timeout: 15_000 });
    for (const [path, mb] of parseRaw(log, true)) for (const v of mb) seen.add(`${path}\0${v}`);
    return [...wanted].every(([path, [v]]) => seen.has(`${path}\0${v}`));
  } catch { return false; }
}

// `--raw -z` output to path -> ["<new mode> <new blob>", ...]. A deletion is
// "000000 000…0". all: keep every entry per path (a log), else the one diff.
function parseRaw(out, all = false) {
  const map = new Map();
  const parts = out.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i].replace(/^\n+/, '');
    if (!meta.startsWith(':')) { i--; continue; }
    const [, newMode, , newBlob] = meta.slice(1).split(' ');
    const path = parts[i + 1];
    const value = `${newMode} ${newBlob}`;
    if (!map.has(path)) map.set(path, []);
    if (all || !map.get(path).length) map.get(path).push(value);
  }
  return map;
}

// discardChanges: uncommitted and untracked files are not worth keeping, for
// a caller that knows the tree is scratch. Commits the remote does not have
// are still protected; only the status check is skipped.
// force: the owner was told the lot will be lost (removing a repo), so nothing
// is kept: no status check, no unpushed check, a broken worktree deleted too.
// landed: { tip } from a local job merge_job just merged (server/jobs.js
// mergeLocalJob). Its commits are on the base as a squash, which the
// unpushed test cannot always see (a base it does not know by name, or a file
// both sides changed), so it counts as pushed while the branch and the
// worktree's HEAD are still exactly that tip.
export async function removeWorktree(session, { discardChanges = false, force = false, landed = null } = {}) {
  if (!session.worktreePath || !session.repoPath) return { orphaned: false };
  if (!existsSync(join(session.worktreePath, '.git'))) {
    if (!existsSync(session.worktreePath)) return { orphaned: false };
    if (!force) return { orphaned: true, reason: 'broken-worktree' };
  }
  try {
    let reason = null;
    if (!force) {
      const risk = await worktreeRisk(session);
      if (risk.uncommitted && !discardChanges) reason = 'uncommitted';
      else if (risk.unpushed && !await stillAt(session, landed?.tip)) reason = 'unpushed';
    }
    if (reason) return { orphaned: true, reason };
    if (!await discardWorktree(session.repoPath, session.worktreePath)) return { orphaned: true, reason: 'cleanup-failed' };
    await deleteBranch(session.repoPath, session.branchName);
    return { orphaned: false };
  } catch (err) {
    console.error('Worktree cleanup error:', err.message);
    return { orphaned: true, reason: 'cleanup-failed' };
  }
}

// The branch and the worktree's HEAD both still at `tip` (nothing committed
// since): only a definite yes is true.
async function stillAt({ repoPath, worktreePath, branchName }, tip) {
  if (!tip || !branchName || branchName.startsWith('-')) return false;
  try {
    const branch = (await gitExec(['-C', repoPath, 'rev-parse', '--verify', '--quiet', `refs/heads/${branchName}^{commit}`])).trim();
    const head = (await gitExec(['-C', worktreePath, 'rev-parse', 'HEAD'])).trim();
    return branch === tip && head === tip;
  } catch { return false; }
}

// Delete a worktree the caller has already decided to throw away, and drop
// git's record of it. `git worktree remove` deletes every file before it
// returns, which for a node_modules-sized tree can take a minute on macOS; a
// timeout that fires mid-delete leaves the folder half gone and still
// registered (#137). So the folder is renamed into WORKTREE_DIR/.trash (instant
// on the same disk), `worktree prune` drops the now-missing registration, and
// the trash is emptied in the background. A folder that is already gone just
// gets pruned, so a retry after any earlier failure finishes the job.
// Only a registered worktree, or a folder under WORKTREE_DIR, is ever deleted.
export async function discardWorktree(repoPath, worktreePath) {
  if (!worktreePath) return true;
  if (!repoPath) return !existsSync(worktreePath);
  if (existsSync(worktreePath)) {
    // .native expands Windows 8.3 names (RUNNER~1) and git's forward slashes
    // into the same long form; Windows paths also compare case-insensitively.
    const real = p => {
      let r;
      try { r = realpathSync.native(p); } catch { r = resolve(p); }
      return process.platform === 'win32' ? r.toLowerCase() : r;
    };
    const target = real(worktreePath);
    let registered = false;
    try {
      const list = await gitExec(['-C', repoPath, 'worktree', 'list', '--porcelain']);
      // The first entry is the main checkout, which is never ours to delete.
      registered = list.split('\n').filter(l => l.startsWith('worktree ')).slice(1)
        .some(l => real(l.slice('worktree '.length)) === target);
    } catch {}
    if (!registered && !target.startsWith(real(WORKTREE_DIR) + sep)) {
      console.error(`Refusing to delete ${worktreePath}: not a worktree of ${repoPath}`);
      return false;
    }
    const trash = join(WORKTREE_DIR, TRASH_DIR, `${basename(worktreePath)}-${Date.now()}`);
    try {
      mkdirSync(join(WORKTREE_DIR, TRASH_DIR), { recursive: true });
      renameSync(worktreePath, trash);
      emptyTrash(trash);
    } catch (err) {
      // Another filesystem (EXDEV) or a rename refused: delete in place, with
      // no timeout to cut it off halfway.
      try { await rm(worktreePath, { recursive: true, force: true }); } catch (e) {
        console.error(`Failed to delete worktree ${worktreePath}:`, e.message);
        return false;
      }
    }
  }
  try { await gitExec(['-C', repoPath, 'worktree', 'prune']); } catch (err) {
    console.error(`Worktree prune failed for ${repoPath}:`, err.message);
    return false;
  }
  return true;
}

// Not awaited by anyone: the git record is already gone, so a slow delete only
// costs disk space until it finishes (or until the next startup retries it).
function emptyTrash(path = join(WORKTREE_DIR, TRASH_DIR)) {
  return rm(path, { recursive: true, force: true })
    .catch(err => console.error(`Failed to empty ${path}:`, err.message));
}

// HEAD equals the branch's ref on its configured remote (origin if none).
// Only a definite match counts: offline, a timeout, an auth failure or a
// different SHA all return false, which keeps the branch. A remote URL with
// credentials in it is repointed at origin on the way, so the token stops
// sitting in .git/config; the URL itself is never logged.
async function matchesRemote({ worktreePath, repoPath, branchName }) {
  if (!branchName) return false;
  const cfg = async key => {
    try { return (await gitExec(['-C', repoPath, 'config', '--get', key])).trim(); } catch { return ''; }
  };
  const remote = await cfg(`branch.${branchName}.remote`) || 'origin';
  const ref = await cfg(`branch.${branchName}.merge`) || `refs/heads/${branchName}`;
  // Values from config reach argv: never let one parse as an option.
  if (remote.startsWith('-') || ref.startsWith('-')) return false;
  let matched = false;
  try {
    const local = (await gitExec(['-C', worktreePath, 'rev-parse', 'HEAD'])).trim();
    const out = await gitExec(['-C', repoPath, 'ls-remote', remote, ref]);
    const line = out.split('\n').find(l => l.endsWith(`\t${ref}`));
    matched = !!local && line?.split('\t')[0] === local;
  } catch {}
  if (/^[a-z][a-z0-9+.-]*:\/\/[^/@:]+:[^/@]+@/i.test(remote)) {
    try { await gitExec(['-C', repoPath, 'config', `branch.${branchName}.remote`, 'origin']); } catch {}
  }
  return matched;
}

// Delete an agent's branch, cleaning up first so it actually succeeds. If the
// worktree directory was removed but git still registers it (a "prunable"
// worktree), `git branch -D` refuses with "branch is checked out at <path>" and
// the branch leaks. Pruning stale registrations first clears that, so the branch
// is really deleted instead of accumulating until every cocktail name is taken.
export async function deleteBranch(repoPath, branchName) {
  if (!repoPath || !branchName) return;
  try { await gitExec(['-C', repoPath, 'worktree', 'prune']); } catch {}
  try {
    await gitExec(['-C', repoPath, 'branch', '-D', branchName]);
  } catch (err) {
    console.error(`Failed to delete branch ${branchName}:`, err.stderr || err.message);
  }
}

export async function pruneWorktrees() {
  emptyTrash();
  for (const repo of config.repos) {
    if (!existsSync(repo.path)) continue;
    try { await gitExec(['-C', repo.path, 'worktree', 'prune']); } catch (err) {
      console.warn(`Worktree prune failed for ${repo.path}:`, err.message);
    }
  }
}

export async function scanForOrphanedWorktrees(broadcast) {
  if (!existsSync(WORKTREE_DIR)) return;
  try {
    for (const repoDir of readdirSync(WORKTREE_DIR)) {
      const repoWorktreePath = join(WORKTREE_DIR, repoDir);
      let stat;
      try { stat = statSync(repoWorktreePath); } catch { continue; }
      if (!stat.isDirectory()) continue;
      if (repoDir.startsWith('.')) continue; // .trash: deleted worktrees on their way out
      for (const agentDir of readdirSync(repoWorktreePath)) {
        const worktreePath = join(repoWorktreePath, agentDir);
        try { if (!statSync(worktreePath).isDirectory()) continue; } catch { continue; }
        if ([...orphans.values()].some(o => o.worktreePath === worktreePath)) continue;
        if ([...sessions.values()].some(s => s.worktreePath === worktreePath)) continue;
        let repoPath = null;
        try {
          const gitDir = await gitExec(['-C', worktreePath, 'rev-parse', '--git-dir']);
          const match = gitDir.trim().match(/^(.+)\/\.git\/worktrees\//);
          if (match) repoPath = match[1];
        } catch { continue; }
        if (!repoPath) continue;
        let branchName = null;
        try {
          const head = await gitExec(['-C', worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD']);
          branchName = head.trim();
        } catch { branchName = 'unknown'; }
        const orphanId = `orphan-${Date.now()}-${agentDir}`;
        const orphan = {
          id: orphanId, name: agentDir, repoPath, repoSlug: basename(repoPath),
          worktreePath, branchName, color: colorCycler.next(),
          // Nothing on disk says which CLI ran here or with what flags; the
          // same shape as the other orphan sites, with nothing in it.
          agent: null, permissionFlags: [], origin: 'user',
          reason: 'discovered', createdAt: new Date().toISOString(),
        };
        orphans.set(orphanId, orphan);
        codenamePool.addUsed(agentDir);
        console.log(`Discovered orphaned worktree: ${agentDir} in ${repoPath}`);
      }
    }
    if (orphans.size > 0) syncOrphansToConfig(broadcast);
  } catch (err) {
    console.error('Orphan scan error:', err.message);
  }
}

// --- File Tree Scanning ---
export async function scanFileTree(session, broadcast) {
  if (!session.worktreePath) return;
  if (!existsSync(session.worktreePath)) return;
  try {
    try {
      const out = await gitExec(['-C', session.worktreePath, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD']);
      const [head, currentBranch] = out.trim().split('\n');
      // A commit moves the project up the explorer's list.
      if (head && session.seenHead && head !== session.seenHead) refreshReposList(broadcast);
      if (head) session.seenHead = head;
      if (currentBranch && currentBranch !== session.branchName) {
        session.branchName = currentBranch;
        if (broadcast) broadcast({ type: 'branch-changed', sessionId: session.id, branchName: currentBranch });
      }
      // A job's card offers Review changes once its branch has commits, so
      // they are counted each time its HEAD moves.
      const job = head && head !== session.head ? config.jobs?.find(j => j.agentSessionId === session.id) : null;
      if (job) {
        const base = await baseRefFor({ repoPath: session.repoPath, local: job.local === true, baseBranch: job.baseBranch });
        session.commitsAhead = base ? parseInt(await gitExec(['-C', session.worktreePath, 'rev-list', '--count', `${base.ref}..${head}`]), 10) || 0 : 0;
        session.head = head;
        if (broadcast) broadcast({ type: 'branch-commits', sessionId: session.id, commitsAhead: session.commitsAhead });
      }
    } catch (_) {}
    const stdout = await gitExec(['-C', session.worktreePath, 'status', '--porcelain=v1']);
    const hash = createHash('md5').update(stdout).digest('hex');
    if (hash === session.lastTreeHash) return;
    session.lastTreeHash = hash;
    const files = parseGitStatus(stdout);
    const tree = buildFileTree(files, basename(session.repoPath));
    session.fileTree = files;
    session.changedCount = files.length;
    let additions = 0, removals = 0;
    try {
      const diffStat = await gitExec(['-C', session.worktreePath, 'diff', '--numstat']);
      for (const line of diffStat.split('\n')) {
        const parts = line.split('\t');
        if (parts.length >= 2) {
          const a = parseInt(parts[0], 10);
          const r = parseInt(parts[1], 10);
          if (!isNaN(a)) additions += a;
          if (!isNaN(r)) removals += r;
        }
      }
    } catch (_) {}
    session.additions = additions;
    session.removals = removals;
    if (broadcast) broadcast({ type: 'file-tree', sessionId: session.id, tree, files, changedCount: files.length, additions, removals });
    const conflicts = detectConflicts(session.repoPath);
    if (broadcast) broadcast({ type: 'conflicts-update', conflicts });
  } catch (err) {
    console.error(`File tree scan failed for ${session.id}:`, err.message);
  }
}

// Poll cadence for the recurring file-tree/branch scan. The branch shown in the
// UI is refreshed on every cycle (see DESIGN.md "Branch sync"), so this also
// governs how quickly a `git checkout -b` inside the terminal is reflected.
export const SCAN_INTERVAL_MS = 1500;

// Start (or restart) the recurring scan loop for a session. Self-reschedules
// after each scan completes rather than using setInterval, so slow git calls
// never overlap. Stops once the session has exited. `session.scanTimer` holds
// the pending timer so killSession/onExit can cancel it.
//
// Idle gate: a session's branch/tree/diff only changes as a result of terminal
// activity (the agent running git/edit commands), which bumps lastOutputAt in
// the PTY onData handler. So we skip the git scan on cycles where there's been
// no new output since the last scan — an idle session costs zero git calls.
// The first cycle always scans so a fresh session shows its initial tree. This
// gate lives in the loop, not scanFileTree, so manual refresh-tree still scans
// unconditionally. Tradeoff: worktree changes made outside this terminal aren't
// picked up until the next terminal activity or a manual refresh.
export function startTreeScanLoop(session, broadcast) {
  clearTimeout(session.scanTimer);
  const tick = async () => {
    const hasNewOutput = session.lastOutputAt !== session.lastScanOutputAt;
    if (!session.scannedOnce || hasNewOutput) {
      session.scannedOnce = true;
      // Capture before the await: output arriving mid-scan advances lastOutputAt
      // past this value, so the next cycle rescans instead of dropping the change.
      session.lastScanOutputAt = session.lastOutputAt;
      await scanFileTree(session, broadcast);
    }
    if (!session.exited) session.scanTimer = setTimeout(tick, SCAN_INTERVAL_MS);
  };
  session.scanTimer = setTimeout(tick, SCAN_INTERVAL_MS);
}

// --- Conflict Detection ---
export function detectConflicts(repoPath) {
  const repoSessions = [...sessions.values()].filter(s => s.repoPath === repoPath && s.fileTree);
  const conflicts = [];
  const currentKeys = new Set();
  for (let i = 0; i < repoSessions.length; i++) {
    for (let j = i + 1; j < repoSessions.length; j++) {
      const a = repoSessions[i], b = repoSessions[j];
      const pathsA = a.fileTree.map(f => f.path);
      const pathsB = b.fileTree.map(f => f.path);
      const overlap = pathsA.filter(p => pathsB.includes(p));
      if (overlap.length > 0) {
        conflicts.push({ sessionIds: [a.id, b.id], files: overlap });
        for (const file of overlap) {
          const key = [a.id, b.id].sort().join('\0') + '\0' + file;
          if (!knownConflictKeys.has(key)) {
            // broadcast handled by caller
          }
          currentKeys.add(key);
        }
      }
    }
  }
  knownConflictKeys.clear();
  for (const key of currentKeys) knownConflictKeys.add(key);
  return conflicts;
}

// --- Diff ---
// Read a file inside the worktree, refusing paths that escape it. `filePath` is
// client-controlled and get-diff is open to non-owners (phase 2 read surface), so
// without this a `../../../etc/passwd` reads arbitrary host files. realpathSync
// also collapses symlinks, blocking symlink-based escapes.
function readInsideWorktree(worktreePath, filePath) {
  const root = realpathSync(worktreePath);
  const full = realpathSync(join(worktreePath, filePath));
  if (full !== root && !full.startsWith(root + sep)) {
    throw new Error('path escapes worktree');
  }
  return readFileSync(full, 'utf8');
}

export async function getDiff(session, filePath, status) {
  if (!session.worktreePath) return '';
  try {
    switch (status) {
      case 'M':
        return await gitExec(['-C', session.worktreePath, 'diff', '--', filePath], { timeout: GIT_USER_TIMEOUT });
      case 'A': {
        try {
          const cached = await gitExec(['-C', session.worktreePath, 'diff', '--cached', '--', filePath], { timeout: GIT_USER_TIMEOUT });
          if (cached.trim()) return cached;
        } catch {}
        try { return await gitExec(['-C', session.worktreePath, 'show', `:${filePath}`], { timeout: GIT_USER_TIMEOUT }); } catch {
          return readInsideWorktree(session.worktreePath, filePath);
        }
      }
      case 'D':
        return await gitExec(['-C', session.worktreePath, 'diff', '--', filePath], { timeout: GIT_USER_TIMEOUT });
      case '?': {
        try {
          const content = readInsideWorktree(session.worktreePath, filePath);
          return content.split('\n').map((line) => `+${line}`).join('\n');
        } catch (err) { return `Error reading file: ${err.message}`; }
      }
      case 'R':
        return await gitExec(['-C', session.worktreePath, 'diff', 'HEAD', '--', filePath], { timeout: GIT_USER_TIMEOUT });
      default:
        return await gitExec(['-C', session.worktreePath, 'diff', '--', filePath], { timeout: GIT_USER_TIMEOUT });
    }
  } catch (err) { return `Error loading diff: ${err.message}`; }
}

// --- A job's whole change ---
// From the merge base with its base branch to its branch's head, and, while its
// worktree is there with that branch out, on to the files as they are now.
// Git is never given a name it could read as an option: refs go in as full
// refs or hashes, paths as literal pathspecs after `--`.

export const REVIEW_LIMITS = {
  files: 500,            // listed
  open: 40,              // sent with their diff when the review opens
  openLines: 4000,       // and no more changed lines than this between them
  large: 500,            // changed lines past which a file starts collapsed
  lines: 5000,           // lines of one file's diff, then it is cut
  bytes: 2 * 1024 * 1024,
  lineChars: 2000,
};

// Files a tool wrote: collapsed until asked for.
const GENERATED_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock|go\.sum|Podfile\.lock)$|\.min\.(js|css)$|\.(js|css)\.map$|(^|\/)(node_modules|dist|vendor)\//;

// The owner's git config must not change what comes back, and no program a
// repo names (diff.external, textconv) is run.
const DIFF_ARGS = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--submodule=short', '-M'];
const literal = (path) => `:(top,literal)${path}`;

// { base, mergeBase, tip, dir, live, away, ahead } or { error }. away: the
// branch the worktree is on instead ('' for none, as in a rebase), else null.
export async function openRange({ repoPath, branch, worktreePath, local = false, baseBranch = null }) {
  if (!repoPath || !branch) return { error: 'This job has no branch.' };
  const base = await baseRefFor({ repoPath, local, baseBranch });
  const baseTip = base && await commitOf(repoPath, base.ref);
  if (!baseTip) return { error: 'This project has no base branch to compare with.' };
  // Mid-rebase, or with another branch out, the worktree is not this branch's.
  const there = !!worktreePath && existsSync(join(worktreePath, '.git'));
  const on = there ? await currentBranch(worktreePath) : null;
  const live = there && on === branch;
  const away = there && !live ? on || '' : null;
  // A pushed branch is deleted here with its worktree; origin's copy remains.
  const tip = await commitOf(repoPath, `refs/heads/${branch}`) || await commitOf(repoPath, `refs/remotes/origin/${branch}`);
  if (!tip) return { error: `The branch ${branch} is gone.` };
  let mergeBase;
  try { mergeBase = (await gitExec(['-C', repoPath, 'merge-base', baseTip, tip])).trim(); } catch {
    return { error: `${branch} shares no history with ${base.name}.` };
  }
  let ahead = 0;
  try { ahead = parseInt(await gitExec(['-C', repoPath, 'rev-list', '--count', `${baseTip}..${tip}`]), 10) || 0; } catch {}
  return { base: base.name, mergeBase, tip, dir: live ? worktreePath : repoPath, live, away, ahead };
}

// Runs fn(env) with the worktree's new files visible to `git diff`: a copy of
// its index with them marked as intended. The worker's own index is neither
// changed nor locked. env is null when that failed, and new files are missing.
// A new folder that is a git repo of its own is left out, and named in nested:
// its files are not this branch's, and one with no commit fails every diff.
async function withNewFiles(range, fn) {
  if (!range.live) return fn({}, []);
  const tmp = mkdtempSync(join(tmpdir(), 'a007-review-'));
  let nested = [];
  try {
    const env = { GIT_INDEX_FILE: join(tmp, 'index') };
    try {
      const index = (await gitExec(['-C', range.dir, 'rev-parse', '--git-path', 'index'])).trim();
      const from = resolve(range.dir, index);
      const { mtimeMs } = statSync(from);
      copyFileSync(from, env.GIT_INDEX_FILE);
      // Git takes a file changed after the index was written for changed, and
      // one no newer for worth reading. A copy dated now would hide an edit of
      // the same length made right after a commit, so it keeps the old date.
      const date = Math.floor(mtimeMs / 1000);
      utimesSync(env.GIT_INDEX_FILE, date, date);
      const fresh = (await gitExec(['-C', range.dir, 'ls-files', '--others', '--exclude-standard', '-z'], { env, timeout: GIT_USER_TIMEOUT, maxBuffer: 64 * 1024 * 1024 })).split('\0').filter(Boolean);
      nested = fresh.filter(p => p.endsWith('/'));
      const files = fresh.filter(p => !p.endsWith('/'));
      if (files.length) {
        const list = join(tmp, 'new');
        writeFileSync(list, files.join('\0'));
        await gitExec(['-C', range.dir, '--literal-pathspecs', 'add', '--intent-to-add', `--pathspec-from-file=${list}`, '--pathspec-file-nul'], { env, timeout: GIT_USER_TIMEOUT });
      }
    } catch { return await fn(null, nested); }
    return await fn(env, nested);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

const rangeArgs = (range) => (range.live ? [range.mergeBase] : [range.mergeBase, range.tip]);

// The files of a range with their counts, the first ones with their diff:
// { files: [{ path, oldPath, status, additions, deletions, binary, generated,
// large, uncommitted, diff?, cut? }], total, additions, deletions, newFilesMissing,
// nested }.
export async function rangeFiles(range) {
  return withNewFiles(range, async (env, nested) => {
    const run = (args) => gitExec(['-C', range.dir, ...DIFF_ARGS, ...args], { env: { GIT_OPTIONAL_LOCKS: '0', ...env }, timeout: GIT_USER_TIMEOUT, maxBuffer: 64 * 1024 * 1024 });
    const [names, counts, dirty] = await Promise.all([
      run(['--name-status', '-z', ...rangeArgs(range), '--']),
      run(['--numstat', '-z', ...rangeArgs(range), '--']),
      range.live ? run(['--no-renames', '--name-only', '-z', 'HEAD', '--']) : '',
    ]);
    const stat = new Map();
    const c = counts.split('\0');
    for (let i = 0; i < c.length - 1; i++) {
      const [add, del, path] = splitTabs(c[i]);
      const at = path || c[i += 2];     // a rename: empty here, then old and new
      stat.set(at, { binary: add === '-', additions: parseInt(add, 10) || 0, deletions: parseInt(del, 10) || 0 });
    }
    const uncommitted = new Set(dirty.split('\0').filter(Boolean));
    const all = new Map();
    const n = names.split('\0');
    for (let i = 0; i < n.length - 1; i++) {
      const status = n[i][0];
      const oldPath = status === 'R' || status === 'C' ? n[++i] : null;
      const path = n[++i];
      if (all.has(path) && status === 'U') continue;     // a conflicted file is listed twice
      const s = stat.get(path) || { binary: false, additions: 0, deletions: 0 };
      all.set(path, {
        path, oldPath, status, ...s,
        generated: GENERATED_RE.test(path),
        large: s.additions + s.deletions > REVIEW_LIMITS.large,
        uncommitted: uncommitted.has(path) || (!!oldPath && uncommitted.has(oldPath)),
      });
    }
    const sum = (k) => [...all.values()].reduce((t, f) => t + f[k], 0);
    const files = [...all.values()].slice(0, REVIEW_LIMITS.files);
    let lines = 0;
    const open = files.filter(f => !f.binary && !f.generated && !f.large).slice(0, REVIEW_LIMITS.open)
      .filter(f => (lines += f.additions + f.deletions) <= REVIEW_LIMITS.openLines);
    const next = open.values();
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (const f of next) Object.assign(f, await fileDiff(range, f, env));
    }));
    return { files, total: all.size, additions: sum('additions'), deletions: sum('deletions'), newFilesMissing: env === null, nested: nested.slice(0, 5) };
  });
}

// "12\t3\tname", where a name may hold tabs of its own.
function splitTabs(s) {
  const a = s.indexOf('\t'), b = s.indexOf('\t', a + 1);
  return [s.slice(0, a), s.slice(a + 1, b), s.slice(b + 1)];
}

// One file's diff, for one that started collapsed: { diff, cut } or { error }.
export const rangeFileDiff = (range, file) => withNewFiles(range, (env) => fileDiff(range, file, env));

// diff: its hunks, without git's header. cut: why not all of it is there.
async function fileDiff(range, { path, oldPath }, env) {
  let out, cut = null;
  try {
    out = await gitExec(['-C', range.dir, ...DIFF_ARGS, '-U3', ...rangeArgs(range), '--', ...[oldPath, path].filter(Boolean).map(literal)],
      { env: { GIT_OPTIONAL_LOCKS: '0', ...env }, timeout: GIT_USER_TIMEOUT, maxBuffer: REVIEW_LIMITS.bytes });
  } catch (err) {
    if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { error: 'Git could not read this file.' };
    out = err.stdout.slice(0, err.stdout.lastIndexOf('\n') + 1);
    cut = 'lines';
  }
  const at = out.search(/^@@ /m);
  if (at === -1) return { diff: '', cut };
  let lines = out.slice(at).replace(/\n$/, '').split('\n');
  if (lines.length > REVIEW_LIMITS.lines) { lines = lines.slice(0, REVIEW_LIMITS.lines); cut = 'lines'; }
  lines = lines.map(l => {
    if (l.length <= REVIEW_LIMITS.lineChars) return l;
    cut ||= 'width';
    return `${l.slice(0, REVIEW_LIMITS.lineChars)}…`;
  });
  return { diff: lines.join('\n'), cut };
}

// A file's lines on one side of a range, as the diff shows them; null when it
// has none there. old: the merge base's. new: the branch's, or the worktree's.
export async function rangeLines(range, side, path) {
  try {
    const text = side === 'new' && range.live ? readInsideWorktree(range.dir, path)
      : await gitExec(['-C', range.dir, 'show', '--no-textconv', `${side === 'old' ? range.mergeBase : range.tip}:${path}`], { timeout: GIT_USER_TIMEOUT, maxBuffer: 64 * 1024 * 1024 });
    return text.split('\n').map(l => {
      const line = l.replace(/\r$/, '');
      // As fileDiff cuts it, whose count includes the +, - or space in front.
      return line.length >= REVIEW_LIMITS.lineChars ? `${line.slice(0, REVIEW_LIMITS.lineChars - 1)}…` : line;
    });
  } catch { return null; }
}
