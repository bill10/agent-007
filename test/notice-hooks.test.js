// Claude Code's Notification hook (server/asks.js, docs/AGENT007.md "Questions
// from Claude Code's Notification hook"): a worker's card and Agent007's status
// line say it waits on a question even when the screen patterns miss it, and
// stop saying so once the wait is over.
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer } from 'http';
import { spawn } from 'child_process';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

const { sessions, config } = await import('../server/state.js');
const { createWaiting, noteNotice, noticeMessage, ASK_TYPES, SETTLE_TYPES, QUIET_TYPES, QUIET_MS, MESSAGE_CHARS, _resetLogged } = await import('../server/asks.js');
const { setupRoutes } = await import('../server/http.js');
const { mintAgentToken } = await import('../server/auth.js');
const { requestApproval, answerApproval, clearApprovals } = await import('../server/approvals.js');
const { dropMessages } = await import('../server/messages.js');
const { cardAsk, noteCardAsk, jobsPayload } = await import('../server/jobs.js');
const { sessionState, lookForWaitEnd } = await import('../server/pty.js');
const { withApprovalHook, withBoardWorkerSettings, withMcpConfig, noticeHooks } = await import('../server/agent-mcp.js');
const { trimNotice, runNoticeHook, headOf, NOTICE_EVENTS } = await import('../server/notice-hook.js');
const { trimPayload, billionHookSettings } = await import('../server/billion-hook.js');
const { billionHookEvent, receiveHook, _resetTurns } = await import('../server/billion-turns.js');
const { statusPayload, setStatusFacts, _resetStatus, STUCK_PREFIX } = await import('../server/billion-status.js');
const { statusLine } = await import('../public/modules/round.js');

const NOTICE_HOOK = fileURLToPath(new URL('../server/notice-hook.js', import.meta.url));
const log = () => ({ warn: vi.fn() });
const working = 'some output\n✻ Pondering… (12s · esc to interrupt)';
const dialog = ' Do you want to make this edit to a.txt?\n ❯ 1. Yes\n   2. No';

function fake(name, fields = {}) {
  const lines = [];
  return {
    id: `nt-${name}`, name, command: 'claude', agent: 'claude', state: 'WAITING', exited: false, ownerId: null,
    stateChangedAt: 0, recentStrippedLines: [], lastStrippedLine: '', isTUI: true, lastOutputAt: 0,
    pty: { write: vi.fn() }, ringBuffer: { getAll: () => lines, push: (d) => lines.push(d) }, ...fields,
  };
}
const typed = (s) => s.pty.write.mock.calls.map(c => c[0]).join('');

describe('the notification types', () => {
  it('takes each ask type as a wait, with Claude Code\'s message or its own words', () => {
    for (const type of ASK_TYPES) {
      const w = createWaiting({ log: log(), logged: new Set() });
      expect(w.notify({ notification_type: type, message: `About ${type}` }, 5)).toBe(true);
      expect(w.current).toEqual({ type, message: `About ${type}`, since: 5 });
      const bare = createWaiting({ log: log(), logged: new Set() });
      bare.notify({ notification_type: type });
      expect(bare.current.message).toMatch(/\w/);
    }
    expect(ASK_TYPES).toEqual(expect.arrayContaining(['permission_prompt', 'elicitation_dialog', 'elicitation_url_dialog']));
  });

  it('ends a wait on each settle type', () => {
    for (const type of SETTLE_TYPES) {
      const w = createWaiting({ log: log(), logged: new Set() });
      w.notify({ notification_type: 'elicitation_dialog', message: 'Pick one' });
      expect(w.notify({ notification_type: type })).toBe(true);
      expect(w.current).toBeNull();
    }
    expect(SETTLE_TYPES).toEqual(['idle_prompt', 'elicitation_complete', 'elicitation_response']);
  });

  it('leaves a wait alone on a quiet type, and logs nothing for it', () => {
    const l = log();
    const w = createWaiting({ log: l, logged: new Set() });
    w.notify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' });
    for (const type of QUIET_TYPES) expect(w.notify({ notification_type: type, message: 'x' })).toBe(false);
    expect(w.current.type).toBe('permission_prompt');
    expect(QUIET_TYPES).toContain('auth_success');
    expect(l.warn).not.toHaveBeenCalled();
  });

  it('the same notice twice is no change', () => {
    const w = createWaiting({ log: log(), logged: new Set() });
    const p = { notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' };
    expect(w.notify(p)).toBe(true);
    expect(w.notify(p)).toBe(false);
  });

  it('logs an unknown type once, across agents, and ignores it', () => {
    const l = log();
    const logged = new Set();
    const a = createWaiting({ who: 'Falcon', log: l, logged });
    const b = createWaiting({ who: 'Agent007', log: l, logged });
    expect(a.notify({ notification_type: 'brand_new_prompt', message: 'x' })).toBe(false);
    a.notify({ notification_type: 'brand_new_prompt' });
    b.notify({ notification_type: 'brand_new_prompt' });
    expect(l.warn).toHaveBeenCalledTimes(1);
    expect(l.warn.mock.calls[0][0]).toMatch(/Falcon's Claude Code sent a notification Agent 007 does not handle \(type "brand_new_prompt"\)/);
    b.notify({ notification_type: 'another_one' });
    expect(l.warn).toHaveBeenCalledTimes(2);
    expect(a.current).toBeNull();
  });

  it('shows a message flat, its hidden characters gone, and cut', () => {
    expect(noticeMessage('Claude needs‮ your\npermission', 'permission_prompt')).toBe('Claude needs your permission');
    expect(noticeMessage('x'.repeat(MESSAGE_CHARS + 50)).length).toBe(MESSAGE_CHARS);
  });
});

describe('a wait ends', () => {
  const ask = () => {
    const w = createWaiting({ log: log(), logged: new Set() });
    w.notify({ notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' }, 0);
    return w;
  };

  it('on output under a working footer after the notice, when it was answered before a quiet look', () => {
    const w = ask();
    expect(w.look(working, 300, 0)).toBe(false);            // the asking turn's footer, nothing printed since
    expect(w.look(working, 600, QUIET_MS - 1)).toBe(false); // output too close to the notice
    expect(w.look(working, 2500, 2400)).toBe(true);         // a spinner printing well after it
  });

  it('on the agent working again after a quiet look', () => {
    const w = ask();
    expect(w.look(dialog, 1000)).toBe(false);
    expect(w.look(dialog, 1000 + QUIET_MS)).toBe(false);
    expect(w.look(working, 3000)).toBe(true);
    expect(w.current).toBeNull();
  });

  it('not on the footer of the turn that asked, still on the screen when the notice lands', () => {
    const w = ask();
    expect(w.look(working, 100)).toBe(false);
    expect(w.look(working, 2000)).toBe(false);
    expect(w.current).not.toBeNull();
  });

  it('not on a blank repaint between two looks at that footer', () => {
    const w = ask();
    w.look(working, 100);
    for (const blank of ['', '\n  \n', null]) expect(w.look(blank, 1500)).toBe(false);
    expect(w.look(working, 3000)).toBe(false);
    expect(w.current).not.toBeNull();
  });

  it('not on one quiet frame between spinner ticks', () => {
    const w = ask();
    w.look(working, 100);
    w.look('some output', 200);       // a frame without the footer, shorter than QUIET_MS
    expect(w.look(working, 300)).toBe(false);
    expect(w.look('some output', 400)).toBe(false);
    expect(w.look(working, 400 + QUIET_MS - 1)).toBe(false);
    expect(w.current).not.toBeNull();
  });

  it('on its own Stop, not a subagent\'s', () => {
    const s = fake('Falcon');
    noteNotice(s, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' });
    expect(noteNotice(s, { hook_event_name: 'Stop', agent_id: 'sub-1' })).toBe(false);
    expect(s.asks.current).not.toBeNull();
    expect(noteNotice(s, { hook_event_name: 'Stop' })).toBe(true);
    expect(s.asks.current).toBeNull();
    expect(noteNotice(s, { hook_event_name: 'Stop' })).toBe(false);
  });

  it('on a settle notice', () => {
    const s = fake('Falcon');
    noteNotice(s, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick a branch' });
    expect(noteNotice(s, { hook_event_name: 'Notification', notification_type: 'elicitation_response' })).toBe(true);
  });

  it('on the one-second check that reads the end of its screen', () => {
    const s = fake('Falcon', { jobId: null });
    noteNotice(s, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' });
    s.ringBuffer.push(dialog);
    expect(lookForWaitEnd(s, null, 1000)).toBe(false);
    expect(lookForWaitEnd(s, null, 1000 + QUIET_MS)).toBe(false);
    s.ringBuffer.push(`\n${working}\n`);
    expect(lookForWaitEnd(s, null, 3000)).toBe(true);
    expect(s.asks.current).toBeNull();
  });
});

describe('the session while it waits', () => {
  it('is MESSAGE whatever the screen says, and back to the screen\'s state after', () => {
    const s = fake('Falcon', { lastOutputAt: Date.now() });
    expect(sessionState(s)).toBe('WORKING');
    noteNotice(s, { hook_event_name: 'Notification', notification_type: 'elicitation_url_dialog', message: 'Open a page' });
    expect(sessionState(s)).toBe('MESSAGE');
    s.asks.clear();
    expect(sessionState(s)).toBe('WORKING');
    noteNotice(s, { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' });
    s.exited = true;
    expect(sessionState(s)).toBe('DISCONNECTED');
  });
});

describe('workers\' hooks', () => {
  it('gives a Claude Code board worker Notification and Stop hooks with its own MCP config', () => {
    const args = withBoardWorkerSettings('claude', ['-p', 'x'], '/cfg/session-1.json');
    const settings = JSON.parse(args[1]);
    expect(Object.keys(settings.hooks)).toEqual(['Notification', 'Stop']);
    expect(settings.hooks.Notification[0].hooks[0].command).toContain('notice-hook.js" "/cfg/session-1.json"');
    expect(settings.hooks.Notification[0].hooks[0].command).not.toMatch(/Bearer|token/i);
    expect(settings.permissions.deny.length).toBeGreaterThan(0);
  });

  it('puts them beside the PermissionRequest hook on Agent007\'s cards', () => {
    const settings = JSON.parse(withApprovalHook('claude', [], '/cfg/session-2.json')[1]);
    expect(Object.keys(settings.hooks)).toEqual(['PermissionRequest', 'Notification', 'Stop']);
    expect(settings.hooks.Stop[0].hooks[0].command).toContain('"/cfg/session-2.json"');
  });

  it('gives Codex none: it has no Notification hook', () => {
    expect(withBoardWorkerSettings('codex', ['exec'], '/cfg/s.json')).toEqual(['exec']);
    expect(withMcpConfig('codex', [], '/cfg/s.json').join(' ')).not.toContain('notice-hook');
    expect(noticeHooks(null)).toEqual({});
  });

  it('the script keeps only the type, message and subagent id', () => {
    expect(trimNotice({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm', session_id: 's', transcript_path: '/t', cwd: '/w' }))
      .toEqual({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'm' });
    expect(trimNotice({ hook_event_name: 'Stop', agent_id: 'a1', last_assistant_message: 'secret' })).toEqual({ hook_event_name: 'Stop', agent_id: 'a1' });
    expect(NOTICE_EVENTS).toEqual(['Notification', 'Stop']);
  });

  describe('the script', () => {
    let seen = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => { seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); res.end('{"ok":true}'); });
    });
    const cfg = join(mkdtempSync(join(tmpdir(), 'a007-nt-cfg-')), 's.json');
    beforeAll(async () => {
      await new Promise(r => server.listen(0, '127.0.0.1', r));
      writeFileSync(cfg, JSON.stringify({ mcpServers: { 'agent-007-board': { url: `http://127.0.0.1:${server.address().port}/mcp`, headers: { Authorization: 'Bearer tok' } } } }));
    });
    afterAll(() => server.close());
    beforeEach(() => { seen = []; });

    it('posts to /hook/notice with the worker\'s token, prints nothing and exits 0', async () => {
      const { out, code } = await new Promise((resolve) => {
        const child = spawn(process.execPath, [NOTICE_HOOK, cfg]);
        let o = '';
        child.stdout.on('data', d => { o += d; });
        child.on('close', (c) => resolve({ out: o, code: c }));
        child.stdin.end(JSON.stringify({ hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash', cwd: '/w' }));
      });
      expect(out).toBe('');
      expect(code).toBe(0);
      expect(seen).toEqual([{ url: '/hook/notice', auth: 'Bearer tok', body: { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' } }]);
    });

    it('still reports a Stop too long to parse whole', async () => {
      const huge = Buffer.from(JSON.stringify({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'x'.repeat(1.2 * 1024 * 1024) }));
      expect(await runNoticeHook([cfg], huge)).toBe('posted');
      expect(seen.at(-1).body).toEqual({ hook_event_name: 'Stop' });
      expect(headOf('{"hook_event_name":"Stop","agent_id":"sub-1","last_assistant_message":"')).toEqual({ hook_event_name: 'Stop', agent_id: 'sub-1' });
      expect(headOf('{"last_assistant_message":"')).toBeNull();
    });

    it('ignores other hooks, and gives up quietly without a config or a server', async () => {
      expect(await runNoticeHook([cfg], Buffer.from(JSON.stringify({ hook_event_name: 'PreToolUse' })))).toBe('ignored');
      expect(await runNoticeHook([cfg], Buffer.from('not json'))).toBe('unreadable');
      expect(await runNoticeHook(['/no/such.json'], Buffer.from(JSON.stringify({ hook_event_name: 'Stop' })))).toBe('no config');
      const dead = join(mkdtempSync(join(tmpdir(), 'a007-nt-dead-')), 's.json');
      writeFileSync(dead, JSON.stringify({ mcpServers: { 'agent-007-board': { url: 'http://127.0.0.1:9/mcp', headers: { Authorization: 'Bearer x' } } } }));
      expect(await runNoticeHook([dead], Buffer.from(JSON.stringify({ hook_event_name: 'Stop' })), { timeoutMs: 500 })).toBe('dropped');
      expect(seen).toEqual([]);
    });
  });
});

describe('POST /hook/notice', () => {
  const A_TOKEN = mintAgentToken();
  const B_TOKEN = mintAgentToken();
  const BILLION_TOKEN = mintAgentToken();
  const broadcasts = [];
  const app = express();
  setupRoutes(app, mkdtempSync(join(tmpdir(), 'a007-nt-static-')), { broadcast: (m) => broadcasts.push(m) });
  const http = createServer(app);
  let base, a, b, billion;
  beforeAll(async () => {
    await new Promise(r => http.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${http.address().port}`;
  });
  afterAll(() => http.close());
  beforeEach(() => {
    sessions.clear();
    broadcasts.length = 0;
    a = fake('Falcon', { agentToken: A_TOKEN, jobId: 'job-a' });
    b = fake('Raven', { agentToken: B_TOKEN, jobId: 'job-b' });
    billion = fake('Agent007', { agentToken: BILLION_TOKEN, isBillion: true });
    for (const s of [a, b, billion]) sessions.set(s.id, s);
  });
  const post = (token, body) => fetch(`${base}/hook/notice`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  const ask = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' };

  it('reports on the token\'s own worker and card, never another\'s', async () => {
    expect(await (await post(A_TOKEN, { ...ask, card: 'job-b', session: b.id })).json()).toEqual({ ok: true, changed: true });
    expect(a.asks.current.message).toBe('Claude needs your permission to use Bash');
    expect(b.asks?.current ?? null).toBeNull();
    expect(cardAsk(a)).toMatchObject({ type: 'permission_prompt' });
    expect(cardAsk(b)).toBeNull();
    expect(broadcasts.some(m => m.type === 'jobs-list')).toBe(true);
    // B's Stop ends nothing of A's.
    await post(B_TOKEN, { hook_event_name: 'Stop' });
    expect(a.asks.current).not.toBeNull();
    await post(A_TOKEN, { hook_event_name: 'Stop' });
    expect(a.asks.current).toBeNull();
  });

  it('refuses a request with no token, and takes nothing from Agent007\'s agent token', async () => {
    expect((await post(null, ask)).ok).toBe(false);
    expect(await (await post(BILLION_TOKEN, ask)).json()).toEqual({ ok: false });
    expect(billion.asks).toBeUndefined();
  });

  it('puts the question on the in-progress card it belongs to', () => {
    config.jobs = [
      { id: 'job-a', title: 'Fix login', state: 'in-progress', agentSessionId: a.id, repoPath: '/tmp/x', postedAt: new Date().toISOString() },
      { id: 'job-b', title: 'Other', state: 'in-progress', agentSessionId: b.id, repoPath: '/tmp/x', postedAt: new Date().toISOString() },
    ];
    try {
      noteNotice(a, ask);
      const jobs = jobsPayload().jobs;
      expect(jobs.find(j => j.id === 'job-a').ask).toMatchObject({ type: 'permission_prompt', message: ask.message });
      expect(jobs.find(j => j.id === 'job-b').ask).toBeNull();
    } finally {
      config.jobs = [];
    }
  });
});

describe('a permission ask Agent007 holds shows once', () => {
  let billion, worker;
  beforeEach(() => {
    sessions.clear();
    billion = fake('Agent007', { isBillion: true, command: 'claude --dangerously-skip-permissions' });
    worker = fake('Falcon', { approvalsToBillion: true, jobId: 'job-f' });
    sessions.set(billion.id, billion);
    sessions.set(worker.id, worker);
  });
  afterEach(() => {
    clearApprovals();
    for (const s of [billion, worker]) dropMessages(s.id);
  });
  const notice = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Write' };
  const idOf = () => typed(billion).match(/\[Approval ([0-9a-f]+)\]/)[1];

  it('as Agent007\'s while it decides, and on the card once it hands the ask to the owner', async () => {
    const answer = requestApproval(worker, { tool_name: 'Write', tool_input: { file_path: '/x' } });
    noteNotice(worker, notice);
    expect(cardAsk(worker)).toBeNull();
    const sent = [];
    expect(noteCardAsk(worker, m => sent.push(m))).toBe(false);
    answerApproval(idOf(), 'owner');
    await answer;
    expect(cardAsk(worker)).toMatchObject({ type: 'permission_prompt' });
    expect(noteCardAsk(worker, m => sent.push(m))).toBe(true);
    expect(sent.map(m => m.type)).toEqual(['jobs-list']);
  });

  it('stays while Agent007 still holds another of the worker\'s requests', async () => {
    const first = requestApproval(worker, { tool_name: 'Write', tool_input: { file_path: '/x' } });
    const firstId = idOf();
    requestApproval(worker, { tool_name: 'Edit', tool_input: { file_path: '/y' } });
    noteNotice(worker, notice);
    answerApproval(firstId, 'allow');
    await first;
    expect(worker.asks.current).not.toBeNull();
  });

  it('is redacted on the card, as on Agent007\'s status line', () => {
    const token = '123456789:AAHfakefakefakefakefakefakefakefake';
    process.env.TELEGRAM_BOT_TOKEN = token;
    try {
      noteNotice(worker, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: `Paste ${token} here` });
      expect(cardAsk(worker).message).toBe('Paste <token> here');
    } finally {
      delete process.env.TELEGRAM_BOT_TOKEN;
    }
  });

  it('and gone once Agent007 answers it', async () => {
    const answer = requestApproval(worker, { tool_name: 'Write', tool_input: { file_path: '/x' } });
    noteNotice(worker, notice);
    answerApproval(idOf(), 'allow');
    await answer;
    expect(worker.asks.current).toBeNull();
  });

  it('a question that is not a permission ask shows while Agent007 holds one', () => {
    requestApproval(worker, { tool_name: 'Write', tool_input: { file_path: '/x' } });
    noteNotice(worker, { hook_event_name: 'Notification', notification_type: 'elicitation_dialog', message: 'Pick a branch' });
    expect(cardAsk(worker)).toMatchObject({ type: 'elicitation_dialog' });
  });
});

describe('Agent007\'s Notification hook', () => {
  let billion;
  beforeEach(() => {
    _resetTurns();
    _resetStatus();
    _resetLogged();
    sessions.clear();
    billion = fake('Agent007', { isBillion: true, state: 'WORKING' });
    sessions.set(billion.id, billion);
    setStatusFacts(() => ({ billion, workers: 0, nextRoundAt: null }));
  });
  afterEach(() => { _resetTurns(); _resetStatus(); sessions.clear(); });
  const ask = { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: 'Claude needs your permission to use Bash' };

  it('runs the same hook script, keeping the type and message', () => {
    const s = billionHookSettings({ config: '/c/hook.json', spool: '/c/spool', node: '/bin/node', script: '/s/hook.js' });
    expect(s.hooks.Notification[0].hooks[0].command).toBe(s.hooks.Stop[0].hooks[0].command);
    expect(trimPayload({ ...ask, session_id: 's', transcript_path: '/t' })).toEqual({ ...ask, session_id: 's' });
  });

  it('says on the status line that Agent007 is stuck on a question, until its next turn event', async () => {
    expect(await billionHookEvent(ask)).toMatchObject({ waiting: true, changed: true });
    const s = statusPayload();
    expect(s.text).toBe(`${STUCK_PREFIX}: Claude needs your permission to use Bash`);
    expect(s.question).toMatchObject({ type: 'permission_prompt' });
    expect(s.working).toBe(false);
    expect(statusLine({ ...s, awaitingReply: true })).toMatch(/^Stuck on a question in its terminal: Claude needs your permission/);
    for (const end of [{ hook_event_name: 'Stop' }, { hook_event_name: 'UserPromptSubmit', prompt: 'hi', prompt_id: 'p1' }]) {
      await billionHookEvent(ask);
      await billionHookEvent(end);
      expect(statusPayload().question).toBeNull();
    }
    await billionHookEvent({ hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id: 'p2' });
    await billionHookEvent(ask);
    await billionHookEvent({ hook_event_name: 'PreToolUse', prompt_id: 'p2', tool_name: 'Bash', tool_input: { command: 'ls' } });
    expect(statusPayload().question).not.toBeNull();   // PreToolUse comes before the dialog
    await billionHookEvent({ hook_event_name: 'PostToolUse', prompt_id: 'p2', tool_name: 'Bash' });
    expect(statusPayload().question).toBeNull();
  });

  it('ends on a settle notice, and ignores a subagent\'s Stop', async () => {
    await billionHookEvent(ask);
    await billionHookEvent({ hook_event_name: 'Stop', agent_id: 'sub' });
    expect(statusPayload().question).not.toBeNull();
    await billionHookEvent({ hook_event_name: 'Notification', notification_type: 'idle_prompt', message: 'Claude is waiting for your input' });
    expect(statusPayload().question).toBeNull();
  });

  it('takes a notice and its end the hook spooled in a busy moment, from this Agent007', async () => {
    billion.createdAt = 1000;
    const spool = mkdtempSync(join(tmpdir(), 'a007-nt-busy-'));
    writeFileSync(join(spool, '000000000000001-1-aa.json'), JSON.stringify({ ...ask, spooled_at: 2000 }));
    await receiveHook(null, { spool });
    expect(billion.asks.current).not.toBeNull();
    writeFileSync(join(spool, '000000000000002-1-bb.json'), JSON.stringify({ hook_event_name: 'Stop', spooled_at: 3000 }));
    await receiveHook(null, { spool });
    expect(billion.asks.current).toBeNull();
    writeFileSync(join(spool, '000000000000003-1-cc.json'), JSON.stringify({ ...ask, spooled_at: 500 }));
    await receiveHook(null, { spool });
    expect(billion.asks.current).toBeNull();   // from the Agent007 before this one
  });

  it('a subagent\'s tool finishing leaves the main agent\'s question up', async () => {
    await billionHookEvent({ hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id: 'p3' });
    await billionHookEvent(ask);
    await billionHookEvent({ hook_event_name: 'PostToolUse', prompt_id: 'p3', tool_name: 'Read', agent_id: 'sub-1' });
    expect(statusPayload().question).not.toBeNull();
  });

  it('takes no notice from the spool: it is from an Agent007 that is gone', async () => {
    const spool = mkdtempSync(join(tmpdir(), 'a007-nt-spool-'));
    writeFileSync(join(spool, '000000000000001-1-aa.json'), JSON.stringify(ask));
    await receiveHook(null, { spool });
    expect(billion.asks?.current ?? null).toBeNull();
    await billionHookEvent(ask);
    writeFileSync(join(spool, '000000000000002-1-bb.json'), JSON.stringify({ hook_event_name: 'Stop' }));
    await receiveHook(null, { spool });
    expect(billion.asks.current).not.toBeNull();
  });

  it('tells the tab when the screen ends Agent007\'s wait', () => {
    noteNotice(billion, ask, 0);
    billion.ringBuffer.push(dialog);
    lookForWaitEnd(billion, () => {}, 1000);
    lookForWaitEnd(billion, () => {}, 1000 + QUIET_MS);
    billion.ringBuffer.push(`\n${working}\n`);
    const sent = [];
    expect(lookForWaitEnd(billion, m => sent.push(m), 3000)).toBe(true);
    expect(sent.find(m => m.type === 'billion-status')?.question).toBeNull();
  });

  it('reads as MESSAGE while Agent007 waits, so nothing is typed into it', () => {
    noteNotice(billion, ask);
    expect(sessionState(billion)).toBe('MESSAGE');
  });
});
