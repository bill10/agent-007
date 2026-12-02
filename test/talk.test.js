// Talk to Agent007, the server side (server/talk.js, its routes in
// server/http.js): an utterance's audio transcribed by a stub whisper.cpp and
// sent to Agent007 once as [Owner via app, voice], a retry or revised
// transcript never a second message, Agent007's own voice dropped as echo, and
// a stand-in Kokoro speaker saying only a tell_owner reply bound to a voice
// turn. spawn and the PATH lookup are mocked: nothing runs ffmpeg or whisper.

import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { EventEmitter } from 'events';
import { writeFileSync, readFileSync, rmSync, mkdtempSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import express from 'express';

const tools = { available: new Set(), whisperOut: 'How is the launch going?', calls: [], said: [], delay: 0 };

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal()),
  spawn: vi.fn((cmd, args) => {
    tools.calls.push([cmd, args]);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setTimeout(() => {
      if (cmd === 'ffmpeg') writeFileSync(args[args.length - 1], 'AUDIO');
      if (cmd.includes('whisper')) child.stdout.emit('data', `\n ${tools.whisperOut}\n`);
      child.emit('close', 0);
    }, cmd.includes('whisper') ? tools.delay : 0);
    return child;
  }),
}));
vi.mock('../server/command-path.js', async (importOriginal) => ({
  ...(await importOriginal()),
  commandExists: (file) => tools.available.has(file),
}));

const { ownerSays, tellOwner, notifyOwner, chatMessages, pendingOwnerMessages, addChat, NOTIFY_WINDOW_MS } = await import('../server/owner.js');
const { talkSetup, voiceUtterance, voiceSegment, voiceSays, voiceAudio, voiceAudioBuffer, looksLikeEcho, speechPieces, ACKS, _resetTalk, MAX_UTTERANCE_BYTES, UTTERANCE_LIMIT } = await import('../server/talk.js');
const { _setTts, VOICES, SPEEDS } = await import('../server/tts.js');
const { setupRoutes } = await import('../server/http.js');
const { setBillionStatus, _resetStatus } = await import('../server/billion-status.js');
const { sessions, CONFIG_DIR } = await import('../server/state.js');
const { dropMessages, flushMessages } = await import('../server/messages.js');

const model = join(mkdtempSync(join(tmpdir(), 'a007-talk-')), 'ggml-base.en.bin');
writeFileSync(model, 'model');
const ENV = { WHISPER_MODEL: model };
const WAV = Buffer.from('RIFF....WAVEfmt ');
let clock = 4e12;
const now = () => (clock += 10 * NOTIFY_WINDOW_MS);
let b;
const typed = () => b.pty.write.mock.calls.map(c => c[0]).join('').replace(/\x1b\[20[01]~/g, '');
const id = (n) => `utt-${n}-0123456789`;
// Agent007 idle again, so what waits in its queue is typed.
const deliver = () => { b.state = 'WAITING'; b.stateChangedAt = Date.now() + 1; b.messageDeliveredAt = 0; b.messageTyping = false; flushMessages(b); };

// Kokoro, standing in: it says each piece it is asked for as WAV:<text>.
const speaker = {
  missing: null, asked: [],
  state() { return { tts: this.missing ? null : 'kokoro', voices: VOICES, defaultVoice: 'af_heart', speeds: SPEEDS, defaultSpeed: 1, ...(this.missing ? { ttsMissing: this.missing } : {}) }; },
  setup() { return this.missing ? { missing: this.missing } : { root: '/k', dtype: 'fp32' }; },
  warm() {},
  async speak(text, opts = {}) { this.asked.push({ text, ...opts }); tools.said.push(text); return { wav: Buffer.from(`WAV:${text}`) }; },
};
_setTts(speaker);

beforeEach(() => {
  speaker.missing = null;
  speaker.asked = [];
  rmSync(join(CONFIG_DIR, 'chat.json'), { force: true });
  rmSync(join(CONFIG_DIR, 'waiting.json'), { force: true });
  tools.available = new Set(['ffmpeg', 'whisper-cli']);
  tools.calls = [];
  tools.said = [];
  tools.delay = 0;
  tools.whisperOut = 'How is the launch going?';
  _resetTalk();
  b = {
    id: 'talk-billion', name: 'Agent007', isBillion: true, command: 'claude', state: 'WAITING', exited: false,
    ownerId: null, stateChangedAt: Date.now() - 5000, recentStrippedLines: [], isTUI: true, lastOutputAt: 0, pty: { write: vi.fn() },
  };
  sessions.set(b.id, b);
});
afterEach(() => {
  sessions.delete(b.id);
  dropMessages(b.id);
});

describe('an utterance', () => {
  it('is transcribed by whisper.cpp here and reaches Agent007 once, marked as an app voice turn', async () => {
    const result = await voiceUtterance(WAV, { utterance: id(1), env: ENV });
    expect(result).toMatchObject({ ok: true, transcript: 'How is the launch going?' });
    expect(result.id).toEqual(expect.any(String));
    expect(tools.calls.map(([cmd]) => cmd)).toEqual(['ffmpeg', 'whisper-cli']);
    expect(typed()).toContain(`[Owner via app, voice #${result.id.slice(0, 8)}] How is the launch going?`);
    const msg = chatMessages().find(m => m.id === result.id);
    expect(msg).toMatchObject({ from: 'owner', via: 'app', voice: true, utterance: id(1), awaitsReply: true, text: 'How is the launch going?' });
  });

  it('sent again, at once or later, or revised, is the same message: one transcription, one turn', async () => {
    tools.delay = 30;
    const [first, second] = await Promise.all([
      voiceUtterance(WAV, { utterance: id(2), env: ENV }),
      voiceUtterance(WAV, { utterance: id(2), env: ENV }),
    ]);
    expect(second.id).toBe(first.id);
    expect(tools.calls.filter(([cmd]) => cmd === 'whisper-cli')).toHaveLength(1);
    const later = await voiceUtterance(WAV, { utterance: id(2), env: ENV });
    expect(later).toMatchObject({ ok: true, id: first.id, duplicate: true });
    // The browser's recogniser revising its words under the same id.
    expect(await voiceSays('How is the launch doing?', { utterance: id(2), env: ENV })).toMatchObject({ id: first.id, duplicate: true });
    expect(typed().split('[Owner via app, voice #')).toHaveLength(2);
    expect(chatMessages().filter(m => m.utterance === id(2))).toHaveLength(1);
  });

  it('survives a restart: the id is kept with the message, not only in memory', async () => {
    const first = await voiceUtterance(WAV, { utterance: id(3), env: ENV });
    _resetTalk();
    expect(await voiceUtterance(WAV, { utterance: id(3), env: ENV })).toMatchObject({ id: first.id, duplicate: true });
    expect(tools.calls.filter(([cmd]) => cmd === 'whisper-cli')).toHaveLength(1);
  });

  it('is never a round shortcut or an answer: a misheard "start the round" is a turn of Agent007\'s', async () => {
    const result = await voiceSays('Start the round now', { utterance: id(4), env: ENV });
    expect(result.id).toEqual(expect.any(String));
    expect(typed()).toContain(`[Owner via app, voice #${result.id.slice(0, 8)}] Start the round now`);
  });

  it('refuses a bad id, no audio, too much audio, no whisper.cpp, and a flood', async () => {
    expect((await voiceUtterance(WAV, { utterance: 'x', env: ENV })).error).toMatch(/id/);
    expect((await voiceUtterance(Buffer.alloc(0), { utterance: id(5), env: ENV })).error).toMatch(/No audio/);
    expect((await voiceUtterance(Buffer.alloc(MAX_UTTERANCE_BYTES + 1), { utterance: id(5), env: ENV })).error).toMatch(/5 minutes/);
    tools.available.delete('whisper-cli');
    const none = await voiceUtterance(WAV, { utterance: id(5), env: ENV });
    expect(none).toMatchObject({ noWhisper: true });
    expect(none.error).toBe('Voice input needs whisper.cpp on the computer running Agent 007: run `agent007 install --voice` there.');
    tools.available.add('whisper-cli');
    for (let i = 0; i < UTTERANCE_LIMIT; i++) await voiceUtterance(WAV, { utterance: id(100 + i), env: ENV, now: 1 });
    expect((await voiceUtterance(WAV, { utterance: id(999), env: ENV, now: 2 })).error).toMatch(/Too many/);
  });

  it('with no words heard sends nothing', async () => {
    tools.whisperOut = '[BLANK_AUDIO]';
    expect(await voiceUtterance(WAV, { utterance: id(6), env: ENV })).toMatchObject({ empty: true });
    expect(b.pty.write).not.toHaveBeenCalled();
  });
});

describe('echo', () => {
  it('drops Agent007\'s own reply heard back through the speakers, but never a short barge-in', async () => {
    const asked = await voiceSays('Remind me what we shipped', { utterance: id(7), env: ENV });
    await tellOwner('We shipped the background service and the whisper check.', { env: {}, now: now(), replyTo: asked.id.slice(0, 8) });
    const reply = chatMessages().at(-1);
    expect(reply.replyTo).toBe(asked.id);
    const writes = b.pty.write.mock.calls.length;
    expect(await voiceSays('shipped the background service and the', { utterance: id(8), echoOf: reply.id, env: ENV })).toEqual({ ok: true, echo: true });
    expect(b.pty.write.mock.calls.length).toBe(writes);
    expect((await voiceSays('stop', { utterance: id(9), echoOf: reply.id, env: ENV })).id).toEqual(expect.any(String));
    expect((await voiceSays('No, what about the phone app?', { utterance: id(10), echoOf: reply.id, env: ENV })).id).toEqual(expect.any(String));
  });

  it('looksLikeEcho needs six of the reply\'s words in a row, so a confirmation said back is the owner\'s', () => {
    const said = 'Shall I merge PR 196 now? It is green and reviewed.';
    expect(looksLikeEcho('merge PR 196 now', said)).toBe(false);
    expect(looksLikeEcho('yes merge PR 196 now please', said)).toBe(false);
    expect(looksLikeEcho('I merge PR 196 now it is green', said)).toBe(true);
    expect(looksLikeEcho('wait stop', 'wait, stop, we shipped it')).toBe(false);
  });
});

describe('reply_to', () => {
  it('binds tell_owner to the voice turn it names, not the oldest waiting message', async () => {
    const typedTurn = await ownerSays('typed and left waiting', { env: {} });
    const asked = await voiceSays('What is my favourite colour?', { utterance: id(30), env: ENV });
    // The id Agent007 sees after # (the first voice turn's line is checked above).
    const short = asked.id.slice(0, 8);
    expect(await tellOwner('Teal.', { env: {}, now: now(), replyTo: short })).toMatchObject({ ok: true });
    expect(chatMessages().at(-1).replyTo).toBe(asked.id);
    // The typed one still waits; without reply_to the oldest is answered, as before.
    await tellOwner('About the typed one.', { env: {}, now: now() });
    expect(chatMessages().at(-1).replyTo).toBe(typedTurn.id);
  });

  it('naming no waiting message (a follow-up to a turn already answered) binds to nothing, and says so', async () => {
    const first = await voiceSays('First question here', { utterance: id(31), env: ENV });
    const second = await voiceSays('Second question here', { utterance: id(32), env: ENV });
    await tellOwner('First answer.', { env: {}, now: now(), replyTo: first.id.slice(0, 8) });
    const result = await tellOwner('More on the first.', { env: {}, now: now(), replyTo: first.id.slice(0, 8) });
    expect(result.note).toMatch(/answers none of them/);
    expect(chatMessages().at(-1).replyTo).toBeUndefined();
    expect(chatMessages().find(m => m.replyTo === second.id)).toBeUndefined();
    expect((await tellOwner('Short id.', { env: {}, now: now(), replyTo: second.id.slice(0, 4) })).note).toMatch(/answers none/);
  });

  it('without reply_to, a pending voice turn stays pending and the note answers nothing', async () => {
    const voice = await voiceSays('Spoken question', { utterance: id(33), env: ENV });
    await tellOwner('Job 12 is done.', { env: {}, now: now() });
    expect(chatMessages().at(-1).replyTo).toBeUndefined();
    expect(pendingOwnerMessages().map(m => m.id)).toContain(voice.id);
    await tellOwner('The real answer.', { env: {}, now: now(), replyTo: voice.id.slice(0, 8) });
    expect(chatMessages().at(-1).replyTo).toBe(voice.id);
    expect(pendingOwnerMessages().map(m => m.id)).not.toContain(voice.id);
  });

  it('without reply_to, a pending Telegram voice note (it has no #id) is still answered', async () => {
    addChat({ from: 'owner', via: 'telegram', voice: true, text: 'spoken on the phone', awaitsReply: true }, undefined, {});
    const note = pendingOwnerMessages().at(-1);
    await tellOwner('Got it.', { env: {}, now: now() });
    expect(chatMessages().at(-1).replyTo).toBe(note.id);
  });

  it('without reply_to, a typed message waiting is answered, even when a voice turn is older', async () => {
    const voice = await voiceSays('Spoken question', { utterance: id(34), env: ENV });
    const typedTurn = await ownerSays('typed after it', { env: {} });
    await tellOwner('Job 12 is done.', { env: {}, now: now() });
    expect(chatMessages().at(-1).replyTo).toBe(typedTurn.id);
    expect(pendingOwnerMessages().map(m => m.id)).toContain(voice.id);
  });
});

describe('a reply\'s audio', () => {
  async function voiceTurnAnswered(text) {
    const asked = await voiceSays('What is next?', { utterance: id(Math.random().toString(36).slice(2, 8)), env: ENV });
    await tellOwner(text, { env: {}, now: now(), replyTo: asked.id.slice(0, 8) });
    return { asked, reply: chatMessages().at(-1) };
  }

  it('is a tell_owner reply bound to the voice turn, spoken by Kokoro in pieces, as WAV, the next made while one plays', async () => {
    const long = 'First, the release. '.repeat(20) + 'Second, the [docs](https://example.com/x) are **done**.';
    const { reply } = await voiceTurnAnswered(long);
    const pieces = speechPieces(reply.text);
    expect(pieces.length).toBeGreaterThan(2);
    // The first piece is short, so speech starts fast.
    expect(pieces[0].length).toBeLessThanOrEqual(80);
    const first = await voiceAudio(reply.id, 0, { env: ENV });
    expect(first).toEqual({ type: 'audio/wav', audio: Buffer.from(`WAV:${pieces[0]}`), count: pieces.length });
    // Piece 1 is already being made while the page plays piece 0.
    await new Promise(r => setTimeout(r, 0));
    expect(tools.said).toEqual([pieces[0], pieces[1]]);
    await voiceAudio(reply.id, pieces.length - 1, { env: ENV });
    expect(tools.said.at(-1)).toContain('Second, the docs are done.');
    expect(tools.said.join(' ')).not.toMatch(/https|\*\*/);
    // Fetched again (a retry, a prefetch): made once.
    const count = tools.said.length;
    await voiceAudio(reply.id, 0, { env: ENV });
    await voiceAudio(reply.id, 1, { env: ENV });
    expect(tools.said).toHaveLength(count);
    expect((await voiceAudio(reply.id, pieces.length, { env: ENV })).status).toBe(404);
  });

  it('is said in the page\'s chosen voice and speed, each its own piece', async () => {
    const { reply } = await voiceTurnAnswered('Merged.');
    await voiceAudio(reply.id, 0, { env: ENV, voice: 'bm_george', speed: '1.2' });
    await voiceAudio(reply.id, 0, { env: ENV });
    expect(speaker.asked).toEqual([{ text: 'Merged.', voice: 'bm_george', speed: '1.2' }, { text: 'Merged.', voice: undefined, speed: undefined }]);
  });

  it('is never served for a typed message\'s reply, a question, a server notice or an unknown id', async () => {
    const typedTurn = await ownerSays('typed question', { env: {} });
    await tellOwner('A reply to the typed one.', { env: {}, now: now() });
    const toTyped = chatMessages().at(-1);
    expect(toTyped.replyTo).toBe(typedTurn.id);
    expect((await voiceAudio(toTyped.id, 0, { env: ENV })).status).toBe(404);
    await voiceSays('A spoken one', { utterance: id(11), env: ENV });
    await tellOwner('Account switched.', { env: {}, now: now(), notice: true });
    expect((await voiceAudio(chatMessages().at(-1).id, 0, { env: ENV })).status).toBe(404);
    await notifyOwner('Spend twenty dollars?', { env: {}, now: now(), queue: false });
    expect((await voiceAudio(chatMessages().at(-1).id, 0, { env: ENV })).status).toBe(404);
    expect((await voiceAudio('nope', 0, { env: ENV })).status).toBe(404);
    expect(tools.said).toEqual([]);
  });

  it('without the Kokoro model is a 503 with the one line on how; no fallback voice', async () => {
    const { reply } = await voiceTurnAnswered('Done.');
    speaker.missing = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    const line = 'Talking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    expect(await voiceAudio(reply.id, 0, { env: ENV })).toEqual({ status: 503, error: line, noTts: true });
    expect(talkSetup(ENV)).toMatchObject({ stt: 'whisper', tts: null, ttsMissing: line });
    expect(tools.said).toEqual([]);
    // Without the kokoro-js package itself, it says so: the runtime, not the model.
    speaker.missing = 'Speaking needs Kokoro\'s runtime (the kokoro-js package) on the computer running Agent 007: run `agent007 install --voice` there.';
    const pkgLine = 'Talking needs Kokoro\'s runtime (the kokoro-js package) on the computer running Agent 007: run `agent007 install --voice` there.';
    expect(await voiceAudio(reply.id, 0, { env: ENV })).toEqual({ status: 503, error: pkgLine, noTts: true });
    expect(talkSetup(ENV)).toMatchObject({ tts: null, ttsMissing: pkgLine });
    speaker.missing = null;
    expect(talkSetup(ENV)).toMatchObject({ stt: 'whisper', tts: 'kokoro', acks: ACKS, defaultVoice: 'af_heart' });
    expect(talkSetup({})).toMatchObject({ stt: null, sttMissing: 'Talking needs a whisper.cpp model on the computer running Agent 007: run `agent007 install --voice` there.' });
  });


  it('a progress update ("status") is Agent007\'s status line now, cut short; none without one', async () => {
    _resetStatus();
    expect((await voiceAudio('status', 0, { env: ENV })).status).toBe(404);
    setBillionStatus('Reading server/talk.js and the progress box code');
    expect(await voiceAudio('status', 0, { env: ENV })).toMatchObject({ count: 1 });
    expect((await voiceAudio('status', 1, { env: ENV })).status).toBe(404);
    setBillionStatus('Running the tests');
    await voiceAudio('status', 0, { env: ENV });
    expect(tools.said).toEqual(['Reading and the progress box code', 'Running the tests']);
    _resetStatus();
  });

  it('a transcript that is the progress phrase just spoken is dropped; a real sentence is not', async () => {
    _resetStatus();
    setBillionStatus('Running the tests');
    const t = Date.now();
    await voiceAudio('status', 0, { env: ENV, now: t });
    expect(await voiceSays('Running the tests.', { utterance: id(30), env: ENV, now: t + 1000 })).toEqual({ ok: true, echo: true });
    expect(await voiceSays('the tests', { utterance: id(31), env: ENV, now: t + 1000 })).toEqual({ ok: true, echo: true });
    expect((await voiceSays('Stop and merge the pull request', { utterance: id(32), env: ENV, now: t + 1000 })).id).toEqual(expect.any(String));
    expect((await voiceSays('Running the tests', { utterance: id(33), env: ENV, now: t + 11000 })).id).toEqual(expect.any(String));
    _resetStatus();
  });

  it('a short mishearing of the heading just spoken is dropped; a different request is not', async () => {
    _resetStatus();
    setBillionStatus('Running the tests');
    const t = Date.now();
    await voiceAudio('status', 0, { env: ENV, now: t });
    expect(await voiceSays('Running the best.', { utterance: id(34), env: ENV, now: t + 1000 })).toEqual({ ok: true, echo: true });
    for (const [n, said] of [[35, 'work on the README'], [36, 'stop'], [37, 'what about groceries?']]) {
      expect((await voiceSays(said, { utterance: id(n), env: ENV, now: t + 1000 })).id).toEqual(expect.any(String));
    }
    _resetStatus();
  });
});

describe('a turn gathered from segments', () => {
  it('a segment is transcribed here and sent nowhere; the turn goes to Agent007 once', async () => {
    tools.whisperOut = 'Check the release';
    expect(await voiceSegment(WAV, { segment: id(40), env: ENV })).toMatchObject({ text: 'Check the release' });
    expect(chatMessages()).toEqual([]);
    expect(typed()).toBe('');
    expect((await voiceSegment(WAV, { segment: 'bad', env: ENV })).error).toMatch(/Bad segment/);
    expect((await voiceSegment(Buffer.alloc(0), { segment: id(41), env: ENV })).error).toMatch(/No audio/);
    const sent = await voiceSays('Check the release and then merge it.', { utterance: id(42), env: ENV });
    expect(typed()).toContain(`[Owner via app, voice #${sent.id.slice(0, 8)}] Check the release and then merge it.`);
  });

  it('a segment that is the acknowledgment playing, or the reply playing, comes back empty as echo', async () => {
    tools.whisperOut = 'Got it, one sec.';
    expect(await voiceSegment(WAV, { segment: id(43), echoOf: 'ack-0', env: ENV })).toMatchObject({ text: '', echo: true });
    // The owner's own "got it" with no acknowledgment playing is theirs.
    tools.whisperOut = 'Got it';
    expect(await voiceSegment(WAV, { segment: id(44), env: ENV })).toMatchObject({ text: 'Got it' });
    tools.whisperOut = 'Something else entirely about the board';
    expect(await voiceSegment(WAV, { segment: id(45), echoOf: 'ack-0', env: ENV })).toMatchObject({ text: 'Something else entirely about the board' });
    // Sharing words with the acknowledgment is not being it.
    tools.whisperOut = 'No, give me a second.';
    expect(await voiceSegment(WAV, { segment: id(46), echoOf: 'ack-7', env: ENV })).toMatchObject({ text: 'No, give me a second.' });
    tools.whisperOut = 'me a second';
    expect(await voiceSegment(WAV, { segment: id(47), echoOf: 'ack-7', env: ENV })).toMatchObject({ text: '', echo: true });
  });

  it('a fragment of the owner\'s turn that shares words with a progress phrase is kept; the whole turn is checked', async () => {
    _resetStatus();
    setBillionStatus('Running the tests');
    const t = Date.now();
    await voiceAudio('status', 0, { env: ENV, now: t });
    tools.whisperOut = 'the tests';
    expect(await voiceSegment(WAV, { segment: id(48), env: ENV, now: t + 1000 })).toMatchObject({ text: 'the tests' });
    expect(await voiceSays('Stop running the tests and merge.', { utterance: id(49), env: ENV, now: t + 1000 })).toMatchObject({ ok: true, id: expect.any(String) });
    expect(await voiceSays('Running the tests.', { utterance: id(56), env: ENV, now: t + 1000 })).toEqual({ ok: true, echo: true });
    _resetStatus();
  });

  it('words added while the turn still waits in Agent007\'s queue join it: one turn, typed once', async () => {
    b.state = 'WORKING';
    const broadcast = vi.fn();
    const first = await voiceSays('Can you check the release', { utterance: id(50), env: ENV, broadcast });
    expect(chatMessages()[0]).toMatchObject({ queued: true });
    const more = await voiceSays('and the open pull requests.', { utterance: id(51), continues: first.id, env: ENV, broadcast });
    expect(more).toEqual({ ok: true, id: first.id, merged: true });
    expect(chatMessages()).toHaveLength(1);
    expect(chatMessages()[0].text).toBe('Can you check the release and the open pull requests.');
    expect(broadcast).toHaveBeenLastCalledWith({ type: 'chat-message', message: expect.objectContaining({ text: 'Can you check the release and the open pull requests.' }) });
    // A retry of the added words is the same turn.
    expect(await voiceSays('and the open pull requests.', { utterance: id(51), continues: first.id, env: ENV })).toMatchObject({ id: first.id, duplicate: true });
    deliver();
    expect(typed().split('[Owner via app, voice #')).toHaveLength(2);
    expect(typed()).toContain(`[Owner via app, voice #${first.id.slice(0, 8)}] Can you check the release and the open pull requests.`);
  });

  it('words added after Agent007 has the turn are sent naming it, and one answer closes both', async () => {
    const first = await voiceSays('Can you check the release', { utterance: id(52), env: ENV });
    const more = await voiceSays('and the open pull requests', { utterance: id(53), continues: first.id, env: ENV });
    deliver();
    expect(more.id).not.toBe(first.id);
    expect(more.merged).toBeUndefined();
    expect(typed()).toContain(`[Owner via app, voice #${more.id.slice(0, 8)}, adds to #${first.id.slice(0, 8)}] and the open pull requests`);
    expect(chatMessages().at(-1)).toMatchObject({ continues: first.id });
    expect(pendingOwnerMessages().map(m => m.id)).toEqual([first.id, more.id]);
    await tellOwner('The release is out and two PRs are open.', { env: {}, now: now(), replyTo: more.id.slice(0, 8) });
    expect(pendingOwnerMessages()).toEqual([]);
    expect(chatMessages().find(m => m.id === first.id).awaitsReply).toBe(false);
  });

  it('a segment retried while it is transcribed is one transcription; no whisper.cpp and a flood are refused', async () => {
    tools.delay = 30;
    const [one, two] = await Promise.all([voiceSegment(WAV, { segment: id(46), env: ENV }), voiceSegment(WAV, { segment: id(46), env: ENV })]);
    expect(two).toEqual(one);
    expect(tools.calls.filter(([cmd]) => cmd === 'whisper-cli')).toHaveLength(1);
    tools.delay = 0;
    tools.available.delete('whisper-cli');
    expect(await voiceSegment(WAV, { segment: id(47), env: ENV })).toMatchObject({ noWhisper: true, error: expect.stringMatching(/^Voice input needs whisper\.cpp .*`agent007 install --voice`/) });
    tools.available.add('whisper-cli');
    for (let i = 0; i < UTTERANCE_LIMIT; i++) await voiceSegment(WAV, { segment: id(200 + i), env: ENV, now: 1 });
    expect((await voiceSegment(WAV, { segment: id(299), env: ENV, now: 2 })).error).toMatch(/Too many/);
    expect(chatMessages()).toEqual([]);
  });

  it('a chain of additions: one answer to the last closes every turn it adds to', async () => {
    const a = await voiceSays('Check the release', { utterance: id(56), env: ENV });
    const bb = await voiceSays('and the open PRs', { utterance: id(57), continues: a.id, env: ENV });
    deliver();
    const c = await voiceSays('and the board', { utterance: id(58), continues: bb.id, env: ENV });
    expect(chatMessages().at(-1)).toMatchObject({ id: c.id, continues: bb.id });
    expect(pendingOwnerMessages()).toHaveLength(3);
    await tellOwner('All fine.', { env: {}, now: now(), replyTo: c.id.slice(0, 8) });
    expect(pendingOwnerMessages()).toEqual([]);
  });

  it('continuing a typed message or an unknown id is a turn of its own', async () => {
    const typedMsg = await ownerSays('A typed question', { env: ENV });
    const next = await voiceSays('Then ship it', { utterance: id(59), continues: typedMsg.id, env: ENV });
    expect(next.merged).toBeUndefined();
    expect(chatMessages().at(-1).continues).toBeUndefined();
    const other = await voiceSays('Something else', { utterance: id(61), continues: 'no-such-message', env: ENV });
    expect(chatMessages().find(m => m.id === other.id).continues).toBeUndefined();
    expect(typed()).not.toContain('adds to');
  });

  it('a turn already answered is not continued: the words are a turn of their own', async () => {
    const first = await voiceSays('Is the build green', { utterance: id(54), env: ENV });
    await tellOwner('Yes.', { env: {}, now: now(), replyTo: first.id.slice(0, 8) });
    const next = await voiceSays('Then ship it', { utterance: id(55), continues: first.id, env: ENV });
    deliver();
    expect(typed()).toContain(`[Owner via app, voice #${next.id.slice(0, 8)}] Then ship it`);
    expect(chatMessages().at(-1).continues).toBeUndefined();
  });
});

describe('acknowledgments', () => {
  it('are made once per voice and speed, and never pushed out of the cache', async () => {
    await voiceAudio('ack-0', 0, { env: ENV });
    await voiceAudio('ack-0', 0, { env: ENV });
    await voiceAudio('ack-0', 0, { env: ENV, voice: 'af_bella' });
    expect(tools.said).toEqual([ACKS[0], ACKS[0]]);
    // Many reply pieces later, the acknowledgment is still made.
    for (let i = 0; i < 30; i++) await voiceAudio('status', 0, { env: ENV }).catch(() => {});
    tools.said = [];
    await voiceAudio('ack-0', 0, { env: ENV });
    expect(tools.said).toEqual([]);
  });

  it('a piece Kokoro could not say is not kept, so the next ask tries again', async () => {
    const real = speaker.speak;
    speaker.speak = async () => ({ error: 'Could not say that.', status: 500 });
    expect(await voiceAudio('ack-1', 0, { env: ENV })).toEqual({ status: 500, error: 'Could not speak it' });
    speaker.speak = real;
    expect((await voiceAudio('ack-1', 0, { env: ENV })).audio).toEqual(Buffer.from(`WAV:${ACKS[1]}`));
  });
});

describe('the routes', () => {
  let base, server;
  beforeAll(async () => {
    const app = express();
    setupRoutes(app, mkdtempSync(join(tmpdir(), 'a007-talk-static-')), { broadcast: () => {} });
    server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise(r => { server.close(r); server.closeAllConnections(); }));
  const H = { 'X-Agent007-Talk': '1' };

  it('need the tab\'s own header, which a page elsewhere cannot send without a preflight', async () => {
    expect((await fetch(`${base}/api/talk`)).status).toBe(403);
    expect((await fetch(`${base}/api/talk`, { headers: H })).status).toBe(200);
    expect((await fetch(`${base}/api/talk/utterance`, { method: 'POST', headers: { 'Content-Type': 'audio/wav', 'X-Utterance-Id': id(20) }, body: WAV })).status).toBe(403);
    expect((await fetch(`${base}/api/talk/audio/status/0`)).status).toBe(403);
    expect((await fetch(`${base}/api/talk`, { headers: { ...H, Origin: 'https://evil.example' } })).status).toBe(403);
  });

  it('take an utterance once and a browser transcript once, under the same id', async () => {
    const send = () => fetch(`${base}/api/talk/text`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify({ utterance: id(21), text: 'Any news on the job?' }) }).then(r => r.json());
    const first = await send();
    expect(await send()).toMatchObject({ id: first.id, duplicate: true });
    expect(typed().split('[Owner via app, voice #')).toHaveLength(2);
  });

  it('transcribe a segment without sending it, and stream a reply\'s audio with its type', async () => {
    tools.whisperOut = 'Is it done';
    vi.stubEnv('WHISPER_MODEL', model);
    const seg = await fetch(`${base}/api/talk/segment`, { method: 'POST', headers: { ...H, 'Content-Type': 'audio/wav', 'X-Segment-Id': id(70) }, body: WAV }).then(r => r.json());
    expect(seg, JSON.stringify(seg)).toMatchObject({ text: 'Is it done' });
    expect(typed()).toBe('');
    const res = await fetch(`${base}/api/talk/audio/ack-0/0?voice=am_michael&speed=1.1`, { headers: H });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/wav');
    expect(res.headers.get('X-Pieces')).toBe('1');
    expect(await res.text()).toBe(`WAV:${ACKS[0]}`);
    expect(speaker.asked.at(-1)).toEqual({ text: ACKS[0], voice: 'am_michael', speed: '1.1' });
    speaker.missing = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    const off = await fetch(`${base}/api/talk/audio/ack-2/0`, { headers: H });
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: expect.stringMatching(/^Talking needs the Kokoro voice model.*agent007 install --voice/), noTts: true });
    vi.unstubAllEnvs();
  });

  it('refuse a segment with a bad id or no audio with a 400', async () => {
    const post = (headers, body) => fetch(`${base}/api/talk/segment`, { method: 'POST', headers: { ...H, 'Content-Type': 'audio/wav', ...headers }, body });
    const bad = await post({ 'X-Segment-Id': 'x' }, WAV);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error).toMatch(/Bad segment/);
    expect((await post({}, WAV)).status).toBe(400);
    expect(typed()).toBe('');
  });

  it('refuse an utterance over the size limit', async () => {
    const res = await fetch(`${base}/api/talk/utterance`, { method: 'POST', headers: { ...H, 'Content-Type': 'audio/wav', 'X-Utterance-Id': id(22) }, body: Buffer.alloc(MAX_UTTERANCE_BYTES + 10) });
    expect(res.status).toBe(413);
  });

  it('serve the voice detector from this app, and nothing else from its packages', async () => {
    const vad = await fetch(`${base}/vendor/vad/bundle.min.js`);
    expect(vad.status).toBe(200);
    expect((await fetch(`${base}/vendor/ort/ort-wasm-simd-threaded.wasm`)).status).toBe(200);
    expect((await fetch(`${base}/vendor/vad/package.json`)).status).toBe(404);
    expect((await fetch(`${base}/vendor/ort/..%2F..%2Fpackage.json`)).status).toBe(404);
  });
});
