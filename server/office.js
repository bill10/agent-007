// The office server: a relay with a member list (docs/office-spec.md, section 6).
//
// `agent007 office serve` runs it, apart from the app: it never runs an agent
// and reads no repo, and all it shares with the app is the token hash
// (server/auth.js). One WebSocket per app,
// opened by the app's server (never a browser), JSON objects with a `type`.
//
// Built so far (cards 1, 2 and 5): hello, welcome, member, rename, facts,
// status, move, moved, error, ping. Everything else in section 6.4 has a marked place below and is dropped until
// its card. Nothing an app sends is stored: the only file is the member list
// (server/office-members.js). Where each agent stands is kept in memory only.

import { unwatchFile, watchFile } from 'fs';
import { WebSocketServer } from 'ws';
import { WS_UNAUTHORIZED } from './auth.js';
import {
  MEMBER_LIMIT, OFFICE_PROTOCOL, OfficeError, STATUS_MAX, WS_REFUSED, WS_REPLACED, admit, cleanLine, findByToken, joined,
  officePath, readOffice, rename, updateOffice,
} from './office-members.js';
// The room's floor plan, the same module the page draws from, so the two agree on what blocks a step.
import { SEATS, cleanCell, deskAt, feetBlocked, freeSpot, roomPlan, spotNear } from '../public/modules/office-geometry.js';

const STATES = ['working', 'waiting', 'idle'];
const count = (n) => (Number.isInteger(n) && n > 0 ? Math.min(n, 999) : 0);

// A `facts` message as the server keeps it (in memory, never on disk):
// whatever an app sends, only these five fields, each checked.
export function cleanFacts(msg) {
  const status = cleanLine(msg?.status);
  const at = new Date(msg?.statusAt);
  return {
    state: STATES.includes(msg?.state) ? msg.state : 'idle',
    workers: count(msg?.workers),
    questions: count(msg?.questions),
    status: status || null,
    statusAt: status && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
  };
}

// What everyone is shown for a member (sections 3.3 and 6.4): the agent's own
// line, else one the server writes from the facts, first match wins. `since`
// is when an Away member's app was last connected; each app writes the clock
// time into the Away line itself, in its own time zone.
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export function statusOf(facts, { online = true, since = null } = {}) {
  if (!online) return { line: 'Away. Questions wait until its app is back.', by: 'server', state: 'away', workers: 0, at: since };
  const f = facts || cleanFacts();
  const line = f.status ? null
    : f.questions ? `Needs its owner: ${plural(f.questions, 'question')}`
    : f.state === 'waiting' ? 'Needs its owner'
    : f.workers ? `${plural(f.workers, 'worker')} running`
    : f.state === 'working' ? 'Working' : 'Idle';
  return { line: f.status || line, by: f.status ? 'agent' : 'server', state: f.state, workers: f.workers, at: f.statusAt };
}

// Rate limits per connection (section 6.4), as [messages, per milliseconds].
// The app sends facts on a change, at most every 2 seconds, and renames by
// hand, so nothing honest comes near these. `all` counts everything.
// `move` is section 6.4's own number: at most 6 a second per member.
export const RATE_LIMITS = { facts: [10, 10_000], rename: [5, 60_000], move: [6, 1000], all: [100, 10_000] };

export const OFFICE_PORT = 7008;
export { WS_REFUSED, WS_REPLACED, STATUS_MAX, cleanLine };
// The largest message any card needs is a 64 KB screen frame (section 6.4).
const MAX_MESSAGE = 128 * 1024;
// Connections that have not said hello yet. Anyone who can reach the port can
// open one, so they are few and short-lived (helloMs); members are not counted.
const MAX_PENDING = 32;
const CLOSE_MS = 2000;      // how long a refused connection has to close by itself

export function startOfficeServer({
  port = OFFICE_PORT, host = '127.0.0.1', path = officePath(), limit = MEMBER_LIMIT,
  pingMs = 30_000,      // two missed pings mean Away
  helloMs = 10_000,     // a connection that has not said hello by then is closed
  watchMs = 500,        // how soon `office remove` drops a connection
  limits = RATE_LIMITS,
} = {}) {
  const online = new Map();     // member id -> its one connection
  const facts = new Map();      // member id -> what its app last said (cleanFacts); gone when it disconnects
  let known = new Map();        // joined members as last read, in seat order, to tell who was removed
  // member id -> where its agent stands when not at its own desk (section 4):
  // { desk, spot } after a click, { cell: [x, y], desk? } after an arrow key.
  // In memory only: a member that disconnects is back at its own desk.
  const positions = new Map();

  // What every member may know of a member. Never the token hash.
  const view = (m) => ({
    id: m.id, name: m.name, seat: m.seat, character: m.character,
    online: online.has(m.id), lastSeen: m.lastSeen,
    position: positions.get(m.id) || { desk: m.id },
    status: statusOf(facts.get(m.id), { online: online.has(m.id), since: m.lastSeen }),
  });
  // False when this connection has sent too many of `type` (or of anything)
  // in the window. A fixed window: counts start over when it ends.
  const within = (ws, type, now = Date.now()) => {
    let ok = true;
    for (const key of [type, 'all']) {
      // hasOwn: the type is the sender's word, and "constructor" must not find Object's.
      const [max, ms] = Object.hasOwn(limits, key) ? limits[key] : [];
      if (!max) continue;
      const w = (ws.rates ||= {})[key];
      if (!w || now - w.start >= ms) ws.rates[key] = { start: now, n: 1 };
      else if (++w.n > max) ok = false;
    }
    return ok;
  };
  const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
  const broadcast = (message, except) => { for (const ws of online.values()) if (ws !== except) send(ws, message); };
  const refuse = (ws, err, close = true) => {
    const ours = err instanceof OfficeError;
    if (!ours) console.error(`office: ${err.message}`);
    const { code, message } = ours ? err : new OfficeError('server');
    send(ws, { type: 'error', code, message });
    // A token that will never work again says so in the close code, so the app stops retrying.
    if (!close) return;
    ws.close({ 'bad-token': WS_UNAUTHORIZED, removed: WS_UNAUTHORIZED, replaced: WS_REPLACED }[code] || WS_REFUSED, code);
    // The other end has a moment to read why and close; it does not get to
    // hold the connection open by never answering.
    setTimeout(() => ws.terminate(), CLOSE_MS).unref();
  };
  // Where a `move` puts its sender, or null when it is refused: a desk that
  // is not there, a cell that is no cell, or one inside a wall, a desk or
  // furniture. The room is the one every member draws: desks in seat order.
  const place = (id, msg) => {
    const ids = [...known.keys()], plan = roomPlan(ids.length), own = ids.indexOf(id);
    if (own < 0 || own >= SEATS) return null;
    let host = typeof msg.desk === 'string' ? ids.indexOf(msg.desk) : -1;
    let cell = null;
    if (host < 0) {
      cell = cleanCell(msg.cell);
      if (!cell || feetBlocked(plan, cell, own)) return null;
      host = deskAt(plan, cell, own);
    }
    if (host >= SEATS) return null;
    if (host === own) return { desk: id };      // home, or the arrow keys sat it down in its own chair
    // A key-walk stays where it stepped; standing in a desk's area is being at that desk.
    if (cell) return { cell: [cell.x, cell.y], ...(host < 0 ? {} : { desk: ids[host] }) };
    // A click: the first free spot, kept until leaving (section 3.5), so two visitors never get the same one.
    const now = positions.get(id);
    if (now?.desk === ids[host] && Number.isInteger(now.spot)) return now;
    const taken = new Set();
    for (const [other, p] of positions) {
      if (other !== id && p.desk === ids[host]) taken.add(p.cell ? spotNear(plan.desks[host], { x: p.cell[0], y: p.cell[1] }) : p.spot);
    }
    return { desk: ids[host], spot: freeSpot(taken) };
  };
  // Back to their own desks, and everyone is told.
  const sendHome = (which) => {
    for (const [id, p] of positions) {
      if (!which(id, p)) continue;
      positions.delete(id);
      if (known.has(id)) broadcast({ type: 'moved', id, position: { desk: id } });
    }
  };

  // Every read of the file ends here, the server's own writes included: who
  // is gone from it since the last read was removed (`office remove` runs in
  // another process and only rewrites the file). They are dropped and
  // everyone is told.
  const sync = (office) => {
    // A file that is gone (a restore, a sync client, an editor mid-save) is
    // not a list with everyone removed. Members are removed one at a time.
    if (office.missing) return;
    const before = known;
    known = new Map(joined(office.members).map(m => [m.id, m]));
    for (const [id, member] of before) {
      if (known.has(id)) continue;
      const ws = online.get(id);
      online.delete(id);
      facts.delete(id);
      positions.delete(id);
      if (ws) refuse(ws, new OfficeError('removed'));
      broadcast({ type: 'member', event: 'removed', member: view(member) });
    }
    // A desk that is gone has no visitors, and with a member more or fewer
    // the desks stand elsewhere: a floor cell no longer means the same place.
    sendHome((id, p) => !known.has(p.desk ?? id) || (p.cell && known.size !== before.size));
  };
  const change = (fn) => {
    const { office, result } = updateOffice(path, fn);
    sync(office);
    return result;
  };

  function hello(ws, msg) {
    if (msg.version !== OFFICE_PROTOCOL) return refuse(ws, new OfficeError('version'));
    let member, first;
    try {
      // A plain read first: only a real member's hello takes the file's lock and writes.
      // And with the file gone, no token is known to be bad: come back later.
      const office = readOffice(path);
      if (office.missing && known.size) throw new Error(`${path} is missing`);
      if (!findByToken(office.members, msg.token)) throw new OfficeError('bad-token');
      ({ member, first } = change(office => admit(office, msg.token, msg.name, { limit })));
    } catch (err) {
      return refuse(ws, err);
    }
    clearTimeout(ws.helloTimer);
    // One connection per member: the newer one wins, as a restarted app's does
    // over the half-dead socket it left behind.
    const old = online.get(member.id);
    online.set(member.id, ws);
    facts.delete(member.id);      // the new connection says its own
    positions.delete(member.id);  // and starts at its own desk
    if (old) refuse(old, new OfficeError('replaced'));
    ws.memberId = member.id;
    send(ws, { type: 'welcome', version: OFFICE_PROTOCOL, you: member.id, limit, members: [...known.values()].map(view) });
    broadcast({ type: 'member', event: first ? 'joined' : 'connected', member: view(member) }, ws);
  }

  function onMessage(ws, data) {
    if (ws.readyState !== 1) return;      // refused, replaced or removed, and still closing
    ws.missed = 0;      // anything heard counts as alive, as the app's own socket has it
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;
    if (!ws.memberId) {
      if (msg.type === 'hello') hello(ws, msg);
      else refuse(ws, new OfficeError('hello-first'));
      return;
    }
    if (!within(ws, msg.type)) {
      // Dropped, and said once per window, so the answers cannot flood either.
      const w = ws.rates?.all;
      if (w && w.told !== w.start) { w.told = w.start; refuse(ws, new OfficeError('rate-limited'), false); }
      return;
    }
    switch (msg.type) {
      case 'ping':
        ws.send('{"type":"pong"}');
        break;
      case 'rename':
        try {
          const member = change(office => rename(office, ws.memberId, msg.name));
          broadcast({ type: 'member', event: 'renamed', member: view(member) });
        } catch (err) {
          refuse(ws, err, false);      // the old name stays, and so does the connection
        }
        break;
      case 'facts': {
        // Kept in memory only, and everyone (the sender too) is told the line to show.
        facts.set(ws.memberId, cleanFacts(msg));
        const member = known.get(ws.memberId);
        if (member) broadcast({ type: 'status', id: member.id, ...view(member).status });
        break;
      }
      case 'move': {
        // A refused move is dropped: the agent stays where everyone last saw it.
        const position = place(ws.memberId, msg);
        if (!position) break;
        if (position.desk === ws.memberId) positions.delete(ws.memberId);
        else positions.set(ws.memberId, position);
        broadcast({ type: 'moved', id: ws.memberId, position });
        break;
      }
      // Card 7: ask, answer (relayed; undelivered when the other app is away).
      // Card 8: view-open, view-close, view-frame (relayed, never kept).
      default:
        // An unknown type is dropped (section 6.4).
    }
  }

  function onClose(ws) {
    clearTimeout(ws.helloTimer);
    // Not for a connection that was replaced or removed: its member is not away.
    if (!ws.memberId || online.get(ws.memberId) !== ws) return;
    online.delete(ws.memberId);
    facts.delete(ws.memberId);
    positions.delete(ws.memberId);      // Away is at its own desk (section 3.2)
    try {
      const member = change(office => {
        const m = office.members.find(x => x.id === ws.memberId);
        if (!m) return false;
        m.lastSeen = new Date().toISOString();
        return m;
      });
      if (member) broadcast({ type: 'member', event: 'away', member: view(member) });
    } catch (err) {
      console.error(`office: ${err.message}`);
    }
  }

  // The commands only rewrite the file, as adduser does with users.json. So
  // it is watched (by polling, which works the same on every platform and
  // across the rename that replaces it).
  function onFileChange() {
    let office;
    clearTimeout(reread);
    try { office = readOffice(path); } catch {
      // Unreadable: hello refuses until it is back. The watcher only fires on a
      // change, so look again by ourselves; a removal must not wait behind this.
      reread = setTimeout(onFileChange, watchMs);
      return;
    }
    sync(office);
  }
  let reread;

  return new Promise((resolve, reject) => {
    // A browser sends an Origin and has no business here: tokens never reach one (section 6.2).
    const wss = new WebSocketServer({ port, host, maxPayload: MAX_MESSAGE, verifyClient: ({ origin }) => !origin });
    wss.on('error', reject);
    wss.on('connection', (ws) => {
      // First, before anything can end this handler: ws reports a broken frame
      // as an 'error' event, and one with no listener would stop the server.
      ws.on('error', () => {});
      let pending = 0;
      for (const other of wss.clients) if (!other.memberId) pending++;
      if (pending > MAX_PENDING) return ws.terminate();
      ws.missed = 0;
      ws.helloTimer = setTimeout(() => ws.terminate(), helloMs);
      ws.on('pong', () => { ws.missed = 0; });
      // Whatever a member sends, the relay stays up for the others.
      ws.on('message', (data) => { try { onMessage(ws, data); } catch (err) { console.error(`office: ${err.message}`); } });
      ws.on('close', () => onClose(ws));
    });
    wss.on('listening', () => {
      try { onFileChange(); } catch {}
      watchFile(path, { interval: watchMs }, onFileChange);
      const pinger = setInterval(() => {
        for (const ws of wss.clients) {
          if (ws.missed >= 2) { ws.terminate(); continue; }
          ws.missed++;
          try { ws.ping(); } catch {}
        }
      }, pingMs);
      resolve({
        port: wss.address().port,
        close: () => new Promise((done) => {
          clearInterval(pinger);
          clearTimeout(reread);
          unwatchFile(path, onFileChange);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => done());
        }),
      });
    });
  });
}
