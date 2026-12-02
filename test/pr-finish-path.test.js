// A PR job reaches Review only through finish_job. The PR poll moves nothing:
// it reminds an idle worker with an open PR, once, and a worker with no ship
// skill is told to open its PR with gh instead of /ship.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { config, sessions, orphans } from '../server/state.js';
import { addJob, allJobs, boardSettings, dispatchOnce, checkPullRequests, finishJobForAgent, moveJob, PR_NUDGE_TEXT } from '../server/jobs.js';
import { buildJobPrompt, STALLED_AFTER_MS } from '../lib/jobs.js';

const REPO = mkdtempSync(join(tmpdir(), 'a007-prpath-'));
const noop = () => {};
const PR = { url: 'https://github.com/example-org/demo/pull/12', number: 12 };
const openPr = (pr = PR) => async () => ({ pr });

function resetBoard() {
  config.repos = [{ path: REPO }];
  config.jobs = [];
  config.jobBoard = null;
  boardSettings();
  sessions.clear();
  orphans.clear();
}

// A dispatched card whose worker has a terminal: `written` collects what the
// board types into it.
async function dispatched(fields = {}) {
  const written = [];
  let n = 0;
  const create = async (command, name, repoPath) => {
    n++;
    const session = {
      id: `w-${n}`, name: `Worker${n}`, command, repoPath,
      branchName: `demo/card-${n}`, worktreePath: `/wt/${n}`,
      state: 'WORKING', exited: false, lastOutputAt: Date.now(),
      recentStrippedLines: [], lastStrippedLine: '', isTUI: true,
      pty: { write: (data) => written.push(data) },
    };
    sessions.set(session.id, session);
    return { session };
  };
  addJob({ title: 'Add the export button', repoPath: REPO, ...fields }, noop);
  await dispatchOnce(create, noop);
  const job = allJobs()[0];
  return { job, session: sessions.get(job.agentSessionId), written };
}

// Resting at its prompt past the quiet window: what deriveJobStatus calls stalled.
function idle(session) {
  session.state = 'WAITING';
  session.lastOutputAt = Date.now() - STALLED_AFTER_MS - 1000;
  session.stateChangedAt = session.lastOutputAt;
}

const typed = (written) => written.join('');

describe('the PR poll and an open PR', () => {
  beforeEach(resetBoard);
  afterEach(() => vi.useRealTimers());

  it('types one reminder into an idle worker, and still leaves the card in progress', async () => {
    const { job, session, written } = await dispatched();
    idle(session);
    const nudged = await checkPullRequests(noop, { findPr: openPr() });
    expect(nudged).toEqual([job]);
    expect(job.state).toBe('in-progress');
    expect(typed(written)).toContain(PR_NUDGE_TEXT(PR.url));
    expect(PR_NUDGE_TEXT(PR.url)).toBe(`Your pull request ${PR.url} is open: call finish_job with it as pr_url.`);
    expect(job.prNudgedUrl).toBe(PR.url);

    // Back at its prompt, still without finish_job: not asked again for this PR.
    const before = written.length;
    session.stateChangedAt = Date.now();
    session.messageDeliveredAt = 0;
    expect(await checkPullRequests(noop, { findPr: openPr() })).toEqual([]);
    expect(written.length).toBe(before);
    expect(job.state).toBe('in-progress');
  });

  it('asks again for a different PR on the same branch', async () => {
    const { job, session, written } = await dispatched();
    idle(session);
    await checkPullRequests(noop, { findPr: openPr() });
    session.stateChangedAt = Date.now();
    session.messageDeliveredAt = 0;
    session.messageTyping = false;
    const next = { url: 'https://github.com/example-org/demo/pull/13', number: 13 };
    await checkPullRequests(noop, { findPr: openPr(next) });
    expect(typed(written)).toContain(PR_NUDGE_TEXT(next.url));
    expect(job.prNudgedUrl).toBe(next.url);
  });

  it('types nothing while the worker is busy, or has a dialog open', async () => {
    const { job, session, written } = await dispatched();
    await checkPullRequests(noop, { findPr: openPr() });   // mid-turn: WORKING
    session.state = 'MESSAGE';                              // a dialog
    session.lastOutputAt = Date.now() - STALLED_AFTER_MS - 1000;
    await checkPullRequests(noop, { findPr: openPr() });
    expect(written).toEqual([]);
    expect(job.prNudgedUrl).toBeUndefined();
    expect(job.state).toBe('in-progress');
  });

  it('types nothing with no PR open', async () => {
    const { job, session, written } = await dispatched();
    idle(session);
    await checkPullRequests(noop, { findPr: openPr(null) });
    expect(written).toEqual([]);
    expect(job.state).toBe('in-progress');
  });

  it('tells Agent007, naming the card and the PR, when the worker cannot be typed into', async () => {
    const { job, session, written } = await dispatched();
    session.exited = true;
    const billionTyped = [];
    sessions.set('billion', {
      id: 'billion', name: 'Agent007', isBillion: true, exited: false, state: 'WAITING',
      lastOutputAt: Date.now() - 60_000, stateChangedAt: Date.now() - 60_000,
      recentStrippedLines: [], lastStrippedLine: '', isTUI: true, pty: { write: (d) => billionTyped.push(d) },
    });
    await checkPullRequests(noop, { findPr: openPr() });
    expect(written).toEqual([]);
    await new Promise(r => setTimeout(r, 100));   // typed a line per paste
    const notice = typed(billionTyped);
    expect(notice).toContain('"Add the export button"');
    expect(notice).toContain(job.id);
    expect(notice).toContain(PR.url);
    expect(job.prNudgedUrl).toBe(PR.url);

    // Once per PR.
    const before = billionTyped.length;
    await checkPullRequests(noop, { findPr: openPr() });
    expect(billionTyped.length).toBe(before);
  });

  it('says on the card and on the board when the worker cannot be reminded, with or without Agent007', async () => {
    const { job, session } = await dispatched();
    session.exited = true;
    const sent = [];
    await checkPullRequests((m) => sent.push(m), { findPr: openPr() });
    expect(job.state).toBe('in-progress');
    expect(job.lastError).toContain(PR.url);
    expect(job.lastError).toMatch(/Move this card to Review by hand/);
    expect(sent.some(m => m.type === 'notification' && /open PR \(#12\)/.test(m.message))).toBe(true);
    expect(job.prNudgedUrl).toBe(PR.url);
    // finish_job (or the move by hand) clears the note.
  });

  it('waits for a respawn only when one is coming for a card Agent007 posted', async () => {
    const { job } = await dispatched({ postedByBillion: true });
    sessions.clear();
    job.agentSessionId = null;   // a restart
    const worktree = mkdtempSync(join(tmpdir(), 'a007-prpath-wt-'));
    mkdirSync(join(worktree, '.git'));
    orphans.set('o1', { id: 'o1', reason: 'server-restart', branchName: job.branchName, repoPath: REPO, worktreePath: worktree });
    await checkPullRequests(noop, { findPr: openPr() });
    expect(job.prNudgedUrl).toBeUndefined();
    expect(job.lastError || '').not.toContain(PR.url);

    // No worktree left to bring back: nothing will, so the card says so.
    rmSync(join(worktree, '.git'), { recursive: true });
    await checkPullRequests(noop, { findPr: openPr() });
    expect(job.lastError).toContain(PR.url);
  });

  it('moves the card to Review only on finish_job with that PR', async () => {
    const { job, session } = await dispatched();
    idle(session);
    await checkPullRequests(noop, { findPr: openPr() });
    expect(job.state).toBe('in-progress');
    const result = await finishJobForAgent({ session, prUrl: PR.url }, noop, { findPr: openPr() });
    expect(result.error).toBeUndefined();
    expect(job.state).toBe('review');
    expect(job.prNumber).toBe(12);
  });

  it('forgets the reminder when the card goes back to To do', async () => {
    const { job, session } = await dispatched();
    idle(session);
    await checkPullRequests(noop, { findPr: openPr() });
    await moveJob(job.id, 'todo', noop, { killSession: async (id) => sessions.delete(id) });
    expect(job.prNudgedUrl).toBeNull();
  });
});

describe('a worker with no ship skill', () => {
  beforeEach(resetBoard);

  it('is told to open the PR with gh, never /ship', () => {
    for (const agent of ['claude', 'codex']) {
      const prompt = buildJobPrompt({ title: 't', requiresPr: true, agent, noShipSkill: true });
      expect(prompt).toContain('gh pr create');
      expect(prompt).toContain('git push -u origin HEAD');
      expect(prompt).toMatch(/git diff origin\/<base>\.\.\.HEAD/);
      expect(prompt).toMatch(/finish_job[\s\S]*pr_url/);
      expect(prompt).not.toMatch(/[/$]ship/);
    }
  });

  it('keeps the /ship prompt unchanged with the skill installed', () => {
    for (const agent of ['claude', 'codex']) {
      const ship = agent === 'codex' ? '$ship' : '/ship';
      const prompt = buildJobPrompt({ title: 't', requiresPr: true, agent });
      expect(buildJobPrompt({ title: 't', requiresPr: true, agent, noShipSkill: false })).toBe(prompt);
      expect(prompt).toContain(`When the work is finished, run ${ship}. It is the whole path from there to the\npull request, so nothing else needs running first. Wait for it to finish.`);
      expect(prompt).toContain(`Do not end your turn until ${ship} has opened the pull request and you have called finish_job.`);
      expect(prompt).not.toContain('gh pr create');
    }
  });

  it('a no-PR or local job is unaffected', () => {
    expect(buildJobPrompt({ title: 't', requiresPr: false, noShipSkill: true })).not.toContain('gh pr create');
    expect(buildJobPrompt({ title: 't', requiresPr: true, local: true, noShipSkill: true })).not.toContain('gh pr create');
  });

  it('gets finish_job refusals that name gh, not /ship', async () => {
    const { job, session } = await dispatched();
    job.noShipSkill = true;
    const noUrl = (await finishJobForAgent({ session }, noop, { findPr: openPr() })).error;
    expect(noUrl).toContain('gh pr create');
    expect(noUrl).not.toMatch(/[/$]ship/);
    const noPr = (await finishJobForAgent({ session, prUrl: PR.url }, noop, { findPr: openPr(null) })).error;
    expect(noPr).toMatch(/no open pull request/);
    expect(noPr).toContain('gh pr create');
    expect(noPr).not.toMatch(/[/$]ship/);
    expect(job.state).toBe('in-progress');
  });

  it('with the skill, finish_job still says /ship', async () => {
    const { session } = await dispatched();
    expect((await finishJobForAgent({ session }, noop, { findPr: openPr() })).error).toMatch(/run \/ship/);
  });
});
