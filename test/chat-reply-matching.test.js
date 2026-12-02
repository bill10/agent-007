// Which of the owner's messages a reply of Agent007's answers (server/owner.js,
// server/billion-turns.js, server/billion-status.js):
// - a typed answer to a question ("Answers Q3" in the box, or a Telegram reply
//   to the question) waits for its reply like any message, and the closing
//   text of the turn it opens is shown as that reply;
// - a note Agent007 posts from a turn the owner did not start (a board notice,
//   a scheduled cycle) answers none of their waiting messages: the waiting
//   message keeps its steps until its own turn's closing text arrives.
// Made-up messages only.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { rmSync } from 'fs';
import { join } from 'path';
import { ownerSays, chatMessages, notifyOwner, tellOwner, waitingItems, cancelOwnerMessage, reopenQuestion, answerWaiting, markNoReply, APP_PREFIX } from '../server/owner.js';
import { statusPayload, setStatusFacts, setBillionStatus, _resetStatus } from '../server/billion-status.js';
import { billionHookEvent, _resetTurns, TURN_FILE } from '../server/billion-turns.js';
import { dropMessages } from '../server/messages.js';
import { sessions, CONFIG_DIR } from '../server/state.js';

let b;
let clock = Date.now();
const tick = () => (clock += 120_000);
const typed = () => b.pty.write.mock.calls.map(c => c[0]).join('').replace(/\x1b\[20[01]~/g, '');
const lastLine = () => typed().split('\r').filter(Boolean).at(-1);
const ups = (prompt, id) => ({ hook_event_name: 'UserPromptSubmit', prompt_id: id, session_id: 's1', prompt });
const pre = (description, id, use) => ({ hook_event_name: 'PreToolUse', prompt_id: id, tool_name: 'Bash', tool_input: { description }, tool_use_id: use });
const stop = (text, id) => ({ hook_event_name: 'Stop', prompt_id: id, session_id: 's1', last_assistant_message: text });
const replies = () => chatMessages().filter(m => m.from === 'agent007' && !m.q);
const find = (id) => chatMessages().find(m => m.id === id);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ ok: true, result: { message_id: 7 } }) })));
  for (const f of ['waiting.json', 'chat.json', TURN_FILE]) rmSync(join(CONFIG_DIR, f), { force: true });
  _resetStatus();
  _resetTurns();
  b = {
    id: 'reply-billion', name: 'Agent007', isBillion: true, command: 'claude', agent: 'claude', state: 'WAITING', exited: false,
    ownerId: null, stateChangedAt: Date.now() - 5000, recentStrippedLines: [], isTUI: true, lastOutputAt: 0, pty: { write: vi.fn() },
  };
  sessions.set(b.id, b);
  setStatusFacts(() => ({ billion: b }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessions.delete(b.id);
  dropMessages(b.id);
  _resetStatus();
  _resetTurns();
});

describe('a typed answer to a question ("Q3: …")', () => {
  it('waits for its reply, and the closing text of its turn shows as that reply', async () => {
    await notifyOwner('Ship the docs change today?', { env: {}, now: tick(), queue: false });
    const [q] = waitingItems();
    const sent = await ownerSays('yes, after lunch', { answers: q.id });
    expect(sent).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(typed()).toContain(`${APP_PREFIX} Q1: yes, after lunch (re: "Ship the docs change today?")`));
    const answer = chatMessages().find(m => m.from === 'owner');
    expect(answer).toMatchObject({ text: 'yes, after lunch', re: 1, awaitsReply: true });
    expect(statusPayload().pending).toEqual([answer.id]);

    const promptLine = lastLine();
    expect(await billionHookEvent(ups(promptLine, 'p1'))).toEqual({ turn: 'owner' });
    await billionHookEvent(pre('Open the docs branch', 'p1', 'tu1'));
    expect(statusPayload().progress[answer.id].map(s => s.text)).toEqual(['Open the docs branch']);
    const result = await billionHookEvent(stop('Got it: I will merge the docs change after lunch.', 'p1'));
    expect(result.reply).toBeTruthy();
    expect(replies().map(m => [m.text, m.replyTo])).toEqual([['Got it: I will merge the docs change after lunch.', answer.id]]);
    expect(replies()[0].workDetails.map(s => s.text)).toEqual(['Open the docs branch']);
    expect(statusPayload().pending).toEqual([]);
  });

  it('a typed answer of files alone is still matched to its turn', async () => {
    await notifyOwner('Send me the mockup?', { env: {}, now: tick(), queue: false });
    const [q] = waitingItems();
    const png = { name: 'mock.png', type: 'image/png', data: Buffer.from('not really a png').toString('base64') };
    expect(await ownerSays('', { answers: q.id, files: [png] })).toMatchObject({ ok: true });
    const answer = chatMessages().find(m => m.from === 'owner');
    await vi.waitFor(() => expect(typed()).toContain('Q1: mock.png'));
    expect(await billionHookEvent(ups(lastLine(), 'p1'))).toEqual({ turn: 'owner' });
    await billionHookEvent(stop('Thanks, looking at it.', 'p1'));
    expect(replies()[0].replyTo).toBe(answer.id);
  });

  it('a queued answer the owner cancels opens its question again', async () => {
    b.state = 'WORKING';   // mid-turn: the answer waits in Agent007's queue
    await notifyOwner('Rename the repo?', { env: {}, now: tick(), queue: false });
    const [q] = waitingItems();
    await ownerSays('no', { answers: q.id });
    const answer = chatMessages().find(m => m.from === 'owner');
    expect(answer.queued).toBe(true);
    expect(cancelOwnerMessage(answer.id)).toMatchObject({ ok: true });
    expect(waitingItems()[0].status).toBe('open');
    expect(statusPayload().pending).toEqual([]);
  });
});

describe('a typed answer, the edges', () => {
  it('is in the thread, waiting, before a slow phone edit is done, so a turn opened meanwhile is the owner\'s', async () => {
    const env = { TELEGRAM_BOT_TOKEN: '1:x', TELEGRAM_CHAT_ID: '42' };
    await notifyOwner('Pause the nightly job?', { env, now: tick(), queue: false, urgency: 'blocking' });
    const [q] = waitingItems();
    expect(q.tgMessageId).toBeTruthy();
    let release;
    vi.stubGlobal('fetch', vi.fn(() => new Promise(r => { release = () => r({ ok: true, json: async () => ({ ok: true, result: {} }) }); })));
    const answering = answerWaiting(q.id, 'yes, for a week', 'app', { env, typed: true });
    await vi.waitFor(() => expect(typed()).toContain('Q1: yes, for a week'));
    expect(await billionHookEvent(ups(lastLine(), 'p1'))).toEqual({ turn: 'owner' });
    release();
    await answering;
  });

  it('on an Agent007 that reports no turns, waits for no reply, as before', async () => {
    b.agent = 'codex';
    await notifyOwner('Archive the old repo?', { env: {}, now: tick(), queue: false });
    await ownerSays('no', { answers: waitingItems()[0].id });
    const answer = chatMessages().find(m => m.from === 'owner');
    expect(answer.awaitsReply).toBeUndefined();
    expect(statusPayload().pending).toEqual([]);
  });

  it('Cancel does not reopen a question something else answered since', async () => {
    b.state = 'WORKING';
    await notifyOwner('Rename the repo?', { env: {}, now: tick(), queue: false, choices: ['yes', 'no'] });
    const [q] = waitingItems();
    await ownerSays('maybe later', { answers: q.id });
    const answer = chatMessages().find(m => m.from === 'owner');
    expect((await reopenQuestion({ number: 1 })).ok).toBe(true);
    await answerWaiting(q.id, 'no', 'app');
    cancelOwnerMessage(answer.id);
    expect(waitingItems()[0]).toMatchObject({ status: 'answered', answer: 'no' });
  });

  it('an Undo within the minute opens no turn on the answer', async () => {
    await notifyOwner('Ship it?', { env: {}, now: tick(), queue: false });
    const [q] = waitingItems();
    await ownerSays('yes', { answers: q.id });
    await vi.waitFor(() => expect(typed()).toContain('Q1: yes'));
    expect(await billionHookEvent(ups(`${APP_PREFIX} Q1: undo my answer "yes"; the question is open again.`, 'p1'))).toEqual({ turn: 'background' });
  });
});

describe('a note from a turn the owner did not start', () => {
  it('does not answer the waiting message; the steps stay until the real reply, which shows under it', async () => {
    // The owner's message is queued while Agent007 works on a board notice.
    b.state = 'WORKING';
    expect(await billionHookEvent(ups('[Job board] Card 7 moved to Review.', 'bg1'))).toEqual({ turn: 'background' });
    await ownerSays('How did the nightly build go?');
    const mine = chatMessages().find(m => m.from === 'owner');
    expect(mine.queued).toBe(true);

    // The board turn posts a note and sets its status: neither is the owner's.
    const note = await tellOwner('Card 7 is in Review: the export fix.', { now: tick() });
    expect(note.ok).toBe(true);
    setBillionStatus('Reading card 7');
    expect(replies().map(m => [m.text, m.replyTo ?? null])).toEqual([['Card 7 is in Review: the export fix.', null]]);
    expect(statusPayload().pending).toEqual([mine.id]);
    expect(find(mine.id).workDetails).toBeUndefined();
    await billionHookEvent(stop('Noted card 7.', 'bg1'));

    // Agent007 rests, the owner's message is typed in: its own turn.
    b.state = 'WAITING';
    const { flushMessages } = await import('../server/messages.js');
    flushMessages(b, Date.now() + 60_000);
    await vi.waitFor(() => expect(typed()).toContain(`${APP_PREFIX} How did the nightly build go?`));
    expect(await billionHookEvent(ups(`${APP_PREFIX} How did the nightly build go?`, 'p2'))).toEqual({ turn: 'owner' });
    await billionHookEvent(pre('Check the nightly run', 'p2', 'tu1'));
    await billionHookEvent(pre('Read the failing test', 'p2', 'tu2'));
    // A second note mid-turn, from yet another background turn, cannot happen
    // while this turn is open; but a tell_owner here is an early part of the reply.
    expect(statusPayload().progress[mine.id].map(s => s.text)).toEqual(['Check the nightly run', 'Read the failing test']);
    expect(statusPayload().currentRequest).toBe(mine.id);

    await billionHookEvent(stop('The nightly build passed after one flaky retry.', 'p2'));
    const answer = replies().find(m => m.replyTo === mine.id);
    expect(answer).toMatchObject({ text: 'The nightly build passed after one flaky retry.' });
    expect(answer.workDetails.map(s => s.text)).toEqual(['Check the nightly run', 'Read the failing test']);
    expect(statusPayload().pending).toEqual([]);
  });

  it('even one that names the waiting message with reply_to answers nothing, and says so', async () => {
    await ownerSays('Any news on the invoices job?');
    const mine = chatMessages().find(m => m.from === 'owner');
    expect(await billionHookEvent(ups('Scheduled: run one operating cycle.', 'bg1'))).toEqual({ turn: 'background' });
    const note = await tellOwner('Cycle: all quiet.', { now: tick(), replyTo: mine.id.slice(0, 8) });
    expect(note.note).toMatch(/not started by the owner/);
    expect(replies()[0].replyTo).toBeUndefined();
    expect(statusPayload().pending).toEqual([mine.id]);
  });

  it('may still answer, by reply_to, a message whose own turn ended with no reply', async () => {
    await ownerSays('Is the backup done?');
    const mine = chatMessages().find(m => m.from === 'owner');
    markNoReply(mine.id, true);
    expect(await billionHookEvent(ups('Scheduled: run one operating cycle.', 'bg1'))).toEqual({ turn: 'background' });
    await tellOwner('Yes, the backup finished at 02:10.', { now: tick() });
    expect(replies()[0].replyTo).toBeUndefined();
    await tellOwner('Yes, the backup finished at 02:10.', { now: tick(), replyTo: mine.id.slice(0, 8) });
    expect(replies()[1].replyTo).toBe(mine.id);
    expect(statusPayload().pending).toEqual([]);
  });
});
