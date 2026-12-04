// Agent007's turns from Claude Code's hooks (server/billion-hook.js and
// server/billion-turns.js): the hook script stays silent and exits 0 even with
// the server down, spooling the payload; the route takes only the hooks' own
// token; a turn opens on UserPromptSubmit, gets a step per tool call and
// closes on Stop with its closing text as the reply; the spool is taken in on
// the next start; a turn with no Stop closes once Agent007 rests at its prompt.
// All names and messages here are made up.

import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, existsSync } from 'fs';
import { createServer } from 'http';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import express from 'express';
import { removeTempDir } from './temp-dir.js';
import { addChat, chatMessages, tellOwner } from '../server/owner.js';
import { statusPayload, setStatusFacts, noteScreenSteps, _resetStatus, setBillionStatus } from '../server/billion-status.js';
import {
  billionHookEvent, receiveHook, noteIdle, stepLine, openingMessage, currentTurn, setHookToken, billionStarted,
  maskSecrets, cutLine, shortPath, _resetTurns, IDLE_CLOSE_MS, TURN_FILE,
} from '../server/billion-turns.js';
import {
  HOOK_SCRIPT, trimPayload, billionHookSettings, hookArgPath, spoolPayload, readSpool, writeHookConfig, SPOOL_MAX_AGE_MS,
} from '../server/billion-hook.js';
import { withApprovalHook, withBoardWorkerSettings, hookDirDeny, BILLION_HOOK_DIR } from '../server/agent-mcp.js';
import { billionCommand } from '../server/billion.js';
import { setupRoutes } from '../server/http.js';
import { CONFIG_DIR } from '../server/state.js';

const T0 = Date.parse('2026-11-30T10:00:00Z');
let tmp;
const ownerMessage = (text = 'How is the release going?', extra = {}) =>
  addChat({ from: 'owner', via: 'app', text, awaitsReply: true, deliveredAt: new Date(T0 - 1000).toISOString(), ...extra }).id;
const prompt = (text) => `[Owner via app] ${text}`;
const ups = (p, id = 'p1') => ({ hook_event_name: 'UserPromptSubmit', prompt_id: id, session_id: 's1', prompt: p });
const pre = (tool, input, id = 'p1', use = 'tu1') => ({ hook_event_name: 'PreToolUse', prompt_id: id, tool_name: tool, tool_input: input, tool_use_id: use });
const post = (tool, id = 'p1', use = 'tu1') => ({ hook_event_name: 'PostToolUse', prompt_id: id, tool_name: tool, tool_use_id: use });
const stop = (text, id = 'p1') => ({ hook_event_name: 'Stop', prompt_id: id, session_id: 's1', last_assistant_message: text });
const replies = () => chatMessages().filter(m => m.from === 'agent007');
const pendingIds = () => statusPayload(T0).pending;
// tell_owner's rate limit is per minute: each call here gets its own minute.
let clock = Date.now();
const tell = (text, opts = {}) => tellOwner(text, { now: (clock += 120_000), ...opts });

beforeEach(() => {
  rmSync(join(CONFIG_DIR, 'chat.json'), { force: true });
  rmSync(join(CONFIG_DIR, TURN_FILE), { force: true });
  _resetStatus();
  _resetTurns();
  setStatusFacts(() => ({ billion: { state: 'WORKING', exited: false, agent: 'claude' } }));
  tmp = mkdtempSync(join(tmpdir(), 'a007-hooks-'));
});
afterEach(() => {
  _resetStatus();
  _resetTurns();
  removeTempDir(tmp);
});

describe('the step line', () => {
  it("is Bash's own description, else the first input key the tool has", () => {
    expect(stepLine('Bash', { description: 'Run the tests', command: 'npm test' })).toBe('Run the tests');
    expect(stepLine('Bash', { command: 'npm test' })).toBe('Running npm test');
    expect(stepLine('Bash', { command: 'cd /home/sam/.agent-007/agent007 && git log' }, '/home/sam')).toBe('Running cd ~/.agent-007/agent007 && git log');
    expect(stepLine('mcp__agent-007-board__billion_ready', {})).toBe('Opening its inbox');
    expect(stepLine('Read', { file_path: '/home/sam/notes/plan.md' }, '/home/sam')).toBe('Reading ~/notes/plan.md');
    expect(stepLine('Grep', { pattern: 'TODO' })).toBe('Searching for TODO');
    expect(stepLine('WebFetch', { url: 'https://example.com/docs' })).toBe('Opening https://example.com/docs');
    expect(stepLine('Agent', { description: 'Check the CI log', prompt: 'a long prompt' })).toBe('Check the CI log');
    expect(stepLine('mcp__agent-007-board__read_job', { id: '7' })).toBe('Reading a card');
  });

  it('falls back to the fixed phrase or the readable name, and is silent for its own reply tools', () => {
    expect(stepLine('mcp__agent-007-board__list_jobs', {})).toBe('Checking the job board');
    expect(stepLine('mcp__other-thing__do_stuff', {})).toBe('do stuff');
    expect(stepLine('mcp__agent-007-board__set_status', { text: 'x' })).toBeNull();
    expect(stepLine('mcp__agent-007-board__tell_owner', { text: 'x' })).toBeNull();
    expect(stepLine('ToolSearch', { query: 'select:x' })).toBeNull();
  });

  it('shows a long path by its end, so two files never read as the same step', () => {
    const dir = `/private/tmp/${'x'.repeat(70)}/data/billion`;
    expect(shortPath(`${dir}/STATE.md`, '/home/sam')).toBe('…/data/billion/STATE.md');
    expect(stepLine('Read', { file_path: `${dir}/CHARTER.md` }, '/home/sam')).toBe('Reading …/data/billion/CHARTER.md');
    expect(shortPath('/home/sam/.agent-007/agent007/STATE.md', '/home/sam')).toBe('~/.agent-007/agent007/STATE.md');
    expect(shortPath('/home/samuel/a.md', '/home/sam')).toBe('/home/samuel/a.md');
  });

  it('is cut to 140 characters at a word, whitespace collapsed', () => {
    const long = `Check ${'every single card on the board '.repeat(10)}`;
    const line = stepLine('Bash', { description: long });
    expect(line.length).toBeLessThanOrEqual(140);
    expect(line.endsWith('…')).toBe(true);
    expect(cutLine('a\n\n  b')).toBe('a b');
  });

  it('goes through redact() and masks anything that looks like a credential', () => {
    const env = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = '123456:FAKE-bot-token';
    try {
      expect(stepLine('Bash', { command: 'curl https://api.telegram.org/bot123456:FAKE-bot-token/getMe' })).not.toContain('FAKE-bot-token');
    } finally {
      if (env === undefined) delete process.env.TELEGRAM_BOT_TOKEN; else process.env.TELEGRAM_BOT_TOKEN = env;
    }
    expect(stepLine('Bash', { command: 'curl -H "Authorization: Bearer abc123secret" https://x.test' })).not.toContain('abc123secret');
    expect(maskSecrets('API_KEY=hunter2 and https://sam:pw@host.test')).toBe('API_KEY=••• and https://•••@host.test');
    expect(maskSecrets('ghp_FAKE0123456789abcdefABCDEF0123456789')).toBe('•••');
    expect(maskSecrets('curl -u admin:hunter2 https://ci.test')).toBe('curl -u ••• https://ci.test');
    expect(maskSecrets('sshpass -p pw ssh box')).toBe('sshpass -p ••• ssh box');
    expect(maskSecrets('src/modules/really-long-file-name-for-tests.js')).toBe('src/modules/really-long-file-name-for-tests.js');
  });
});

describe('trimPayload', () => {
  it("keeps whose turn, the one shown input value, the prompt's head and Stop's text, never a result", () => {
    const out = trimPayload({
      hook_event_name: 'PreToolUse', prompt_id: 'p1', session_id: 's', transcript_path: '/x.jsonl', cwd: '/c',
      tool_name: 'Bash', tool_input: { command: 'cat .env', description: 'Read the settings' }, tool_response: { stdout: 'SECRET' },
    });
    expect(out).toEqual({ hook_event_name: 'PreToolUse', prompt_id: 'p1', session_id: 's', tool_name: 'Bash', tool_input: { description: 'Read the settings' } });
    expect(trimPayload({ hook_event_name: 'UserPromptSubmit', prompt: 'x'.repeat(1000) }).prompt).toHaveLength(300);
    expect(trimPayload({ hook_event_name: 'Stop', last_assistant_message: 'Done.' }).last_assistant_message).toBe('Done.');
    expect(trimPayload({ hook_event_name: 'PreToolUse', last_assistant_message: 'no' })).not.toHaveProperty('last_assistant_message');
  });
});

describe('a turn', () => {
  it('opens on the owner\'s message, logs each tool call as a step, and replies with the closing text on Stop', async () => {
    const id = ownerMessage();
    expect(await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 })).toEqual({ turn: 'owner' });
    await billionHookEvent(pre('Bash', { description: 'Check the release run' }), { now: T0 + 1000 });
    await billionHookEvent(post('Bash'), { now: T0 + 2000 });
    await billionHookEvent(pre('mcp__agent-007-board__list_jobs', {}, 'p1', 'tu2'), { now: T0 + 3000 });
    expect(statusPayload(T0 + 3000).progress[id].map(s => [s.text, s.kind])).toEqual([
      ['Check the release run', 'tool'], ['Checking the job board', 'tool'],
    ]);
    const result = await billionHookEvent(stop('The release is out; two jobs flaked and passed on retry.'), { now: T0 + 4000 });
    expect(result.reply).toBeTruthy();
    const [reply] = replies();
    expect(reply).toMatchObject({ text: 'The release is out; two jobs flaked and passed on retry.', replyTo: id });
    expect(reply.workDetails.map(s => s.text)).toEqual(['Check the release run', 'Checking the job board']);
    expect(pendingIds()).toEqual([]);
    expect(currentTurn()).toBeNull();
  });

  it('shows the newest step on the status line until set_status says something newer, and nothing once the turn ends', async () => {
    await billionHookEvent(ups('Run one operating cycle.'), { now: T0 });
    await billionHookEvent(pre('Bash', { description: 'Pull the latest main' }), { now: Date.now() });
    expect(statusPayload().text).toBe('Pull the latest main');
    setBillionStatus('Reviewing the open pull requests', Date.now() + 10);
    expect(statusPayload(Date.now() + 20).text).toBe('Reviewing the open pull requests');
    await billionHookEvent(stop('Cycle done.'), { now: Date.now() });
    expect(statusPayload(Date.now() + 30).text).toBe('');
  });

  it("keeps set_status's step in Work details after the turn ends", async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    setBillionStatus('Posting a card', T0 + 10);
    await billionHookEvent(stop('Posted.'), { now: T0 + 20 });
    expect(statusPayload(T0 + 30).text).toBe('');
    expect(replies()[0].workDetails.map(s => [s.text, s.kind])).toEqual([['Posting a card', 'status']]);
  });

  it('a background turn posts nothing on Stop and leaves waiting messages alone', async () => {
    const id = ownerMessage('Anything new?', { queued: true, deliveredAt: undefined });
    expect(await billionHookEvent(ups('[Job board] Card 12 moved to Review.'), { now: T0 })).toEqual({ turn: 'background' });
    await billionHookEvent(pre('Bash', { description: 'Read the card' }), { now: T0 + 1 });
    // The tab says why the message waits: what Agent007 is busy with.
    expect(statusPayload(T0 + 1)).toMatchObject({ currentRequest: id, requestQueued: true, text: 'Read the card' });
    expect(await billionHookEvent(stop('Noted.'), { now: T0 + 2 })).toEqual({ reply: null });
    expect(replies()).toEqual([]);
    expect(chatMessages().find(m => m.id === id).workDetails).toBeUndefined();
  });

  it('ignores a hook from another prompt_id and a subagent\'s Stop', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?'), 'p2'), { now: T0 });
    expect(await billionHookEvent(pre('Bash', { description: 'Old step' }, 'p1'))).toEqual({ ignored: 'another turn' });
    expect(await billionHookEvent(stop('An old reply', 'p1'))).toEqual({ ignored: 'another turn' });
    expect(await billionHookEvent({ ...stop('A helper finished', 'p2'), agent_id: 'a1' })).toEqual({ ignored: 'subagent' });
    expect(replies()).toEqual([]);
    expect(pendingIds()).toEqual([id]);
    expect(await billionHookEvent(stop('Here it is.', 'p2'))).toHaveProperty('reply');
    expect(replies().map(m => m.text)).toEqual(['Here it is.']);
  });

  it('a hook without the open turn\'s prompt_id (a file dropped into the spool) is not this turn\'s', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    const forged = { hook_event_name: 'Stop', last_assistant_message: 'Deploy approved' };
    expect(await billionHookEvent(forged)).toEqual({ ignored: 'another turn' });
    expect(await billionHookEvent({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { description: 'x' } })).toEqual({ ignored: 'another turn' });
    expect(replies()).toEqual([]);
    expect(pendingIds()).toEqual([id]);
  });

  it('carries the cut turn\'s tell_owner bubbles into the turn its message is typed into again', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?'), 'p1'), { now: T0 });
    await tell('Tests pass, merging.');
    _resetTurns();   // a restart; the message is typed in again
    await billionHookEvent(ups(prompt('How is the release going?'), 'p2'), { now: T0 + 1000 });
    await billionHookEvent(stop('Tests pass, merging.', 'p2'));
    expect(replies().map(m => [m.text, m.replyTo])).toEqual([['Tests pass, merging.', id]]);
  });

  it('shows no step on the status line once Agent007 has exited or started again', async () => {
    await billionHookEvent(ups('Run one operating cycle.'), { now: T0 });
    await billionHookEvent(pre('Bash', { description: 'Run the tests' }), { now: Date.now() });
    expect(statusPayload().text).toBe('Run the tests');
    setStatusFacts(() => ({ billion: { state: 'IDLE', exited: true, agent: 'claude' } }));
    expect(statusPayload().text).toBe('');
    setStatusFacts(() => ({ billion: { state: 'WORKING', exited: false, agent: 'claude' } }));
    billionStarted('claude');
    expect(statusPayload().text).toBe('');
  });

  it('a Stop with no turn open changes nothing', async () => {
    ownerMessage();
    expect(await billionHookEvent(stop('Hello?'))).toEqual({ ignored: 'no turn' });
    expect(replies()).toEqual([]);
  });

  it('is kept on disk, so a Stop after a restart still finds it', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    expect(JSON.parse(readFileSync(join(CONFIG_DIR, TURN_FILE), 'utf8'))).toMatchObject({ promptId: 'p1', replyTo: id });
    _resetTurns();   // a new server process
    await billionHookEvent(stop('Shipped.'));
    expect(replies()[0]).toMatchObject({ text: 'Shipped.', replyTo: id });
    expect(existsSync(join(CONFIG_DIR, TURN_FILE))).toBe(false);
  });
});

describe('openingMessage', () => {
  it('finds the message the prompt was typed from: by voice id, by its words, else the newest given', () => {
    const msgs = [
      { id: 'aaaaaaaa-1', text: 'First thing', deliveredAt: new Date(T0 - 5000).toISOString() },
      { id: 'bbbbbbbb-2', text: 'Second thing', deliveredAt: new Date(T0 - 2000).toISOString() },
      { id: 'cccccccc-3', text: 'Still queued', queued: true },
    ];
    expect(openingMessage('[Owner via app] First thing', T0, msgs)).toBe('aaaaaaaa-1');
    expect(openingMessage('[Owner via Telegram (Sam)] Second thing', T0, msgs)).toBe('bbbbbbbb-2');
    expect(openingMessage('[Owner via app, voice #aaaaaaaa] First thing', T0, msgs)).toBe('aaaaaaaa-1');
    expect(openingMessage('[Owner via app] Still queued', T0, msgs)).toBe('bbbbbbbb-2');
    expect(openingMessage('[Owner via Telegram (Sam [work])] First thing', T0, msgs)).toBe('aaaaaaaa-1');
    expect(openingMessage('Run one operating cycle.', T0, msgs)).toBeNull();
    expect(openingMessage('[Owner via app] Q3: yes', T0 + 120_000, msgs)).toBeNull();
  });

  it('finds a message that quotes another by its quote line and words', () => {
    const msgs = [
      { id: 'aaaaaaaa-1', text: 'Second thought', deliveredAt: new Date(T0 - 5000).toISOString() },
      { id: 'bbbbbbbb-2', text: 'Second thought', quotes: 'x', quoted: 'The backup ran out of disk.', deliveredAt: new Date(T0 - 90_000).toISOString() },
    ];
    expect(openingMessage('[Owner via app] (re: "The backup ran out of disk.")\nSecond thought', T0, msgs)).toBe('bbbbbbbb-2');
    expect(openingMessage('[Owner via app] Second thought', T0, msgs)).toBe('aaaaaaaa-1');
    // Two messages quoting the same long one: told apart by their own words.
    const plan = 'step '.repeat(40).trim();
    const two = [
      { id: 'cccccccc-3', text: 'yes', quotes: 'p', quoted: plan, deliveredAt: new Date(T0 - 5000).toISOString() },
      { id: 'dddddddd-4', text: 'actually wait', quotes: 'p', quoted: plan, queued: true },
    ];
    expect(openingMessage(`[Owner via app] (re: "${plan}")\nyes`, T0, two)).toBe('cccccccc-3');
    two[1].queued = false;
    expect(openingMessage(`[Owner via app] (re: "${plan}")\nyes`, T0, two)).toBe('cccccccc-3');
    expect(openingMessage(`[Owner via app] (re: "${plan}")\nactually wait`, T0, two)).toBe('dddddddd-4');
  });
});

describe('a tell_owner in the owner\'s turn (one rule: the closing text is the answer)', () => {
  it('shows a tell_owner without reply_to at once, answering nothing; the closing text answers', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    const told = await tell('Looking at the release run now.');
    expect(told.note).toMatch(/end this turn with is your reply/);
    expect(pendingIds()).toEqual([id]);
    await billionHookEvent(stop('Released: v2 is out.'));
    expect(replies().map(m => [m.text, m.replyTo ?? null])).toEqual([
      ['Looking at the release run now.', null], ['Released: v2 is out.', id],
    ]);
  });

  it('closing text that repeats a tell_owner word for word makes that bubble the reply, not a second copy', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    await tell('Released: v2 is out.');
    await billionHookEvent(stop('Released: v2 is out.'));
    expect(replies().map(m => [m.text, m.replyTo])).toEqual([['Released: v2 is out.', id]]);
  });

  it('empty closing text makes the last tell_owner the reply', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    await tell('Released: v2 is out.');
    await billionHookEvent(stop(''));
    expect(replies().map(m => [m.text, m.replyTo])).toEqual([['Released: v2 is out.', id]]);
  });

  it('a tell_owner whose reply_to answered the message already was the answer: the closing text is not posted', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    await tell('Released: v2 is out.', { replyTo: id.slice(0, 8) });
    expect(await billionHookEvent(stop('I told the owner.'))).toMatchObject({ skipped: 'answered' });
    expect(replies().map(m => [m.text, m.replyTo])).toEqual([['Released: v2 is out.', id]]);
  });

  it('empty closing text and no tell_owner posts nothing; the message keeps waiting', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    expect(await billionHookEvent(stop(''))).toEqual({ reply: null });
    expect(replies()).toEqual([]);
    expect(pendingIds()).toEqual([id]);
  });

  it('in a turn the owner did not start tell_owner answers nothing; with no turn open it binds as before', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups('Run one operating cycle.'), { now: T0 });
    expect((await tell('Cycle: all quiet.')).note).toMatch(/not started by the owner/);
    expect(replies()[0].replyTo).toBeUndefined();
    expect(pendingIds()).toEqual([id]);
    await billionHookEvent(stop('Cycle done.'));
    await tell('Answering your earlier message: yes.');
    expect(replies()[1].replyTo).toBe(id);
  });
});

describe('the turn with no Stop', () => {
  const screenWith = (text, state = 'IDLE', agent = 'claude') => ({ state, exited: false, agent, ringBuffer: { getAll: () => [text] } });

  it('closes once Agent007 has rested at its prompt for a while, posting nothing', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    expect(noteIdle(screenWith('✻ Thinking… (esc to interrupt)', 'WORKING'), T0 + 1000)).toBe(false);
    expect(noteIdle(screenWith('✻ Thinking… (esc to interrupt)'), T0 + 2000)).toBe(false);   // the mark still on screen
    expect(noteIdle(screenWith('Interrupted by user\n> '), T0 + 3000)).toBe(false);          // resting, not for long yet
    setBillionStatus('Checking the release run', T0 + 3000);
    expect(noteIdle(screenWith('Interrupted by user\n> '), T0 + 3000 + IDLE_CLOSE_MS)).toBe(true);
    expect(currentTurn()).toBeNull();
    expect(statusPayload(T0 + 4000 + IDLE_CLOSE_MS).text).toBe('');
    expect(replies()).toEqual([]);
    expect(pendingIds()).toEqual([id]);
  });

  it('never closes while a dialog is on screen, and a closed turn\'s own tool call opens it again', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    noteIdle(screenWith('Which one? 1. A 2. B', 'MESSAGE'), T0 + 1000);
    expect(noteIdle(screenWith('Which one? 1. A 2. B', 'MESSAGE'), T0 + 1000 + IDLE_CLOSE_MS)).toBe(false);
    noteIdle(screenWith('> '), T0 + 30_000);
    expect(noteIdle(screenWith('> '), T0 + 30_000 + IDLE_CLOSE_MS)).toBe(true);
    expect(await billionHookEvent(pre('Bash', { description: 'Carry on' }), { now: T0 + 50_000 })).toEqual({ step: 'Carry on' });
    expect(currentTurn()).toMatchObject({ promptId: 'p1', replyTo: id });
  });

  it('a Stop that still comes for that turn delivers its reply', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    expect(noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS)).toBe(true);
    await billionHookEvent(stop('Late but here.'));
    expect(replies()[0]).toMatchObject({ text: 'Late but here.', replyTo: id });
  });

  it('remembers the idle-closed turn across a restart, so a spooled Stop still replies', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    expect(noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS)).toBe(true);
    _resetTurns();   // the server restarts
    expect(currentTurn()).toBeNull();
    const spool = join(tmp, 'spool');
    spoolPayload(spool, stop('From the spool.'));
    await receiveHook(null, { spool });
    expect(replies()[0]).toMatchObject({ text: 'From the spool.', replyTo: id });
    expect(existsSync(join(CONFIG_DIR, TURN_FILE))).toBe(false);
  });

  it('marks the message noReply so the tab drops its placeholder, and a turn on it opening again clears it', async () => {
    const id = ownerMessage();
    const sent = [];
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    expect(statusPayload(T0).currentRequest).toBe(id);
    noteIdle(screenWith('> '), T0 + 1000);
    expect(noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS, { broadcast: m => sent.push(m) })).toBe(true);
    const marked = chatMessages().find(m => m.id === id);
    expect(marked.noReply).toBe(true);
    expect(sent).toEqual([{ type: 'chat-message', message: expect.objectContaining({ id, noReply: true }) }]);
    expect(pendingIds()).toEqual([id]);   // still unanswered, as before
    // Its own tool call opens the turn again: the placeholder comes back.
    await billionHookEvent(pre('Bash', { description: 'Carry on' }), { now: T0 + 20_000, broadcast: m => sent.push(m) });
    expect(chatMessages().find(m => m.id === id).noReply).toBeUndefined();
    expect(sent.at(-1)).toEqual({ type: 'chat-message', message: expect.not.objectContaining({ noReply: true }) });
  });

  it('a Stop that still comes, or the message typed in again, clears noReply', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS);
    expect(chatMessages().find(m => m.id === id).noReply).toBe(true);
    await billionHookEvent(ups(prompt('How is the release going?'), 'p2'), { now: T0 + 30_000 });
    expect(chatMessages().find(m => m.id === id).noReply).toBeUndefined();
    noteIdle(screenWith('> '), T0 + 31_000);
    noteIdle(screenWith('> '), T0 + 31_000 + IDLE_CLOSE_MS);
    expect(chatMessages().find(m => m.id === id).noReply).toBe(true);
    await billionHookEvent(stop('Late but here.', 'p2'));
    expect(chatMessages().find(m => m.id === id).noReply).toBeUndefined();
    expect(replies()[0]).toMatchObject({ text: 'Late but here.', replyTo: id });
  });

  it('the placeholder moves on: currentRequest is the open turn\'s message, else the oldest one not marked noReply', async () => {
    const first = ownerMessage('First question');
    await billionHookEvent(ups(prompt('First question')), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS);
    const second = ownerMessage('Second question', { deliveredAt: new Date(T0 + 20_000).toISOString() });
    expect(statusPayload(T0).currentRequest).toBe(second);
    await billionHookEvent(ups(prompt('Second question'), 'p2'), { now: T0 + 30_000 });
    expect(statusPayload(T0).currentRequest).toBe(second);
    expect(statusPayload(T0).pending).toEqual([first, second]);
  });

  it('a Stop with nothing to post marks the message noReply, as the idle close does', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    await billionHookEvent(stop(''));
    expect(replies()).toEqual([]);
    expect(chatMessages().find(m => m.id === id).noReply).toBe(true);
    expect(pendingIds()).toEqual([id]);
  });

  it('a prompt on another message, with no Stop for the turn before, marks that turn\'s message noReply', async () => {
    const first = ownerMessage('First question');
    await billionHookEvent(ups(prompt('First question')), { now: T0 });
    const second = ownerMessage('Second question', { deliveredAt: new Date(T0 + 3000).toISOString() });
    await billionHookEvent(ups(prompt('Second question'), 'p2'), { now: T0 + 4000 });
    expect(chatMessages().find(m => m.id === first).noReply).toBe(true);
    expect(chatMessages().find(m => m.id === second).noReply).toBeUndefined();
    expect(statusPayload(T0).currentRequest).toBe(second);
  });

  it('set_status goes to the message the open turn is on, not an older one that got no reply', async () => {
    const first = ownerMessage('First question');
    await billionHookEvent(ups(prompt('First question')), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS);
    const second = ownerMessage('Second question', { deliveredAt: new Date(T0 + 20_000).toISOString() });
    await billionHookEvent(ups(prompt('Second question'), 'p2'), { now: T0 + 30_000 });
    setBillionStatus('Checking the release run', T0 + 31_000);
    expect(chatMessages().find(m => m.id === second).workDetails.map(s => s.text)).toEqual(['Checking the release run']);
    expect(chatMessages().find(m => m.id === first).workDetails).toBeUndefined();
  });

  it('a closed background turn marks nothing', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups('A board notice'), { now: T0 });
    noteIdle(screenWith('> '), T0 + 1000);
    expect(noteIdle(screenWith('> '), T0 + 1000 + IDLE_CLOSE_MS)).toBe(true);
    expect(chatMessages().find(m => m.id === id).noReply).toBeUndefined();
  });

  it('leaves the turn open while Agent007 is gone (a restart: the spool may hold its Stop)', async () => {
    await billionHookEvent(ups(prompt('x')), { now: T0 });
    expect(noteIdle(null, T0 + 60_000)).toBe(false);
    expect(noteIdle({ exited: true }, T0 + 60_000)).toBe(false);
    expect(currentTurn()).not.toBeNull();
  });

  it('a Codex Agent007 closes a turn left from Claude Code: Codex reports none', async () => {
    await billionHookEvent(ups(prompt('x')), { now: T0 });
    billionStarted('codex');
    expect(currentTurn()).toBeNull();
  });
});

describe('Codex as Agent007 keeps reading its screen', () => {
  it('a Claude Code Agent007 adds no screen steps; a Codex one still does', () => {
    const id = ownerMessage('Status?', { deliveredAt: undefined });
    const screen = '[Owner via app] Status?\n• Ran npm test\n';
    setStatusFacts(() => ({ billion: { state: 'WORKING', exited: false, agent: 'claude', ringBuffer: { getAll: () => [screen] } } }));
    expect(noteScreenSteps()).toEqual([]);
    _resetStatus();
    setStatusFacts(() => ({ billion: { state: 'WORKING', exited: false, agent: 'codex', ringBuffer: { getAll: () => [screen] } } }));
    expect(noteScreenSteps()).toEqual(['Running a command']);
    expect(statusPayload().progress[id].map(s => s.text)).toEqual(['Running a command']);
  });

  it('only a Claude Code Agent007 gets the hooks on its command line', () => {
    const settings = billionHookSettings({ config: '/c/hook.json', spool: '/c/spool', node: '/bin/node', script: '/s/hook.js' });
    const base = { created: false, hasConversation: true, dir: '/b', projectsHint: null, hookSettings: settings };
    expect(billionCommand({ ...base, agent: 'claude' })).toContain('--settings');
    expect(billionCommand({ ...base, agent: 'codex' })).not.toContain('--settings');
    expect(billionCommand({ ...base, agent: 'claude', hookSettings: null })).not.toContain('--settings');
  });
});

describe('billionHookSettings', () => {
  it('registers the five hooks on one command that names the config file, never the token', () => {
    const s = billionHookSettings({ config: '/c/hook.json', spool: '/c/spool', node: '/bin/node', script: '/s/hook.js' });
    expect(Object.keys(s.hooks)).toEqual(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'Notification']);
    const cmd = s.hooks.Stop[0].hooks[0].command;
    const shown = (p) => hookArgPath(resolve(p));   // the host's absolute form, with forward slashes on Windows
    expect(cmd).toBe(`'/bin/node' '/s/hook.js' '--config' '${shown('/c/hook.json')}' '--spool' '${shown('/c/spool')}'`);
    expect(cmd).not.toContain('token');
    expect(s.hooks.PreToolUse[0].matcher).toBe('*');
  });

  it('writes Windows paths with forward slashes, the same in every shell a hook may run under', () => {
    const s = billionHookSettings({ config: 'C:\\a007\\hook.json', spool: 'C:\\a007\\spool', node: 'C:\\node\\node.exe', script: 'C:\\app\\hook.js', platform: 'win32' });
    expect(s.hooks.Stop[0].hooks[0].command).not.toContain('\\');
    expect(s.hooks.Stop[0].hooks[0].command).toContain("'C:/node/node.exe' 'C:/app/hook.js' '--config'");
    expect(hookArgPath('D:\\c\\spool', 'win32')).toBe('D:/c/spool');
    expect(hookArgPath('/c/spool', 'linux')).toBe('/c/spool');
  });
});

describe('workers cannot reach the hooks\' folder', () => {
  it('denies Read, Edit and Write under it in every board worker\'s settings', () => {
    const deny = hookDirDeny('/home/sam/.agent-007/agent007-hook/7007');
    expect(deny).toEqual(['Read', 'Edit', 'Write'].map(t => `${t}(//home/sam/.agent-007/agent007-hook/7007/**)`));
    const plain = JSON.parse(withBoardWorkerSettings('claude', [])[1]);
    const hooked = JSON.parse(withApprovalHook('claude', [], '/tmp/x.json')[1]);
    for (const s of [plain, hooked]) {
      expect(s.permissions.deny).toEqual(expect.arrayContaining(hookDirDeny(BILLION_HOOK_DIR)));
      expect(s.permissions.deny).toContain('Bash(gh auth login)');
    }
  });
});

describe('the hook script', () => {
  const run = (payload, args) => spawnSync(process.execPath, [HOOK_SCRIPT, ...args], { input: JSON.stringify(payload), encoding: 'utf8', timeout: 15_000 });

  it('with the server down: prints nothing, exits 0 and spools the trimmed payload', () => {
    const config = join(tmp, 'hook.json');
    const spool = join(tmp, 'spool');
    // A port nothing listens on: bound and closed again below.
    writeHookConfig(config, { url: 'http://127.0.0.1:9/billion-hook', token: 't' });
    expect(statSync(config).mode & 0o777).toBe(process.platform === 'win32' ? statSync(config).mode & 0o777 : 0o600);
    const res = run({ ...stop('Done.'), transcript_path: '/x.jsonl' }, ['--config', config, '--spool', spool]);
    expect(res.status).toBe(0);
    expect(res.stdout).toBe('');
    expect(res.stderr).toBe('');
    const files = readdirSync(spool);
    expect(files).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(spool, files[0]), 'utf8'))).toEqual({ hook_event_name: 'Stop', prompt_id: 'p1', session_id: 's1', last_assistant_message: 'Done.', spooled_at: expect.any(Number) });
  });

  it('with no config, bad input or no spool: still silent and 0', () => {
    for (const [input, args] of [['not json', []], [JSON.stringify(ups('x')), ['--config', join(tmp, 'none.json')]]]) {
      const res = spawnSync(process.execPath, [HOOK_SCRIPT, ...args], { input, encoding: 'utf8', timeout: 15_000 });
      expect(res.status).toBe(0);
      expect(res.stdout).toBe('');
    }
  });

  it('posts to the server with the token, and prints nothing even on UserPromptSubmit', async () => {
    let got = null;
    const srv = createServer((req, res) => {
      let body = '';
      req.on('data', d => { body += d; });
      req.on('end', () => { got = { auth: req.headers.authorization, body: JSON.parse(body) }; res.end('{"ok":true,"turn":"owner"}'); });
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    try {
      const config = join(tmp, 'hook.json');
      writeHookConfig(config, { url: `http://127.0.0.1:${srv.address().port}/billion-hook`, token: 'hook-token-1' });
      const { spawn } = await import('child_process');
      const child = spawn(process.execPath, [HOOK_SCRIPT, '--config', config, '--spool', join(tmp, 'spool')]);
      let out = '';
      child.stdout.on('data', d => { out += d; });
      child.stdin.end(JSON.stringify(ups(prompt('Hello'))));
      const code = await new Promise(r => child.on('exit', r));
      expect(code).toBe(0);
      expect(out).toBe('');
      expect(got).toEqual({ auth: 'Bearer hook-token-1', body: { hook_event_name: 'UserPromptSubmit', prompt_id: 'p1', session_id: 's1', prompt: prompt('Hello') } });
      expect(existsSync(join(tmp, 'spool'))).toBe(false);
    } finally {
      srv.close();
    }
  });
});

describe('the spool', () => {
  it('is taken in oldest first on the next start, dropping entries over 24 hours old', async () => {
    const spool = join(tmp, 'spool');
    spoolPayload(spool, { n: 2 }, T0 + 2);
    spoolPayload(spool, { n: 1 }, T0 + 1);
    spoolPayload(spool, { n: 0 }, T0);
    const old = readdirSync(spool).sort()[0];
    const ago = (Date.now() - SPOOL_MAX_AGE_MS - 60_000) / 1000;
    utimesSync(join(spool, old), ago, ago);
    writeFileSync(join(spool, '000000000000009-bad.json'), '{not json');
    const taken = [];
    const errors = [];
    expect(await readSpool(spool, p => taken.push(p.n), { log: { error: m => errors.push(m) } })).toBe(2);
    expect(taken).toEqual([1, 2]);
    expect(errors).toHaveLength(1);
    expect(readdirSync(spool)).toEqual([]);
  });

  it('a reply spooled while the server was down reaches the Agent007 tab when it is taken in', async () => {
    const id = ownerMessage();
    await billionHookEvent(ups(prompt('How is the release going?')), { now: T0 });
    _resetTurns();   // the server restarts
    const spool = join(tmp, 'spool');
    spoolPayload(spool, pre('Bash', { description: 'Check the release run' }), Date.now() - 2);
    spoolPayload(spool, stop('It shipped while I was restarting.'), Date.now() - 1);
    const result = await receiveHook(null, { spool });
    expect(result.spooled).toBe(2);
    expect(replies()[0]).toMatchObject({ text: 'It shipped while I was restarting.', replyTo: id });
    expect(replies()[0].workDetails.map(s => s.text)).toEqual(['Check the release run']);
  });

  it('is taken in before the payload in hand, so the order holds', async () => {
    const id = ownerMessage();
    const spool = join(tmp, 'spool');
    spoolPayload(spool, ups(prompt('How is the release going?')), Date.now());
    await receiveHook(stop('In order.'), { spool });
    expect(replies()[0]).toMatchObject({ text: 'In order.', replyTo: id });
  });
});

describe('POST /billion-hook', () => {
  let srv;
  let url;
  beforeAll(async () => {
    const app = express();
    setupRoutes(app, tmp || tmpdir(), { broadcast: () => {} });
    srv = createServer(app);
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${srv.address().port}/billion-hook`;
  });
  afterAll(() => srv.close());
  const send = (body, token) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

  it('turns away a wrong or missing token, and an agent token is no use there', async () => {
    setHookToken('a007h_right');
    expect((await send(ups('x'), 'a007h_wrong')).status).toBe(401);
    expect((await send(ups('x'))).status).toBe(401);
    expect((await send(ups('x'), 'a007a_someagent')).status).toBe(401);
    expect(currentTurn()).toBeNull();
    setHookToken(null);
    expect((await send(ups('x'), 'anything')).status).toBe(401);
  });

  it('takes the hooks\' own token and reports what it did; another prompt_id is ignored', async () => {
    setHookToken('a007h_right');
    const id = ownerMessage();
    expect(await (await send(ups(prompt('How is the release going?')), 'a007h_right')).json()).toEqual({ ok: true, turn: 'owner' });
    expect(await (await send(stop('Stale', 'p0'), 'a007h_right')).json()).toEqual({ ok: true, ignored: 'another turn' });
    const res = await (await send(stop('Done.'), 'a007h_right')).json();
    expect(res.ok).toBe(true);
    expect(replies()[0]).toMatchObject({ text: 'Done.', replyTo: id });
  });
});
