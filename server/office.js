// The office server: a relay with a member list (docs/office-spec.md, section 6).
//
// `agent007 office serve` runs it, apart from the app: it never runs an agent
// and reads no repo, and all it shares with the app is the token hash
// (server/auth.js). One WebSocket per app,
// opened by the app's server (never a browser), JSON objects with a `type`.
//
// Its messages: hello, welcome, member, rename, facts,
// status, move, moved, ask, answer, undelivered, view-open, view-close,
// view-frame, error, ping. Nothing an app sends is stored: the only file is the
// member list (server/office-members.js). A question or an answer is passed on
// and forgotten: only its id is kept, in memory, for the rate limits. Where
// each agent stands, and who has Live open on whom, is kept in memory only. A
// screen frame is checked, passed on and forgotten: no frame is ever kept, not
// even the last one.

import { unwatchFile, watchFile } from 'fs';
import { WebSocketServer } from 'ws';
import { WS_UNAUTHORIZED } from './auth.js';
import {
  ANSWER_MAX, ASKS_PER_HOUR, ASK_ID, ASK_MAX, LATE_MS, MEMBER_LIMIT, OFFICE_PROTOCOL, OfficeError, STATUS_MAX, WAITING_MAX, WS_REFUSED, WS_REPLACED,
  TEAM_PREFIX, admit, admitByTeam, cleanLine, findByToken, isTeamToken, joined, officePath, readOffice, rename, updateOffice,
} from './office-members.js';
// The room's floor plan, the same module the page draws from, so the two agree on what blocks a step.
import { SEATS, cleanCell, deskAt, feetBlocked, freeSpot, roomPlan, spotNear } from '../public/modules/office-geometry.js';
import { FRAME_MAX_BYTES, LIVE_REASONS, cleanFrame } from '../public/modules/office-frame.js';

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
// `view-frame` is section 6.4's too: at most 4 a second. `all` leaves room
// for a host that is watched (4 frames a second) while it walks (6 moves).
// The least time between two frames from one host.
export const FRAME_GAP_MS = 200;
export const RATE_LIMITS = {
  facts: [10, 10_000], rename: [5, 60_000], move: [6, 1000],
  'view-open': [10, 10_000], 'view-close': [30, 10_000], 'view-frame': [4, 1000],
  ask: [12, 60_000], answer: [30, 60_000],
  all: [160, 10_000],
};
// A question nobody answered stops counting as in flight after this long: the
// host answers one at a time, two minutes each at most, with others ahead.
const IN_FLIGHT_MS = 20 * 60_000;
const chars = (text) => (typeof text === 'string' ? [...text].length : 0);

export const OFFICE_PORT = 7008;
export { WS_REFUSED, WS_REPLACED, STATUS_MAX, cleanLine };
// The largest message any card needs is a 64 KB screen frame (section 6.4).
const MAX_MESSAGE = 128 * 1024;
// Connections that have not said hello yet. Anyone who can reach the port can
// open one, so they are few and short-lived (helloMs); members are not counted.
const MAX_PENDING = 32;
const CLOSE_MS = 2000;      // how long a refused connection has to close by itself
// Hellos with a team token (section 6.6), from anyone, per window: a new
// member joins by hand, so nothing honest comes near this, and guessing a
// 256-bit token at this pace is hopeless anyway.
export const TEAM_TRIES = [10, 60_000];

export function startOfficeServer({
  port = OFFICE_PORT, host = '127.0.0.1', path = officePath(), limit = MEMBER_LIMIT,
  pingMs = 30_000,      // two missed pings mean Away
  helloMs = 10_000,     // a connection that has not said hello by then is closed
  watchMs = 500,        // how soon `office remove` drops a connection
  limits = RATE_LIMITS,
  frameGapMs = FRAME_GAP_MS,
  teamTries = TEAM_TRIES,
  // Inside the app (section 6.6): no port of its own. The app's HTTP server
  // hands it the upgrades for its path, through the `upgrade` it resolves with.
  attach = false,
} = {}) {
  let team = { start: 0, n: 0 };      // the team-token window, for everyone at once
  const online = new Map();     // member id -> its one connection
  const facts = new Map();      // member id -> what its app last said (cleanFacts); gone when it disconnects
  let known = new Map();        // joined members as last read, in seat order, to tell who was removed
  let officeName = '';          // what the office is called (`serve --name`), as the member file has it
  // member id -> where its agent stands when not at its own desk (section 4):
  // { desk, spot } after a click, { cell: [x, y], desk? } after an arrow key.
  // In memory only: a member that disconnects is back at its own desk.
  const positions = new Map();
  // Questions (section 6.4): never their text. `${asker}>${host}` -> the ids
  // on their way and when each was passed on, and the times of the last hour's.
  const inFlight = new Map(), asked = new Map();
  const connectedAt = new Map();      // member id -> when its connection said hello
  const forget = (id) => {
    for (const map of [inFlight, asked]) for (const key of map.keys()) if (key.split('>').includes(id)) map.delete(key);
  };
  // host id -> the ids of the visitors at its desk with Live open (section
  // 6.4). Only who, never what: frames go to these and nowhere else.
  const viewers = new Map();
  // A visitor stopped watching: it walked away, closed the page or is gone.
  const unwatch = (visitor) => {
    for (const [host, set] of viewers) {
      if (!set.delete(visitor)) continue;
      if (!set.size) viewers.delete(host);
      const ws = online.get(host);
      if (ws) send(ws, { type: 'view-close', from: visitor });
    }
  };
  // A member is gone, as visitor and as host.
  // Whoever was watching it is told, so no last frame stays up as "now".
  // With `tell` (the host is still here, on a new connection) whoever was
  // watching is told, so no last frame stays up as "now".
  const endViews = (id, tell = false) => {
    unwatch(id);
    if (tell) for (const visitor of viewers.get(id) || []) { const ws = online.get(visitor); if (ws) send(ws, { type: 'view-close', from: id, reason: 'off' }); }
    viewers.delete(id);
  };

  // What every member may know of a member. Never the token hash.
  const view = (m) => ({
    id: m.id, name: m.name, seat: m.seat, character: m.character,
    online: online.has(m.id), lastSeen: m.lastSeen,
    position: positions.get(m.id) || { desk: m.id },
    status: statusOf(facts.get(m.id), { online: online.has(m.id), since: m.lastSeen }),
  });
  // False when this connection has sent too many of `type` (or of anything)
  // in the window. A fixed window: counts start over when it ends.
  // The window that is full (the type's own first), or null.
  const over = (ws, type, now = Date.now()) => {
    let full = null;
    for (const key of [type, 'all']) {
      // hasOwn: the type is the sender's word, and "constructor" must not find Object's.
      const [max, ms] = Object.hasOwn(limits, key) ? limits[key] : [];
      if (!max) continue;
      const w = (ws.rates ||= {})[key];
      if (!w || now - w.start >= ms) ws.rates[key] = { start: now, n: 1 };
      else if (++w.n > max) full ||= w;
    }
    return full;
  };
  const send = (ws, message) => { if (ws.readyState === 1) ws.send(JSON.stringify(message)); };
  const broadcast = (message, except) => { for (const ws of online.values()) if (ws !== except) send(ws, message); };
  const refuse = (ws, err, close = true) => {
    const ours = err instanceof OfficeError;
    if (!ours) console.error(`office: ${err.message}`);
    const { code, message } = ours ? err : new OfficeError('server');
    send(ws, { type: 'error', code, message, ...(err.about ? { about: err.about } : {}) });
    // A token that will never work again says so in the close code, so the app stops retrying.
    if (!close) return;
    ws.close({ 'bad-token': WS_UNAUTHORIZED, removed: WS_UNAUTHORIZED, closed: WS_UNAUTHORIZED, replaced: WS_REPLACED }[code] || WS_REFUSED, code);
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
      unwatch(id);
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
    officeName = office.name || '';
    const before = known;
    known = new Map(joined(office.members).map(m => [m.id, m]));
    for (const [id, member] of before) {
      if (known.has(id)) continue;
      const ws = online.get(id);
      online.delete(id);
      facts.delete(id);
      positions.delete(id);
      forget(id);
      connectedAt.delete(id);
      endViews(id);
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
      if (typeof msg.token === 'string' && msg.token.startsWith(TEAM_PREFIX)) {
        // Only wrong tokens count: the right one always gets in, so nobody can
        // lock the team out by sending junk, and guessing is slowed for everyone.
        const now = Date.now();
        if (now - team.start >= teamTries[1]) team = { start: now, n: 0 };
        if (!isTeamToken(office, msg.token)) throw new OfficeError(++team.n > teamTries[0] ? 'rate-limited' : 'bad-token', 'team');
        // Checked again under the lock: a reset in between stops it.
        ({ member, first, token: ws.issued } = change(o => {
          if (!isTeamToken(o, msg.token)) throw new OfficeError('bad-token');
          return admitByTeam(o, msg.name, { limit });
        }));
      } else {
        if (!findByToken(office.members, msg.token)) throw new OfficeError('bad-token');
        ({ member, first } = change(office => admit(office, msg.token, msg.name, { limit })));
      }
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
    inFlight.forEach((_, key) => { if (key.split('>').includes(member.id)) inFlight.delete(key); });
    connectedAt.set(member.id, Date.now());
    endViews(member.id, true);    // with nobody watching, and watching nobody
    if (old) refuse(old, new OfficeError('replaced'));
    ws.memberId = member.id;
    // A member the team link let in gets its own token, this once (section 6.6).
    const issued = ws.issued;
    delete ws.issued;
    send(ws, { type: 'welcome', version: OFFICE_PROTOCOL, you: member.id, limit, office: officeName, ...(issued ? { token: issued } : {}), members: [...known.values()].map(view) });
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
    const full = over(ws, msg.type);
    if (full) {
      // Dropped, and said once per window, so the answers cannot flood either.
      // The app is told what there was too much of, so it can say so where the
      // owner is looking. A question is told by its id (its thread waits on an
      // answer), a few times a window at most.
      const err = new OfficeError('rate-limited', msg.type);
      const all = ws.rates.all;
      if (msg.type === 'ask' && typeof msg.id === 'string' && ASK_ID.test(msg.id)) {
        full.asks = (full.asksAt === full.start ? full.asks : 0) + 1;
        full.asksAt = full.start;
        if (full.asks <= 20) send(ws, { type: 'error', code: err.code, message: err.message, about: 'ask', id: msg.id });
      } else if (all && all.told !== all.start) { all.told = all.start; refuse(ws, err, false); }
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
        // Walking away from a desk ends watching it (section 8.3).
        if (!viewers.get(position.desk)?.has(ws.memberId)) unwatch(ws.memberId);
        broadcast({ type: 'moved', id: ws.memberId, position });
        break;
      }
      case 'ask': ask(ws, msg); break;
      case 'answer': answer(ws, msg); break;
      case 'view-open': {
        // Only to the member whose desk the sender is at (section 6.4): the
        // message names nobody, so it cannot be aimed anywhere else.
        const host = positions.get(ws.memberId)?.desk;
        const to = host && host !== ws.memberId ? online.get(host) : null;
        if (!to) break;
        if (!viewers.has(host)) viewers.set(host, new Set());
        viewers.get(host).add(ws.memberId);
        send(to, { type: 'view-open', from: ws.memberId });
        break;
      }
      case 'view-close': {
        // A visitor closed the page; or, with `to`, a host shows that viewer
        // no screen, and says why (Live off or paused, Agent007 not running).
        if (typeof msg.to !== 'string') { unwatch(ws.memberId); break; }
        const set = viewers.get(ws.memberId);
        if (!set?.delete(msg.to)) break;
        if (!set.size) viewers.delete(ws.memberId);
        const to = online.get(msg.to);
        if (to) send(to, { type: 'view-close', from: ws.memberId, reason: LIVE_REASONS.includes(msg.reason) ? msg.reason : 'off' });
        break;
      }
      case 'view-frame': {
        // Passed on to the members with Live open at this desk, and to nobody
        // else; checked first, rebuilt from what was checked, and not kept.
        // `to` is the host's own list of who may see it: a member that asked
        // and was refused (blocked, say) is in the set here until the host's
        // answer arrives, and gets nothing meanwhile.
        const set = viewers.get(ws.memberId);
        if (!set || data.length > FRAME_MAX_BYTES || !Array.isArray(msg.to)) break;
        // The window above lets 4 through at its start and 4 more as it turns
        // over; this keeps any two apart.
        const now = Date.now();
        if (now - (ws.lastFrame || 0) < frameGapMs) { refuse(ws, new OfficeError('rate-limited', 'view-frame'), false); break; }
        ws.lastFrame = now;
        const frame = cleanFrame(msg);
        if (!frame) break;
        const out = JSON.stringify({ type: 'view-frame', from: ws.memberId, ...frame });
        if (Buffer.byteLength(out) > FRAME_MAX_BYTES) break;
        for (const id of set) {
          const to = online.get(id);
          if (to?.readyState === 1 && msg.to.includes(id) && positions.get(id)?.desk === ws.memberId) to.send(out);
        }
        break;
      }
      default:
        // An unknown type is dropped (section 6.4).
    }
  }

  // A question, passed on to the member it is for and forgotten (sections 6.4
  // and 6.5). Refused with an `error` carrying its id; `undelivered` when the
  // host's app is not connected, so the asker's app holds it.
  function ask(ws, msg) {
    const from = ws.memberId, to = msg.to, id = msg.id;
    if (typeof id !== 'string' || !ASK_ID.test(id)) return;
    const no = (code) => { const err = new OfficeError(code); send(ws, { type: 'error', code, message: err.message, id }); };
    if (typeof to !== 'string' || to === from || !known.has(to)) return no('ask-nobody');
    const n = chars(msg.text);
    if (!n || n > ASK_MAX) return no('ask-size');
    const now = Date.now(), key = `${from}>${to}`;
    // A question that waited at the asker's end for this app (6.5) was asked
    // at the desk earlier: it may come just after either app connects, and
    // only then. Any other is asked standing at the desk, where the host sees it.
    const waited = msg.waited === true;
    const late = waited && [from, to].some(m => now - (connectedAt.get(m) || 0) < LATE_MS);
    if (!late && positions.get(from)?.desk !== to) return no('ask-desk');
    const host = online.get(to);
    if (!host) return send(ws, { type: 'undelivered', id, about: 'ask' });
    const flying = inFlight.get(key) || new Map();
    for (const [other, at] of flying) if (now - at > IN_FLIGHT_MS) flying.delete(other);
    // The same id again is the same question (a reconnect): passed on, not counted.
    if (!flying.has(id)) {
      if (flying.size >= (waited ? WAITING_MAX : 1)) return no('ask-busy');
      const hour = (asked.get(key) || []).filter(at => now - at < 3_600_000);
      if (hour.length >= ASKS_PER_HOUR) return no('ask-limit');
      asked.set(key, [...hour, now]);
    }
    flying.set(id, now);
    inFlight.set(key, flying);
    send(host, { type: 'ask', from, id, text: msg.text, ...(waited ? { waited: true } : {}) });
  }

  // An answer or a refusal, back to the asker. Too big, it is dropped.
  function answer(ws, msg) {
    const from = ws.memberId, to = msg.to, id = msg.id;
    if (typeof id !== 'string' || !ASK_ID.test(id) || typeof to !== 'string' || to === from || !known.has(to)) return;
    const refused = cleanLine(msg.refused, 40);
    const body = refused ? { refused, message: cleanLine(msg.message, 300) } : { text: msg.text };
    if (!refused && (!chars(msg.text) || chars(msg.text) > ANSWER_MAX)) return;
    inFlight.get(`${to}>${from}`)?.delete(id);
    const asker = online.get(to);
    if (!asker) return send(ws, { type: 'undelivered', id, about: 'answer' });
    send(asker, { type: 'answer', from, id, ...body });
  }

  function onClose(ws) {
    clearTimeout(ws.helloTimer);
    // Not for a connection that was replaced or removed: its member is not away.
    if (!ws.memberId || online.get(ws.memberId) !== ws) return;
    online.delete(ws.memberId);
    facts.delete(ws.memberId);
    positions.delete(ws.memberId);      // Away is at its own desk (section 3.2)
    // What was on its way to or from it is not any more: the two ends hold it (6.5).
    inFlight.forEach((_, key) => { if (key.split('>').includes(ws.memberId)) inFlight.delete(key); });
    endViews(ws.memberId);              // and neither watches nor is watched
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
    const verifyClient = ({ origin }) => !origin;
    const wss = attach ? new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, verifyClient })
      : new WebSocketServer({ port, host, maxPayload: MAX_MESSAGE, verifyClient });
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
    const listening = () => {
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
        port: attach ? null : wss.address().port,
        reload: onFileChange,      // the member file changed in this process: act on it now
        upgrade: (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req)),
        // `closed`: the office is gone for good (section 6.6), and every member is told so.
        close: ({ closed = false } = {}) => new Promise((done) => {
          clearInterval(pinger);
          clearTimeout(reread);
          unwatchFile(path, onFileChange);
          for (const ws of wss.clients) {
            if (closed && ws.memberId) { refuse(ws, new OfficeError('closed')); continue; }
            ws.terminate();
          }
          // The refused ones have a moment to read why.
          setTimeout(() => { for (const ws of wss.clients) ws.terminate(); wss.close(() => done()); }, closed ? 200 : 0).unref?.();
        }),
      });
    };
    if (attach) listening();
    else wss.on('listening', listening);
  });
}
