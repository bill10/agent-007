// The office server skeleton (docs/office-spec.md, build card 1): the member
// list's rules, the relay's first messages, and the commands.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawn } from 'child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs';
import { connect as netConnect, createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import WebSocket from 'ws';
import { removeTempDir } from './temp-dir.js';
import { hashToken } from '../server/auth.js';
import {
  MEMBER_LIMIT, OFFICE_PROTOCOL, OfficeError, admit, cleanName, findByToken, invite, joinLine, mintOfficeToken,
  officePath, officeUrl, parseJoinLine, readOffice, rename, updateOffice,
} from '../server/office-members.js';
import { RATE_LIMITS, startOfficeServer } from '../server/office.js';
import { roomPlan, spotPoint } from '../public/modules/office-geometry.js';
import { runOffice } from '../bin/office.js';

const code = (fn) => { try { fn(); } catch (err) { return err instanceof OfficeError ? err.code : err; } return null; };
const fresh = () => ({ url: 'wss://office.example/', members: [] });

describe('office tokens', () => {
  it('mints a007o_ plus 32 random bytes and keeps only the hash', () => {
    const o = fresh();
    const { member, token } = invite(o, 'Mara');
    expect(token).toMatch(/^a007o_[A-Za-z0-9_-]{43}$/);
    expect(mintOfficeToken()).not.toBe(token);
    expect(member.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(o)).not.toContain(token);
  });

  it('finds a member by its token only', () => {
    const o = fresh();
    const { member, token } = invite(o, 'Mara');
    expect(findByToken(o.members, token)).toBe(member);
    for (const wrong of [mintOfficeToken(), member.tokenHash, token.slice(6), '', undefined, 7, {}]) {
      expect(findByToken(o.members, wrong)).toBe(null);
    }
  });

  it('puts the address and the token in one join line and reads it back', () => {
    expect(officeUrl('https://office.example')).toBe('wss://office.example/');
    expect(officeUrl('http://100.64.0.1:7008/#x')).toBe('ws://100.64.0.1:7008/');
    expect(officeUrl('wss://office.example/team')).toBe('wss://office.example/team');
    for (const bad of ['office.example', 'ftp://office.example', '']) expect(officeUrl(bad)).toBe(null);
    const token = mintOfficeToken();
    expect(parseJoinLine(`  ${joinLine('wss://office.example/', token)}\n`)).toEqual({ url: 'wss://office.example/', token });
    for (const bad of ['wss://office.example/', `#${token}`, 'wss://office.example/#nope', token]) expect(parseJoinLine(bad)).toBe(null);
  });
});

describe('office names', () => {
  it('are 1 to 40 characters after trimming', () => {
    expect(cleanName('  Mara  ')).toBe('Mara');
    expect(cleanName('x'.repeat(40))).toBe('x'.repeat(40));
    expect(cleanName(` ${'é'.repeat(40)} `)).toBe('é'.repeat(40));
    // Mara with a zero-width space, or a direction override, would pass for Mara on screen.
    for (const bad of ['', '   ', 'x'.repeat(41), 'a\nb', 'a\u0007', 'Mara\u200b', '\u202eMara', 'm_1a2b3c4d', undefined, null, 7, ['Mara']]) expect(cleanName(bad)).toBe(null);
  });

  it('are unique in the office, case ignored, at invite, hello and rename', () => {
    const o = fresh();
    const mara = invite(o, 'Mara');
    const jonas = invite(o, 'Jonas');
    expect(code(() => invite(o, ' mara '))).toBe('name-taken');
    expect(code(() => invite(o, ''))).toBe('name-invalid');
    expect(code(() => admit(o, jonas.token, 'MARA'))).toBe('name-taken');
    expect(code(() => admit(o, jonas.token, 'x'.repeat(41)))).toBe('name-invalid');
    expect(jonas.member.joinedAt).toBe(null);      // a refused hello seats nobody
    admit(o, jonas.token, 'Jo');
    admit(o, mara.token);                           // no name in the hello: the invite's stays
    expect(o.members.map(m => m.name)).toEqual(['Mara', 'Jo']);
    expect(code(() => rename(o, jonas.member.id, 'mArA'))).toBe('name-taken');
    expect(code(() => rename(o, jonas.member.id, '  '))).toBe('name-invalid');
    expect(o.members[1].name).toBe('Jo');           // the old name stays
    expect(rename(o, jonas.member.id, 'JO').name).toBe('JO');      // its own name in another case is not taken
    expect(rename(o, jonas.member.id, 'Jonas').name).toBe('Jonas');
    expect(new OfficeError('name-taken', 'Mara').message).toBe('The name "Mara" is taken in this office. Pick another.');
  });
});

describe('office member limit and seats', () => {
  it('seats 12 by default and refuses the 13th', () => {
    const o = fresh();
    const tokens = Array.from({ length: 13 }, (_, i) => invite(o, `Member ${i + 1}`).token);
    for (const token of tokens.slice(0, 12)) admit(o, token);
    expect(MEMBER_LIMIT).toBe(12);
    expect(code(() => admit(o, tokens[12]))).toBe('office-full');
    expect(new OfficeError('office-full', 12).message).toBe('This office is full (it seats 12): ask whoever runs it to restart it with a higher --limit, then join again.');
    admit(o, tokens[0]);                            // a member already seated is never refused
    expect(admit(o, tokens[12], undefined, { limit: 13 }).member.seat).toBe(12);
    // Seats in the order they joined; the six people are shared evenly.
    expect(o.members.map(m => m.seat)).toEqual([...Array(13).keys()]);
    expect(o.members.slice(0, 12).map(m => m.character)).toEqual([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5]);
  });

  it('gives a freed seat to the next to join, and moves nobody', () => {
    const o = fresh();
    const tokens = ['A', 'B', 'C', 'D'].map(name => invite(o, name).token);
    for (const token of tokens.slice(0, 3)) admit(o, token);
    o.members.splice(1, 1);                         // B is removed
    expect(admit(o, tokens[3]).member).toMatchObject({ name: 'D', seat: 1, character: 1 });
    expect(o.members.map(m => m.seat)).toEqual([0, 2, 1]);
  });
});

// --- The relay, with real connections ---

function connect(port, options) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, options);
  const got = [], waiting = [];
  ws.on('message', (data) => {
    got.push(JSON.parse(data));
    for (const w of [...waiting]) w();
  });
  ws.on('error', () => {});
  return {
    ws,
    say: (message) => ws.send(JSON.stringify(message)),
    // The first message not yet taken that matches, now or when it comes.
    next: (match) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no message matched; got ${JSON.stringify(got)}`)), 4000);
      const look = () => {
        const i = got.findIndex(m => Object.entries(match).every(([k, v]) => m[k] === v));
        if (i < 0) return;
        clearTimeout(timer);
        waiting.splice(waiting.indexOf(look), 1);
        resolve(got.splice(i, 1)[0]);
      };
      waiting.push(look);
      look();
    }),
    opened: new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); }),
    closed: new Promise((resolve) => ws.on('close', (closeCode, reason) => resolve({ code: closeCode, reason: String(reason) }))),
  };
}

describe('office server', () => {
  let dir, path, env, server, clients;

  // The command, as the host types it; what it printed.
  async function office(...args) {
    const out = [];
    const values = {};
    const words = args.filter((a, i) => {
      if (a.startsWith('--')) values[a.slice(2)] = args[i + 1];
      return !a.startsWith('--') && !(args[i - 1] || '').startsWith('--');
    });
    const exit = await runOffice(words, values, { env, log: (line) => out.push(line), error: (line) => out.push(line) });
    return { exit, out: out.join('\n') };
  }
  const inviteLine = async (name) => parseJoinLine((await office('invite', name, '--url', 'ws://127.0.0.1:7008')).out.match(/ws:\S+/)[0]);
  async function enter(token, name, options) {
    const c = connect(server.port, options);
    clients.push(c);
    await c.opened;
    c.say({ type: 'hello', version: OFFICE_PROTOCOL, token, ...(name === undefined ? {} : { name }) });
    return c;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'a007-office-'));
    env = { AGENT007_CONFIG_DIR: dir };
    path = officePath(env);
    clients = [];
  });
  afterEach(async () => {
    for (const c of clients) c.ws.terminate();
    await server?.close();
    server = null;
    removeTempDir(dir);
  });

  it('two invited apps join, see each other, one renames, one is removed', async () => {
    const maraToken = (await inviteLine('Mara')).token;
    const jonasToken = (await inviteLine('Jonas')).token;
    server = await startOfficeServer({ port: 0, path, watchMs: 25 });

    const mara = await enter(maraToken);
    const hers = await mara.next({ type: 'welcome' });
    expect(hers).toMatchObject({ version: 1, limit: 12 });
    expect(hers.members).toEqual([{
      id: hers.you, name: 'Mara', seat: 0, character: 0, online: true, lastSeen: expect.any(String),
      position: { desk: hers.you }, status: { line: 'Idle', by: 'server', state: 'idle', workers: 0, at: null },
    }]);

    // Jonas picks his own display name as he joins.
    const jonas = await enter(jonasToken, ' Jonas K ');
    const his = await jonas.next({ type: 'welcome' });
    expect(his.members.map(m => [m.name, m.seat, m.character, m.online])).toEqual([['Mara', 0, 0, true], ['Jonas K', 1, 1, true]]);
    expect(his.you).toBe(his.members[1].id);
    expect(await mara.next({ type: 'member' })).toMatchObject({ event: 'joined', member: { id: his.you, name: 'Jonas K', online: true } });

    // A taken name is refused with a sentence; the old one and the connection stay.
    jonas.say({ type: 'rename', name: 'mara' });
    expect(await jonas.next({ type: 'error' })).toEqual({ type: 'error', code: 'name-taken', message: 'The name "mara" is taken in this office. Pick another.' });
    jonas.say({ type: 'rename', name: 'x'.repeat(41) });
    expect(await jonas.next({ type: 'error' })).toMatchObject({ code: 'name-invalid', message: 'A name is 1 to 40 characters.' });
    jonas.say({ type: 'rename', name: 'Jo' });
    for (const c of [mara, jonas]) {
      expect(await c.next({ type: 'member' })).toMatchObject({ event: 'renamed', member: { id: his.you, name: 'Jo', seat: 1 } });
    }

    // Not built yet, or not a message at all: dropped, and the connection lives.
    jonas.say({ type: 'ask', to: hers.you });
    jonas.say({ type: 'nonsense' });
    jonas.ws.send('not json');
    jonas.say({ type: 'ping' });
    expect(await jonas.next({ type: 'pong' })).toEqual({ type: 'pong' });

    // Removed on the host: dropped at once, and everyone is told.
    expect((await office('remove', 'jo')).out).toMatch(/Removed "Jo"/);
    expect(await jonas.next({ type: 'error' })).toEqual({ type: 'error', code: 'removed', message: 'You were removed from this office.' });
    expect(await jonas.closed).toEqual({ code: 4401, reason: 'removed' });
    expect(await mara.next({ type: 'member' })).toMatchObject({ event: 'removed', member: { id: his.you, name: 'Jo', online: false } });

    // His token is gone for good.
    const back = await enter(jonasToken);
    expect(await back.next({ type: 'error' })).toMatchObject({ code: 'bad-token' });

    // The one file holds hashes and members, and nothing an app sent but its name.
    const file = readFileSync(path, 'utf8');
    expect(file).not.toContain(maraToken);
    expect(Object.keys(JSON.parse(file).members[0]).sort()).toEqual(['character', 'id', 'invitedAt', 'joinedAt', 'lastSeen', 'name', 'seat', 'tokenHash']);
    expect((await office('list')).out).toMatch(/1 member of ws:\/\/127\.0\.0\.1:7008\/\n {2}Mara {2}m_[0-9a-f]{8} {2}last seen 20/);
  });

  it('refuses a wrong token, another protocol version and anything before hello', async () => {
    await inviteLine('Mara');
    server = await startOfficeServer({ port: 0, path });
    const wrong = await enter(mintOfficeToken());
    expect(await wrong.next({ type: 'error' })).toEqual({ type: 'error', code: 'bad-token', message: 'This invite is not valid. Ask whoever runs the office for a new one.' });
    expect(await wrong.closed).toEqual({ code: 4401, reason: 'bad-token' });

    const old = connect(server.port);
    clients.push(old);
    await old.opened;
    old.say({ type: 'hello', version: 0, token: mintOfficeToken() });
    expect(await old.next({ type: 'error' })).toMatchObject({ code: 'version' });
    expect((await old.closed).code).toBe(4400);

    const early = connect(server.port);
    clients.push(early);
    await early.opened;
    early.say({ type: 'rename', name: 'Mara' });
    expect(await early.next({ type: 'error' })).toMatchObject({ code: 'hello-first' });
    expect((await early.closed).code).toBe(4400);
    expect(readOffice(path).members[0]).toMatchObject({ name: 'Mara', joinedAt: null });
  });

  it('closes a connection that never says hello, and never accepts a browser', async () => {
    server = await startOfficeServer({ port: 0, path, helloMs: 30 });
    const silent = connect(server.port);
    clients.push(silent);
    expect((await silent.closed).code).toBe(1006);
    const browser = connect(server.port, { origin: 'http://localhost:7007' });
    clients.push(browser);
    await expect(browser.opened).rejects.toThrow(/401/);

    // Anyone can open a connection, so only a few may wait to say hello.
    await server.close();
    server = await startOfficeServer({ port: 0, path, helloMs: 60_000 });
    const waiting = Array.from({ length: 34 }, () => connect(server.port));
    clients.push(...waiting);
    const cut = await Promise.race(waiting.map(c => c.closed));
    expect(cut.code).toBe(1006);
    // A connection over the limit that sends a broken frame with its request
    // (here, one a client must never send: unmasked) does not stop the server.
    await new Promise((resolve) => {
      const raw = netConnect(server.port, '127.0.0.1', () => {
        raw.write('GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
        raw.write(Buffer.from([0x81, 0x02, 0x68, 0x69]));
      });
      raw.on('close', resolve);
      raw.on('error', resolve);
      raw.resume();
    });
    for (const c of waiting) c.ws.terminate();
    await Promise.all(waiting.map(c => c.closed));
    const { token } = await inviteLine('Mara');
    expect(await (await enter(token)).next({ type: 'welcome' })).toMatchObject({ members: [{ name: 'Mara' }] });
  });

  it('refuses the 13th member, and seats them once the limit is raised', async () => {
    const tokens = [];
    for (let i = 1; i <= 13; i++) tokens.push((await inviteLine(`Member ${i}`)).token);
    server = await startOfficeServer({ port: 0, path });
    for (const token of tokens.slice(0, 12)) await (await enter(token)).next({ type: 'welcome' });
    const late = await enter(tokens[12]);
    expect(await late.next({ type: 'error' })).toEqual({ type: 'error', code: 'office-full', message: 'This office is full (it seats 12): ask whoever runs it to restart it with a higher --limit, then join again.' });
    expect((await late.closed).code).toBe(4400);

    for (const c of clients) c.ws.terminate();
    await server.close();
    server = await startOfficeServer({ port: 0, path, limit: 13 });      // office serve --limit 13
    const welcome = await (await enter(tokens[12])).next({ type: 'welcome' });
    expect(welcome.limit).toBe(13);
    expect(welcome.members).toHaveLength(13);
    expect(welcome.members.filter(m => m.online).map(m => m.seat)).toEqual([12]);
  });

  it('tells the others when an app goes Away: closed, or two pings missed', async () => {
    const tokens = [];
    for (const name of ['Mara', 'Jonas', 'Priya']) tokens.push((await inviteLine(name)).token);
    server = await startOfficeServer({ port: 0, path, pingMs: 50 });
    const mara = await enter(tokens[0]);
    const jonas = await enter(tokens[1]);
    const jonasId = (await jonas.next({ type: 'welcome' })).you;
    const priya = await enter(tokens[2], undefined, { autoPong: false });      // a closed laptop
    const priyaId = (await priya.next({ type: 'welcome' })).you;

    jonas.ws.close();
    expect(await mara.next({ type: 'member', event: 'away' })).toMatchObject({ member: { id: jonasId, online: false, lastSeen: expect.any(String) } });
    expect(await mara.next({ type: 'member', event: 'away' })).toMatchObject({ member: { id: priyaId, online: false } });

    // Back with the same token: the same member, seat and person.
    const again = await enter(tokens[1]);
    expect((await again.next({ type: 'welcome' })).you).toBe(jonasId);
    expect(await mara.next({ type: 'member', event: 'connected' })).toMatchObject({ member: { id: jonasId, seat: 1, online: true } });

    // A second connection with one token takes the first one's place; nobody goes Away.
    const twin = await enter(tokens[1]);
    await twin.next({ type: 'welcome' });
    expect(await again.next({ type: 'error' })).toMatchObject({ code: 'replaced' });
    expect((await again.closed).code).toBe(4409);
    twin.say({ type: 'rename', name: 'Jonas II' });
    expect(await mara.next({ type: 'member', event: 'renamed' })).toMatchObject({ member: { name: 'Jonas II', online: true } });
  });

  // Walking (card 5, sections 3.5, 4 and 6.4).
  it('move and moved: a desk and its spots in order, a floor cell, and home again', async () => {
    const tokens = [];
    for (const name of ['Mara', 'Jonas', 'Priya', 'Aiko']) tokens.push((await inviteLine(name)).token);
    // This test walks faster than anyone may; the limit has its own test below.
    server = await startOfficeServer({ port: 0, path, watchMs: 25, limits: { ...RATE_LIMITS, move: [1000, 1000] } });
    const apps = [], ids = [];
    for (const token of tokens) { const c = await enter(token); ids.push((await c.next({ type: 'welcome' })).you); apps.push(c); }
    const [mara, jonas, priya, aiko] = apps;
    const plan = roomPlan(4), at = (i, n) => { const p = spotPoint(plan.desks[i], n); return [p.x, p.y]; };

    // A click: the spot right of the seat, and everyone is told, the walker too.
    jonas.say({ type: 'move', desk: ids[0] });
    for (const c of apps) expect(await c.next({ type: 'moved' })).toEqual({ type: 'moved', id: ids[1], position: { desk: ids[0], spot: 0 } });
    // The next visitor gets the left of the seat, the third the first place behind the chair.
    priya.say({ type: 'move', desk: ids[0] });
    expect(await mara.next({ type: 'moved' })).toMatchObject({ id: ids[2], position: { desk: ids[0], spot: 1 } });
    aiko.say({ type: 'move', desk: ids[0] });
    expect(await mara.next({ type: 'moved' })).toMatchObject({ id: ids[3], position: { desk: ids[0], spot: 2 } });
    // Asking again keeps the spot: it is held until leaving.
    priya.say({ type: 'move', desk: ids[0] });
    expect(await mara.next({ type: 'moved' })).toMatchObject({ id: ids[2], position: { desk: ids[0], spot: 1 } });

    // Home: my own id.
    jonas.say({ type: 'move', desk: ids[1] });
    expect(await mara.next({ type: 'moved' })).toEqual({ type: 'moved', id: ids[1], position: { desk: ids[1] } });
    // An arrow-key walk: a floor cell, as sent. Inside a desk's standing area it is "at" that desk.
    jonas.say({ type: 'move', cell: [700, 450] });
    expect(await mara.next({ type: 'moved' })).toEqual({ type: 'moved', id: ids[1], position: { cell: [700, 450] } });
    jonas.say({ type: 'move', cell: at(0, 0) });
    expect(await mara.next({ type: 'moved' })).toEqual({ type: 'moved', id: ids[1], position: { cell: at(0, 0), desk: ids[0] } });
    // A key-walker standing right of the seat holds that spot against a click.
    priya.say({ type: 'move', desk: ids[2] });
    await mara.next({ type: 'moved', id: ids[2] });
    priya.say({ type: 'move', desk: ids[0] });
    expect(await mara.next({ type: 'moved', id: ids[2] })).toMatchObject({ position: { desk: ids[0], spot: 1 } });
    // Into its own chair by the arrow keys is home.
    const chair = [plan.desks[1].x + 101, plan.desks[1].y + 160];
    jonas.say({ type: 'move', cell: chair });
    expect(await mara.next({ type: 'moved', id: ids[1] })).toEqual({ type: 'moved', id: ids[1], position: { desk: ids[1] } });

    // Refused, and nobody is told: inside a desk, a wall, another's chair, off the picture, or no position at all.
    const mine = plan.desks[0];
    for (const bad of [
      { cell: [mine.x + 100, mine.y + 100] }, { cell: [5, 500] }, { cell: [mine.x + 101, mine.y + 160] }, { cell: [700, 5000] }, { cell: [700.5, 450] },
      { cell: ['700', 450] }, { cell: null }, { desk: 'm_nobody' }, { desk: { toString: () => ids[0] } }, { desk: ['constructor'] }, {},
    ]) jonas.say({ type: 'move', ...bad });
    jonas.say({ type: 'move', cell: [704, 450] });
    expect(await mara.next({ type: 'moved', id: ids[1] })).toEqual({ type: 'moved', id: ids[1], position: { cell: [704, 450] } });

    // A new connection is told where everyone stands.
    aiko.ws.close();
    // Away is at its own desk: its visit ended with its connection.
    expect(await mara.next({ type: 'member', event: 'away' })).toMatchObject({ member: { id: ids[3], position: { desk: ids[3] } } });
    const again = await enter(tokens[3]);
    const seen = (await again.next({ type: 'welcome' })).members.map(m => m.position);
    expect(seen).toEqual([{ desk: ids[0] }, { cell: [704, 450] }, { desk: ids[0], spot: 1 }, { desk: ids[3] }]);

    // The host is removed: its visitor goes home. With a desk fewer the room is
    // another room, so whoever stood on the floor goes home too.
    expect((await office('remove', 'Mara')).out).toMatch(/Removed "Mara"/);
    const home = [await again.next({ type: 'moved' }), await again.next({ type: 'moved' })].map(m => [m.id, m.position.desk]);
    expect(home.sort()).toEqual([[ids[1], ids[1]], [ids[2], ids[2]]].sort());
  });

  it('move: at most 6 a second per member, the rest dropped', async () => {
    const tokens = [(await inviteLine('Mara')).token, (await inviteLine('Jonas')).token];
    server = await startOfficeServer({ port: 0, path, limits: { ...RATE_LIMITS, move: [6, 60_000] } });
    const mara = await enter(tokens[0]);
    await mara.next({ type: 'welcome' });
    const jonas = await enter(tokens[1]);
    await jonas.next({ type: 'welcome' });
    expect(RATE_LIMITS.move).toEqual([6, 1000]);
    for (let i = 0; i < 20; i++) jonas.say({ type: 'move', cell: [600 + i, 450] });
    jonas.say({ type: 'ping' });
    await jonas.next({ type: 'pong' });
    const got = [];
    for (let i = 0; i < 6; i++) got.push((await mara.next({ type: 'moved' })).position.cell[0]);
    expect(got).toEqual([600, 601, 602, 603, 604, 605]);
    await expect(mara.next({ type: 'moved' })).rejects.toThrow(/no message matched/);
    expect(await jonas.next({ type: 'error' })).toMatchObject({ code: 'rate-limited' });
  }, 10_000);

  it('drops a removed member even when the server wrote the file before it looked', async () => {
    const tokens = [];
    for (const name of ['Mara', 'Jonas']) tokens.push((await inviteLine(name)).token);
    server = await startOfficeServer({ port: 0, path, watchMs: 60_000 });      // the watcher never gets its turn
    const mara = await enter(tokens[0]);
    await mara.next({ type: 'welcome' });
    const jonas = await enter(tokens[1]);
    await jonas.next({ type: 'welcome' });
    await office('remove', 'Jonas');
    mara.say({ type: 'rename', name: 'Mara M' });
    expect(await jonas.closed).toEqual({ code: 4401, reason: 'removed' });
    expect(await mara.next({ type: 'member', event: 'removed' })).toMatchObject({ member: { name: 'Jonas' } });
    // The server's own write did not put him back.
    expect(readOffice(path).members.map(m => m.name)).toEqual(['Mara M']);
    expect((await office('list')).out).not.toMatch(/Jonas/);
  });

  it('waits its turn for the member file, and takes over a lock left by a dead process', () => {
    writeFileSync(`${path}.lock`, '');
    utimesSync(`${path}.lock`, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    updateOffice(path, (o) => { o.url = 'wss://office.example/'; });
    expect(readOffice(path).url).toBe('wss://office.example/');
    expect(existsSync(`${path}.lock`)).toBe(false);
    expect(() => updateOffice(path, () => { throw new Error('refused'); })).toThrow('refused');
    expect(existsSync(`${path}.lock`)).toBe(false);      // released on a refusal too
  });

  it('lets nobody in while the member list cannot be read', async () => {
    const { token } = await inviteLine('Mara');
    server = await startOfficeServer({ port: 0, path, watchMs: 25 });
    const mara = await enter(token);
    await mara.next({ type: 'welcome' });
    const good = readFileSync(path, 'utf8');
    // Torn, not a member list, or gone: nobody new gets in, and nobody is removed for it.
    for (const broken of ['{ torn', '{}', null]) {
      if (broken === null) rmSync(path); else writeFileSync(path, broken);
      const c = await enter(token);
      expect(await c.next({ type: 'error' })).toMatchObject({ code: 'server' });      // never bad-token: the app should come back
      expect((await c.closed).code).toBe(4400);
      await new Promise(r => setTimeout(r, 80));      // the watcher has looked
      mara.say({ type: 'ping' });
      expect(await mara.next({ type: 'pong' })).toEqual({ type: 'pong' });
    }
    writeFileSync(path, good);
    expect(await (await enter(token)).next({ type: 'welcome' })).toMatchObject({ members: [{ name: 'Mara' }] });
    expect(await mara.next({ type: 'error' })).toMatchObject({ code: 'replaced' });
    // And serve does not start on a list it cannot read.
    writeFileSync(path, '{ torn');
    expect(await office('serve', '--port', '1')).toMatchObject({ exit: 1, out: expect.stringMatching(/^office serve: /) });
  });

  it('invite, remove and list say what is wrong', async () => {
    expect(await office('list')).toMatchObject({ exit: 0, out: expect.stringMatching(/No members yet/) });
    expect(await office('invite', 'Mara')).toMatchObject({ exit: 2, out: expect.stringMatching(/--url/) });
    expect(await office('invite', 'Mara', '--url', 'office.example')).toMatchObject({ exit: 2 });
    expect(readOffice(path).members).toEqual([]);
    const first = await office('invite', 'Mara', '--url', 'https://office.example');
    expect(first.out).toMatch(/wss:\/\/office\.example\/#a007o_/);
    expect(first.out).not.toMatch(/not encrypted/);
    // The address is remembered; a name is taken whatever its case.
    expect((await office('invite', 'Jonas')).out).toMatch(/wss:\/\/office\.example\/#a007o_/);
    expect(await office('invite', 'MARA')).toMatchObject({ exit: 1, out: 'The name "MARA" is taken in this office. Pick another.' });
    expect(await office('invite', 'x'.repeat(41))).toMatchObject({ exit: 1, out: 'A name is 1 to 40 characters.' });
    expect((await office('list')).out).toMatch(/2 members of wss:\/\/office\.example\/\n {2}Mara {3}m_\w+ {2}invited 20\S+, has not joined\n {2}Jonas {2}m_\w+ {2}invited/);
    expect(await office('remove', 'Nobody')).toMatchObject({ exit: 1 });
    expect(await office('remove', 'mara')).toMatchObject({ exit: 0 });
    expect(readOffice(path).members.map(m => m.name)).toEqual(['Jonas']);
    // By the id list shows, for a name that cannot be typed.
    expect(await office('remove', readOffice(path).members[0].id)).toMatchObject({ exit: 0, out: expect.stringMatching(/Removed "Jonas"/) });
    for (const args of [[], ['serve', 'extra'], ['invite'], ['remove'], ['list', 'extra'], ['join'], ['join', 'a', 'b']]) {
      expect(await office(...args)).toMatchObject({ exit: 2, out: expect.stringMatching(/^Usage: agent007 office serve/) });
    }
    expect(await office('serve', '--limit', '0')).toMatchObject({ exit: 2 });
  });

  it('agent007 office serve starts the server, on its own port and file', async () => {
    const cli = (...args) => execFileSync('node', ['bin/agent-007.js', 'office', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    const { token } = parseJoinLine(cli('invite', 'Mara', '--url', 'ws://127.0.0.1:7008').match(/ws:\S+/)[0]);
    expect(cli('list')).toMatch(/Mara {2}m_\w+ {2}invited/);
    const free = await new Promise((resolve) => {
      const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
    });
    // PORT and HOST are the app's and must not move the office server.
    const child = spawn('node', ['bin/agent-007.js', 'office', 'serve', '--port', String(free), '--limit', '3', '--name', 'Ember & Co'], { env: { ...process.env, ...env, PORT: '7007', HOST: '0.0.0.0' } });
    try {
      let out = '';
      const port = await new Promise((resolve, reject) => {
        child.stderr.on('data', (d) => { out += d; });
        child.stdout.on('data', (d) => {
          out += d;
          const m = out.match(/Office server "Ember & Co" on ws:\/\/127\.0\.0\.1:(\d+), 1 member, seats 3/);
          if (m) resolve(Number(m[1]));
        });
        child.on('exit', () => reject(new Error(`office serve exited: ${out}`)));
      });
      expect(port).toBe(free);
      server = { port, close: async () => {} };
      expect(await (await enter(token)).next({ type: 'welcome' })).toMatchObject({ limit: 3, office: 'Ember & Co', members: [{ name: 'Mara', online: true }] });
      // The name is kept in the member file, so the next start has it without the flag.
      expect(JSON.parse(readFileSync(join(env.AGENT007_CONFIG_DIR, 'office-server.json'), 'utf8')).name).toBe('Ember & Co');
      expect(cli('list')).toMatch(/1 member of "Ember & Co" \(ws:/);
    } finally {
      child.removeAllListeners('exit');
      child.kill();
    }
  }, 30000);
});

describe('office: nothing changes for the app', () => {
  it('no app module imports the office server', () => {
    // The app has its own side (server/office-client.js, test/office-client.test.js);
    // the relay itself is only ever loaded by `agent007 office serve`.
    for (const file of ['server.js', 'server/ws.js', 'server/http.js', 'server/state.js', 'server/office-client.js']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/from '\.\/(server\/)?office\.js'/);
    }
  });

  it('updateOffice writes nothing when the change says so', () => {
    const dir = mkdtempSync(join(tmpdir(), 'a007-office-'));
    try {
      const path = join(dir, 'nested', 'office-server.json');
      expect(updateOffice(path, () => false).office).toEqual({ url: null, name: '', members: [], missing: true });
      expect(() => readFileSync(path)).toThrow();
      updateOffice(path, (o) => { o.url = 'wss://office.example/'; });
      expect(readOffice(path)).toEqual({ url: 'wss://office.example/', name: '', members: [] });
    // A hand edit that leaves junk in the list is read without it.
    writeFileSync(path, JSON.stringify({ members: [null, 7, { id: 'm_00000000', name: 'Mara' }] }));
    expect(readOffice(path).members).toEqual([{ id: 'm_00000000', name: 'Mara' }]);
    } finally {
      removeTempDir(dir);
    }
  });
});
