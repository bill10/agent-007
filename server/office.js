// The office server: a relay with a member list (docs/office-spec.md, section 6).
//
// `agent007 office serve` runs it, apart from the app: it never runs an agent
// and reads no repo, and all it shares with the app is the token hash
// (server/auth.js). One WebSocket per app,
// opened by the app's server (never a browser), JSON objects with a `type`.
//
// Built so far (card 1): hello, welcome, member, rename, error, ping.
// Everything else in section 6.4 has a marked place below and is dropped until
// its card. Nothing an app sends is stored: the only file is the member list
// (server/office-members.js).

import { unwatchFile, watchFile } from 'fs';
import { WebSocketServer } from 'ws';
import { WS_UNAUTHORIZED } from './auth.js';
import {
  MEMBER_LIMIT, OFFICE_PROTOCOL, OfficeError, admit, findByToken, joined, officePath, readOffice, rename, updateOffice,
} from './office-members.js';

export const OFFICE_PORT = 7008;
// Close codes, so an app knows whether to come back: 4401 (WS_UNAUTHORIZED)
// means its token is gone for good, WS_REPLACED that another connection holds
// its place (reconnecting would only throw that one out in turn), WS_REFUSED
// a reason the app can fix (a name, the limit, the version).
export const WS_REFUSED = 4400;
export const WS_REPLACED = 4409;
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
} = {}) {
  const online = new Map();     // member id -> its one connection
  let known = new Map();        // joined members as last read, to tell who was removed

  // What every member may know of a member. Never the token hash.
  const view = (m) => ({
    id: m.id, name: m.name, seat: m.seat, character: m.character,
    online: online.has(m.id), lastSeen: m.lastSeen,
    position: { desk: m.id },   // card 5 (move, moved): everyone is at their own desk until then
    status: null,               // card 2 (facts, status)
  });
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
      if (ws) refuse(ws, new OfficeError('removed'));
      broadcast({ type: 'member', event: 'removed', member: view(member) });
    }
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
      // Card 2: facts (the server answers everyone with status).
      // Card 5: move (answered with moved).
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
      ws.on('message', (data) => onMessage(ws, data));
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
