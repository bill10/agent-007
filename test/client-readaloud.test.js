// @vitest-environment happy-dom
// Read aloud (public/modules/readaloud.js): the text a message is read as
// (markdown stripped, URLs as "link", Q51 as "question 51", a question's
// choices at the end), cutting it into pieces for Kokoro (the first short),
// and the speaker: each piece a WAV from the server (POST /api/voice/speak),
// the next fetched while one plays, one message at a time, tap again to stop,
// auto-read queued and waiting for a tap after a reload, the voice and speed
// chosen in Settings, and one line with the setup command without Kokoro.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  plainForSpeech, speakableText, chunkForSpeech, speechChunks, setVoice, setSpeed, readAloudProblem, _setVoiceState,
  toggleSpeak, readNew, stopReading, setAutoRead, resumeReading, autoReadOn,
  needsResume, speakingMessage, queuedCount, _resetReadAloud, progressPhrase, progressSpeech, progressHeading,
} from '../public/modules/readaloud.js';

describe('plainForSpeech', () => {
  it('strips markdown emphasis, headings, bullets, quotes and inline code', () => {
    expect(plainForSpeech('## Status\n- **PR 12** is _green_\n> merged `main`'))
      .toBe('Status. PR 12 is green. merged main.');
  });

  it('reads URLs as "link" and markdown links as their text', () => {
    expect(plainForSpeech('See https://github.com/x/y/pull/3 and [the docs](https://example.com/a).'))
      .toBe('See link and the docs.');
    expect(plainForSpeech('<https://a.b/c> or www.example.com')).toBe('link or link.');
  });

  it('expands Q-numbers and #-numbers', () => {
    expect(plainForSpeech('Q51 is about #160.')).toBe('question 51 is about number 160.');
    expect(plainForSpeech('FAQ5 stays')).toBe('FAQ5 stays.');
  });

  it('replaces a fenced code block instead of reading it', () => {
    expect(plainForSpeech('Run this:\n```\nnpm test\n```\nthen tell me')).toBe('Run this: (code block). then tell me.');
  });

  it('leaves snake_case and file paths alone', () => {
    expect(plainForSpeech('set my_var_name in lib/jobs.js')).toBe('set my_var_name in lib/jobs.js.');
  });

  it('handles empty and missing text', () => {
    expect(plainForSpeech('')).toBe('');
    expect(plainForSpeech(undefined)).toBe('');
  });
});

describe('progressPhrase', () => {
  it('says the status line in a few words, without code, URLs, paths, flags or file names', () => {
    expect(progressPhrase({ text: 'Reading the talk code in public/modules/talk.js now' })).toBe('Reading the talk code in now');
    expect(progressPhrase({ text: 'Running `npm test -- --run` on the branch' })).toBe('Running on the branch');
    expect(progressPhrase({ text: 'Checking https://github.com/x/y/pull/3 for review comments' })).toBe('Checking for review comments');
    expect(progressPhrase({ text: 'Fixing the tests: two left, then shipping' })).toBe('Fixing the tests');
    expect(progressPhrase({ text: 'one two three four five six seven eight nine ten' })).toBe('one two three four five six seven eight');
  });

  it('falls back to the progress box line; a tool call becomes plain words or nothing', () => {
    const box = (line) => ({ text: '', currentRequest: 'm1', progress: { m1: ['older', line] } });
    expect(progressPhrase(box('Drafting the reply'))).toBe('Drafting the reply');
    expect(progressPhrase(box('Bash(git status)'))).toBe('Running a command');
    expect(progressPhrase(box('mcp__agent-007-board__list_jobs(...)'))).toBe('');
    expect(progressPhrase(box('`ls -la`'))).toBe('');
    expect(progressPhrase(null)).toBe('');
  });
});

describe('speakableText', () => {
  const q = (extra = {}) => ({ id: 'm1', from: 'agent007', text: 'Ship **PR 3**?', q: { id: 'w1', n: 51, status: 'open', choices: ['Not yet', 'Done'], recommended: 'Done', ...extra } });

  it('reads a plain message as its text', () => {
    expect(speakableText({ from: 'agent007', text: 'All green. See https://x.y' })).toBe('All green. See link.');
  });

  it('reads an open question with its number and its choices last', () => {
    expect(speakableText(q())).toBe('Question 51. Ship PR 3? Choices: Not yet, Done; recommended: Done.');
  });

  it('leaves the choices out once the question is closed, and the recommendation when there is none', () => {
    expect(speakableText(q({ status: 'answered' }))).toBe('Question 51. Ship PR 3?');
    expect(speakableText(q({ recommended: undefined }))).toBe('Question 51. Ship PR 3? Choices: Not yet, Done.');
  });
});

describe('chunkForSpeech', () => {
  it('keeps short text in one piece and drops blank text', () => {
    expect(chunkForSpeech('Hello there. How are you?')).toEqual(['Hello there. How are you?']);
    expect(chunkForSpeech('  ')).toEqual([]);
  });

  it('splits on sentence ends and packs sentences up to the limit', () => {
    const chunks = chunkForSpeech('One two. Three four. Five six.', 20);
    expect(chunks).toEqual(['One two. Three four.', 'Five six.']);
  });

  it('never returns a piece over the limit, splitting at commas, then spaces, then inside a word', () => {
    const long = `${'word, '.repeat(30)}${'x'.repeat(50)} end.`;
    const chunks = chunkForSpeech(long, 40);
    expect(chunks.every(c => c.length <= 40)).toBe(true);
    expect(chunks.join(' ').replace(/\s+/g, '')).toBe(long.replace(/\s+/g, ''));
  });

  it('cuts a long message into pieces under the default limit', () => {
    const text = 'This is a sentence that goes on for a while. '.repeat(20);
    const chunks = chunkForSpeech(text);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.every(c => c.length <= 250)).toBe(true);
  });

  it('speechChunks: a first piece of at most 80 characters, so the voice starts quickly', () => {
    const text = 'This is a sentence that goes on for a while. '.repeat(20);
    const [first, ...rest] = speechChunks(text);
    expect(first).toBe('This is a sentence that goes on for a while.');
    expect(rest.every(c => c.length <= 250)).toBe(true);
    expect([first, ...rest].join(' ')).toBe(text.trim());
  });
});

describe('the speaker', () => {
  // The server (Kokoro) and the audio element are stand-ins. played: each
  // piece's text as it played; asked: each piece asked for.
  let played, asked, audio, failNext;
  const texts = new WeakMap(), urls = new Map();
  class FakeAudio {
    constructor() { audio = this; this.paused = true; }
    set src(u) { this._src = u; }
    get src() { return this._src; }
    play() { this.paused = false; if (urls.get(this._src)) played.push(urls.get(this._src)); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)); };
  const end = async () => { audio.onended?.(); await flush(); };
  beforeEach(() => {
    played = []; asked = []; failNext = 0;
    localStorage.clear();
    window.Audio = FakeAudio;
    URL.createObjectURL = (blob) => { const u = `blob:${urls.size}`; urls.set(u, texts.get(blob) ?? ''); return u; };
    URL.revokeObjectURL = () => {};
    vi.stubGlobal('fetch', vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      asked.push(body);
      if (failNext > 0) { failNext--; return { ok: false, status: 500, json: async () => ({ error: 'Could not say that.' }) }; }
      const blob = new Blob(['RIFF']);
      texts.set(blob, body.text);
      return { ok: true, status: 200, blob: async () => blob };
    }));
    _resetReadAloud();
    _setVoiceState({ stt: 'whisper', tts: 'kokoro', voices: [{ id: 'af_heart' }, { id: 'bm_george' }], speeds: [1, 1.2] });
  });

  it('speaks a message in pieces, each fetched while the one before plays, and a second tap stops it', async () => {
    toggleSpeak('m1', 'First sentence here. '.repeat(30));
    await flush();
    expect(speakingMessage()).toBe('m1');
    expect(played).toEqual(['First sentence here. First sentence here. First sentence here.']);
    expect(asked).toHaveLength(2);
    await end();
    expect(played).toHaveLength(2);
    expect(asked).toHaveLength(3);
    toggleSpeak('m1', 'ignored');
    expect(speakingMessage()).toBeNull();
    expect(audio.paused).toBe(true);
  });

  it('asks for the voice and speed chosen in Settings, and the server\'s default otherwise', async () => {
    toggleSpeak('m1', 'One.');
    await flush();
    setVoice('bm_george');
    setSpeed(1.2);
    toggleSpeak('m2', 'Two.');
    await flush();
    setVoice('Samantha');   // a browser voice saved by an older version: not Kokoro's
    toggleSpeak('m3', 'Three.');
    await flush();
    expect(asked).toEqual([{ text: 'One.' }, { text: 'Two.', voice: 'bm_george', speed: 1.2 }, { text: 'Three.', speed: 1.2 }]);
  });

  it('tapping another message stops the first and speaks the second', async () => {
    toggleSpeak('m1', 'One.');
    toggleSpeak('m2', 'Two.');
    await flush();
    expect(speakingMessage()).toBe('m2');
    expect(played).toEqual(['Two.']);
  });

  it('is done when the last piece ends', async () => {
    toggleSpeak('m1', 'One.');
    await flush();
    await end();
    expect(speakingMessage()).toBeNull();
  });

  it('auto-read is off by default and new messages are not spoken', async () => {
    expect(autoReadOn()).toBe(false);
    readNew('m1', 'Hello.');
    await flush();
    expect(played).toEqual([]);
  });

  it('with auto-read on, new messages are queued and spoken one after another', async () => {
    setAutoRead(true);
    expect(localStorage.getItem('agent007-read-aloud')).toBe('1');
    expect(speakingMessage()).toBe('__auto__');   // the confirmation, asked for inside the tap
    readNew('m1', 'First.');
    readNew('m2', 'Second.');
    readNew('m2', 'Second.');                       // the same message is queued once
    expect(queuedCount()).toBe(2);
    await flush();
    await end();
    expect(speakingMessage()).toBe('m1');
    await end();
    expect(speakingMessage()).toBe('m2');
    await end();
    expect([speakingMessage(), queuedCount()]).toEqual([null, 0]);
    expect(played).toEqual(['Reading new messages aloud.', 'First.', 'Second.']);
  });

  it('a piece the server could not say is skipped; two in a row give up on that message, with a line on why', async () => {
    failNext = 1;
    toggleSpeak('m1', 'One. ' + 'Two three four five six seven eight nine ten eleven twelve. '.repeat(3));
    await flush();
    expect(played).toHaveLength(1);   // piece 0 skipped, piece 1 played
    await end();
    failNext = 2;
    toggleSpeak('m2', 'Alpha. ' + 'Beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu. '.repeat(3));
    await flush();
    expect(speakingMessage()).toBeNull();
    expect(readAloudProblem()).toBe('Read aloud stopped: Could not say that.');
  });

  it('without Kokoro on the server: one line with the setup command, nothing asked for, nothing played', async () => {
    const line = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    _setVoiceState({ stt: 'whisper', tts: null, ttsMissing: line });
    toggleSpeak('m1', 'Hello.');
    await flush();
    expect([asked, played, speakingMessage(), readAloudProblem()]).toEqual([[], [], null, line]);
    setAutoRead(true);
    expect([autoReadOn(), readAloudProblem()]).toEqual([false, line]);
    readNew('m2', 'Hi.');
    await flush();
    expect(asked).toEqual([]);
  });

  it('sends the login token with each piece when user accounts are on', async () => {
    localStorage.setItem('agent007-token', 'tok-123');
    toggleSpeak('m1', 'Hello.');
    await flush();
    expect(fetch.mock.calls[0][1].headers).toMatchObject({ Authorization: 'Bearer tok-123', 'X-Agent007-Voice': '1' });
  });

  it('said missing before, a tap asks the server again, and speaks once Kokoro has been set up', async () => {
    _setVoiceState({ stt: 'whisper', tts: null, ttsMissing: 'Speaking needs the Kokoro voice model…' });
    const speak = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init) => (url === '/api/voice'
      ? { ok: true, status: 200, json: async () => ({ stt: 'whisper', tts: 'kokoro', voices: [{ id: 'af_heart' }], speeds: [1] }) }
      : speak(url, init)));
    toggleSpeak('m1', 'Hello.');
    await flush();
    expect([played, readAloudProblem()]).toEqual([['Hello.'], null]);
  });

  it('Stop mid-piece lets the audio go (its URL revoked) and drops the piece fetched ahead', async () => {
    const revoked = [];
    URL.revokeObjectURL = (u) => revoked.push(u);
    toggleSpeak('m1', 'First sentence here. '.repeat(30));
    await flush();
    const signal = fetch.mock.calls[1][1].signal;
    const playing = audio.src;
    stopReading();
    expect(revoked).toContain(playing);
    expect(signal.aborted).toBe(true);
  });

  it('a server that loses Kokoro mid-way says so too, and stops', async () => {
    const line = 'Speaking needs the Kokoro voice model on the computer running Agent 007: run `agent007 install --voice` there.';
    fetch.mockImplementationOnce(async () => ({ ok: false, status: 503, json: async () => ({ error: line, noTts: true }) }));
    toggleSpeak('m1', 'Hello.');
    await flush();
    expect([played, speakingMessage(), readAloudProblem()]).toEqual([[], null, line]);
  });

  it('after a reload, auto-read waits for one tap on Resume reading', async () => {
    localStorage.setItem('agent007-read-aloud', '1');
    expect(needsResume()).toBe(true);
    readNew('m1', 'First.');
    await flush();
    expect(played).toEqual([]);
    expect(queuedCount()).toBe(1);
    resumeReading();
    expect(needsResume()).toBe(false);
    expect(speakingMessage()).toBe('m1');
  });

  it('turning auto-read off stops reading and forgets the setting', () => {
    setAutoRead(true);
    readNew('m1', 'First.');
    setAutoRead(false);
    expect([speakingMessage(), queuedCount(), localStorage.getItem('agent007-read-aloud')]).toEqual([null, 0, null]);
  });

  it('stopReading drops the queue', () => {
    setAutoRead(true);
    readNew('m1', 'First.');
    stopReading();
    expect([speakingMessage(), queuedCount()]).toEqual([null, 0]);
  });
});

describe('progressSpeech', () => {
  it('says the status line, else the box heading of the current request, else nothing', () => {
    expect(progressSpeech({ text: 'Drafting the reply', working: true, currentRequest: 'a' })).toBe('Drafting the reply');
    expect(progressSpeech({ text: '', working: true, currentRequest: 'a' })).toBe('Agent007 is working on this');
    expect(progressSpeech({ text: '', working: false, currentRequest: 'a' })).toBe('Agent007 is working on this');
    expect(progressSpeech({ text: '', working: true, currentRequest: null })).toBe('');
    expect(progressSpeech({ text: '', currentRequest: 'm1', progress: { m1: [{ text: 'Checking the job board', at: 'x', kind: 'tool' }] } })).toBe('Checking the job board');
    expect(progressHeading({ working: true }, false)).toBe('Agent007 has this, and is answering your earlier message first');
    expect(progressHeading({ working: true }, true, true)).toBe('Waiting for Agent007 to finish its current step');
    expect(progressHeading({ working: true, text: 'Reviewing PR #120' }, false, true)).toBe('Waiting for Agent007 to finish: Reviewing PR #120');
    expect(progressHeading({ disconnected: true, text: 'x' }, false, true)).toBe('Reconnecting… your message is kept');
    // A queued message: why it waits, not the bare status line.
    expect(progressSpeech({ text: 'Reviewing PR #120', working: true, currentRequest: 'a', requestQueued: true })).toBe('Waiting for Agent007 to finish: Reviewing PR #120');
  });
});
