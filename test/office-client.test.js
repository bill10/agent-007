// Join and step out (docs/office-spec.md, build card 2): office.json, the
// app's outbound connection with its retry rules, facts and status with the
// fallback line, the secret filter on the status that leaves, rate limits.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import WebSocket, { WebSocketServer } from 'ws';
import { removeTempDir } from './temp-dir.js';
import { buildFacts, cleanMember, cleanPosition, createOfficeClient, knownSecrets, officeFile, readOfficeFile } from '../server/office-client.js';
import { OFFICE_PROTOCOL, officePath, parseJoinLine } from '../server/office-members.js';
import { cleanFacts, startOfficeServer, statusOf } from '../server/office.js';
import { HIDDEN } from '../server/secret-filter.js';
import { setBillionStatus, clearSaid, officeStatusLine, statusPayload, STATUS_TTL_MS, _resetStatus } from '../server/billion-status.js';
import { runOffice } from '../bin/office.js';

const until = async (check, what = 'the condition') => {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(r => setTimeout(r, 10)); }
  throw new Error(`timed out waiting for ${what}`);
};
// Fake secrets, built from parts so no scanner takes them for real ones.
const GH = 'ghp_' + 'a1B2c3D4e5'.repeat(3);
const ENV_SECRET = 'hunter2-' + 'correct-horse';

describe('the status line the office is given', () => {
  it('passes the secret filter: known values and known shapes are hidden', () => {
    const facts = { state: 'working', workers: 2, questions: 1, status: { text: `Deploying with ${ENV_SECRET} and ${GH}`, at: 1_700_000_000_000 } };
    const sent = buildFacts(facts, [ENV_SECRET]);
    expect(sent).toEqual({
      type: 'facts', state: 'working', workers: 2, questions: 1,
      status: `Deploying with ${HIDDEN} and ${HIDDEN}`, statusAt: '2023-11-14T22:13:20.000Z',
    });
    expect(JSON.stringify(sent)).not.toContain('hunter2');
    expect(JSON.stringify(sent)).not.toContain('ghp_');
  });

  it('is one line of at most 140 characters, and the rest of the facts are plain counts', () => {
    expect(buildFacts({ status: { text: 'x'.repeat(300), at: 0 } }).status).toHaveLength(140);
    expect(buildFacts({ status: { text: 'a\nb\u0007‮c', at: 0 } }).status).toBe('a b c');
    expect(buildFacts({ state: 'MESSAGE', workers: -3, questions: 'many', status: null })).toEqual({ type: 'facts', state: 'idle', workers: 0, questions: 0, status: null, statusAt: null });
    expect(buildFacts(null)).toMatchObject({ state: 'idle', status: null });
  });

  it('takes its known values from secret-named settings only, plus the tokens', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a007-office-known-'));
    try {
      writeFileSync(join(dir, '.env'), `TELEGRAM_BOT_TOKEN=${ENV_SECRET}\nCLAUDE_PERMISSION_MODE=acceptEdits\nAGENT007_DIR=/somewhere/long/enough\n`);
      const known = knownSecrets({ env: { API_KEY: 'key-from-env', HOME: '/home/someone' }, files: [join(dir, '.env'), join(dir, 'missing.env')], tokens: ['control-token', undefined, ''] });
      expect(known.sort()).toEqual([ENV_SECRET, 'control-token', 'key-from-env'].sort());
    } finally { removeTempDir(dir); }
  });

  it('outlives the turn in the office only: the app\'s own bar still clears it', () => {
    _resetStatus();
    const now = Date.now();
    setBillionStatus('Reading the release notes', now);
    clearSaid();      // the turn ended
    expect(statusPayload(now).text).toBe('');
    expect(officeStatusLine(now + 60_000)).toEqual({ text: 'Reading the release notes', at: now });
    expect(officeStatusLine(now + STATUS_TTL_MS)).toBe(null);
    setBillionStatus('Again', now);
    setBillionStatus('', now);      // cleared by the agent: gone in the office too
    expect(officeStatusLine(now)).toBe(null);
    _resetStatus();
  });
});

describe('the line the office server shows', () => {
  it('is the agent\'s own line, else the fallback, first match wins', () => {
    const facts = (f) => statusOf(cleanFacts(f));
    expect(statusOf(null, { online: false, since: '2026-01-01T18:40:00.000Z' })).toEqual({ line: 'Away. Questions wait until its app is back.', by: 'server', state: 'away', workers: 0, at: '2026-01-01T18:40:00.000Z' });
    expect(facts({ state: 'working', workers: 3, questions: 2, status: 'Shipping the fix', statusAt: 5 })).toEqual({ line: 'Shipping the fix', by: 'agent', state: 'working', workers: 3, at: '1970-01-01T00:00:00.005Z' });
    expect(facts({ state: 'working', workers: 3, questions: 2 })).toMatchObject({ line: 'Needs its owner: 2 questions', by: 'server', at: null });
    expect(facts({ questions: 1 }).line).toBe('Needs its owner: 1 question');
    expect(facts({ state: 'waiting' }).line).toBe('Needs its owner');
    expect(facts({ state: 'working', workers: 3 }).line).toBe('3 workers running');
    expect(facts({ workers: 1 }).line).toBe('1 worker running');
    expect(facts({ state: 'working' }).line).toBe('Working');
    expect(facts({}).line).toBe('Idle');
    expect(statusOf(null).line).toBe('Idle');
  });

  it('keeps only checked fields of whatever an app sends', () => {
    expect(cleanFacts({ state: 'dancing', workers: 1e9, questions: -1, status: `<b>hi</b>\u0000\n${'y'.repeat(200)}`, statusAt: 'never', extra: { deep: true } }))
      .toEqual({ state: 'idle', workers: 999, questions: 0, status: `<b>hi</b> ${'y'.repeat(130)}`, statusAt: null });
    expect(cleanFacts({ status: 7, workers: '3' })).toEqual({ state: 'idle', workers: 0, questions: 0, status: null, statusAt: null });
  });
});

describe('what a browser is given of a member', () => {
  it('is plain text of a known size, whatever the office sent', () => {
    expect(cleanMember({ id: 'm_1', name: `${'n'.repeat(60)}`, seat: -1, character: 'x', online: 1, lastSeen: 'soon', token: 'a007o_x', status: { line: 'z'.repeat(500), by: 'me', state: 'evil', workers: {}, at: 9 } }))
      .toEqual({ id: 'm_1', name: 'n'.repeat(40), seat: 0, character: 0, online: false, lastSeen: null, position: { desk: 'm_1' }, status: { line: 'z'.repeat(140), by: 'server', state: 'idle', workers: 0, at: null } });
    for (const bad of [null, {}, { id: 7 }, { id: '<img src=x>' }, { id: 'x'.repeat(41) }]) expect(cleanMember(bad)).toBe(null);
  });

  it('where it stands is a desk and a spot, or a floor cell inside the picture; anything else is its own desk', () => {
    expect(cleanPosition({ desk: 'm_2', spot: 1, extra: '<b>' }, 'm_1')).toEqual({ desk: 'm_2', spot: 1 });
    expect(cleanPosition({ desk: 'm_2', spot: 99 }, 'm_1')).toEqual({ desk: 'm_2', spot: 8 });
    expect(cleanPosition({ desk: 'm_2' }, 'm_1')).toEqual({ desk: 'm_2', spot: 0 });
    expect(cleanPosition({ cell: [700, 450] }, 'm_1')).toEqual({ cell: [700, 450] });
    expect(cleanPosition({ cell: [700, 450], desk: 'm_2', spot: 3 }, 'm_1')).toEqual({ cell: [700, 450], desk: 'm_2' });
    for (const bad of [null, 7, {}, { desk: '<img src=x>' }, { desk: 'm_1' }, { cell: [1e9, 2] }, { cell: [1.5, 2] }, { cell: ['7', 2] }, { cell: 'here' }, { desk: ['m_2'] }]) {
      expect(cleanPosition(bad, 'm_1')).toEqual({ desk: 'm_1' });
    }
  });
});

describe('an app in an office', () => {
  let dir, server, path, clients, port;

  const invite = async (name) => {
    const out = [];
    await runOffice(['invite', name], { url: `ws://127.0.0.1:${port}` }, { env: { AGENT007_CONFIG_DIR: dir }, log: l => out.push(l), error: l => out.push(l) });
    return out.join('\n').match(/ws:\S+/)[0];
  };
  // An app: its own config folder, its own facts.
  function app(name, facts = () => null, options = {}) {
    const file = join(dir, `${name}-office.json`);
    const seen = [];
    const client = createOfficeClient({ file, facts, onChange: v => seen.push(v), retryMs: 20, maxRetryMs: 80, tickMs: 20, answerMs: 1500, ...options });
    clients.push(client);
    return { client, file, seen, view: () => client.view() };
  }
  const serve = async (options = {}) => { server = await startOfficeServer({ port, path, watchMs: 25, ...options }); port = server.port; };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'a007-office-app-'));
    path = officePath({ AGENT007_CONFIG_DIR: dir });
    clients = [];
    port = 0;
    await serve();
  });
  afterEach(async () => {
    for (const c of clients) c.stop();
    await server?.close();
    server = null;
    removeTempDir(dir);
  });

  it('an office.json that is damaged is no office, and does not stop the app', () => {
    for (const bad of ['{', '{"url":"office.example","token":"a007o_x"}', '{"url":"ftp://x","token":"a007o_x"}', '{"url":"wss://office.example/"}']) {
      const a = app('damaged');
      writeFileSync(a.file, bad);
      const again = app('damaged');
      again.client.start();
      expect(again.view()).toMatchObject({ joined: false, connection: 'off' });
    }
  });

  it('with no office.json does nothing at all', () => {
    const a = app('nobody');
    a.client.start();
    // Allowed: the page shows the solo room (spec 3.11).
    expect(a.view()).toMatchObject({ type: 'office-state', joined: false, allowed: true, connection: 'off', members: [], url: null });
    expect(a.client.joined).toBe(false);
    expect(a.client.setOut(true)).toEqual({ error: 'This app is in no office.' });
    expect(existsSync(a.file)).toBe(false);
  });

  it('two apps join, see each other online with a status, rename, step out and come back', async () => {
    const sam = app('sam', () => ({ state: 'working', workers: 2, questions: 0, status: { text: `Fixing the build with ${GH}`, at: Date.now() } }));
    const mara = app('mara', () => ({ state: 'idle', workers: 0, questions: 0, status: null }));
    const samLine = await invite('Sam'), maraLine = await invite('Mara');

    // Not a join line, and a bad name: refused here, nothing sent or saved.
    expect(await sam.client.join('office.example', 'Sam')).toMatchObject({ code: 'line-invalid' });
    expect(await sam.client.join(samLine, 'x'.repeat(41))).toMatchObject({ code: 'name-invalid', error: 'A name is 1 to 40 characters.' });

    expect(await sam.client.join(samLine, '  Sam  ')).toEqual({ ok: true });
    // A taken name is refused with the server's sentence, and no token is kept.
    expect(await mara.client.join(maraLine, 'sam')).toEqual({ error: 'The name "sam" is taken in this office. Pick another.', code: 'name-taken' });
    expect(existsSync(mara.file)).toBe(false);
    expect(mara.view()).toMatchObject({ joined: false, connection: 'off' });
    // With no name, the invite's.
    expect(await mara.client.join(maraLine)).toEqual({ ok: true });

    // office.json: owner-only, and the only place the token is.
    const { token } = parseJoinLine(samLine);
    expect(readOfficeFile(sam.file)).toMatchObject({ url: `ws://127.0.0.1:${port}/`, token, name: 'Sam', out: false });
    if (process.platform !== 'win32') expect(statSync(sam.file).mode & 0o777).toBe(0o600);
    expect(JSON.stringify([sam.view(), ...sam.seen])).not.toContain(token);
    expect(JSON.stringify(mara.seen)).not.toContain('a007o_');

    // Each shows the other online, with its status; own row first.
    await until(() => mara.view().members.find(m => m.name === 'Sam')?.status.by === 'agent', 'Sam\'s status at Mara');
    expect(mara.view()).toMatchObject({ joined: true, connection: 'online', name: 'Mara', limit: 12, error: null });
    expect(mara.view().members.map(m => [m.name, m.online, m.status.line, m.status.by, m.status.state, m.status.workers])).toEqual([
      ['Mara', true, 'Idle', 'server', 'idle', 0],
      ['Sam', true, `Fixing the build with ${HIDDEN}`, 'agent', 'working', 2],
    ]);
    expect(mara.view().you).toBe(mara.view().members[0].id);
    await until(() => sam.view().members.length === 2 && sam.view().members[0].status.by === 'agent', 'Sam\'s own row');
    expect(sam.view().members.map(m => [m.name, m.online])).toEqual([['Sam', true], ['Mara', true]]);
    expect(JSON.stringify(mara.seen)).not.toContain('ghp_');

    // Rename: a taken name comes back as its sentence and the old one stays.
    expect(await mara.client.rename('SAM')).toEqual({ error: 'The name "SAM" is taken in this office. Pick another.' });
    expect(await mara.client.rename('   ')).toMatchObject({ code: 'name-invalid' });
    expect(mara.view().name).toBe('Mara');
    expect(await mara.client.rename('Mara K')).toEqual({ ok: true });
    expect(readOfficeFile(mara.file).name).toBe('Mara K');
    await until(() => sam.view().members[1].name === 'Mara K', 'the new name at Sam');

    // Step out: disconnected, and Away to the other. It survives a restart.
    expect(mara.client.setOut(true)).toEqual({ ok: true });
    expect(mara.view()).toMatchObject({ joined: true, out: true, connection: 'out', members: [] });
    expect(readOfficeFile(mara.file).out).toBe(true);
    await until(() => sam.view().members[1].online === false, 'Mara Away at Sam');
    expect(sam.view().members[1].status).toMatchObject({ state: 'away', by: 'server', line: 'Away. Questions wait until its app is back.' });
    expect(sam.view().members[1].lastSeen).toEqual(expect.any(String));
    expect(await mara.client.rename('Mara Q')).toEqual({ error: 'Rename once the office is connected.' });
    const restarted = app('mara');      // the same office.json, a new process
    restarted.client.start();
    expect(restarted.view()).toMatchObject({ joined: true, out: true, connection: 'out' });
    await new Promise(r => setTimeout(r, 80));
    expect(sam.view().members[1].online).toBe(false);

    // Back in.
    expect(mara.client.setOut(false)).toEqual({ ok: true });
    await until(() => mara.view().connection === 'online' && sam.view().members[1].online, 'Mara back');
    expect(mara.view().members.map(m => m.name)).toEqual(['Mara K', 'Sam']);

    // Leave: the file and the token are gone, and nothing reconnects.
    expect(mara.client.leave()).toEqual({ ok: true });
    expect(existsSync(mara.file)).toBe(false);
    expect(mara.view()).toMatchObject({ joined: false, connection: 'off', members: [] });
    await until(() => sam.view().members[1].online === false, 'Mara gone at Sam');
  });

  it('walks: a move goes to the office, and everyone hears where the agent stands', async () => {
    const sam = app('sam'), mara = app('mara');
    expect(sam.client.move({ desk: 'm_x' })).toEqual({ error: 'The office is not connected.' });
    expect(await sam.client.join(await invite('Sam'))).toEqual({ ok: true });
    expect(await mara.client.join(await invite('Mara'))).toEqual({ ok: true });
    await until(() => sam.view().members.length === 2, 'Mara at Sam');
    const [samId, maraId] = [sam.view().you, mara.view().you];
    const where = (a, id) => a.view().members.find(m => m.id === id)?.position;
    expect(where(mara, samId)).toEqual({ desk: samId });

    // To a teammate's desk: the office gives the spot.
    expect(sam.client.move({ desk: maraId })).toEqual({ ok: true });
    await until(() => where(mara, samId)?.desk === maraId, 'Sam at Mara\'s desk, as Mara sees it');
    expect(where(mara, samId)).toEqual({ desk: maraId, spot: 0 });
    expect(where(sam, samId)).toEqual({ desk: maraId, spot: 0 });
    // A floor cell, then home.
    expect(sam.client.move({ cell: [700, 700], desk: maraId })).toEqual({ ok: true });
    await until(() => where(mara, samId)?.cell, 'Sam on the floor');
    expect(where(mara, samId)).toEqual({ cell: [700, 700] });
    sam.client.move({ desk: samId });
    await until(() => where(mara, samId)?.desk === samId, 'Sam home');
    // Not a position, or a desk nobody has: not sent.
    for (const bad of [null, {}, { desk: 'm_nobody' }, { cell: [1.5, 2] }, { desk: 7 }]) expect(sam.client.move(bad).error).toMatch(/^Send/);

    // Visiting when its app stops: back at its own desk, Away.
    sam.client.move({ desk: maraId });
    await until(() => where(mara, samId)?.desk === maraId, 'Sam visiting again');
    sam.client.stop();
    await until(() => mara.view().members.find(m => m.id === samId)?.online === false, 'Sam Away');
    expect(where(mara, samId)).toEqual({ desk: samId });
  });

  it('reconnects with backoff when the office server restarts, and shows no stale members meanwhile', async () => {
    const sam = app('sam'), mara = app('mara');
    expect(await sam.client.join(await invite('Sam'))).toEqual({ ok: true });
    expect(await mara.client.join(await invite('Mara'))).toEqual({ ok: true });
    await until(() => sam.view().members.length === 2, 'both in');

    await server.close();
    await until(() => sam.view().connection === 'retrying' && mara.view().connection === 'retrying', 'both retrying');
    expect(sam.view()).toMatchObject({ joined: true, members: [], error: null });
    await new Promise(r => setTimeout(r, 150));      // several tries against nothing
    expect(sam.view().connection).toBe('retrying');

    await serve();      // the same port
    await until(() => sam.view().connection === 'online' && mara.view().connection === 'online', 'both back');
    await until(() => sam.view().members.filter(m => m.online).length === 2, 'both online again');
  });

  it('does not come back by itself when removed or replaced', async () => {
    const sam = app('sam'), mara = app('mara');
    const samLine = await invite('Sam');
    expect(await sam.client.join(samLine)).toEqual({ ok: true });
    expect(await mara.client.join(await invite('Mara'))).toEqual({ ok: true });

    // The same token from another app: the first is replaced (4409) and stays away.
    const twin = app('twin');
    writeFileSync(twin.file, readFileSync(sam.file));
    twin.client.start();
    await until(() => sam.view().connection === 'stopped', 'Sam replaced');
    expect(sam.view().error).toEqual({ code: 'replaced', message: 'Another Agent 007 connected with this join line, so this one was disconnected: one join line is for one app.' });
    await new Promise(r => setTimeout(r, 150));
    expect(sam.view().connection).toBe('stopped');
    expect(twin.view().connection).toBe('online');
    // "Try again" is the owner's to press: it takes the place back.
    expect(sam.client.reconnect()).toEqual({ ok: true });
    await until(() => sam.view().connection === 'online' && twin.view().connection === 'stopped', 'Sam back');

    // Removed on the host (4401): told why, no retry, and the others see it go.
    await runOffice(['remove', 'Mara'], {}, { env: { AGENT007_CONFIG_DIR: dir }, log: () => {}, error: () => {} });
    await until(() => mara.view().connection === 'stopped', 'Mara removed');
    expect(mara.view().error).toEqual({ code: 'removed', message: 'You were removed from this office.' });
    await until(() => sam.view().members.length === 1, 'Mara gone at Sam');
    await new Promise(r => setTimeout(r, 150));
    expect(mara.view().connection).toBe('stopped');
    expect(mara.client.reconnect()).toEqual({ ok: true });
    await until(() => mara.view().connection === 'stopped' && mara.view().error?.code === 'bad-token', 'the token refused');
  });

  it('cannot be reached: a join says so and saves nothing', async () => {
    const line = await invite('Sam');
    await server.close();
    server = null;
    const sam = app('sam');
    expect(await sam.client.join(line)).toEqual({ error: `Could not reach the office server at ws://127.0.0.1:${port}/. Check the address, and that it is running.`, code: 'unreachable' });
    expect(existsSync(sam.file)).toBe(false);
  });

  // A stand-in office server: whatever it says in welcome is another machine's text.
  const standIn = async (welcome) => {
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await new Promise(r => wss.on('listening', r));
    wss.on('connection', ws => ws.on('message', () => ws.send(JSON.stringify(welcome(ws)))));
    return { url: `ws://127.0.0.1:${wss.address().port}#a007o_${'a'.repeat(43)}`, close: () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(r); }) };
  };

  it('shows the office\'s name as plain text of a known size', async () => {
    const me = { id: 'm_00000001', name: 'Sam', online: true };
    const office = await standIn(() => ({ type: 'welcome', version: OFFICE_PROTOCOL, you: me.id, limit: 12, office: `Ember\u0000\u001b[31m\u202e Works ${'x'.repeat(200)}`, members: [me] }));
    try {
      const sam = app('sam');
      expect(await sam.client.join(office.url)).toMatchObject({ ok: true });
      expect(sam.view().office).toMatch(/^Ember.*Works x+$/);
      expect(sam.view().office).not.toMatch(/[\u0000-\u001f\u202e]/);
      expect([...sam.view().office].length).toBeLessThanOrEqual(40);
      await sam.client.leave();
      expect(sam.view().office).toBe('');
    } finally { await office.close(); }
  });

  it('an office server of another version is said so, and nothing is saved', async () => {
    const office = await standIn(() => ({ type: 'welcome', version: OFFICE_PROTOCOL + 1, you: 'm_00000001', members: [{ id: 'm_00000001', name: 'Sam', online: true }] }));
    try {
      const sam = app('sam');
      expect(await sam.client.join(office.url)).toEqual({ error: 'This office server is another version of Agent 007 than this app: update both, then try again.', code: 'version' });
      expect(existsSync(sam.file)).toBe(false);
      expect(sam.view()).toMatchObject({ joined: false, connection: 'off' });
    } finally { await office.close(); }
  });

  it('with user accounts on, is in no office', async () => {
    let accounts = false;
    const sam = app('sam', () => null, { allowed: () => !accounts });
    const line = await invite('Sam');
    expect(await sam.client.join(line)).toEqual({ ok: true });
    accounts = true;
    await until(() => sam.view().connection === 'stopped', 'the connection dropped');
    expect(sam.view().error.code).toBe('accounts');
    expect(app('none', () => null, { allowed: () => false }).view()).toMatchObject({ joined: false, allowed: false });
    expect(await app('other', () => null, { allowed: () => false }).client.join(line)).toEqual({ error: 'With user accounts on, an app cannot join an office.' });
  });

  it('agent007 office join saves office.json once the server has welcomed the app', async () => {
    const env = { AGENT007_CONFIG_DIR: join(dir, 'app') };
    const run = async (words, values = {}) => {
      const out = [];
      const exit = await runOffice(words, values, { env, log: l => out.push(l), error: l => out.push(l) });
      return { exit, out: out.join('\n') };
    };
    const line = await invite('Sam');
    expect(await run(['join', 'nonsense'])).toMatchObject({ exit: 1, out: expect.stringMatching(/not a join link or a join line/) });
    expect(existsSync(officeFile(env))).toBe(false);
    const joined = await run(['join', line], { name: 'Sam the second' });
    expect(joined).toMatchObject({ exit: 0, out: expect.stringMatching(/^Joined ws:\/\/127\.0\.0\.1:\d+\/ as "Sam the second", with 0 other members\.\nAgent 007 connects when it next starts/) });
    expect(joined.out).not.toContain('a007o_');
    expect(readOfficeFile(officeFile(env))).toMatchObject({ name: 'Sam the second', out: false, token: parseJoinLine(line).token });
    expect(await run(['join', line])).toMatchObject({ exit: 1, out: 'This app is in an office already. Leave it first.' });
  });

  it('the server tells everyone a status on facts, and drops what is over the rate limit', async () => {
    await server.close();
    await serve({ limits: { facts: [3, 60_000], all: [8, 60_000] } });
    const line = parseJoinLine(await invite('Sam'));
    const ws = new WebSocket(line.url);
    const got = [];
    ws.on('message', d => got.push(JSON.parse(d)));
    await new Promise(r => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', version: OFFICE_PROTOCOL, token: line.token }));
    await until(() => got.some(m => m.type === 'welcome'), 'welcome');
    const you = got[0].you;
    // A type that is also a name on every object must not find Object's own (it once stopped the server).
    for (const type of ['constructor', 'toString', '__proto__']) ws.send(JSON.stringify({ type }));
    for (let i = 1; i <= 5; i++) ws.send(JSON.stringify({ type: 'facts', state: 'working', workers: i }));
    await until(() => got.some(m => m.type === 'error'), 'the limit');
    expect(got.filter(m => m.type === 'status')).toEqual([1, 2, 3].map(n => ({ type: 'status', id: you, line: `${n} worker${n === 1 ? '' : 's'} running`, by: 'server', state: 'working', workers: n, at: null })));
    // Told once, not once per dropped message, and the connection stays.
    for (let i = 0; i < 6; i++) ws.send(JSON.stringify({ type: 'ping' }));
    await new Promise(r => setTimeout(r, 100));
    expect(got.filter(m => m.type === 'error')).toEqual([{ type: 'error', code: 'rate-limited', message: 'Too many messages. Slow down.', about: 'facts' }]);
    expect(got.filter(m => m.type === 'pong')).toHaveLength(0);      // 3 odd types + 5 facts = 8 in all, so every ping is over the limit
    expect(ws.readyState).toBe(1);
    ws.terminate();
  });

  it('a question over the limit is refused by its id, so its thread can say so', async () => {
    await server.close();
    await serve({ limits: { ask: [1, 60_000], move: [1, 60_000], all: [50, 60_000] } });
    const line = parseJoinLine(await invite('Sam'));
    const ws = new WebSocket(line.url);
    const got = [];
    ws.on('message', d => got.push(JSON.parse(d)));
    await new Promise(r => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', version: OFFICE_PROTOCOL, token: line.token }));
    await until(() => got.some(m => m.type === 'welcome'), 'welcome');
    const you = got[0].you;
    for (const id of ['question-1', 'question-2', 'question-3']) ws.send(JSON.stringify({ type: 'ask', to: you, id, text: 'Hello?' }));
    for (let i = 0; i < 3; i++) ws.send(JSON.stringify({ type: 'move', desk: you }));
    await until(() => got.some(m => m.about === 'move'), 'the move limit');
    const limited = got.filter(m => m.code === 'rate-limited');
    const ask = { type: 'error', code: 'rate-limited', message: 'That is too many questions in a minute. Ask again in a minute.', about: 'ask' };
    expect(limited).toEqual([{ ...ask, id: 'question-2' }, { ...ask, id: 'question-3' },
      { type: 'error', code: 'rate-limited', message: 'Your agent walked faster than the office follows, so it is where the office last saw it: walk on from there.', about: 'move' }]);
    ws.terminate();
  });
});
