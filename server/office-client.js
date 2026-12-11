// The app's side of the team office (docs/office-spec.md, sections 3.8, 6.2 to
// 6.4 and 7): office.json, and the one outbound connection from this server to
// the office server. A browser never connects to the office and never sees the
// token; it gets `office-state` from its own app (view()).
//
// With no office.json nothing here runs: no socket, no timer (rule 1).
//
// What leaves the app so far: the display name, `facts` (state, worker count,
// open question count, and Agent007's set_status line after the secret
// filter), `move` (whose desk my agent walks to, or which floor cell), `ask`
// (my question to a teammate's agent), `answer` (a side answer to a
// teammate's question, after the secret filter: server/office-ask.js), and,
// only when the owner turned Live on and only while a teammate at this desk
// has Live open, `view-frame`: Agent007's screen as it is now, after the
// secret filter (server/office-live.js; sections 8.3 and 8.4).
// Stepped out, nothing leaves: the connection is closed.
//
// The host's app decides who watches, not the office server: every
// `view-open` is checked here against the last `moved` this app saw, the Live
// switch, Pause and the block list, and what fails gets no frame.
//
// Nothing the office sends is trusted: every member and status is cut down to
// plain text of a known size (cleanMember) before a browser sees it, and no
// message from it does anything but change what is shown.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { parseEnv } from 'util';
import WebSocket from 'ws';
import { WS_UNAUTHORIZED } from './auth.js';
// Not server/office.js: only an app that hosts the office loads it (server/office-host.js).
import { NAME_MAX, OFFICE_PROTOCOL, TEAM_PREFIX, TOKEN_PREFIX, WS_REFUSED, WS_REPLACED, cleanLine, cleanName, officeUrl, parseJoinLine } from './office-members.js';
import { filterSecrets, secretEnvValues } from './secret-filter.js';
import { SPOTS, cleanCell } from '../public/modules/office-geometry.js';
import { LIVE_REASONS, cleanFrame } from '../public/modules/office-frame.js';
import { configDir } from './settings.js';
import { createAsks } from './office-ask.js';

const MEMBER_ID = /^[\w-]{1,40}$/;
const MAX_MEMBERS = 200;      // more than any office seats; a wild server cannot fill memory

// { url, token, name, out, live, livePaused, blocked }. The token is the
// app's key to the office: the file is owner-only, and the token is never
// logged or sent to a browser. `live` is the owner's answer to "Let teammates
// at your desk watch your Agent007 screen?": true, false, or absent while it
// has not been answered, which is off. `blocked` is member ids.
export const officeFile = (env = process.env) => join(configDir(env), 'office.json');
export const threadsFile = (env = process.env) => join(configDir(env), 'office-threads.json');

export function readOfficeFile(file = officeFile()) {
  try {
    const o = JSON.parse(readFileSync(file, 'utf8'));
    // A hand-edited address that is no address is no office: it must not stop the app at start.
    const url = typeof o?.url === 'string' && officeUrl(o.url);
    // Only a member's own token: a team link's is for joining, never for coming back (section 6.6).
    if (!url || typeof o?.token !== 'string' || !o.token.startsWith(TOKEN_PREFIX)) return null;
    return {
      url, token: o.token, name: typeof o.name === 'string' ? o.name : '', out: o.out === true,
      // Only a plain `true` is on: anything else a hand edit left there shares nothing.
      ...(typeof o.live === 'boolean' ? { live: o.live } : {}),
      livePaused: o.livePaused === true,
      ...(o.pauseAsks === true ? { pauseAsks: true } : {}),
      blocked: Array.isArray(o.blocked) ? [...new Set(o.blocked.filter(id => typeof id === 'string' && MEMBER_ID.test(id)))].slice(0, MAX_MEMBERS) : [],
    };
  } catch { return null; }
}

// Whole or not at all, and 0600 from its first byte: a new file each time, so
// the mode holds even where an older copy was readable by others. (Windows
// has no such mode; there the file is as private as the profile folder.)
export function writeOfficeFile(config, file = officeFile()) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(tmp, file);
}

// The exact values the secret filter hides (section 8.4): the secret-named
// entries of the environment and of the two .env files the app loads, plus
// the app's own tokens. Not every .env value: that would hide ordinary
// settings (a path, a mode name) wherever they appear.
export function knownSecrets({ env = process.env, files = ['.env', join(configDir(env), '.env')], tokens = [] } = {}) {
  const fromFiles = files.flatMap((f) => { try { return secretEnvValues(parseEnv(readFileSync(f, 'utf8'))); } catch { return []; } });
  return [...new Set([...secretEnvValues(env), ...fromFiles, ...tokens.filter(t => typeof t === 'string' && t)])];
}

// The `facts` message (section 6.4) from what the app knows. The status line
// is the only free text in it, and it passes the secret filter here, on this
// copy only: the app's own bar shows the line as the agent wrote it.
export function buildFacts(facts, known = []) {
  const f = facts || {};
  const said = f.status?.text ? cleanLine(filterSecrets(f.status.text, known)) : '';
  return {
    type: 'facts',
    state: ['working', 'waiting'].includes(f.state) ? f.state : 'idle',
    workers: Math.max(0, Math.trunc(Number(f.workers)) || 0),
    questions: Math.max(0, Math.trunc(Number(f.questions)) || 0),
    status: said || null,
    statusAt: said ? new Date(f.status.at).toISOString() : null,
  };
}

// A member as a browser gets it, whatever the office sent: plain text, cut to size.
const isoOrNull = (v) => { const d = new Date(typeof v === 'string' ? v : NaN); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };
const smallInt = (v, max) => (Number.isInteger(v) && v >= 0 ? Math.min(v, max) : 0);
export function cleanStatus(s) {
  return {
    line: cleanLine(s?.line),
    by: s?.by === 'agent' ? 'agent' : 'server',
    state: ['working', 'waiting', 'idle', 'away'].includes(s?.state) ? s.state : 'idle',
    workers: smallInt(s?.workers, 999),
    at: isoOrNull(s?.at),
  };
}
// Where an agent stands (section 4): at a desk, with the spot the office gave
// it, or on a floor cell inside the picture. Anything else is its own desk.
// Whether the desk is a member's is checked in view(), where the members are.
export function cleanPosition(p, own) {
  const desk = typeof p?.desk === 'string' && MEMBER_ID.test(p.desk) && p.desk !== own ? p.desk : null;
  const cell = cleanCell(p?.cell);
  if (cell) return { cell: [cell.x, cell.y], ...(desk ? { desk } : {}) };
  return desk ? { desk, spot: smallInt(p.spot, SPOTS - 1) } : { desk: own };
}
export function cleanMember(m) {
  if (!m || typeof m.id !== 'string' || !MEMBER_ID.test(m.id)) return null;
  return {
    id: m.id,
    // As the server keeps it (cleanName): inner spaces stay, so the name saved and sent back is the same name.
    name: (typeof m.name === 'string' ? [...m.name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()].slice(0, NAME_MAX).join('') : '') || '?',
    seat: smallInt(m.seat, 999),
    character: smallInt(m.character, 99),
    online: m.online === true,
    lastSeen: isoOrNull(m.lastSeen),
    position: cleanPosition(m.position, m.id),
    status: cleanStatus(m.status),
  };
}
const UNREACHABLE = (url) => `Could not reach the office server at ${url}. Check the address, and that it is running.`;

// connection is one of:
//   off         no office.json
//   out         stepped out (section 3.8): no connection, by choice
//   connecting  the first try
//   online      welcomed
//   retrying    the server went away or cannot be reached; trying again, with backoff
//   stopped     the server said no (error says why) and trying again by itself would not help
export function createOfficeClient({
  file = officeFile(),
  facts = () => null,           // { state, workers, questions, status: { text, at } | null }
  known = () => [],             // exact secret values, for the filter
  allowed = () => true,         // false with user accounts on: such an app is in no office (section 8.6)
  onChange = () => {},
  threads = join(dirname(file), 'office-threads.json'),      // the office thread store (8.2c)
  answer = null,                // the side answer to a teammate's question (server/side-answer.js)
  sideAnswers = () => ({ ok: !!answer }),      // whether this app can give one, and why not
  onThread = () => {},          // a thread changed: to the owner's pages
  // Live, as host: the screen stream (server/office-live.js createLiveHost).
  // Without one this app has no screen to show and says so.
  liveHost = null,
  // Live, as visitor: onLive(message, pages) with what to show the pages
  // that have Live open (the keys given to watch()).
  onLive = () => {},
  // A sentence for the owner's pages, shown where the room is: a refusal that has no other place.
  onNotice = () => {},
  threadSaveMs = 300,           // the thread store's writes within this long are one write
  retryMs = 1000, maxRetryMs = 30_000,      // the backoff, as the browser's own socket has it
  stableMs = 30_000,            // a connection that held this long starts the backoff over
  changeMs = 100,               // onChange at most this often, however fast the office talks
  tickMs = 2000,                // how often facts are looked at; sent only when they changed
  deadMs = 75_000,              // the server pings every 30 s: silent this long, the link is dead
  answerMs = 15_000,            // how long a join or a rename waits for the server
  extra = () => ({}),           // more for the owner's pages: hosting the office (server/office-host.js)
} = {}) {
  let config = readOfficeFile(file);
  let ws = null;
  let connection = config ? (config.out ? 'out' : 'connecting') : 'off';
  let error = null;             // { code, message }
  let you = null;
  let limit = null;
  let officeName = '';          // what the office server says it is called; another machine's text
  let members = new Map();
  let delay = retryMs;
  let retryTimer = null;
  let tick = null;
  let lastHeard = 0;
  let lastFacts = '';
  let joining = null;           // { config, done, timer }: a join not saved until the server welcomes it
  let renaming = null;          // { done, timer }
  // As host: the members at my desk with Live open, each checked by mayWatch.
  const viewers = new Set();
  // As visitor: whose screen my pages have open, and which pages (opaque keys).
  let viewing = null;
  const pages = new Set();

  // One trailing call: a burst of statuses (or a wild server) is one message to the browsers.
  let changeTimer = null;
  let welcomedAt = 0;
  const changed = () => {
    changeTimer ||= setTimeout(() => {
      changeTimer = null;
      try { onChange(view()); } catch (err) { console.error(`office: ${err.message}`); }
    }, changeMs);
  };
  const saveError = (err) => ({ error: `Could not save office.json: ${err.message}` });
  const send = (message) => { if (ws?.readyState === 1) ws.send(JSON.stringify(message)); };

  const asks = createAsks({
    file: threads, answer, onThread,
    link: { send: (m) => send(m), you: () => you, member: (id) => members.get(id), online: () => connection === 'online' },
    known: () => [...known(), config?.token].filter(Boolean),
    onChange: () => changed(),
    // 8.5: Pause questions, and the block list (a blocked member may neither watch nor ask).
    paused: (asker) => !!config?.pauseAsks || !!config?.blocked?.includes(asker),
    saveMs: threadSaveMs,
  });
  asks.setOffice(config?.url || null);

  function view() {
    const own = (m) => (m.id === you ? 0 : 1);
    return {
      type: 'office-state',
      ...extra(),
      joined: !!config,
      // Never the token. The address has none: it travels as the join line's fragment.
      url: config?.url || null,
      // What the office is called, if whoever runs it named it.
      office: config ? officeName : '',
      name: members.get(you)?.name || config?.name || '',
      out: !!config?.out,
      pauseAsks: !!config?.pauseAsks,
      connection, error, you, limit,
      // What each teammate asked my agent: how many, how many unread (3.4). And whether mine answers at all.
      asks: config ? asks.counts() : {},
      sideAnswers: config ? sideAnswers() : null,
      // Live (section 8.3): the owner's answer (null: not asked yet, which is
      // off), Pause, the block list, and who is watching right now.
      live: config?.live ?? null,
      livePaused: !!config?.livePaused,
      blocked: config?.blocked || [],
      watching: [...viewers],
      members: [...members.values()].sort((a, b) => own(a) - own(b) || a.seat - b.seat)
        // At a desk nobody has: at its own.
        .map(m => (m.position.desk && !members.has(m.position.desk) ? { ...m, position: { desk: m.id } } : m)),
    };
  }

  function sendFacts() {
    if (connection !== 'online') return;
    let message;
    try { message = buildFacts(facts(), [...known(), config.token]); } catch (err) {
      console.error(`office: could not read the facts: ${err.message}`);
      return;
    }
    const key = JSON.stringify(message);
    if (key === lastFacts) return;
    lastFacts = key;
    send(message);
  }

  // Let go of the connection without a word to onClose: the caller says what the state is now.
  function drop() {
    clearTimeout(retryTimer);
    clearInterval(tick);
    retryTimer = tick = null;
    const old = ws;
    ws = null;
    members = new Map();
    you = null;
    endLive();
    if (old) { try { old.close(1000); } catch {} setTimeout(() => old.terminate(), 2000).unref(); }
    settle(renaming, { error: 'The office connection closed before it answered. Try again.' });
  }
  // ---- Live (sections 6.4 and 8.3) ----

  // Why `id` gets no screen, or null when it may watch. Nothing here trusts
  // the office server: it is this app's own switches and its own record of
  // who stands where.
  function refusal(id) {
    if (config?.live !== true || config.blocked.includes(id)) return 'off';      // a blocked member is told no more than that
    if (config.livePaused) return 'paused';
    if (!liveHost?.running()) return 'not-running';
    return null;
  }
  const atMyDesk = (id) => id !== you && members.get(id)?.online && members.get(id).position.desk === you;
  // The stream runs exactly while someone is watching.
  function syncLive() {
    if (!liveHost) return;
    if (!viewers.size) return liveHost.stop();
    liveHost.start({
      // Checked again where a frame leaves: only while connected, on, not paused, and watched.
      send: (frame) => { if (viewers.size && connection === 'online' && config?.live === true && !config.livePaused) send({ type: 'view-frame', to: [...viewers], ...frame }); },
      gone: (reason) => unwatchAll(reason),
      // The same known values the status line is filtered with.
      known: () => [...known(), config?.token],
    });
  }
  // Stop showing `id` the screen, and tell its app why.
  function unwatch(id, reason) {
    if (!viewers.delete(id)) return;
    if (reason) send({ type: 'view-close', to: id, reason });
    syncLive();
    changed();
  }
  function unwatchAll(reason) { for (const id of [...viewers]) unwatch(id, reason); }
  // Whoever no longer may watch, after a switch or the block list changed.
  function recheckViewers() { for (const id of [...viewers]) { const why = atMyDesk(id) ? refusal(id) : 'off'; if (why) unwatch(id, why); } }
  // As visitor: my pages are told the screen is gone, and why.
  function stopViewing(reason) {
    if (!viewing) return;
    const from = viewing;
    viewing = null;
    const keys = [...pages];
    pages.clear();
    try { onLive({ type: 'office-live', from, off: reason }, keys); } catch (err) { console.error(`office: ${err.message}`); }
  }
  // The connection is gone, or this app stepped out: no stream, no viewers, nothing open.
  function endLive() {
    viewers.clear();
    liveHost?.stop();
    stopViewing('disconnected');
  }

  const settle = (waiting, result) => {
    if (!waiting) return;
    clearTimeout(waiting.timer);
    if (waiting === joining) joining = null;
    if (waiting === renaming) renaming = null;
    waiting.done(result);
  };

  function open() {
    clearTimeout(retryTimer);
    const cfg = joining?.config || config;
    if (!cfg || ws) return;
    if (!allowed()) { connection = 'stopped'; error = { code: 'accounts', message: 'With user accounts on, this app is in no office.' }; return changed(); }
    let refused = null;
    let sock;
    try { sock = new WebSocket(cfg.url, { handshakeTimeout: 10_000, maxPayload: 256 * 1024 }); } catch {
      connection = 'stopped';
      error = { code: 'address', message: `${cfg.url} is not an office address. Leave this office and join again.` };
      return changed();
    }
    ws = sock;
    lastHeard = Date.now();
    sock.on('open', () => send({ type: 'hello', version: OFFICE_PROTOCOL, token: cfg.token, ...(cfg.name ? { name: cfg.name } : {}) }));
    sock.on('ping', () => { lastHeard = Date.now(); });
    // An address that does not answer, a refused handshake: ws reports it here, then 'close' follows.
    sock.on('error', () => {});
    sock.on('close', (code) => onClose(sock, code, refused));
    sock.on('message', (data) => {
      if (sock !== ws) return;
      lastHeard = Date.now();
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'error') {
        const said = { code: cleanLine(msg.code, 40), message: cleanLine(msg.message, 300) };
        // A question of mine the office refused: said in its thread, and the connection stays.
        if (typeof msg.id === 'string') { try { asks.received(msg); } catch (err) { console.error(`office: ${err.message}`); } return; }
        // A refused rename: the old name stays, and so does the connection.
        if (renaming && said.code.startsWith('name-')) settle(renaming, { error: said.message });
        else if (said.code !== 'rate-limited' || msg.about === 'team') refused = said;
        // Too many of something: said where the owner is looking, the connection stays.
        else if (msg.about === 'rename') settle(renaming, { error: said.message });
        else if (msg.about === 'move') { try { onNotice(said.message); } catch (err) { console.error(`office: ${err.message}`); } }
        // A frame may have been dropped on the way: the next one goes out whatever the screen shows.
        else liveHost?.refresh();
        return;
      }
      // A full disk under office.json must not take the app down with it.
      try { onMessage(msg, cfg); } catch (err) { console.error(`office: ${err.message}`); }
    });
    clearInterval(tick);
    tick = setInterval(() => {
      if (!allowed()) { drop(); connection = 'stopped'; error = { code: 'accounts', message: 'With user accounts on, this app is in no office.' }; return changed(); }
      // Half-dead after a network change: nothing heard, not even the server's ping.
      if (ws && Date.now() - lastHeard > deadMs) return ws.terminate();
      sendFacts();
      asks.tick();
    }, tickMs);
    tick.unref?.();
  }

  function onMessage(msg, cfg) {
    if (msg.type === 'welcome') {
      // Another version's office: said, and not retried, like the server's own refusal of ours.
      if (msg.version !== OFFICE_PROTOCOL) {
        const said = { code: 'version', message: 'This office server is another version of Agent 007 than this app: update both, then try again.' };
        const waiting = joining;
        drop();
        connection = waiting ? 'off' : 'stopped';
        error = waiting ? null : said;
        if (waiting) settle(waiting, { error: said.message, code: said.code });
        return changed();
      }
      if (typeof msg.you !== 'string') return;
      members = new Map((Array.isArray(msg.members) ? msg.members : []).slice(0, MAX_MEMBERS).map(cleanMember).filter(Boolean).map(m => [m.id, m]));
      if (!members.has(msg.you)) return;
      you = msg.you;
      limit = Number.isInteger(msg.limit) ? msg.limit : null;
      officeName = cleanLine(msg.office, NAME_MAX);
      welcomedAt = Date.now();
      // Saved only now: a refused join leaves no token behind. The file first:
      // an app is in an office only once office.json says so.
      const name = members.get(you).name;
      // Joined with the team link: the office gave this app its own token, and
      // that is what is saved. Never the team token (section 6.6).
      let token = cfg.token;
      if (token.startsWith(TEAM_PREFIX)) {
        token = typeof msg.token === 'string' && msg.token.startsWith(TOKEN_PREFIX) && msg.token.length <= 200 ? msg.token : null;
        if (!token || !joining) {
          const waiting = joining;
          drop();
          connection = 'off';
          return settle(waiting, { error: 'The office did not give this app its own key. Try the link again.', code: 'server' });
        }
      }
      if (joining || name !== config.name) {
        const next = { ...cfg, token, name, out: false };
        try { writeOfficeFile(next, file); } catch (err) {
          if (!joining) throw err;
          const waiting = joining;
          drop();
          connection = 'off';
          return settle(waiting, saveError(err));
        }
        config = next;
      }
      connection = 'online';
      error = null;
      settle(joining, { ok: true });
      lastFacts = '';
      sendFacts();
      // What waited for an app that is there now goes: my questions, and answers I held (6.5).
      asks.setOffice(config.url);
      asks.prune(new Set(members.keys()));      // whoever was removed while this app was away
      asks.connected([you, ...[...members.values()].filter(m => m.online && m.id !== you).map(m => m.id)]);
      return changed();
    }
    if (connection !== 'online') return;
    if (msg.type === 'member') {
      const member = cleanMember(msg.member);
      if (!member) return;
      if (msg.event === 'removed') { members.delete(member.id); asks.prune(new Set(members.keys())); }
      else if (members.has(member.id) || members.size < MAX_MEMBERS) members.set(member.id, member);
      if (member.id !== you && ['connected', 'joined'].includes(msg.event) && member.online) asks.connected([member.id]);
      if (msg.event === 'away') asks.away(member.id);
      // Away or removed: it watches nothing, and has no screen to show.
      if (!atMyDesk(member.id)) unwatch(member.id);
      if (member.id === viewing && !members.get(viewing)?.online) stopViewing('away');
      if (member.id === you && msg.event === 'renamed') {
        if (member.name !== config.name) {
          const next = { ...config, name: member.name };
          writeOfficeFile(next, file);
          config = next;
        }
        settle(renaming, { ok: true });
      }
      return changed();
    }
    if (msg.type === 'status') {
      const member = members.get(msg.id);
      if (!member) return;
      member.status = cleanStatus(msg);
      return changed();
    }
    if (msg.type === 'moved') {
      const member = members.get(msg.id);
      if (!member) return;
      member.position = cleanPosition(msg.position, member.id);
      // Walking away ends it, from either end (section 8.3).
      if (!atMyDesk(member.id)) unwatch(member.id);
      if (member.id === you && viewing && member.position.desk !== viewing) { viewing = null; pages.clear(); }
      return changed();
    }
    if (['ask', 'answer', 'undelivered'].includes(msg.type)) return asks.received(msg);
    if (msg.type === 'view-open') {
      // Checked here, whatever the office server let through (section 6.4):
      // a member, standing at my desk by the last `moved` I saw.
      if (typeof msg.from !== 'string' || !atMyDesk(msg.from)) return;
      const why = refusal(msg.from);
      if (why) { viewers.delete(msg.from); syncLive(); send({ type: 'view-close', to: msg.from, reason: why }); return changed(); }
      viewers.add(msg.from);
      syncLive();
      liveHost.refresh();      // a new viewer gets a frame made after it opened the page
      return changed();
    }
    if (msg.type === 'view-close') {
      // With a reason: the host I am watching shows no screen. Without: a viewer of mine stopped.
      if (typeof msg.reason === 'string') {
        if (msg.from === viewing) stopViewing(LIVE_REASONS.includes(msg.reason) ? msg.reason : 'off');
      } else if (typeof msg.from === 'string') unwatch(msg.from);
      return;
    }
    if (msg.type === 'view-frame') {
      // Only from the host my pages have open, and only what passes the check.
      if (!viewing || msg.from !== viewing || !pages.size) return;
      const frame = cleanFrame(msg);
      if (frame) onLive({ type: 'office-live', from: viewing, frame }, [...pages]);
      return;
    }
    // Anything else is for a later card, and is dropped.
  }

  function onClose(sock, code, refusal) {
    if (sock !== ws) return;      // dropped on purpose, or already handled
    ws = null;
    clearInterval(tick);
    tick = null;
    members = new Map();
    you = null;
    endLive();
    settle(renaming, { error: 'The office connection closed before it answered. Try again.' });
    if (joining) {
      // Not joined: nothing is saved and nothing retries.
      const { url } = joining.config;
      connection = 'off';
      return settle(joining, { error: refusal?.message || UNREACHABLE(url), code: refusal?.code || 'unreachable' });
    }
    if ([WS_UNAUTHORIZED, WS_REPLACED, WS_REFUSED].includes(code)) {
      // The server said no. 4401: the token is gone for good. 4409: another
      // app holds this member's place, and coming back would only throw that
      // one out in turn. 4400: something to fix first. None is retried.
      connection = 'stopped';
      error = refusal || { code: 'refused', message: 'The office server closed the connection.' };
      return changed();
    }
    connection = 'retrying';
    error = null;
    // The backoff starts over only after a connection that held: a server that
    // welcomes and hangs up at once is not met again every second.
    if (welcomedAt && Date.now() - welcomedAt >= stableMs) delay = retryMs;
    welcomedAt = 0;
    // A little apart, so a restarted office server is not met by every app at once.
    retryTimer = setTimeout(open, delay * (0.8 + Math.random() * 0.4));
    retryTimer.unref?.();
    delay = Math.min(delay * 2, maxRetryMs);
    changed();
  }

  return {
    view,
    get joined() { return !!config; },
    // At startup, and after `agent007 office join` wrote the file (reload).
    start() {
      settle(joining, { error: 'Stopped.' });
      drop();
      config = readOfficeFile(file);
      error = null;
      delay = retryMs;
      connection = config ? (config.out ? 'out' : 'connecting') : 'off';
      if (config && !config.out) open();
      changed();
    },
    stop() { settle(joining, { error: 'Stopped.' }); drop(); asks.flush(); clearTimeout(changeTimer); changeTimer = null; },

    // { ok } once the office server has welcomed this app, else { error }: the
    // sentence to show. Nothing is saved unless it worked.
    join(line, rawName, { live } = {}) {
      if (config) return Promise.resolve({ error: 'This app is in an office already. Leave it first.' });
      if (joining) return Promise.resolve({ error: 'Already joining. One moment.' });
      if (!allowed()) return Promise.resolve({ error: 'With user accounts on, an app cannot join an office.' });
      const parsed = parseJoinLine(line);
      if (!parsed) return Promise.resolve({ error: 'That is not a join link or a join line. It is the link the office\'s host shared (…/office/join#a007t_…), or the office address, then # and a token starting a007o_.', code: 'line-invalid' });
      const wanted = typeof rawName === 'string' && rawName.trim();
      const name = wanted ? cleanName(wanted) : '';
      if (wanted && !name) return Promise.resolve({ error: `A name is 1 to ${NAME_MAX} characters.`, code: 'name-invalid' });
      return new Promise((done) => {
        // The join-time answer about Live (open question 2). Left out, it is not answered: off.
        joining = { config: { ...parsed, name, out: false, ...(typeof live === 'boolean' ? { live } : {}), livePaused: false, blocked: [] }, done };
        joining.timer = setTimeout(() => {
          const waiting = joining;
          drop();
          connection = 'off';
          settle(waiting, { error: UNREACHABLE(parsed.url), code: 'unreachable' });
        }, answerMs);
        connection = 'connecting';
        try { open(); } catch (err) { connection = 'off'; settle(joining, { error: UNREACHABLE(parsed.url), code: 'unreachable' }); }
      }).then((result) => { changed(); return result; });
    },

    // The server checks the name again and tells everyone; a refused one comes
    // back as its sentence. An app that is not connected cannot rename (6.3).
    rename(rawName) {
      const name = cleanName(rawName);
      if (!name) return Promise.resolve({ error: `A name is 1 to ${NAME_MAX} characters.`, code: 'name-invalid' });
      if (connection !== 'online') return Promise.resolve({ error: 'Rename once the office is connected.' });
      if (name === members.get(you)?.name) return Promise.resolve({ ok: true });
      if (renaming) return Promise.resolve({ error: 'Already renaming. One moment.' });
      return new Promise((done) => {
        renaming = { done };
        renaming.timer = setTimeout(() => settle(renaming, { error: 'The office server did not answer. Try again.' }), answerMs);
        send({ type: 'rename', name });
      });
    },

    // Walk my agent (section 4): to a member's desk (my own id to go home), or
    // to a floor cell for an arrow key. The office server decides whether it
    // may stand there and tells everyone, this app included, with `moved`.
    move(target) {
      if (connection !== 'online') return { error: 'The office is not connected.' };
      const cell = cleanCell(target?.cell);
      const desk = typeof target?.desk === 'string' && members.has(target.desk) ? target.desk : null;
      if (!cell && !desk) return { error: 'Send {"desk": "<member id>"} or {"cell": [x, y]}.' };
      send({ type: 'move', ...(cell ? { cell: [cell.x, cell.y] } : { desk }) });
      return { ok: true };
    },

    // Ask a teammate's agent (3.6): kept in my thread with it, sent now or
    // held until its app is there (6.5). The sentence when it cannot be asked.
    ask(to, text) { return connection === 'online' ? asks.ask(to, text) : { error: 'The office is not connected.' }; },
    withdraw(to, id) { return config ? asks.withdraw(to, id) : { error: 'This app is in no office.' }; },
    // 'out': what I asked that member's agent. 'in': what that member asked mine.
    thread(dir, member) { return config ? asks.thread(dir === 'in' ? 'in' : 'out', member) : []; },
    readThread(member) { return config ? asks.read(member) : { ok: true }; },

    // Pause questions (8.5): teammates' questions are refused with a sentence, nothing runs; it survives a restart.
    setPauseAsks(on) {
      if (!config) return { error: 'This app is in no office.' };
      const next = { ...config, pauseAsks: !!on };
      try { writeOfficeFile(next, file); } catch (err) { return saveError(err); }
      config = next;
      changed();
      return { ok: true };
    },
    // ---- Live ----

    // The owner's switches (section 8.3): { live } answers "Let teammates at
    // your desk watch your Agent007 screen?", { paused } is Pause Live. Saved
    // first, so a switch that could not be saved is not shown as set; turning
    // either off stops the stream before this returns.
    setLive({ live, paused } = {}) {
      if (!config) return { error: 'This app is in no office.' };
      if (typeof live !== 'boolean' && typeof paused !== 'boolean') return { error: 'Send {"live": true|false} or {"paused": true|false}.' };
      const next = { ...config, ...(typeof live === 'boolean' ? { live } : {}), ...(typeof paused === 'boolean' ? { livePaused: paused } : {}) };
      try { writeOfficeFile(next, file); } catch (err) { return saveError(err); }
      config = next;
      recheckViewers();
      changed();
      return { ok: true };
    },
    // The block list (section 8.5): a blocked member may neither watch nor ask.
    setBlocked(id, blocked) {
      if (!config) return { error: 'This app is in no office.' };
      if (typeof id !== 'string' || !MEMBER_ID.test(id) || id === you || typeof blocked !== 'boolean') return { error: 'Send {"id": "<member id>", "blocked": true|false}.' };
      const list = config.blocked.filter(x => x !== id);
      if (blocked) list.push(id);
      const next = { ...config, blocked: list.slice(-MAX_MEMBERS) };
      try { writeOfficeFile(next, file); } catch (err) { return saveError(err); }
      config = next;
      recheckViewers();
      changed();
      return { ok: true };
    },
    isBlocked: (id) => !!config?.blocked.includes(id),
    // As visitor: a page opened Live at the desk my agent stands at, or
    // closed it. `page` is the page's own key (its socket): the screen stays
    // open while any page has it, and `view-close` goes out when the last one
    // closes, reloads or disconnects. There is no target to pick: the office
    // server sends `view-open` to whoever's desk my agent is at.
    watch(page, open) {
      if (!open) {
        if (pages.delete(page) && !pages.size && viewing) { viewing = null; send({ type: 'view-close' }); }
        return { ok: true };
      }
      const host = connection === 'online' ? members.get(you)?.position.desk : null;
      if (!host || host === you || !members.has(host)) return { error: 'Walk to a teammate’s desk first.' };
      if (!members.get(host).online) return { ok: true, host, off: 'away' };
      if (viewing && viewing !== host) pages.clear();
      viewing = host;
      pages.add(page);
      // Each open asks again, so a page that opens later gets a fresh frame too.
      send({ type: 'view-open' });
      return { ok: true, host };
    },

    // Step out (section 3.8): out means disconnected, and it survives a restart.
    setOut(out) {
      if (!config) return { error: 'This app is in no office.' };
      const next = { ...config, out: !!out };
      try { writeOfficeFile(next, file); } catch (err) { return saveError(err); }
      config = next;
      drop();
      error = null;
      delay = retryMs;
      connection = out ? 'out' : 'connecting';
      if (!out) open();
      changed();
      return { ok: true };
    },

    // After a refusal the owner has dealt with ("stopped").
    reconnect() {
      if (!config || config.out) return { error: 'This app is not in an office, or has stepped out.' };
      drop();
      error = null;
      delay = retryMs;
      connection = 'connecting';
      open();
      changed();
      return { ok: true };
    },

    // Forget the office: the connection, the token, the file. The member stays
    // on the office server's list, Away, until whoever runs it removes it.
    leave() {
      settle(joining, { error: 'Left.' });
      // The file first: while the token is on disk, the app has not left.
      try { rmSync(file, { force: true }); } catch (err) { return { error: `Could not remove office.json: ${err.message}` }; }
      drop();
      config = null;
      asks.setOffice(null);
      // The threads were that office's: its member ids mean nothing anywhere else.
      try { rmSync(threads, { force: true }); } catch {}
      error = null;
      limit = null;
      officeName = '';
      connection = 'off';
      changed();
      return { ok: true };
    },
  };
}
