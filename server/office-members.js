// The office server's member list: its one file, and the rules for tokens,
// names, seats and the member limit (docs/office-spec.md, sections 6.1 to 6.3).
//
// The file is <config dir>/office-server.json: { url, name, members }, and in
// an app that hosts the office (section 6.6) also `hosted: true` and
// `teamToken`, the team link's token in plain text, so the host can copy the
// link again; the file is 0600. `url` is
// the address invites carry, `name` what the office is called (`serve --name`). A member is { id, name, tokenHash, invitedAt,
// joinedAt, seat, character, lastSeen }. A token is shown once, by `office
// invite`; only its SHA-256 hash is kept, as users.json does. No question,
// answer, status or screen content is ever written here.
//
// Nothing in this module starts anything: the relay (server/office.js) and
// the commands (bin/office.js) both work through it.

import { randomBytes, timingSafeEqual } from 'crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { hashToken } from './auth.js';
import { configDir } from './settings.js';

export const OFFICE_PROTOCOL = 1;
export const MEMBER_LIMIT = 12;      // the room picture seats twelve (section 3.1a)
export const NAME_MAX = 40;
export const CHARACTERS = 6;         // person_0.png to person_5.png (section 5.1)
export const TOKEN_PREFIX = 'a007o_';
// The team link's token (section 6.6): one for the whole team, that admits a
// new member and is never anyone's own. Its own prefix, so neither is taken for the other.
export const TEAM_PREFIX = 'a007t_';
// The path of an app that hosts the office (section 6.6): its WebSocket, and the team link's page.
export const OFFICE_WS_PATH = '/office-server';
export const JOIN_PAGE_PATH = '/office/join';
export const STATUS_MAX = 140;       // the status line, as set_status has it (section 3.3)
// Questions (sections 6.4 and 6.5), the same numbers at the office server and at both apps.
export const ASK_MAX = 1000;         // characters in a question
export const ANSWER_MAX = 4000;      // characters in an answer
export const ASKS_PER_HOUR = 20;     // per asker and host
export const WAITING_MAX = 5;        // questions waiting per asker and host
export const WAITING_DAYS = 7;       // then dropped, "not delivered"
// A question that waited for an Away app arrives just after one of the two connects.
export const LATE_MS = 2 * 60_000;
export const ASK_ID = /^[\w-]{8,40}$/;
// Close codes, so an app knows whether to come back: 4401 (WS_UNAUTHORIZED in
// server/auth.js) means its token is gone for good, WS_REPLACED that another
// connection holds its place (reconnecting would only throw that one out in
// turn), WS_REFUSED a reason the app can fix (a name, the limit, the version).
export const WS_REFUSED = 4400;
export const WS_REPLACED = 4409;

// Text from another machine, before it is kept or shown: one line, no control
// or invisible characters, cut to size.
export const cleanLine = (text, max = STATUS_MAX) => (typeof text === 'string'
  ? [...text.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('') : '');

// Not office.json: that is the app's own file, holding the token it joined
// with (card 2), and one machine may run both.
export const officePath = (env = process.env) => join(configDir(env), 'office-server.json');

// What a refused app is told: `error` with one of these codes and its sentence.
const SENTENCES = {
  'bad-token': () => 'This invite is not valid. Ask whoever runs the office for a new one.',
  'name-invalid': (why) => (why === 'needed' ? `Give your agent a name to join (1 to ${NAME_MAX} characters).` : `A name is 1 to ${NAME_MAX} characters.`),
  'name-taken': (name) => `The name "${name}" is taken in this office. Pick another.`,
  'office-full': (limit) => `This office is full (it seats ${limit}): ask whoever runs it to restart it with a higher --limit, then join again.`,
  'removed': () => 'You were removed from this office.',
  'closed': () => 'Whoever ran this office closed it.',
  'replaced': () => 'Another Agent 007 connected with this join line, so this one was disconnected: one join line is for one app.',
  'hello-first': () => 'Send hello first.',
  // `about` is the kind of message there were too many of.
  'rate-limited': (about) => ({
    move: 'Your agent walked faster than the office follows, so it is where the office last saw it: walk on from there.',
    ask: 'That is too many questions in a minute. Ask again in a minute.',
    rename: 'That is too many renames in a minute. Try again in a minute.',
  }[about] || 'Too many messages. Slow down.'),
  'ask-nobody': () => 'That member is not in this office.',
  'ask-size': () => `A question is 1 to ${ASK_MAX} characters.`,
  'ask-desk': () => 'Walk to that desk first: a question is asked at the desk.',
  'ask-busy': () => 'One question at a time: wait for the answer to the last one.',
  'ask-limit': () => `That is ${ASKS_PER_HOUR} questions to this agent in an hour. Ask again later.`,
  'version': () => `This office server and this app are different versions of Agent 007 (the office speaks protocol ${OFFICE_PROTOCOL}): update both, then try again.`,
  'server': () => 'The office server could not read its member list. Try again later.',
};

export class OfficeError extends Error {
  constructor(code, detail) {
    super(SENTENCES[code](detail));
    this.code = code;
    if (code === 'rate-limited' && typeof detail === 'string') this.about = detail;
  }
}

export const mintOfficeToken = (prefix = TOKEN_PREFIX) => prefix + randomBytes(32).toString('base64url');
const newMemberId = () => 'm_' + randomBytes(4).toString('hex');

// The name as it is kept, or null when it breaks the rules: 1 to 40 characters
// after trimming, and no control or invisible format characters (it is drawn in
// every teammate's app, where "Mara" plus a zero-width space would pass for Mara).
// Nor may it look like a member id: `office remove` takes either, and a member
// who took a teammate's id as its name would have the host remove the teammate.
export function cleanName(raw) {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  const length = [...name].length;
  return length >= 1 && length <= NAME_MAX && !/[\p{Cc}\p{Cf}]/u.test(name) && !MEMBER_ID.test(name) ? name : null;
}
const MEMBER_ID = /^m_[0-9a-f]{8}$/i;

// Two names are the same name when these match: case is ignored.
const nameKey = (name) => name.normalize('NFKC').toLowerCase();

export const findByName = (members, name) => members.find(m => nameKey(m.name) === nameKey(String(name).trim()));
// For `office remove`: by name, or by the id `office list` shows, since a
// member picks its own name and may pick one that is hard to type.
export const findMember = (members, word) => members.find(m => m.id === String(word).trim()) || findByName(members, word);

// Unique in the office, counting invites nobody has used yet, so `office
// remove "Mara"` always means one member.
function checkName(members, raw, exceptId) {
  const name = cleanName(raw);
  if (!name) throw new OfficeError('name-invalid');
  const other = findByName(members, name);
  if (other && other.id !== exceptId) throw new OfficeError('name-taken', name);
  return name;
}

// Constant-time against each stored hash, as resolveToken in server/auth.js.
export function findByToken(members, token) {
  if (typeof token !== 'string' || !token.startsWith(TOKEN_PREFIX)) return null;
  const presented = Buffer.from(hashToken(token), 'utf8');
  return members.find(m => typeof m.tokenHash === 'string' && m.tokenHash.length === presented.length
    && timingSafeEqual(Buffer.from(m.tokenHash, 'utf8'), presented)) || null;
}

export const joined = (members) => members.filter(m => m.joinedAt).sort((a, b) => a.seat - b.seat);

// --- Changes to an office object { url, members }. Each throws OfficeError. ---

// `office invite`: a new member and the token to hand them. The limit is not
// checked here; it is the server's flag, checked when an invite is first used.
export function invite(office, rawName, now = new Date()) {
  const name = checkName(office.members, rawName);
  const token = mintOfficeToken();
  const member = {
    id: newMemberId(), name, tokenHash: hashToken(token), invitedAt: now.toISOString(),
    joinedAt: null, seat: null, character: null, lastSeen: null,
  };
  office.members.push(member);
  return { member, token };
}

// Whether `token` is this office's team token, in constant time.
export function isTeamToken(office, token) {
  if (typeof token !== 'string' || !token.startsWith(TEAM_PREFIX) || typeof office.teamToken !== 'string') return false;
  const a = Buffer.from(hashToken(token)), b = Buffer.from(hashToken(office.teamToken));
  return a.length === b.length && timingSafeEqual(a, b);
}

// `hello` with the team token (section 6.6): a new member under the name it
// gave, seated now, and its own token, which the welcome carries once.
export function admitByTeam(office, rawName, { limit = MEMBER_LIMIT, now = new Date() } = {}) {
  // A team link has no invite name to fall back on.
  if (typeof rawName !== 'string' || !rawName.trim()) throw new OfficeError('name-invalid', 'needed');
  if (joined(office.members).length >= limit) throw new OfficeError('office-full', limit);
  const { token } = invite(office, rawName, now);
  return { ...admit(office, token, undefined, { limit, now }), token };
}

// `hello`: the member this token belongs to, seated on its first hello. A name
// in the hello replaces the one the invite was made under.
export function admit(office, token, rawName, { limit = MEMBER_LIMIT, now = new Date() } = {}) {
  const member = findByToken(office.members, token);
  if (!member) throw new OfficeError('bad-token');
  const name = rawName === undefined ? member.name : checkName(office.members, rawName, member.id);
  const first = !member.joinedAt;
  if (first) {
    const seated = joined(office.members);
    if (seated.length >= limit) throw new OfficeError('office-full', limit);
    // The lowest free seat, kept for good: nobody changes desk when a member is removed.
    member.seat = [...seated.keys(), seated.length].find(n => !seated.some(m => m.seat === n));
    // The least used of the six people, so neighbours differ (open question 8).
    const used = Array.from({ length: CHARACTERS }, (_, c) => seated.filter(m => m.character === c).length);
    member.character = used.indexOf(Math.min(...used));
    member.joinedAt = now.toISOString();
  }
  member.name = name;
  member.lastSeen = now.toISOString();
  return { member, first };
}

export function rename(office, id, rawName) {
  const member = office.members.find(m => m.id === id);
  if (!member) throw new OfficeError('removed');
  member.name = checkName(office.members, rawName, id);
  return member;
}

// --- The file ---

// A missing file is an empty office, and says so (`missing`): to the commands
// that is an office nobody was invited to yet, to a running server a file
// that is being restored or saved, and no reason to remove anyone. A file
// that cannot be read, or is not a member list, throws: the server then
// refuses everyone rather than let anyone in.
export function readOffice(path = officePath()) {
  let text;
  try { text = readFileSync(path, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT') return { url: null, name: '', members: [], missing: true };
    throw err;
  }
  const raw = JSON.parse(text);
  if (!Array.isArray(raw?.members)) throw new Error(`${path} is not an office member list`);
  // A hand edit may leave anything in the list; only whole member records count.
  const members = raw.members.filter(m => m && typeof m.id === 'string' && typeof m.name === 'string');
  return {
    url: typeof raw.url === 'string' ? raw.url : null, name: cleanLine(raw.name, NAME_MAX), members,
    ...(raw.hosted === true ? { hosted: true } : {}),
    ...(typeof raw.hostId === 'string' ? { hostId: raw.hostId } : {}),
    ...(typeof raw.teamToken === 'string' && raw.teamToken.startsWith(TEAM_PREFIX) ? { teamToken: raw.teamToken } : {}),
  };
}

// Read, change, write. The write is a rename, so a reader sees the old file or
// the new one, never half of one. `change` may return false to write nothing.
// Under a lock file, because the server and the commands are separate
// processes: without it the server's next write could put back a member that
// `office remove` had just deleted, token and all.
export function updateOffice(path, change) {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  for (let tries = 0; ; tries++) {
    try { closeSync(openSync(lock, 'wx')); break; } catch (err) {
      if (err.code !== 'EEXIST' && err.code !== 'EPERM') throw err;      // EPERM: Windows, while the holder deletes it
      // A holder is done in milliseconds. One older than that died holding it.
      // ponytail: two waiters that both find a dead holder's lock can both take
      // it, and one of their changes is lost. A lock that names its owner if a
      // crashed command with two more racing behind it ever happens.
      try { if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true }); } catch {}
      if (tries >= 400) throw new Error(`${lock} is held by another agent007 office command`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);      // a 10 ms sleep
    }
  }
  try {
    const office = readOffice(path);
    const result = change(office);
    if (result === false) return { office, result };
    delete office.missing;
    const tmp = `${path}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(office, null, 2), { mode: 0o600 });
    renameSync(tmp, path);
    return { office, result };
  } finally {
    rmSync(lock, { force: true });
  }
}
const LOCK_STALE_MS = 2000;      // waiters try for 4 seconds, so they outlast a dead holder

// --- The join line: the server's address with the token as its fragment ---
// (a fragment is never sent in a request, so it stays out of proxy logs).

// ws://, wss://, or the http(s) address a proxy serves; null for anything else.
export function officeUrl(raw) {
  let url;
  try { url = new URL(String(raw).trim()); } catch { return null; }
  const protocol = { 'http:': 'ws:', 'https:': 'wss:', 'ws:': 'ws:', 'wss:': 'wss:' }[url.protocol];
  if (!protocol) return null;
  url.protocol = protocol;
  url.hash = '';
  return url.href;
}

export const joinLine = (url, token) => `${url}#${token}`;

// A join line, or a team link (section 6.6): https://<app>/office/join#a007t_…,
// whose page is the app and whose WebSocket is the app's /office-server.
export function parseJoinLine(line) {
  const text = String(line).trim();
  const at = text.lastIndexOf('#');
  let url = at > 0 ? officeUrl(text.slice(0, at)) : null;
  const token = text.slice(at + 1);
  if (url) {
    const u = new URL(url);
    if (u.pathname.endsWith(JOIN_PAGE_PATH)) { u.pathname = u.pathname.slice(0, -JOIN_PAGE_PATH.length) + OFFICE_WS_PATH; u.search = ''; url = u.href; }
  }
  return url && (token.startsWith(TOKEN_PREFIX) || token.startsWith(TEAM_PREFIX)) && token.length > 6 ? { url, token } : null;
}
