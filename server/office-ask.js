// Questions between teammates' agents, at this app's two ends (docs/office-spec.md
// 3.6, 3.7, 6.4, 6.5, 8.2c): what I asked a teammate's agent, and what
// teammates asked mine. The office server keeps nothing, so both the thread
// store and the queue for an Away app live here.
//
// One file, <config dir>/office-threads.json, apart from the owner's chat
// (chat.json is never touched): { url, out: { <member id>: [item] },
// in: { <member id>: { unread, items: [item] } } }. A thread belongs to the
// member id, so it carries over a rename.
//
// Nothing here runs an agent: `answer` is handed in (server/side-answer.js).
// Everything another app sent is cut to plain text of a known size before it
// is kept, and every answer passes the secret filter here, the one place an
// answer leaves the app from.

import { randomUUID } from 'crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import { ANSWER_MAX, ASKS_PER_HOUR, ASK_ID, ASK_MAX, LATE_MS, WAITING_DAYS, WAITING_MAX, cleanLine } from './office-members.js';
import { filterSecrets } from './secret-filter.js';

export const THREAD_CAP = 200;            // items kept per thread; the oldest go first
export const ASKERS_MAX = 24;             // threads kept of what others asked: twice the usual office
export const RUNS_PER_HOUR = 60;          // side answers this app gives in an hour, whoever asks
// A member id that is safe as a key of the store, whatever the office server sent.
const safeId = (id) => typeof id === 'string' && id.length <= 64 && !(id in Object.prototype);
const ANSWER_WAIT_MS = 20 * 60_000;       // a sent question nobody answered: "no answer", and the next may be asked

// Several lines of text from another machine (or the owner's own box): no
// control or invisible characters but the line break, cut to size.
export const cleanText = (text, max) => (typeof text === 'string'
  ? [...text.replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]|\p{Cf}|[\u2028\u2029]/gu, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()].slice(0, max).join('') : '');

// Sentences for a refusal this app writes itself. One the host's app sent
// carries its own sentence, cut to a line.
const SAID = {
  'no-answer': 'No answer came back.',
  dropped: `Not delivered: it waited ${WAITING_DAYS} days.`,
  busy: 'This agent has too many questions waiting. Ask again later.',
  limit: `That is ${ASKS_PER_HOUR} questions in an hour. Ask again later.`,
  paused: 'This agent is not taking questions right now.',
  full: 'This agent has answered as many questions as it does in an hour. Ask again later.',
};

export function createAsks({
  file,
  link,                         // { send(msg), you(), member(id), online() }: the office connection, as office-client.js has it
  answer = null,                // async ({ from: { id, name }, text, earlier: [{ q, a }] }) => { text } | { refused, message }
  known = () => [],             // exact secret values, for the filter
  onThread = () => {},          // ({ dir, member, items }) after a thread changed
  onChange = () => {},          // the counts changed
  paused = () => false,         // paused(asker): the owner's Pause questions switch, or the asker is blocked (8.5)
  now = () => Date.now(),
  saveMs = 0,                   // writes within this long are one write; 0 writes at once
} = {}) {
  let store = null;             // read when first needed, for the office in office.json
  let url = null;
  let running = false;          // one side answer at a time per app (8.2)
  const helloAt = new Map();    // member id -> when it (or I) last connected, for the late-delivery rule
  let runs = [];                // when each side answer of the last hour started

  // Keyed by member id, which another machine chose: objects with no prototype, so no id is special.
  const bare = (o) => Object.assign(Object.create(null), o);
  const empty = () => ({ url, out: bare({}), in: bare({}) });
  function load() {
    if (store) return store;
    try {
      const o = JSON.parse(readFileSync(file, 'utf8'));
      // Another office's threads are not this one's: member ids mean nothing across offices.
      store = o && o.url === url && o.out && o.in ? { url, out: bare(o.out), in: bare(o.in) } : empty();
    } catch { store = empty(); }
    // Nothing is on its way after a restart: the host's app answers a repeated id once.
    for (const items of Object.values(store.out)) for (const it of items) delete it.sentAt;
    return store;
  }
  // One write for a burst of changes (a question, its answer, the read). What
  // is lost if the app is killed inside the wait is the last fraction of a second.
  let saveTimer = null;
  function save() {
    if (!saveMs) return write();
    saveTimer ||= setTimeout(() => { saveTimer = null; write(); }, saveMs);
    saveTimer.unref?.();
  }
  // What waits to be written is written now: on stopping, and before the store changes office.
  function writeNow() {
    if (!saveTimer) return;
    clearTimeout(saveTimer);
    saveTimer = null;
    write();
  }
  function write() {
    if (!store) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}`;
      rmSync(tmp, { force: true });
      writeFileSync(tmp, JSON.stringify(store), { mode: 0o600, flag: 'wx' });      // a new file, so the mode holds
      renameSync(tmp, file);
    } catch (err) { console.error(`office: could not save the office threads: ${err.message}`); }
  }
  const outOf = (id) => (load().out[id] ||= []);
  const inOf = (id) => (load().in[id] ||= { unread: 0, items: [] });
  const cap = (items) => { if (items.length > THREAD_CAP) items.splice(0, items.length - THREAD_CAP); };
  const open = (it) => it.state === 'waiting';
  const changed = (dir, member) => {
    save();
    const items = dir === 'out' ? outOf(member) : inOf(member).items;
    try { onThread({ type: 'office-thread', dir, member, items }); onChange(); } catch (err) { console.error(`office: ${err.message}`); }
  };
  const isOnline = (id) => link.online() && link.member(id)?.online === true;

  // ---- What I asked (3.6, 6.5) ----

  // Send what waits for a member whose app is there. A question asked just now
  // goes as it is, from the desk; one that waited is marked so (6.5).
  function flush(id, { fresh = null } = {}) {
    if (!isOnline(id)) return;
    let touched = false;
    for (const it of outOf(id)) {
      if (!open(it)) continue;
      if (now() - Date.parse(it.at) > WAITING_DAYS * 86_400_000) { Object.assign(it, { state: 'refused', refused: 'dropped', message: SAID.dropped }); touched = true; continue; }
      if (it.sentAt) continue;
      it.sentAt = now();
      touched = true;
      link.send({ type: 'ask', to: id, id: it.id, text: it.q, ...(it.id === fresh ? {} : { waited: true }) });
    }
    if (touched) changed('out', id);
  }

  function ask(to, raw) {
    const host = link.member(to);
    if (!link.online() || !host || to === link.you()) return { error: 'That teammate is not in this office.' };
    const text = cleanText(raw, ASK_MAX + 1);
    if (!text) return { error: 'Type a question first.' };
    if ([...text].length > ASK_MAX) return { error: `A question is ${ASK_MAX.toLocaleString('en-US')} characters at most.` };
    // The desk rule, checked here when it is asked (6.4, 6.5).
    if (link.member(link.you())?.position?.desk !== to) return { error: `Walk to ${host.name}’s desk to ask.` };
    const items = outOf(to), waiting = items.filter(open);
    if (host.online && waiting.some(it => it.sentAt)) return { error: 'One question at a time: wait for the answer to the last one.' };
    if (waiting.length >= WAITING_MAX) return { error: `${WAITING_MAX} questions are waiting for ${host.name}’s agent already. Wait for an answer, or withdraw one.` };
    const item = { id: randomUUID(), q: text, at: new Date(now()).toISOString(), state: 'waiting' };
    items.push(item);
    cap(items);
    changed('out', to);
    flush(to, { fresh: item.id });
    return { ok: true, id: item.id };
  }

  // A question still waiting at my end can be taken back (6.5).
  function withdraw(to, id) {
    const items = outOf(to), at = items.findIndex(it => it.id === id);
    if (at < 0 || !open(items[at])) return { error: 'That question is not waiting any more.' };
    if (items[at].sentAt && isOnline(to)) return { error: 'It is being answered already.' };
    items.splice(at, 1);
    changed('out', to);
    return { ok: true };
  }

  function gotAnswer(msg) {
    const it = typeof msg.id === 'string' && link.member(msg.from) ? outOf(msg.from).find(x => x.id === msg.id) : null;
    // Only for a question of mine to that member that has no answer yet.
    if (!it || it.a || (it.state === 'refused' && it.refused !== 'no-answer')) return;
    const refused = cleanLine(msg.refused, 40);
    const text = refused ? '' : cleanText(msg.text, ANSWER_MAX);
    if (!refused && !text) return;
    delete it.sentAt;
    Object.assign(it, refused ? { state: 'refused', refused, message: cleanLine(msg.message, 300) || 'It was not answered.' } : { state: 'answered', a: text },
      { aAt: new Date(now()).toISOString() });
    if (!refused) { delete it.refused; delete it.message; }
    changed('out', msg.from);
  }

  // ---- What teammates asked my agent (3.7, 8.2) ----

  const reply = (to, it) => {
    if (!isOnline(to)) return;
    it.held = false;
    link.send({ type: 'answer', to, id: it.id, ...(it.state === 'refused' ? { refused: it.refused, message: it.message } : { text: it.a }) });
  };

  function gotAsk(msg) {
    const from = link.member(msg.from), me = link.you();
    if (!from || !safeId(msg.from) || msg.from === me || typeof msg.id !== 'string' || !ASK_ID.test(msg.id)) return;
    const text = cleanText(msg.text, ASK_MAX);
    if (!text) return;
    // This app's own check, whatever the office server let through (6.4): at
    // my desk as I last saw it, or a question that waited, just after either
    // of us connected (6.5). What fails is dropped.
    const t = now();
    const late = msg.waited === true && [msg.from, me].some(id => t - (helloAt.get(id) || 0) < LATE_MS);
    if (from.position?.desk !== me && !late) return;
    // No more threads than an office has members, whatever the office server says its members are.
    if (!Object.hasOwn(load().in, msg.from) && Object.keys(store.in).length >= ASKERS_MAX) return;
    const thread = inOf(msg.from);
    const seen = thread.items.find(it => it.id === msg.id);
    if (seen) { if (seen.state !== 'pending') reply(msg.from, seen); return; }      // asked again after a reconnect
    const item = { id: msg.id, q: text, at: new Date(t).toISOString(), state: 'pending' };
    const hour = thread.items.filter(it => t - Date.parse(it.at) < 3_600_000).length;
    const pending = thread.items.filter(it => it.state === 'pending').length;
    const no = paused(msg.from) ? 'paused' : hour >= ASKS_PER_HOUR ? 'limit' : pending >= WAITING_MAX ? 'busy' : null;
    if (no) Object.assign(item, { state: 'refused', refused: no, message: SAID[no], aAt: item.at });
    thread.items.push(item);
    cap(thread.items);
    thread.unread = Math.min(thread.unread + 1, THREAD_CAP);
    if (no) reply(msg.from, item);
    changed('in', msg.from);
    pump();
  }

  // Oldest first, one at a time, on the side (6.5, 8.2). Only while connected:
  // stepped out, nothing is answered.
  async function pump() {
    if (running || !link.online()) return;
    let next = null;
    for (const [member, thread] of Object.entries(load().in)) {
      const it = thread.items.find(x => x.state === 'pending');
      if (it && (!next || it.at < next.it.at)) next = { member, it };
    }
    if (!next) return;
    running = true;
    const { member, it } = next, mine = store;
    // A spending cap of its own (8.2 b): so many runs an hour, whoever asks and whatever the office server lets through.
    runs = runs.filter(t => now() - t < 3_600_000);
    const spent = runs.length >= RUNS_PER_HOUR;
    if (!spent) runs.push(now());
    // What this asker, and nobody else, asked before and was told: the answers as
    // they were sent, after the secret filter. A question that got no answer is skipped.
    const items = store.in[member].items;
    const earlier = items.slice(0, items.indexOf(it)).filter(x => x.state === 'answered').map(({ q, a }) => ({ q, a }));
    let result;
    try {
      result = spent ? { refused: 'full', message: SAID.full } : paused(member) ? { refused: 'paused', message: SAID.paused }
        : answer ? await answer({ from: { id: member, name: link.member(member)?.name || 'A teammate' }, text: it.q, earlier })
        : { refused: 'unavailable', message: 'This app cannot answer questions.' };
    } catch (err) {
      console.error(`office: a side answer failed: ${err.message}`);
      result = { refused: 'failed', message: 'The agent could not answer this one.' };
    }
    running = false;
    if (store !== mine) return;       // left the office, or joined another, meanwhile: that answer goes nowhere
    // Before it leaves the app, and before it is kept: the secret filter (8.2, 8.4).
    // Invisible characters go first, so one inside a secret does not hide it.
    const text = result?.refused ? '' : cleanText(filterSecrets(String(result?.text ?? '').replace(/\p{Cf}/gu, ''), known()), ANSWER_MAX);
    Object.assign(it, text ? { state: 'answered', a: text }
      : { state: 'refused', refused: cleanLine(result?.refused, 40) || 'failed', message: cleanLine(filterSecrets(String(result?.message ?? ''), known()), 300) || 'The agent could not answer this one.' },
    { aAt: new Date(now()).toISOString(), held: true });
    reply(member, it);
    changed('in', member);
    pump();
  }

  // ---- The connection's events ----

  return {
    // The office whose threads these are; another address starts empty.
    setOffice(next) { if (next !== url) { writeNow(); url = next; store = null; } },
    flush: writeNow,
    // Who is in the office now: a member that was removed takes its threads
    // with it, both what I asked its agent and what it asked mine.
    prune(ids) {
      if (!url) return;
      let gone = false;
      for (const threads of [load().out, store.in]) for (const id of Object.keys(threads)) if (!ids.has(id)) { delete threads[id]; gone = true; }
      if (gone) { save(); onChange(); }
    },
    ask, withdraw,
    thread(dir, member) {
      if (!url || typeof member !== 'string') return [];
      return (dir === 'out' ? load().out[member] : load().in[member]?.items) || [];
    },
    // Opening a teammate's thread with my agent reads it (3.7).
    read(member) {
      const thread = url && load().in[member];
      if (!thread?.unread) return { ok: true };
      thread.unread = 0;
      save();
      onChange();
      return { ok: true };
    },
    // What the Teammates list shows on each row: how many they asked, how many unread.
    counts() {
      if (!url) return {};
      return Object.fromEntries(Object.entries(load().in).filter(([, t]) => t.items.length).map(([id, t]) => [id, { asked: t.items.length, unread: t.unread }]));
    },
    // I connected (every member online then), or a member did: what was held for it goes now.
    connected(ids) {
      const t = now();
      for (const id of ids) {
        helloAt.set(id, t);
        if (id === link.you()) continue;
        for (const it of outOf(id)) delete it.sentAt;
        flush(id);
        const thread = load().in[id];
        for (const it of thread?.items || []) if (it.held && it.state !== 'pending') reply(id, it);
      }
      save();
      pump();
    },
    // The other app is gone: what was on its way waits again.
    away(id) {
      if (!url) return;
      const items = load().out[id] || [];
      if (!items.some(it => it.sentAt)) return;
      for (const it of items) delete it.sentAt;
      changed('out', id);
    },
    received(msg) {
      if (!url) return;
      if (msg.type === 'ask') return gotAsk(msg);
      if (msg.type === 'answer') return gotAnswer(msg);
      if (typeof msg.id !== 'string') return;
      if (msg.type === 'undelivered') {
        // Held again at this end until the other app is back (6.5).
        for (const [member, items] of Object.entries(load().out)) {
          const it = items.find(x => x.id === msg.id && x.sentAt);
          if (it && msg.about !== 'answer') { delete it.sentAt; changed('out', member); }
        }
        for (const thread of Object.values(load().in)) {
          const it = thread.items.find(x => x.id === msg.id && x.state !== 'pending');
          if (it && msg.about === 'answer') { it.held = true; save(); }
        }
        return;
      }
      if (msg.type === 'error') {
        // The office server refused a question of mine: its sentence, in the thread.
        for (const [member, items] of Object.entries(load().out)) {
          const it = items.find(x => x.id === msg.id && open(x));
          if (!it) continue;
          delete it.sentAt;
          Object.assign(it, { state: 'refused', refused: cleanLine(msg.code, 40) || 'refused', message: cleanLine(msg.message, 300) || 'The office refused it.', aAt: new Date(now()).toISOString() });
          changed('out', member);
        }
      }
    },
    // Now and then: a sent question nobody answered, and one that waited too long.
    tick() {
      if (!url || !store) return;
      for (const [member, items] of Object.entries(store.out)) {
        let touched = false;
        for (const it of items) {
          if (!open(it)) continue;
          if (it.sentAt && now() - it.sentAt > ANSWER_WAIT_MS) { delete it.sentAt; Object.assign(it, { state: 'refused', refused: 'no-answer', message: SAID['no-answer'] }); touched = true; }
          else if (now() - Date.parse(it.at) > WAITING_DAYS * 86_400_000) { Object.assign(it, { state: 'refused', refused: 'dropped', message: SAID.dropped }); touched = true; }
        }
        if (touched) changed('out', member);
      }
    },
    get answering() { return running; },
  };
}
