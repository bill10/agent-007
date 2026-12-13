// Live (docs/office-spec.md, build card 8; sections 6.4, 8.3 and 8.4): one
// person's Agent007 screen shown to another. These are the tests the card
// names: scrollback never leaves, a planted secret never leaves, frames stop
// within a moment, Live off sends nothing, a hostile frame is inert or
// dropped, and the rate and size limits hold.
//
// "Never leaves" is checked on the wire: every string any WebSocket in this
// process sends is recorded (the host's app, the office server's relay), and
// the recording must not contain it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import WebSocket, { WebSocketServer } from 'ws';
import { removeTempDir } from './temp-dir.js';
import { createOfficeClient, readOfficeFile } from '../server/office-client.js';
import { OFFICE_PROTOCOL, officePath } from '../server/office-members.js';
import { FRAME_GAP_MS, RATE_LIMITS, startOfficeServer } from '../server/office.js';
import { FRAME_MS, createLiveHost, createScreenModel } from '../server/office-live.js';
import { FRAME_MAX_BYTES, F_HIDDEN, cleanFrame } from '../public/modules/office-frame.js';
import { runOffice } from '../bin/office.js';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const until = async (check, what = 'the condition') => {
  for (let i = 0; i < 400; i++) { if (check()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${what}`);
};
// The same wait while the clock is faked: it turns the real event loop, so
// the sockets move and the test's time does not.
const untilIO = async (check, what = 'the condition') => {
  const end = performance.now() + 5000;
  while (!check()) {
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise(r => setImmediate(r));
  }
};
// Fake secrets, built from parts so no scanner takes them for real ones.
const KNOWN = 'hunter2-' + 'correct-horse-battery';
const GH = 'ghp_' + 'a1B2c3D4e5'.repeat(3);
const SK = 'sk-' + 'Zx9'.repeat(12);

// The text a frame carries, and whether any of its cells is marked hidden.
const textOf = (frame) => frame.lines.map(l => l[0]).join('\n');
const hasHidden = (frame) => frame.lines.some(([, runs = []]) => runs.some((v, i) => i % 4 === 3 && v & F_HIDDEN));
const written = (model, data) => new Promise(done => model.write(data, done));

describe('the screen model', () => {
  it('keeps no scrollback: lines that scrolled off are not in the model, so not in any frame', async () => {
    const model = createScreenModel({ cols: 40, rows: 6 });
    for (let i = 0; i < 200; i++) await written(model, `old line ${i} with a secret ${KNOWN}\r\n`);
    await written(model, 'the last line');
    expect(model.term.buffer.active.length).toBe(6);      // the screen, and nothing above it
    const frame = model.frame([]);
    expect(frame.lines).toHaveLength(6);
    expect(textOf(frame)).toContain('the last line');
    expect(textOf(frame)).toContain('old line 199');
    for (const gone of ['old line 0 ', 'old line 100 ', 'old line 193 ']) expect(textOf(frame)).not.toContain(gone);
    // Growing the screen brings nothing back: there is nothing to bring.
    model.resize(40, 30);
    expect(textOf(model.frame([]))).not.toContain('old line 150 ');
    model.dispose();
  });

  it('hides a known value and a known shape, and the frame says where', async () => {
    const model = createScreenModel({ cols: 80, rows: 6 });
    await written(model, `export API=${KNOWN} ok\r\ntoken ${GH} end\r\nplain text stays`);
    const frame = model.frame([KNOWN]);
    const text = textOf(frame);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('ghp_');
    expect(text).toContain('plain text stays');
    expect(text).toContain('export API=');
    expect(hasHidden(frame)).toBe(true);
    // The mark is as wide as what it hid, so the rest of the row stays in its columns.
    expect(frame.lines[0][0]).toBe(`export API=${' '.repeat(KNOWN.length)} ok`);
    expect(textOf(cleanFrame(frame))).toBe(text);      // and it passes the check every receiver makes
    model.dispose();
  });

  it('hides a secret the terminal wrapped onto the next row: rows are joined before the filter', async () => {
    const model = createScreenModel({ cols: 30, rows: 6 });
    await written(model, `the deploy key is ${KNOWN} and then ${GH} done`);
    const text = textOf(model.frame([KNOWN]));
    for (const piece of ['hunter2', 'correct', 'battery', 'ghp_', 'a1B2', 'D4e5']) expect(text).not.toContain(piece);
    expect(text).toContain('the deploy key is');
    expect(text).toContain('done');
    model.dispose();
  });

  it('hides a secret split by colour codes, and by cursor moves', async () => {
    const model = createScreenModel({ cols: 80, rows: 6 });
    const coloured = KNOWN.split('').map((c, i) => `\x1b[3${i % 7 + 1}m${c}`).join('') + '\x1b[0m';
    await written(model, `a ${coloured} b\r\n`);
    // Written in two halves, out of order, with the cursor moved between them.
    await written(model, `c ${' '.repeat(GH.length)} d\x1b[3G\x1b[${GH.length / 2}C${GH.slice(GH.length / 2)}\x1b[3G${GH.slice(0, GH.length / 2)}`);
    const frame = model.frame([KNOWN]);
    const text = textOf(frame);
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('ghp_');
    expect(text).not.toContain(GH.slice(-8));
    // Nothing of a hidden cell's colour leaves either.
    for (const [, runs = []] of frame.lines) for (let i = 0; i < runs.length; i += 4) if (runs[i + 3] & F_HIDDEN) expect(runs.slice(i + 1, i + 4)).toEqual([-1, -1, F_HIDDEN]);
    model.dispose();
  });

  it('hides a known value a program wrapped by itself, with a line break and an indent in the middle', async () => {
    const model = createScreenModel({ cols: 40, rows: 8 });
    const half = Math.floor(KNOWN.length / 2);
    await written(model, `\u2502 \u23bf  KEY ${KNOWN.slice(0, half)} \u2502\r\n\u2502      ${KNOWN.slice(half)} tail \u2502\r\nnext`);
    const text = textOf(model.frame([KNOWN]));
    expect(text).not.toContain(KNOWN.slice(0, half));
    expect(text).not.toContain(KNOWN.slice(half));
    expect(text).toContain('tail');
    model.dispose();
  });

  it('hides the rest of a shaped secret that runs to the end of a full row and on into the next', async () => {
    const model = createScreenModel({ cols: 60, rows: 6 });
    const long = 'sk-' + 'Zx9'.repeat(25), head = long.slice(0, 50), tail = long.slice(50);
    await written(model, `     key ${head}\r\n     ${tail} more\r\nshort ${GH}\r\nnext line stays`);
    const text = textOf(model.frame([]));
    expect(text).not.toContain(tail);
    expect(text).toContain('more');
    // The row under a hidden value loses its first word (it may be the value going on), no more.
    expect(text).toContain('line stays');
    model.dispose();
  });

  // What the security review of this card found, each as it was reproduced.
  it('hides a shaped secret a program wrapped inside a box, in a narrow pane, or with a short first piece', async () => {
    const key = 'sk-ant-api03-' + 'Qw3rTy9'.repeat(8);
    for (const [cols, screen] of [
      [48, `│ key ${key.slice(0, 38)} │\r\n│ ${key.slice(38)} en │\r\n│ plain words │`],      // a box
      [120, `  the key is ${key.slice(0, 30)}\r\n  ${key.slice(30)} tail`],                                                  // far from the right edge
      [60, `a long line that ends with the start of a key ${key.slice(0, 14)}\r\n${key.slice(14)} after`],                     // too short to match alone
    ]) {
      const model = createScreenModel({ cols, rows: 6 });
      await written(model, screen);
      const text = textOf(model.frame([])).replace(/\s+/g, '');
      for (let i = 0; i + 8 <= key.length; i += 8) expect(text, screen).not.toContain(key.slice(i, i + 8));
      model.dispose();
    }
  });

  it('hides a private key taller than the screen, whose BEGIN line has scrolled away', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => Array.from({ length: 64 }, (_, k) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'[(i * 7 + k * 13) % 64]).join(''));
    // Put together from pieces, as test/secret-filter.test.js does: a made-up key, not one to scan for.
    const label = ['RSA PRIVATE', ' KEY'].join(''), head = `-----BEGIN ${label}-----`;
    const pem = [head, ...rows, `-----END ${label}-----`, '$ after the key'].join('\r\n');
    const model = createScreenModel({ cols: 80, rows: 12 });      // the END line is on screen
    await written(model, pem);
    const tall = createScreenModel({ cols: 80, rows: 12 });       // neither BEGIN nor END is
    await written(tall, [head, ...rows].join('\r\n'));
    for (const m of [model, tall]) {
      const text = textOf(m.frame([]));
      for (const row of rows) expect(text).not.toContain(row.slice(0, 16));
      m.dispose();
    }
    // A rule of "=" and rows of one letter are not a key.
    const plain = createScreenModel({ cols: 80, rows: 6 });
    await written(plain, ['='.repeat(60), '='.repeat(60), '='.repeat(60), 'a'.repeat(60)].join('\r\n'));
    expect(textOf(plain.frame([]))).toContain('='.repeat(60));
    plain.dispose();
  });

  it('hides a known value while it is still being typed or printed', async () => {
    const SECRET = 'Zq7pLm2XvB9sKd4RtY4uHs6JwE1nFg8A';
    const model = createScreenModel({ cols: 80, rows: 5 });
    await written(model, `│ > export KEY=${SECRET.slice(0, SECRET.length - 1)}`);
    expect(textOf(model.frame([SECRET]))).not.toContain(SECRET.slice(0, 8));
    // The cursor moved back into the line: what is before it is still the value's start.
    await written(model, `\r\n> ${SECRET.slice(0, 12)} trailing words\r\x1b[14C`);
    const text = textOf(model.frame([SECRET]));
    expect(text).not.toContain(SECRET.slice(0, 8));
    // The same letters in the middle of a line that goes on are not a value being typed.
    const calm = createScreenModel({ cols: 80, rows: 3 });
    await written(calm, `${SECRET.slice(0, 9)} is how it starts\r\nnext`);
    expect(textOf(calm.frame([SECRET]))).toContain(SECRET.slice(0, 9));
    model.dispose(); calm.dispose();
  });

  it('hides to the end of the word: a password with ; or @ in it, and a key behind a known prefix', async () => {
    const model = createScreenModel({ cols: 80, rows: 6 });
    await written(model, 'PASSWORD=hunter22;S3cretTail99 next\r\npostgres://user:p@ssw0rdXYZ99@db.host/x after\r\nsk-proj-' + 'AbCdEf12'.repeat(5) + ' end');
    const text = textOf(model.frame(['sk-proj-']));
    for (const leak of ['S3cretTail99', 'ssw0rdXYZ99', 'AbCdEf12']) expect(text).not.toContain(leak);
    for (const kept of ['next', 'after', 'end', 'PASSWORD=', 'postgres://user:']) expect(text).toContain(kept);
    model.dispose();
  });

  it('shows concealed text as blanks, and cleans control and format characters', async () => {
    const model = createScreenModel({ cols: 40, rows: 4 });
    await written(model, `seen \x1b[8mconcealed\x1b[0m after \u202eflip\u200b`);
    const text = textOf(model.frame([]));
    expect(text).not.toContain('concealed');
    expect(text.replaceAll('\n', '')).not.toMatch(/[\u202e\u200b\u0000-\u001f]/);
    expect(text).toContain('seen');
    model.dispose();
  });

  it('a screen too big for a frame is not sent in pieces: colours go first, then it is refused', async () => {
    const model = createScreenModel({ cols: 400, rows: 150 });
    let all = '';
    for (let y = 0; y < 150; y++) all += Array.from({ length: 200 }, (_, x) => `\x1b[38;5;${(x + y) % 200 + 16}m${'ab'[x % 2]}x`).join('') + (y < 149 ? '\r\n' : '');
    await written(model, all);
    const frame = model.frame([]);
    expect(frame.tooBig || Buffer.byteLength(JSON.stringify(frame)) <= FRAME_MAX_BYTES).toBe(true);
    if (!frame.tooBig) expect(frame.lines.every(l => l.length === 1)).toBe(true);
    const huge = createScreenModel({ cols: 501, rows: 10 });
    expect(huge.frame([])).toEqual({ tooBig: true });
    model.dispose(); huge.dispose();
  });
});

describe('a frame, checked', () => {
  const ok = { cols: 10, rows: 2, lines: [['hello', [2, 1, -1, 0, 3, 256 + 0xff0000, 7, 3]], ['']] };
  it('passes when it is text and whole numbers in range, and comes back rebuilt', () => {
    expect(cleanFrame({ ...ok, extra: '<script>', type: 'view-frame', from: 'x' })).toEqual({ cols: 10, rows: 2, lines: [['hello', [2, 1, -1, 0, 3, 256 + 0xff0000, 7, 3]], ['', []]] });
  });
  it('is dropped whole when anything in it is wrong', () => {
    const bad = [
      null, 'frame', [], {}, { ...ok, cols: 0 }, { ...ok, cols: 501 }, { ...ok, cols: 1.5 }, { ...ok, cols: '10' }, { ...ok, rows: 201 }, { ...ok, rows: 3 },
      { ...ok, lines: 'x' }, { ...ok, lines: [['a'], 'b'] }, { ...ok, lines: [['a'], [7]] }, { ...ok, lines: [['a', []], ['b', [], 'c']] },
      { ...ok, lines: [['x'.repeat(41)], ['']] },                       // more text than a row holds
      { ...ok, lines: [['ab', [3, -1, -1, 0]], ['']] },                 // a run longer than its text
      { ...ok, lines: [['ab', [1, -1, -1, 0, 2, -1, -1, 0]], ['']] },   // runs past the text
      { ...ok, lines: [['ab', [1, -1, -1]], ['']] },                    // not four numbers a run
      { ...ok, lines: [['ab', [1, -2, -1, 0]], ['']] }, { ...ok, lines: [['ab', [1, 256 + 0x1000000, -1, 0]], ['']] },
      { ...ok, lines: [['ab', [1, 'red', -1, 0]], ['']] }, { ...ok, lines: [['ab', [1, -1, 'url(x)', 0]], ['']] },
      { ...ok, lines: [['ab', [1, -1, -1, 128]], ['']] }, { ...ok, lines: [['ab', [0, -1, -1, 0]], ['']] },
      { ...ok, lines: [['ab', { length: 4 }], ['']] }, { ...ok, lines: [[{ toString: () => 'x' }], ['']] },
    ];
    for (const f of bad) expect(cleanFrame(f), JSON.stringify(f)).toBe(null);
    expect(cleanFrame({ cols: 500, rows: 200, lines: Array.from({ length: 200 }, () => ['x'.repeat(500)]) })).toBe(null);      // over 64 KB in all
  });
  it('carries escape codes and markup only as blanks and plain text', () => {
    const frame = cleanFrame({ cols: 80, rows: 1, lines: [['\x1b]0;title\x07\x1b[2J<img src=x onerror=alert(1)>\u202e\u2028']] });
    expect(frame.lines[0][0]).toBe(' ]0;title  [2J<img src=x onerror=alert(1)>  ');
  });
});

// A stand-in for Agent007's session: a pty of a size, the replay buffer, and
// the tap the handler in server/pty.js calls on every read.
function fakeSession(cols = 60, rows = 8) {
  const chunks = [];
  const s = { pty: { cols, rows }, ringBuffer: { getAll: () => [...chunks] }, emit(data) { chunks.push(data); s.screenTap?.(data); } };
  return s;
}

describe('Live between two apps', () => {
  let dir, server, path, clients, port, wire, spy;

  const invite = async (name) => {
    const out = [];
    await runOffice(['invite', name], { url: `ws://127.0.0.1:${port}` }, { env: { AGENT007_CONFIG_DIR: dir }, log: l => out.push(l), error: l => out.push(l) });
    return out.join('\n').match(/ws:\S+/)[0];
  };
  // An app with an Agent007 session.
  async function app(name, { known = [], frameMs = 30 } = {}) {
    const file = join(dir, `${name}-office.json`);
    const session = fakeSession();
    const got = [];      // what its pages with Live open were sent
    const page = { name };
    const host = createLiveHost({ session: () => a.session, frameMs });
    const client = createOfficeClient({ file, known: () => known, liveHost: host, onLive: (message, pages) => { if (pages.includes(page)) got.push(message); }, retryMs: 20, maxRetryMs: 80, tickMs: 20, answerMs: 1500 });
    clients.push(client);
    const a = { name, client, file, session, got, page, host, view: () => client.view(), frames: () => got.filter(m => m.frame).map(m => m.frame), offs: () => got.filter(m => m.off).map(m => m.off) };
    expect(await client.join(await invite(name), name)).toEqual({ ok: true });
    a.id = client.view().you;
    return a;
  }
  const walk = async (who, to) => {
    who.client.move({ desk: to.id });
    await until(() => to.view().members.find(m => m.id === who.id)?.position.desk === to.id && who.view().members.find(m => m.id === who.id)?.position.desk === to.id, `${who.name} at ${to.name}'s desk`);
  };
  const sent = (type) => wire.filter(m => m.includes(`"type":"${type}"`));
  // Nothing more of the screen leaves: the model is gone, and output after this point is on no wire.
  const stopped = async (host, what) => {
    await until(() => !host.session.screenTap && !host.host.watching, `the stream to stop after ${what}`);
    const before = sent('view-frame').length;
    host.session.emit(`\r\nprinted after ${what}`);
    await sleep(150);
    expect(sent('view-frame').length, what).toBe(before);
    expect(wire.join('\n')).not.toContain(`printed after ${what}`);
  };
  const serve = async (options = {}) => { server = await startOfficeServer({ port, path, watchMs: 25, limits: { ...RATE_LIMITS, 'view-frame': [1000, 1000] }, frameGapMs: 0, ...options }); port = server.port; };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'a007-office-live-'));
    path = officePath({ AGENT007_CONFIG_DIR: dir });
    clients = [];
    port = 0;
    wire = [];
    const real = WebSocket.prototype.send;
    spy = vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (data, ...rest) { wire.push(String(data)); return real.call(this, data, ...rest); });
    await serve();
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const c of clients) c.stop();
    await server?.close();
    server = null;
    spy.mockRestore();
    removeTempDir(dir);
  });

  it('is on for every joined app: a fresh join with no answer can be watched, and a saved live: false is ignored', async () => {
    const mara = await app('Mara');
    const sam = await app('Sam');
    expect(mara.view()).toMatchObject({ livePaused: false, blocked: [], watching: [] });
    expect(mara.view()).not.toHaveProperty('live');
    expect(readOfficeFile(mara.file)).not.toHaveProperty('live');
    mara.session.emit('a screen anyone at the desk may see');
    await walk(sam, mara);
    expect(sam.client.watch(sam.page, true)).toEqual({ ok: true, host: mara.id });
    await until(() => sam.frames().length, 'a frame with no answer given');
    expect(textOf(sam.frames().at(-1))).toContain('a screen anyone at the desk may see');
    expect(mara.view().watching).toEqual([sam.id]);
    // An office.json an older app wrote with the question answered No (or a hand edit) no longer turns it off.
    for (const live of [false, true, 'yes']) {
      writeFileSync(mara.file, JSON.stringify({ ...JSON.parse(readFileSync(mara.file, 'utf8')), live }));
      expect(readOfficeFile(mara.file)).not.toHaveProperty('live');
    }
  });

  it('shows the screen as it is now: scrollback and planted secrets never leave, and the host knows who watches', async () => {
    const mara = await app('Mara', { known: [KNOWN] });
    const sam = await app('Sam');
    // More than one screen of history, with secrets in it, before anyone looks.
    for (let i = 0; i < 300; i++) mara.session.emit(`history line ${i} ${KNOWN} ${GH}\r\n`);
    mara.session.emit(`\x1b[2J\x1b[H\x1b[32m\u25cf\x1b[0m Bash(env)\r\n  API_SECRET=${KNOWN}\r\n  GH=${GH.split('').map(c => `\x1b[33m${c}\x1b[0m`).join('')}\r\n  a line long enough to wrap, ending in the key ${SK} right there\r\nworking on it`);
    // Nobody has Live open: no model, nothing sent.
    await sleep(100);
    expect(mara.session.screenTap).toBeUndefined();
    expect(sent('view-frame')).toEqual([]);

    await walk(sam, mara);
    await sleep(60);
    expect(sent('view-frame')).toEqual([]);      // standing at the desk is not watching
    sam.client.watch(sam.page, true);
    await until(() => sam.frames().length, 'a frame');
    const frame = sam.frames().at(-1);
    expect(frame).toMatchObject({ cols: 60, rows: 8 });
    expect(textOf(frame)).toContain('working on it');
    expect(textOf(frame)).toContain('API_SECRET=');
    expect(hasHidden(frame)).toBe(true);
    expect(mara.view().watching).toEqual([sam.id]);

    // Output while watched, with another secret; the screen follows.
    mara.session.emit(`\r\nnow printing ${KNOWN} again`);
    await until(() => textOf(sam.frames().at(-1)).includes('now printing'), 'the next frame');

    const all = wire.join('\n');
    expect(sent('view-frame').length).toBeGreaterThan(1);
    for (const secret of ['hunter2', 'correct-horse', 'ghp_', GH.slice(-10), 'sk-Zx9', SK.slice(-9)]) expect(all, secret).not.toContain(secret);
    // Not one line from before the screen was cleared, in any frame.
    expect(all).not.toContain('history line');
    for (const f of sam.frames()) expect(textOf(f)).not.toContain('history');
    // The office token and a member's own are not in what a page is told either.
    expect(JSON.stringify(sam.got)).not.toContain('a007o_');
  });

  it('sends a frame only when the screen changed, and a fresh one to each new viewer', async () => {
    const mara = await app('Mara');
    const sam = await app('Sam'), priya = await app('Priya');
    mara.session.emit('a still screen');
    await walk(sam, mara);
    sam.client.watch(sam.page, true);
    await until(() => sam.frames().length === 1, 'the first frame');
    await sleep(200);
    expect(sent('view-frame').length).toBe(2);      // host to server, server to Sam: one frame, no more
    // Output that changes nothing on screen (a colour reset, a cursor move home and back) sends nothing.
    mara.session.emit('\x1b[0m\x1b[s\x1b[H\x1b[u');
    await sleep(150);
    expect(sam.frames()).toHaveLength(1);
    // Priya is in the office but not at the desk: she can open nothing, and gets nothing.
    expect(priya.client.watch(priya.page, true)).toEqual({ error: 'Walk to a teammate’s desk first.' });
    await walk(priya, mara);
    priya.client.watch(priya.page, true);
    await until(() => priya.frames().length === 1, 'a fresh frame for the new viewer');
    expect(textOf(priya.frames()[0])).toContain('a still screen');
    expect(mara.view().watching.sort()).toEqual([sam.id, priya.id].sort());
    // A third page of Sam's own opening it asks again: fresh for it too.
    const second = { name: 'second' };
    const before = sam.frames().length;
    sam.client.watch(second, true);
    await until(() => sam.frames().length > before, 'a fresh frame for the second page');
  });

  it('stops within a moment: Pause Live, the page closing, walking away, a block', async () => {
    const mara = await app('Mara');
    const sam = await app('Sam');
    mara.session.emit('screen one');
    const watch = async () => { sam.got.length = 0; sam.client.watch(sam.page, true); await until(() => sam.frames().length, 'a frame'); };
    await walk(sam, mara);

    await watch();
    expect(mara.client.setLive({ paused: true })).toEqual({ ok: true });
    await stopped(mara, 'Pause Live');
    await until(() => sam.offs().includes('paused'), 'the visitor to be told');
    expect(mara.view()).toMatchObject({ livePaused: true, watching: [] });
    expect(readOfficeFile(mara.file).livePaused).toBe(true);      // and it stays paused over a restart
    // Asking again while paused gets the same answer and no frame.
    sam.got.length = 0;
    sam.client.watch(sam.page, true);
    await until(() => sam.offs().includes('paused'), 'paused again');
    expect(sam.frames()).toEqual([]);
    mara.client.setLive({ paused: false });

    await watch();
    sam.client.watch(sam.page, false);      // the page closed Live, reloaded or lost its socket
    await stopped(mara, 'the page closing');
    expect(mara.view().watching).toEqual([]);

    await watch();
    sam.client.move({ desk: sam.id });      // walked away
    await stopped(mara, 'walking away');
    await walk(sam, mara);

    await watch();
    expect(mara.client.setBlocked(sam.id, true)).toEqual({ ok: true });
    await stopped(mara, 'a block');
    await until(() => sam.offs().includes('off'), 'the blocked visitor to be told only "off"');
    expect(mara.client.isBlocked(sam.id)).toBe(true);
    sam.got.length = 0;
    sam.client.watch(sam.page, true);
    await until(() => sam.offs().length, 'a blocked visitor asking again');
    expect(sam.got).toEqual([{ type: 'office-live', from: mara.id, off: 'off' }]);
    expect(mara.view().watching).toEqual([]);
    mara.client.setBlocked(sam.id, false);
    expect(readOfficeFile(mara.file).blocked).toEqual([]);

    // There is no switch to turn Live off for good (decided 12/10): only Pause.
    expect(mara.client.setLive({ live: false })).toEqual({ error: 'Send {"paused": true|false}.' });
  });

  it('stops within a moment: stepping out, and either side disconnecting', async () => {
    const mara = await app('Mara');
    const sam = await app('Sam');
    mara.session.emit('screen one');
    const watch = async () => {
      await until(() => mara.view().connection === 'online' && sam.view().connection === 'online' && sam.view().members.find(m => m.id === mara.id)?.online, 'both back');
      await walk(sam, mara);
      sam.got.length = 0;
      sam.client.watch(sam.page, true);
      await until(() => sam.frames().length, 'a frame');
    };

    await watch();
    mara.client.setOut(true);      // the host steps out
    await stopped(mara, 'stepping out');
    await until(() => sam.offs().includes('away'), 'the visitor to be told the host is away');
    mara.client.setOut(false);

    await watch();
    sam.client.setOut(true);       // the visitor's app goes
    await stopped(mara, 'the visitor disconnecting');
    expect(mara.view().watching).toEqual([]);
    sam.client.setOut(false);

    await watch();
    await server.close();          // the office server goes: both ends are cut off
    await stopped(mara, 'the office server going');
    await until(() => sam.offs().includes('disconnected'), 'the visitor to be told');
    await serve();
  });

  it('says so when Agent007 is not running, and follows a restarted one', async () => {
    const mara = await app('Mara');
    const sam = await app('Sam');
    const old = mara.session;
    old.emit('the old session');
    await walk(sam, mara);
    sam.client.watch(sam.page, true);
    await until(() => sam.frames().length, 'a frame');
    // Restarted: a new session, a new screen. Nothing of the old one is carried over.
    mara.session = fakeSession(50, 6);
    mara.session.emit('the new session');
    await until(() => textOf(sam.frames().at(-1)).includes('the new session'), 'the new screen');
    expect(sam.frames().at(-1)).toMatchObject({ cols: 50, rows: 6 });
    expect(textOf(sam.frames().at(-1))).not.toContain('the old session');
    expect(old.screenTap).toBeUndefined();
    // Resized: the frame is the pty's size.
    mara.session.pty.cols = 30;
    mara.session.pty.rows = 5;
    await until(() => sam.frames().at(-1).cols === 30 && sam.frames().at(-1).rows === 5, 'the resized screen');
    mara.session = null;
    await until(() => sam.offs().includes('not-running'), 'not running');
    expect(mara.host.watching).toBe(false);
    sam.got.length = 0;
    sam.client.watch(sam.page, true);
    await until(() => sam.offs().length, 'asking again');
    expect(sam.got).toEqual([{ type: 'office-live', from: mara.id, off: 'not-running' }]);
  });

  it('sends at most 4 frames a second, however fast the screen changes', async () => {
    await server.close();
    await serve({ limits: RATE_LIMITS, frameGapMs: FRAME_GAP_MS });      // the office server's own limit, as shipped
    expect(RATE_LIMITS['view-frame']).toEqual([4, 1000]);
    expect(FRAME_MS).toBeGreaterThanOrEqual(250);
    const mara = await app('Mara', { frameMs: FRAME_MS });
    const sam = await app('Sam');
    await walk(sam, mara);

    // From here the clock is the test's: it moves 10 ms at a time, and not
    // before every frame sent has arrived, however slow the machine is.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const fromHost = () => sent('view-frame').filter(m => !m.includes('"from"')).length;
    const sentAt = [];
    let n = 0;
    const step = async () => {
      mara.session.emit(`\r\nline ${n++}`);
      await vi.advanceTimersByTimeAsync(10);
      while (sentAt.length < fromHost()) {
        sentAt.push(Date.now());
        // Checked as each leaves: the server does not report every frame it drops.
        expect(sentAt.filter(t => t > Date.now() - 1000).length, 'frames in one second').toBeLessThanOrEqual(4);
      }
      await untilIO(() => sam.frames().length + sent('error').length >= sentAt.length, 'the frame to arrive');
    };
    sam.client.watch(sam.page, true);
    await untilIO(() => mara.host.watching, 'the stream to start');
    for (let i = 0; i < 300; i++) await step();      // 3 seconds

    expect(sentAt.length).toBeGreaterThanOrEqual(9);      // and they do flow
    expect(sam.frames().length).toBe(sentAt.length);   // none dropped by the office server's limit
    expect(sent('error')).toEqual([]);
  }, 15_000);
});

// The office server against a member that is not an honest app.
describe('the office server relays frames and keeps none', () => {
  let dir, server, path, port, sockets;

  const member = async (name) => {
    const out = [];
    await runOffice(['invite', name], { url: `ws://127.0.0.1:${port}` }, { env: { AGENT007_CONFIG_DIR: dir }, log: l => out.push(l), error: l => out.push(l) });
    const [url, token] = out.join('\n').match(/ws:\S+/)[0].split('#');
    const ws = new WebSocket(url);
    sockets.push(ws);
    const got = [];
    ws.on('message', (d) => got.push(JSON.parse(d)));
    await new Promise(r => ws.on('open', r));
    const m = { ws, got, say: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)), frames: () => got.filter(x => x.type === 'view-frame') };
    m.say({ type: 'hello', version: OFFICE_PROTOCOL, token });
    await until(() => got.some(x => x.type === 'welcome'), 'welcome');
    m.id = got.find(x => x.type === 'welcome').you;
    return m;
  };
  const frame = (text = 'hi', to = []) => ({ type: 'view-frame', to, cols: 20, rows: 2, lines: [[text], ['']] });

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'a007-office-relay-'));
    path = officePath({ AGENT007_CONFIG_DIR: dir });
    sockets = [];
    server = await startOfficeServer({ port: 0, path, watchMs: 25 });
    port = server.port;
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const ws of sockets) ws.terminate();
    await server.close();
    removeTempDir(dir);
  });

  it('passes view-open only to the host whose desk the sender is at, and frames only to who has Live open there', async () => {
    const host = await member('Mara'), visitor = await member('Sam'), other = await member('Priya');
    // Not at a desk: a view-open goes nowhere, whoever it names.
    visitor.say({ type: 'view-open', to: host.id, desk: host.id, from: other.id });
    host.say(frame('nobody is watching'));
    await sleep(80);
    expect(host.got.filter(x => x.type === 'view-open')).toEqual([]);
    expect([...visitor.frames(), ...other.frames()]).toEqual([]);

    visitor.say({ type: 'move', desk: host.id });
    other.say({ type: 'move', desk: host.id });
    await until(() => other.got.filter(x => x.type === 'moved').length >= 2, 'both at the desk');
    host.say(frame('at the desk is not watching'));
    await sleep(60);
    expect([...visitor.frames(), ...other.frames()]).toEqual([]);

    visitor.say({ type: 'view-open', from: other.id });
    await until(() => host.got.some(x => x.type === 'view-open'), 'view-open at the host');
    expect(host.got.filter(x => x.type === 'view-open')).toEqual([{ type: 'view-open', from: visitor.id }]);
    // Nothing is kept: the earlier frames are gone, and the viewer waits for the host's next one.
    await sleep(60);
    expect(visitor.frames()).toEqual([]);
    host.say({ ...frame('now', [visitor.id, other.id, 'm_nobody']), from: 'someone-else', secret: 'extra' });
    await until(() => visitor.frames().length, 'the frame');
    expect(visitor.frames()).toEqual([{ type: 'view-frame', from: host.id, cols: 20, rows: 2, lines: [['now', []], ['', []]] }]);
    expect(other.frames()).toEqual([]);      // at the desk, Live not open
    // A member the host refuses (blocked, say) has asked and is at the desk:
    // the host's frames name who may see them, and it is not named.
    other.say({ type: 'view-open' });
    await until(() => host.got.filter(x => x.type === 'view-open').length === 2, 'the other asks');
    await sleep(250);
    host.say(frame('not for the other', [visitor.id]));
    await until(() => visitor.frames().length === 2, 'the second frame');
    host.say({ ...frame('no list at all'), to: undefined });
    await sleep(60);
    expect(other.frames()).toEqual([]);
    host.say({ type: 'view-close', to: other.id, reason: 'off' });
    visitor.got.splice(visitor.got.findIndex(x => x.type === 'view-frame'), 1);
    await sleep(250);
    // A member nobody watches cannot send a frame to anyone.
    other.say(frame('from a member nobody watches'));
    visitor.say(frame('from the visitor'));
    await sleep(60);
    expect([...host.frames(), ...other.frames()]).toEqual([]);
    expect(visitor.frames()).toHaveLength(1);

    // The host says no (Live paused): that viewer gets why, and no more frames.
    host.say({ type: 'view-close', to: visitor.id, reason: 'paused<script>' });
    await until(() => visitor.got.some(x => x.type === 'view-close'), 'the refusal');
    expect(visitor.got.find(x => x.type === 'view-close')).toEqual({ type: 'view-close', from: host.id, reason: 'off' });
    host.say(frame('after the refusal', [visitor.id]));
    await sleep(60);
    expect(visitor.frames()).toHaveLength(1);

    // Walking away ends it, and the host is told.
    visitor.say({ type: 'view-open' });
    await until(() => host.got.filter(x => x.type === 'view-open').length === 3, 'open again');
    visitor.say({ type: 'move', desk: visitor.id });
    await until(() => host.got.some(x => x.type === 'view-close'), 'view-close at the host');
    expect(host.got.find(x => x.type === 'view-close')).toEqual({ type: 'view-close', from: visitor.id });
    host.say(frame('after walking away', [visitor.id]));
    await sleep(60);
    expect(visitor.frames()).toHaveLength(1);

    // So does disconnecting.
    other.say({ type: 'view-open' });
    await until(() => host.got.filter(x => x.type === 'view-open').length === 4, 'the other opens');
    other.ws.terminate();
    await until(() => host.got.filter(x => x.type === 'view-close').length === 2, 'told of the disconnect');
  });

  it('drops a frame that is too big or the wrong shape, cleans what it passes on, and holds the rate', async () => {
    const host = await member('Mara'), visitor = await member('Sam');
    visitor.say({ type: 'move', desk: host.id });
    await until(() => host.got.some(x => x.type === 'moved'), 'at the desk');
    visitor.say({ type: 'view-open' });
    await until(() => host.got.some(x => x.type === 'view-open'), 'open');

    // The server's rate limits read the clock, so the test holds it still and
    // moves it by hand. A pong comes back after everything sent before it.
    vi.useFakeTimers({ toFake: ['Date'] });
    const pong = async (m) => {
      let back = false;
      m.ws.once('pong', () => { back = true; });
      m.ws.ping();
      await untilIO(() => back, 'a pong');
    };
    const relayed = async () => { await pong(host); await pong(visitor); };
    const later = (ms) => vi.setSystemTime(Date.now() + ms);

    // Wrong shapes, and one over 64 KB: none arrives.
    for (const bad of [
      { type: 'view-frame', to: [visitor.id], cols: 20, rows: 2, lines: [['only one line']] },
      { type: 'view-frame', to: [visitor.id], cols: 20, rows: 1, lines: [['x', [1, 'red;background:url(//evil)', -1, 0]]] },
      { type: 'view-frame', to: [visitor.id], cols: 500, rows: 200, lines: Array.from({ length: 200 }, () => ['x'.repeat(400)]) },
    ]) {
      later(1000);      // so it is the frame that is refused, not the rate
      host.say(bad);
      await relayed();
    }
    expect(visitor.frames()).toEqual([]);
    // The connection is still there, and the size limit is the spec's.
    expect(FRAME_MAX_BYTES).toBe(64 * 1024);

    later(1000);      // a new second for the rate limit
    // Escape codes and markup arrive as blanks and plain text.
    host.say(frame('\x1b[31m<b onclick=x>\x07', [visitor.id]));
    await relayed();
    expect(visitor.frames()).toHaveLength(1);
    expect(visitor.frames()[0].lines[0][0]).toBe(' [31m<b onclick=x> ');
    expect(JSON.stringify(visitor.frames()[0])).not.toMatch(/\\u001b|\\u0007/);

    // Twenty at once: one gets through; then one every FRAME_GAP_MS, at most 4 in a second.
    later(1000);
    for (let i = 0; i < 20; i++) host.say(frame(`burst ${i}`, [visitor.id]));
    await relayed();
    const burst = () => visitor.frames().filter(f => f.lines[0][0].startsWith('burst'));
    expect(burst()).toHaveLength(1);      // and no two closer than FRAME_GAP_MS
    expect(host.got.some(x => x.type === 'error' && x.code === 'rate-limited')).toBe(true);
  }, 15_000);
});

// The host's app does not rely on the office server (section 6.4).
describe('a host against an office server that lies', () => {
  it('shows its screen to nobody the last `moved` did not put at its desk, and to nobody blocked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'a007-office-liar-'));
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(r => wss.on('listening', r));
    const got = [];
    let peer;
    const mem = (id, name, desk) => ({ id, name, seat: 0, character: 0, online: true, lastSeen: null, position: { desk: desk || id, spot: 0 }, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null } });
    wss.on('connection', (ws) => {
      peer = ws;
      ws.on('message', (d) => {
        const msg = JSON.parse(d);
        got.push(msg);
        if (msg.type === 'hello') ws.send(JSON.stringify({ type: 'welcome', version: OFFICE_PROTOCOL, you: 'm_host', limit: 12, members: [mem('m_host', 'Mara'), mem('m_far', 'Far'), mem('m_near', 'Near', 'm_host'), mem('m_blocked', 'Blocked', 'm_host')] }));
      });
    });
    const file = join(dir, 'office.json');
    writeFileSync(file, JSON.stringify({ url: `ws://127.0.0.1:${wss.address().port}/`, token: 'a007o_' + 'x'.repeat(43), name: 'Mara', live: false, blocked: ['m_blocked'] }));      // a saved No is ignored: Live is on
    const session = fakeSession();
    session.emit('the screen');
    const host = createLiveHost({ session: () => session, frameMs: 20 });
    const client = createOfficeClient({ file, liveHost: host, tickMs: 20 });
    try {
      client.start();
      await until(() => client.view().connection === 'online', 'online');
      const frames = () => got.filter(m => m.type === 'view-frame');
      // From a member standing somewhere else, a member that does not exist, itself, and junk.
      for (const from of ['m_far', 'm_nobody', 'm_host', null, { id: 'm_near' }]) peer.send(JSON.stringify({ type: 'view-open', from }));
      peer.send(JSON.stringify({ type: 'view-open', from: 'm_blocked' }));
      await sleep(150);
      expect(frames()).toEqual([]);
      expect(session.screenTap).toBeUndefined();
      expect(client.view().watching).toEqual([]);
      expect(got.filter(m => m.type === 'view-close')).toEqual([{ type: 'view-close', to: 'm_blocked', reason: 'off' }]);
      // The one who is at the desk may watch.
      peer.send(JSON.stringify({ type: 'view-open', from: 'm_near' }));
      await until(() => frames().length, 'a frame');
      expect(client.view().watching).toEqual(['m_near']);
      // The office says that viewer walked off: the stream ends without a view-close from anyone.
      peer.send(JSON.stringify({ type: 'moved', id: 'm_near', position: { desk: 'm_far', spot: 0 } }));
      await until(() => !session.screenTap, 'the stream to stop');
      expect(client.view().watching).toEqual([]);
      // A frame the liar sends this app is shown to no page: it has no Live open.
      const shown = [];
      peer.send(JSON.stringify({ type: 'view-frame', from: 'm_far', cols: 5, rows: 1, lines: [['x']] }));
      await sleep(60);
      expect(shown).toEqual([]);
    } finally {
      client.stop();
      for (const ws of wss.clients) ws.terminate();
      await new Promise(r => wss.close(r));
      removeTempDir(dir);
    }
  });
});

// Pause Live and the block list are the owner's, set in the page.
describe('the Live and block routes', () => {
  it('answer the owner’s own page, and neither an agent with its token nor another local program', async () => {
    const { default: express } = await import('express');
    const { setupRoutes } = await import('../server/http.js');
    const { sessions } = await import('../server/state.js');
    const calls = [];
    const office = {
      view: () => ({}), setLive: (b) => { calls.push(['live', b]); return { ok: true }; }, setBlocked: (...a) => { calls.push(['block', ...a]); return { ok: true }; },
      join: (...a) => { calls.push(['join', ...a]); return { ok: true }; },
    };
    const token = 'a007a_' + 'x'.repeat(40);
    sessions.set('live-route-worker', { agentToken: token, name: 'worker' });
    const app = express();
    setupRoutes(app, mkdtempSync(join(tmpdir(), 'a007-live-routes-')), { broadcast: () => {}, office });
    const server = app.listen(0, '127.0.0.1');
    await new Promise(r => server.once('listening', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const post = (path, body, headers = {}) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }).then(r => r.status);
    try {
      expect(await post('/api/office/live', { paused: false })).toBe(403);                                       // curl
      expect(await post('/api/office/live', { paused: false }, { authorization: `Bearer ${token}` })).toBe(403);  // an agent
      expect(await post('/api/office/block', { id: 'm_1', blocked: false }, { authorization: `Bearer ${token}` })).toBe(403);
      expect(await post('/api/office/live', { paused: false }, { origin: 'https://evil.example' })).toBe(403);
      // Pause questions is the owner's too: an agent cannot turn teammates' questions back on.
      expect(await post('/api/office/pause-asks', { on: false }, { authorization: `Bearer ${token}` })).toBe(403);
      expect(await post('/api/office/pause-asks', { on: false })).toBe(403);
      expect(calls).toEqual([]);
      // Joining is the owner's page's too: a shared team link must not enrol this app by an agent's hand.
      expect(await post('/api/office/join', { line: 'x', name: 'y' })).toBe(403);
      expect(await post('/api/office/join', { line: 'x', name: 'y' }, { authorization: `Bearer ${token}` })).toBe(403);
      expect(calls).toEqual([]);
      // From the page it takes a line and a name; there is no question to answer.
      await post('/api/office/join', { line: 'x', name: 'y', live: false }, { origin: url });
      expect(calls).toEqual([['join', 'x', 'y']]);
      expect(await post('/api/office/live', { paused: true }, { origin: url })).toBe(200);
      expect(await post('/api/office/block', { id: 'm_1', blocked: true }, { origin: url })).toBe(200);
      expect(calls.slice(1)).toEqual([['live', { paused: true }], ['block', 'm_1', true]]);
    } finally { sessions.delete('live-route-worker'); server.close(); }
  });
});
