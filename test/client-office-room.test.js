// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { WW, DESK, SEATS, RESTS, pickRest, spinSteps, deskLayout, roomView, lookOf, roomShown, bubbleMeta, drawScreen, setRoomState, officeViewSwitched, roomLost, walkTo, soloMember, soloChanged } from '../public/modules/office-room.js';
import { setBillionStatus, setBoardActive, setWaitingItems } from '../public/modules/state.js';
import { PLANT, WH, homePoint, roomPlan, spotPoint } from '../public/modules/office-geometry.js';

// The room (docs/office-spec.md, build card 4). The page's own parts are in
// index.html; these are the ones the room module touches.
const PAGE = `
  <header class="app-topbar"><button id="btn-job-board" aria-pressed="false"></button></header>
  <div class="main">
    <div class="explorer" id="explorer-panel"></div>
    <div id="terminal-panel"><div class="tabs-wrap"><div id="terminal-tabs"></div></div></div>
  </div>
  <nav class="mobile-nav" id="mobile-nav">
    <button data-view="files" aria-current="false"><svg></svg>Projects</button>
    <button data-view="terminal" aria-current="true">Agents</button>
  </nav>`;

const member = (id, name, state, extra = {}) => ({
  id, name, seat: 0, character: 1, online: state !== 'away', lastSeen: '2026-01-05T18:40:00Z',
  status: { line: extra.line || 'Idle', by: extra.by || 'server', state, workers: extra.workers || 0, at: extra.at || null },
});
const office = (members, extra = {}) => ({ type: 'office-state', joined: true, connection: 'online', you: 'me', name: 'Sam', members, ...extra });
// A small seeded random (mulberry32), so a test of random draws is the same everywhere.
const seeded = (a) => () => {
  a = (a + 0x6D2B79F5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const desk = (name) => [...document.querySelectorAll('.or-desk')].find(d => d.querySelector('.or-plate-name').textContent.startsWith(name));

beforeEach(() => {
  document.body.className = '';
  document.body.innerHTML = PAGE;
  document.body.dataset.view = 'terminal';
  localStorage.clear();
  window.innerWidth = 1440;
});
afterEach(() => {
  setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('where the desks stand', () => {
  it('one to three members are one row; up to six sit three across with planters between', () => {
    expect(deskLayout(1)).toMatchObject({ cols: 1, planters: [] });
    expect(deskLayout(3).cols).toBe(3);
    expect(new Set(deskLayout(3).desks.map(d => d.y)).size).toBe(1);
    const six = deskLayout(6);
    expect(six.cols).toBe(3);
    expect(six.planters).toHaveLength(4);
    expect(new Set(six.desks.map(d => d.y)).size).toBe(2);
  });

  it('the desks use the width the room has: never touching, and a planter in every gap that holds one', () => {
    for (let n = 2; n <= SEATS; n++) {
      const { cols, gap, desks, planters } = deskLayout(n);
      expect(gap, `${n} members`).toBeGreaterThanOrEqual(20);
      expect(desks[0].x, `${n} members: a lane at the end`).toBeGreaterThanOrEqual(112);
      expect(planters.length > 0).toBe(cols < 6);
      for (const p of planters) for (const d of desks) if (d.y === p.y) expect(p.x + PLANT.w <= d.x + 2 || p.x >= d.x + DESK.w - 2).toBe(true);
    }
    expect(deskLayout(6).gap).toBe(170);
    expect(deskLayout(1).gap).toBe(170);      // alone there is floor on both sides: the name plate may use it
  });

  it('twelve sit six across with a little air between them, no planters, inside the picture', () => {
    const twelve = deskLayout(12);
    expect(twelve).toMatchObject({ cols: 6, gap: 20, planters: [] });
    expect(twelve.desks[1].x - twelve.desks[0].x).toBe(DESK.w + 20);
    expect(twelve.desks[0].x).toBeGreaterThan(0);
    expect(twelve.desks[5].x + DESK.w).toBeLessThan(WW);
  });

  it('every count is centred, and a thirteenth member gets no desk', () => {
    for (let n = 1; n <= SEATS; n++) {
      const { desks, cols } = deskLayout(n);
      expect(desks).toHaveLength(n);
      expect(Math.abs(desks[0].x + (desks[cols - 1].x + DESK.w) - WW)).toBeLessThanOrEqual(1);
    }
    expect(deskLayout(13).desks).toHaveLength(12);
  });
});

describe('how big the room is drawn', () => {
  it('is 22% smaller than would fill the area, centred, with floor beside it', () => {
    const v = roomView(1440, 852);
    expect(v.z).toBeCloseTo(0.78 * 1440 / WW, 5);
    expect(v.left).toBeCloseTo((1440 - WW * v.z) / 2, 5);
    expect([v.w, v.h]).toEqual([1440, 852]);
    for (const [w, h] of [[1220, 852], [1700, 1032], [700, 800]]) expect(roomView(w, h).z, `${w}x${h}`).toBeCloseTo(0.78 * Math.max(w / WW, h / 1024), 5);
  });

  it('is all in view down to its bottom edge, which is the area\'s, from 637px high up', () => {
    for (const [w, h] of [[1220, 852], [1440, 852], [1700, 1032], [1920, 1032], [1920, 900], [2560, 1392], [3440, 1392], [1060, 672], [1366, 637], [700, 800], [390, 700], [800, 1400]]) {
      const v = roomView(w, h);
      expect(v.h, `${w}x${h}`).toBeCloseTo(h, 5);
      expect((WH + v.extra) * v.z).toBeCloseTo(h, 5);
      expect(v.extra).toBeGreaterThan(-1e-6);
      expect(v.extra).toBeLessThanOrEqual(1320 - WH);             // the aisle floor room.jpg has for it
    }
  });

  it('a shorter window keeps names fitting their desks and scrolls down to the rest', () => {
    const v = roomView(1366, 577);
    expect(v.z).toBe(0.55);
    expect(v.h).toBeCloseTo(WH * 0.55, 5);
    expect(v.extra).toBeCloseTo(0, 5);
  });

  it('a phone stops at the size where names still fit, and scrolls sideways', () => {
    const v = roomView(390, 700);
    expect(v.z).toBe(0.55);
    expect(v.left).toBe(0);
    expect(v.w).toBeCloseTo(WW * 0.55, 5);
    // Never bigger than what fills the area, however small that is.
    expect(roomView(300, 200).z).toBeCloseTo(300 / WW, 5);
  });

  it('the floor beside the picture reaches both edges, whatever the window\'s shape', () => {
    for (const [w, h] of [[1440, 852], [1262, 680], [390, 700], [700, 800], [2560, 760], [3840, 2000], [3840, 800], [800, 1400]]) {
      const v = roomView(w, h);
      expect(v.left).toBeLessThanOrEqual(1000 * v.z + 1e-6);      // surround.jpg: 500u each side, and it repeats once
    }
  });

  it('draws the desks and the ground round them at that one scale', () => {
    const size = (k, n) => Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => n });
    const had = ['clientWidth', 'clientHeight'].map(k => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]);
    size('clientWidth', 1440); size('clientHeight', 852);
    try {
      setRoomState(office([member('me', 'Sam', 'idle')]));
      const floor = document.querySelector('.or-floor'), v = roomView(1440, 852);
      expect(Number(floor.style.getPropertyValue('--z'))).toBeCloseTo(v.z, 5);
      expect(parseFloat(floor.style.left)).toBeCloseTo(v.left, 3);
      expect(parseFloat(floor.parentElement.style.width)).toBe(1440);
      expect(parseFloat(floor.style.height)).toBe(852);
      // A lounge in each bottom corner of the area, as far from its side as from the other's.
      const [left, right] = [...floor.querySelectorAll('.or-lounge')].map(l => parseFloat(l.style.left) + v.left);
      expect(left).toBeCloseTo(13 * v.z, 3);
      expect(right + 368 * v.z).toBeCloseTo(1440 - 13 * v.z, 3);
      // The solo card ends above the meeting room (its top is y 793).
      expect(852 - parseFloat(document.querySelector('.or-solo').style.bottom)).toBeLessThan((793 + v.extra) * v.z);
    } finally {
      for (const [k, d] of had) { if (d) Object.defineProperty(HTMLElement.prototype, k, d); else delete HTMLElement.prototype[k]; }
    }
  });
});

describe('visitors\' names at a desk', () => {
  // Where each tag may reach, in u from the desk's left edge, read from the stylesheet.
  const css = readFileSync(join(__dirname, '..', 'public', 'office-room.css'), 'utf8');
  const span = (at, spot) => {
    const rule = css.split('\n').find(l => l.startsWith(`.or-tag[data-at="${at}"]`));
    const x = spotPoint({ x: 0, y: 0 }, spot).x, width = Number(/max-width: calc\((\d+)px/.exec(rule)[1]);
    const right = /-100% \+ (\d+)px/.exec(rule), left = /calc\(-(\d+)px/.exec(rule);
    return right ? [x + Number(right[1]) - width, x + Number(right[1])] : [x - Number(left[1]), x - Number(left[1]) + width];
  };

  it('stay inside the desk\'s width, the two on a line clear of each other, and wide enough to read in a small room', () => {
    for (const [l, r] of [[span('left', 1), span('right', 0)], [span('behind-l', 2), span('behind-r', 3)]]) {
      expect(l[0]).toBeGreaterThanOrEqual(0);
      expect(l[1]).toBeLessThanOrEqual(r[0]);
      expect(r[1]).toBeLessThanOrEqual(DESK.w);
      for (const [a, b] of [l, r]) expect((b - a) * 0.55).toBeGreaterThanOrEqual(45);
    }
  });
});

describe('what a desk shows', () => {
  it('reads the four looks off a member', () => {
    expect(lookOf(member('a', 'A', 'working'))).toBe('working');
    expect(lookOf(member('a', 'A', 'waiting'))).toBe('waiting');
    expect(lookOf(member('a', 'A', 'idle'))).toBe('idle');
    expect(lookOf(member('a', 'A', 'away'))).toBe('away');
    expect(lookOf({ ...member('a', 'A', 'working'), online: false })).toBe('away');
    expect(lookOf({ id: 'a', name: 'A', online: true, status: { state: 'dancing' } })).toBe('idle');
  });

  it('says under the status who wrote it, how long ago and how many workers run', () => {
    const now = Date.parse('2026-01-05T12:10:00Z');
    expect(bubbleMeta(member('a', 'A', 'working', { by: 'agent', at: '2026-01-05T12:06:00Z', workers: 3 }), now)).toBe('Set by the agent 4 min ago · 3 workers running');
    expect(bubbleMeta(member('a', 'A', 'working', { by: 'agent', at: '2026-01-05T12:09:50Z', workers: 1 }), now)).toBe('Set by the agent just now · 1 worker running');
    expect(bubbleMeta(member('a', 'A', 'idle'), now)).toBe('');           // a line the server filled in: nothing under it
    expect(bubbleMeta(member('a', 'A', 'working', { workers: 2 }), now)).toBe('2 workers running');
    expect(bubbleMeta(member('a', 'A', 'working', { line: '2 workers running', workers: 2 }), now)).toBe('');
    expect(bubbleMeta(member('a', 'A', 'away', { workers: 2 }), now)).toBe('Its app is not connected');
  });

  it('draws a different screen for each state, and holds still for reduced motion', () => {
    const draw = (look, now, still) => {
      const calls = [];
      drawScreen({ set fillStyle(v) { calls.push(v); }, fillRect: (...a) => calls.push(a.join()) }, look, now, still);
      return calls.join('|');
    };
    const looks = ['working', 'waiting', 'idle', 'away'].map(l => draw(l, 0));
    expect(new Set(looks).size).toBe(4);
    expect(draw('working', 0)).not.toBe(draw('working', 400));      // the code scrolls
    expect(draw('working', 0, true)).toBe(draw('working', 4000, true));
    expect(draw('waiting', 0, true)).toBe(draw('waiting', 800, true));
    expect(draw('away', 0)).toBe(draw('away', 5000));               // off
  });
});

describe('the solo room (no office yet)', () => {
  const solo = { type: 'office-state', joined: false, allowed: true, connection: 'off', url: null, you: null, members: [] };
  afterEach(() => { setBillionStatus(null); setWaitingItems([]); });

  it('my own Agent007 in its real state, from this app alone', () => {
    expect(soloMember(null, []).status.state).toBe('idle');
    expect(soloMember({ running: true, working: true, text: 'Reviewing PR 12', workers: 2 }, []).status).toMatchObject({ state: 'working', line: 'Reviewing PR 12', workers: 2 });
    expect(soloMember({ running: true, question: { type: 'permission' } }, []).status.state).toBe('waiting');
    expect(soloMember({ running: true }, [{ status: 'open' }]).status.state).toBe('waiting');
    expect(soloMember({ running: false, working: true }, []).status.state).toBe('idle');
  });

  it('is the room with one desk, mine, and the two ways in; it asks no server anything', () => {
    globalThis.fetch = vi.fn();
    setRoomState(solo);
    expect(document.body.classList.contains('in-office')).toBe(true);
    expect(document.querySelectorAll('.or-desk')).toHaveLength(1);
    const mine = document.querySelector('.or-desk');
    expect(mine.querySelector('.or-plate-name').textContent).toBe('Agent007 (you)');
    expect(mine.querySelector('button')).toBeNull();          // no office to keep a name in: no rename
    expect(mine.getAttribute('role')).toBe('button');
    expect(mine.getAttribute('aria-label')).toMatch(/^Agent007 \(you\): Idle\./);
    const card = document.querySelector('.or-solo');
    expect(card.hidden).toBe(false);
    expect(card.getAttribute('aria-labelledby')).toBe('or-solo-title');
    expect([...card.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Invite teammates', 'Join my team']);
    // The phone bar keeps Projects: there is no Teammates list to show.
    expect([...document.querySelectorAll('#mobile-nav button')].map(b => b.textContent)).toEqual(['Projects', 'Office', 'Agents']);

    // Its state follows this app's own.
    setBillionStatus({ running: true, working: true, text: 'Shipping', workers: 1 });
    soloChanged();
    expect(document.querySelector('.or-desk').classList.contains('is-working')).toBe(true);

    // Walking: arrow keys and Enter on my desk, and none of it goes anywhere.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.querySelector('.or-walker.is-me')).not.toBeNull();
    vi.useFakeTimers();
    vi.advanceTimersByTime(2000);
    soloChanged();
    expect(document.querySelector('.or-walker.is-me')).not.toBeNull();     // no office sends it home
    expect(fetch).not.toHaveBeenCalled();

    // Joining makes it the joined room, built again.
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'idle')]));
    expect(document.querySelector('.or-solo').hidden).toBe(true);
    expect(document.querySelectorAll('.or-desk')).toHaveLength(2);
    expect([...document.querySelectorAll('#mobile-nav button')].map(b => b.textContent)).toEqual(['Team', 'Office', 'Agents']);
  });

  it('with user accounts on there is no room at all', () => {
    const before = document.body.innerHTML;
    setRoomState({ ...solo, allowed: false });
    expect(document.body.innerHTML).toBe(before);
  });
});

describe('when the room is the main area', () => {
  it('only while connected, or for 10 seconds after the office stops answering', () => {
    expect(roomShown(null)).toBe(false);
    expect(roomShown({ joined: false, connection: 'off' })).toBe(false);
    expect(roomShown({ joined: false, allowed: false, connection: 'off' })).toBe(false);     // user accounts on
    expect(roomShown({ joined: false, allowed: true, connection: 'off' })).toBe(true);       // the solo room
    expect(roomShown({ joined: true, connection: 'online' })).toBe(true);
    expect(roomShown({ joined: true, connection: 'out' }, 0)).toBe(false);
    expect(roomShown({ joined: true, connection: 'stopped' }, 0)).toBe(false);
    expect(roomShown({ joined: true, connection: 'retrying' })).toBe(false);       // never seen connected: nothing to keep
    expect(roomShown({ joined: true, connection: 'retrying' }, 9_000)).toBe(true);
    expect(roomShown({ joined: true, connection: 'retrying' }, 10_000)).toBe(false);
  });

  it('with no office the page is left exactly as it was', () => {
    const before = document.body.innerHTML;
    setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
    setRoomState({ type: 'office-state', joined: true, connection: 'out', members: [] });
    setRoomState({ type: 'office-state', joined: true, connection: 'connecting', members: [] });
    expect(document.body.innerHTML).toBe(before);
    expect(document.body.className).toBe('');
  });

  it('connected: the room before the terminal panel, My Agent first in the top bar, Office in the phone bar', () => {
    setRoomState(office([member('me', 'Sam', 'working'), member('b', 'Mara', 'idle')]));
    expect(document.body.classList.contains('in-office')).toBe(true);
    expect(document.getElementById('office-room').nextElementSibling.id).toBe('terminal-panel');
    expect(document.getElementById('btn-my-agent').nextElementSibling.id).toBe('btn-job-board');
    expect([...document.querySelectorAll('#mobile-nav button')].map(b => b.textContent)).toEqual(['Team', 'Office', 'Agents']);
    expect(document.querySelectorAll('.or-desk')).toHaveLength(2);
  });

  it('stepping out puts the page back as it was', () => {
    const before = document.body.innerHTML;
    setRoomState(office([member('me', 'Sam', 'working')]));
    document.body.dataset.view = 'office';
    setRoomState(office([], { connection: 'out', out: true }));
    expect(document.body.innerHTML).toBe(before);
    expect(document.body.className).toBe('');
    expect(document.body.dataset.view).toBe('terminal');
  });

  it('unreachable: the room stays as last heard for 10 seconds, then gives way, and returns when the office answers', () => {
    vi.useFakeTimers();
    const members = [member('me', 'Sam', 'working'), member('b', 'Mara', 'idle')];
    setRoomState(office(members));
    setRoomState(office([], { connection: 'retrying' }));
    expect(document.querySelectorAll('.or-desk')).toHaveLength(2);
    vi.advanceTimersByTime(9_000);
    setRoomState(office([], { connection: 'connecting' }));     // a retry does not start the 10 seconds over
    expect(document.getElementById('office-room')).not.toBeNull();
    vi.advanceTimersByTime(1_100);
    expect(document.getElementById('office-room')).toBeNull();
    expect(document.body.classList.contains('in-office')).toBe(false);
    setRoomState(office([], { connection: 'retrying' }));
    expect(document.getElementById('office-room')).toBeNull();
    setRoomState(office(members));
    expect(document.querySelectorAll('.or-desk')).toHaveLength(2);
  });
  it('the page losing its own app counts as the office not answering', () => {
    vi.useFakeTimers();
    setRoomState(office([member('me', 'Sam', 'working')]));
    roomLost();
    expect(document.getElementById('office-room')).not.toBeNull();
    vi.advanceTimersByTime(10_100);
    expect(document.getElementById('office-room')).toBeNull();
  });
});

describe('desks and people', () => {
  it('my desk has the rug and "(you)"; each state has its pose', () => {
    setRoomState(office([
      member('me', 'Sam', 'working'), member('b', 'Mara', 'waiting'), member('c', 'Aiko', 'idle'), member('d', 'Jonas', 'away'),
    ]));
    const mine = desk('Sam');
    expect(mine.classList.contains('is-you')).toBe(true);
    expect(mine.querySelector('.or-plate-name').textContent).toBe('Sam (you)');
    expect(mine.querySelector('.or-rug')).not.toBeNull();
    expect(desk('Mara').querySelector('.or-rug')).toBeNull();
    expect(desk('Mara').querySelector('.or-dots')).not.toBeNull();
    expect(mine.querySelector('.or-dots')).toBeNull();
    // Away: still at its desk, asleep. Never an empty chair.
    const away = desk('Jonas');
    expect(away.classList.contains('is-away')).toBe(true);
    expect(away.querySelector('.or-person')).not.toBeNull();
    expect(away.querySelector('.or-zz')).not.toBeNull();
    // We see the room from behind the chairs: working or away, the agent is seen from behind with the chair's back over it.
    const order = (d) => [...d.children].map(n => n.className).filter(c => /or-chair|or-d\b|or-person/.test(c)).map(c => c.replace('or-furn ', ''));
    for (const name of ['Sam', 'Jonas']) expect(order(desk(name))).toEqual(['or-d', 'or-person', 'or-chair']);
    // Waiting or idle, it has turned its chair round to face the room: one sprite of both, on the front view;
    // the plain chair is kept under it for when the agent walks off.
    for (const name of ['Mara', 'Aiko']) {
      expect(order(desk(name))).toEqual(['or-d', 'or-chair is-spare', 'or-person or-seat']);
      expect(desk(name).querySelector('.or-seat').style.backgroundImage).toMatch(/seat_\d\.png/);
    }
    expect(desk('Sam').querySelector('.or-person').style.backgroundImage).toMatch(/person_\d\.png/);
    // Waiting looks straight at us; idle rests on a direction of its own.
    expect(desk('Mara').querySelector('.or-seat').style.getPropertyValue('--rest')).toBe('4');
    expect(RESTS.map(String)).toContain(desk('Aiko').querySelector('.or-seat').style.getPropertyValue('--rest'));
  });

  it('an idle agent rests facing a direction of its own; a waiting one always faces the room', () => {
    // Seeded, so the draws are the same on every machine.
    vi.spyOn(Math, 'random').mockImplementation(seeded(7));
    const rest = (name) => desk(name).querySelector('.or-seat').style.getPropertyValue('--rest');
    const names = ['Sam', 'Mara', 'Aiko', 'Jonas', 'Lena', 'Theo'];
    const seen = new Set();
    for (let round = 0; round < 8; round++) {
      // Each round a new office, so every desk is built afresh and draws again.
      setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
      setRoomState(office(names.map((n, i) => ({ ...member(i ? `m${i}` : 'me', n, i === 3 ? 'waiting' : 'idle'), seat: i }))));
      expect(rest('Jonas')).toBe('4');
      const rests = names.filter(n => n !== 'Jonas').map(rest);
      // Never the front view: that is how a waiting agent sits.
      for (const r of rests) { expect(RESTS.map(String)).toContain(r); expect(r).not.toBe('4'); seen.add(r); }
      // Neighbours in a row of three (Sam Mara Aiko / Jonas Lena Theo) never share one.
      expect(rest('Sam')).not.toBe(rest('Mara'));
      expect(rest('Mara')).not.toBe(rest('Aiko'));
      expect(rest('Lena')).not.toBe(rest('Theo'));
    }
    expect(seen.size).toBeGreaterThan(3);                     // it varies, not all facing one way
  });

  it('a status arriving keeps an idle agent where it rests', () => {
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'idle')]));
    const before = desk('Mara').querySelector('.or-seat').style.getPropertyValue('--rest');
    setRoomState(office([member('me', 'Sam', 'idle'), { ...member('b', 'Mara', 'idle', { line: 'Resting', by: 'agent' }), name: 'Mara B' }]));
    expect(desk('Mara B').querySelector('.or-seat').style.getPropertyValue('--rest')).toBe(before);
  });

  it('pickRest: a new direction, none of the neighbours\' while there is a choice', () => {
    expect(RESTS).not.toContain(4);                          // the front view is waiting's alone
    const r = seeded(11), seen = new Set();
    for (let k = 0; k < 50; k++) {
      const got = pickRest([1, 2, 3], 5, r);
      expect([0, 6, 7]).toContain(got);
      seen.add(got);
    }
    expect(seen.size).toBe(3);                               // it varies over every free one
    expect(pickRest([], null, () => 0)).toBe(0);
    expect(pickRest([], null, () => 0.9999)).toBe(7);
    for (let k = 0; k < 8; k++) expect(pickRest([], null, () => k / 8)).not.toBe(4);
    // Every other direction taken: it still moves, onto a neighbour's.
    expect(pickRest([0, 1, 2, 3, 6, 7], 5, () => 0)).toBe(0);
    expect(pickRest([0, 1, 2, 3, 6, 7], 5, () => 0.9999)).toBe(7);
  });

  it('spinSteps: clockwise to the new rest, never a nudge of under three cells', () => {
    expect(spinSteps(4, 7)).toBe(3);
    expect(spinSteps(6, 1)).toBe(3);
    expect(spinSteps(4, 5)).toBe(9);
    expect(spinSteps(4, 2)).toBe(6);
    expect(spinSteps(4, 2, true)).toBe(14);
    for (let f = 0; f < 8; f++) for (let t = 0; t < 8; t++) if (f !== t) expect((f + spinSteps(f, t)) % 8).toBe(t);
  });

  it('every look has one shadow, under the castors where the chair is in use', () => {
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'working'), member('c', 'Aiko', 'waiting')]));
    const shade = (name) => [...desk(name).querySelectorAll('.or-shade')].map(n => n.style.top);
    expect(shade('Sam')).toHaveLength(1);
    expect(shade('Sam')).toEqual(shade('Mara'));
    expect(shade('Aiko')).toEqual(shade('Mara'));
  });

  it('idle chairs spin now and then, each desk on its own time; working and waiting ones never', () => {
    vi.useFakeTimers();
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'idle'), member('c', 'Aiko', 'waiting'), member('d', 'Jonas', 'working')]));
    const seat = (name) => desk(name).querySelector('.or-person');
    const spinning = (name) => seat(name).classList.contains('is-spinning');
    expect(spinning('Sam') || spinning('Mara')).toBe(false);
    vi.advanceTimersByTime(15_000);                          // the first turn comes within 15 s
    for (const name of ['Sam', 'Mara']) {
      expect(spinning(name)).toBe(true);
      const prop = (p) => Number(parseInt(seat(name).style.getPropertyValue(p), 10));
      const turn = prop('--spin') * 8 / prop('--steps');
      expect(turn).toBeGreaterThanOrEqual(1499);             // slow to medium, never fast
      expect(turn).toBeLessThanOrEqual(4001);
      expect(prop('--steps')).toBeGreaterThanOrEqual(3);
      // It ends on a new direction, where the turns from its old one come to.
      expect(prop('--rest')).not.toBe(prop('--from'));
      expect((prop('--from') + prop('--steps')) % 8).toBe(prop('--rest'));
    }
    expect(spinning('Aiko') || spinning('Jonas')).toBe(false);
    expect(seat('Aiko').style.getPropertyValue('--rest')).toBe('4');
    // At the end of its turns it rests where it came to, then goes again after a pause of 3 to 20 s.
    const rested = seat('Sam').style.getPropertyValue('--rest');
    seat('Sam').dispatchEvent(new Event('animationend'));
    expect(spinning('Sam')).toBe(false);
    expect(seat('Sam').style.getPropertyValue('--rest')).toBe(rested);
    vi.advanceTimersByTime(2_900);
    expect(spinning('Sam')).toBe(false);
    vi.advanceTimersByTime(17_200);
    expect(spinning('Sam')).toBe(true);
    expect(seat('Sam').style.getPropertyValue('--from')).toBe(rested);
    expect(seat('Sam').style.getPropertyValue('--rest')).not.toBe(rested);
  });

  it('on a phone, no idle chair spins while another view covers the room; back on it, each draws a new wait', () => {
    vi.useFakeTimers();
    window.innerWidth = 390;
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'idle')]));
    document.body.dataset.view = 'terminal';
    document.dispatchEvent(new Event('view-shown'));
    vi.advanceTimersByTime(60_000);
    const seats = [...document.querySelectorAll('.or-seat')];
    expect(seats.some(s => s.classList.contains('is-spinning'))).toBe(false);
    document.body.dataset.view = 'office';
    document.dispatchEvent(new Event('view-shown'));
    expect(seats.some(s => s.classList.contains('is-spinning'))).toBe(false);      // a fresh wait, not all at once
    vi.advanceTimersByTime(15_000);
    expect(seats.every(s => s.classList.contains('is-spinning'))).toBe(true);
  });

  it('no idle chair spins while the tab is hidden or motion is reduced', () => {
    vi.useFakeTimers();
    setRoomState(office([member('me', 'Sam', 'idle')]));
    const seat = desk('Sam').querySelector('.or-person');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(60_000);
    expect(seat.classList.contains('is-spinning')).toBe(false);
    delete document.hidden;
    window.matchMedia = () => ({ matches: true, addEventListener() {} });
    try {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(60_000);
      expect(seat.classList.contains('is-spinning')).toBe(false);
    } finally { delete window.matchMedia; }
  });

  it('a name or a status line with markup in it stays text', () => {
    const evil = '<img src=x onerror=alert(1)>';
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', evil, 'working', { by: 'agent', line: `<b>${evil}</b>` })]));
    expect(document.querySelector('.or-desk img[src="x"]')).toBeNull();
    expect(document.querySelector('.or-desk b:not(.or-zz b)')).toBeNull();
    const d = desk('<img');
    expect(d.querySelector('.or-plate-name').textContent).toBe(evil);
    expect(d.querySelector('.or-bubble-full').textContent).toBe(`<b>${evil}</b>`);
    expect(d.getAttribute('aria-label')).toContain(evil);
  });

  it('a character the office did not send as 0 to 5 falls back to the first sheet', () => {
    setRoomState(office([{ ...member('me', 'Sam', 'idle'), character: '0.png); background: url(//evil' }]));
    expect(desk('Sam').querySelector('.or-person').style.backgroundImage).toContain('seat_0.png');
  });

  it('nothing is written over a head: the status is in the bubble, with the workers as dots on the plate', () => {
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'working', { by: 'agent', line: 'Rebasing billing-export', workers: 7 })]));
    const d = desk('Mara');
    expect(d.querySelector('.or-bubble-full').textContent).toBe('Rebasing billing-export');
    expect(d.querySelector('.or-bubble').getAttribute('aria-hidden')).toBe('true');
    expect(d.getAttribute('aria-label')).toBe('Mara: Working. Rebasing billing-export Enter walks your agent to this desk.');
    expect(d.getAttribute('role')).toBe('button');
    expect(desk('Sam').getAttribute('aria-label')).toBe('Sam (you): Idle. Your desk: Enter walks your agent back to it.');
    expect(d.querySelectorAll('.or-pips i')).toHaveLength(5);
    expect(d.querySelector('.or-plate').tagName).toBe('SPAN');           // the desk itself is what is clicked
    expect(desk('Sam').querySelector('.or-plate').tagName).toBe('BUTTON'); // mine renames in place
  });

  it('a status arriving keeps the desk node; a changed state swaps it', () => {
    const me = member('me', 'Sam', 'idle');
    setRoomState(office([me, member('b', 'Mara', 'working', { by: 'agent', line: 'One' })]));
    const before = desk('Mara');
    setRoomState(office([me, member('b', 'Mara', 'working', { by: 'agent', line: 'Two' })]));
    expect(desk('Mara')).toBe(before);
    expect(before.querySelector('.or-bubble-full').textContent).toBe('Two');
    setRoomState(office([me, member('b', 'Mara', 'away')]));
    expect(desk('Mara')).not.toBe(before);
    expect(document.querySelectorAll('.or-desk')).toHaveLength(2);
    setRoomState(office([me]));
    expect(document.querySelectorAll('.or-desk')).toHaveLength(1);
  });
});

// Walking and visiting (build card 5, spec 3.5 and 4). Reduced motion, so a
// walk is over at once; the walk itself runs on real servers in the PR.
describe('walking', () => {
  const seated = (m, seat, position) => ({ ...m, seat, position: position || { desk: m.id } });
  const three = (over = {}) => [
    seated(member('me', 'Sam', 'idle'), 0, over.me), seated(member('b', 'Mara', 'working', { by: 'agent', line: 'Rebasing billing-export' }), 1, over.b),
    seated(member('c', 'Aiko', 'idle'), 2, over.c),
  ];
  const plan = roomPlan(3), home = homePoint(plan.desks[0]);
  let clock = Date.now();
  const keydown = (key, target = document.body, init = {}) => {
    const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(e);
    return e;
  };
  const keyup = (key, target = document.body) => target.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
  // One tap, and time for the cell it walks.
  const press = (key, target, init) => {
    const e = keydown(key, target, init);
    keyup(key, target);
    vi.advanceTimersByTime(160);
    return e;
  };
  // A walker's name is its own node, right after the figure: names are a layer over every figure.
  const walker = (tag) => [...document.querySelectorAll('.or-tag')].find(t => t.textContent === tag)?.previousElementSibling;
  // Feet, in the picture's own units, from where the walker is drawn.
  const feet = (tag) => { const w = walker(tag); return w ? [Number(w.style.getPropertyValue('--x')), Number(w.style.getPropertyValue('--y'))] : null; };
  const sent = () => fetch.mock.calls.filter(c => c[0] === '/api/office/move').map(c => JSON.parse(c[1].body));
  const visiting = () => (document.body.classList.contains('office-visit-open') ? document.querySelector('#office-visit .ov-name').textContent : null);
  const mineOut = () => document.body.classList.contains('office-panel-open');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    vi.setSystemTime(clock += 60000);      // the module remembers when it last sent
    window.matchMedia = () => ({ matches: true, addEventListener() {} });
    globalThis.fetch = vi.fn(async () => ({ json: async () => ({ ok: true }) }));
  });
  afterEach(() => { delete window.matchMedia; });

  it('every member sees the same room: desks in seat order, whoever is looking', () => {
    const [sam, mara, aiko] = three();
    setRoomState(office([mara, sam, aiko], { you: 'b' }));      // the app sends its own member first
    expect([...document.querySelectorAll('.or-desk')].map(d => d.querySelector('.or-plate-name').textContent)).toEqual(['Sam', 'Mara (you)', 'Aiko']);
  });

  it('the arrow keys walk my agent a cell at a time and tell the office; my chair is empty meanwhile', () => {
    setRoomState(office(three()));
    expect(document.querySelector('.or-walker')).toBeNull();
    const e = press('ArrowDown');
    expect(e.defaultPrevented).toBe(true);                       // the page does not scroll with them
    expect(feet('You')).toEqual([home.x, home.y + 32]);
    expect(walker('You').classList.contains('is-me')).toBe(true);
    expect(desk('Sam').classList.contains('is-empty')).toBe(true);
    press('ArrowLeft');
    expect(feet('You')).toEqual([home.x - 32, home.y + 32]);
    vi.advanceTimersByTime(250);
    expect(sent().at(-1)).toEqual({ cell: [home.x - 32, home.y + 32] });
  });

  it('desks block: the agent turns to face that way and stays', () => {
    setRoomState(office(three()));
    for (const k of ['ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp']) press(k);
    const beside = feet('You');
    expect(beside).toEqual([home.x - 96, home.y - 32]);         // beside my own seat: at nobody's desk
    expect(visiting()).toBe(null);
    expect(mineOut()).toBe(false);
    press('ArrowUp');                                            // my desk
    expect(feet('You')).toEqual(beside);
  });

  it('are ignored in a text field, in a terminal, with Cmd, Ctrl or Alt, on a phone and while the office is not answering', () => {
    setRoomState(office(three()));
    const input = document.body.appendChild(document.createElement('input'));
    const term = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'xterm' }));
    expect(press('ArrowDown', input).defaultPrevented).toBe(false);
    press('ArrowDown', term);
    for (const mod of ['metaKey', 'ctrlKey', 'altKey']) press('ArrowDown', document.body, { [mod]: true });
    window.innerWidth = 390;
    press('ArrowDown');
    window.innerWidth = 1440;
    setRoomState(office(three(), { connection: 'retrying' }));
    press('ArrowDown');
    expect(document.querySelector('.or-walker')).toBeNull();
    expect(sent()).toEqual([]);
  });

  it('stepping into a teammate\'s standing area opens that teammate\'s panel; the first step out closes it', () => {
    setRoomState(office(three()));
    press('ArrowDown');
    for (let i = 0; i < 11; i++) press('ArrowRight');
    expect(visiting()).toBe(null);                               // the aisle runs under the areas
    press('ArrowUp');                                            // behind Mara's chair
    expect(visiting()).toBe('Mara');
    expect(desk('Mara').classList.contains('is-target')).toBe(true);
    const panel = document.getElementById('office-visit');
    // Name and status line, and the Chat page: my thread with her agent, and a box to ask in.
    expect(panel.querySelector('.billion-status').dataset.mood).toBe('busy');
    expect(panel.querySelector('.billion-status-text').textContent).toBe('Rebasing billing-export');
    expect(panel.querySelector('.ask-dir').textContent).toBe('You ask Mara’s agent. Your questions, its answers. Mara can read this thread.');
    expect(panel.querySelector('textarea').placeholder).toBe('Ask Mara’s agent a question');
    // One page, so no tab row to show: nothing that does not work yet.
    expect(panel.querySelector('.ov-tabs').hidden).toBe(true);
    expect([...panel.querySelectorAll('.ov-tabs [role="tab"]')].map(b => b.textContent)).toEqual(['Chat']);
    expect(document.activeElement).not.toBe(panel.querySelector('textarea'));     // the arrow keys still walk
    expect(panel.getAttribute('aria-label')).toBe('Mara’s agent');
    const stood = feet('You');
    press('ArrowUp');                                            // her chair blocks
    expect(feet('You')).toEqual(stood);
    // Closing it leaves me standing there, and a step inside the area leaves it closed.
    panel.querySelector('.ov-close').click();
    expect(visiting()).toBe(null);
    expect(feet('You')).toEqual(stood);
    press('ArrowRight');
    expect(visiting()).toBe(null);
    press('ArrowDown');                                          // out, and back in: it opens again
    press('ArrowUp');
    expect(visiting()).toBe('Mara');
    press('ArrowDown');
    expect(visiting()).toBe(null);
    expect(desk('Mara').classList.contains('is-target')).toBe(false);
  });

  it('my own chair does not block me: stepping into it sits me down and opens my panel, getting up closes it', () => {
    setRoomState(office(three()));
    for (const k of ['ArrowDown', 'ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp']) press(k);
    expect(feet('You')).toEqual([home.x - 64, home.y - 32]);     // left of my seat
    press('ArrowRight');
    expect(document.querySelector('.or-walker')).toBeNull();
    expect(desk('Sam').classList.contains('is-empty')).toBe(false);
    expect(mineOut()).toBe(true);
    expect(localStorage.getItem('agent007-office-panel')).toBe(null);      // arriving is not the remembered choice
    vi.advanceTimersByTime(250);
    expect(sent().at(-1)).toEqual({ desk: 'me' });
    press('ArrowDown');
    expect(mineOut()).toBe(false);
    // Pulled out with "My Agent", it stays while I walk.
    document.getElementById('btn-my-agent').click();
    press('ArrowDown');
    press('ArrowUp');
    expect(mineOut()).toBe(true);
  });

  describe('a held arrow', () => {
    const DOWN = home.y + 32;
    // With motion on. Standing in the aisle under my desk, from where the way right is clear past every chair.
    const inAisle = (over) => {
      window.matchMedia = () => ({ matches: false, addEventListener() {} });
      setRoomState(office(three(over)));
      press('ArrowDown');
      vi.advanceTimersByTime(300);
      expect(feet('You')).toEqual([home.x, DOWN]);
    };
    const cells = () => Math.round((feet('You')[0] - home.x) / 32 * 1000) / 1000;
    const frames = (ms) => { const at = []; for (let t = 0; t < ms; t += 16) { vi.advanceTimersByTime(16); at.push(feet('You')[0]); } return at; };
    const settle = () => { vi.advanceTimersByTime(300); return cells(); };

    it('walks from keydown to keyup at one speed, with no stop between cells, whatever the system repeats', () => {
      inAisle();
      keydown('ArrowRight');
      const at = frames(1600), steps = at.slice(1).map((x, i) => x - at[i]);
      expect(at[0]).toBeGreaterThan(home.x);                     // from the first frame
      expect(Math.min(...steps)).toBeGreaterThan(3.8);           // 16ms of 256u a second is 4.1u
      expect(Math.max(...steps)).toBeLessThan(4.4);
      expect(cells()).toBeGreaterThan(12.5);                     // about 8 cells a second
      expect(cells()).toBeLessThan(13.1);
      // The system's own repeats change nothing, and are still kept from scrolling the page.
      const e = keydown('ArrowRight', document.body, { repeat: true });
      expect(e.defaultPrevented).toBe(true);
      keyup('ArrowRight');
      expect(settle()).toBe(13);                                 // let go, it ends the cell it is on
      expect(settle()).toBe(13);
    });

    it('a tap is one cell, even over before the cell is, and one during a cell gets its own after it', () => {
      inAisle();
      keydown('ArrowRight'); vi.advanceTimersByTime(30); keyup('ArrowRight');
      expect(settle()).toBe(1);
      keydown('ArrowRight'); keyup('ArrowRight'); vi.advanceTimersByTime(50);
      keydown('ArrowRight'); keyup('ArrowRight');
      expect(settle()).toBe(3);
    });

    it('two arrows: the latest one, never both at once, and back to the other when it is let go', () => {
      inAisle();
      keydown('ArrowRight'); vi.advanceTimersByTime(300);
      keydown('ArrowDown');
      let was = feet('You'), turned = false;
      for (let t = 0; t < 400; t += 16) {
        vi.advanceTimersByTime(16);
        const now = feet('You');
        expect(Math.abs(now[0] - was[0]) < 1e-6 || Math.abs(now[1] - was[1]) < 1e-6 || !turned).toBe(true);
        turned ||= now[1] > DOWN;
        was = now;
      }
      expect(turned).toBe(true);
      const x = feet('You')[0];
      expect((x - home.x) % 32).toBe(0);                         // it turned on a cell
      keyup('ArrowDown');
      vi.advanceTimersByTime(400);
      expect(feet('You')[0]).toBeGreaterThan(x + 32);
      keyup('ArrowRight');
      const y = settle() && feet('You')[1];
      vi.advanceTimersByTime(500);
      expect(feet('You')[1]).toBe(y);
    });

    it.each([
      ['the window loses the keyboard', () => window.dispatchEvent(new Event('blur'))],
      ['the tab is hidden', () => { const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true); document.dispatchEvent(new Event('visibilitychange')); hidden.mockRestore(); }],
      ['the focus goes into a text field', () => document.body.appendChild(document.createElement('input')).focus()],
      ['the focus goes into a terminal', () => { const t = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'xterm', tabIndex: 0 })); t.focus(); }],
      ['the focus goes to a panel\'s edge, which the arrows resize', () => document.querySelector('.office-resize').focus()],
      ['the browser\'s own menu opens', () => document.body.dispatchEvent(new Event('contextmenu', { bubbles: true }))],
      ['something is dragged', () => document.body.dispatchEvent(new Event('dragstart', { bubbles: true }))],
      ['it goes up under another name, with Fn', () => keyup('End')],
      ['it goes up under another name, on the number pad', () => document.body.dispatchEvent(new KeyboardEvent('keyup', { key: '6', code: 'Numpad6', bubbles: true }))],
      ['Cmd goes down', () => keydown('Meta', document.body, { metaKey: true })],
      ['Ctrl goes down', () => keydown('Control', document.body, { ctrlKey: true })],
      ['Alt goes down', () => keydown('Alt', document.body, { altKey: true })],
      ['the office stops answering', () => setRoomState(office(three({ me: { cell: [home.x, DOWN] } }), { connection: 'retrying' }))],
      ['the key goes up inside something that keeps its keys', () => { const d = document.body.appendChild(document.createElement('div')); d.addEventListener('keyup', e => e.stopPropagation()); keyup('ArrowRight', d); }],
    ])('ends on its cell when %s', (_, end) => {
      inAisle();
      keydown('ArrowRight');
      vi.advanceTimersByTime(300);
      end();
      expect(settle()).toBe(3);
      keydown('ArrowRight', document.body, { repeat: true });      // still down: the system goes on saying so
      vi.advanceTimersByTime(500);
      expect(cells()).toBe(3);
    });

    it('leaving the office ends it, and it does not go on when the office is back', () => {
      inAisle();
      keydown('ArrowRight');
      vi.advanceTimersByTime(200);
      setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
      setRoomState(office(three()));
      vi.advanceTimersByTime(500);
      expect(document.querySelector('.or-walker')).toBeNull();
    });

    it('a click on a desk takes over from it, and an arrow takes over from that', () => {
      inAisle();
      keydown('ArrowLeft');
      vi.advanceTimersByTime(60);
      desk('Aiko').click();
      vi.advanceTimersByTime(600);
      const walked = feet('You')[0];
      expect(walked).toBeGreaterThan(home.x);                    // on its way there, with the arrow still down
      keyup('ArrowLeft');
      press('ArrowLeft');
      expect(feet('You')[0]).toBe(Math.round(walked) - 32);
      vi.advanceTimersByTime(3000);
      expect(visiting()).toBe(null);
      desk('Aiko').click();
      vi.advanceTimersByTime(3000);
      expect(visiting()).toBe('Aiko');
    });

    it('what blocks stops it, and the other arrow still down goes on from there', () => {
      inAisle();
      keydown('ArrowRight');
      vi.advanceTimersByTime(600);
      keydown('ArrowUp');                                        // the planter between my desk and Mara's is two cells up
      vi.advanceTimersByTime(1500);
      expect(feet('You')).toEqual([home.x + 160, DOWN - 64]);
      keyup('ArrowUp');
      vi.advanceTimersByTime(200);
      keyup('ArrowRight');
      settle();
      expect(feet('You')).toEqual([home.x + 224, DOWN - 64]);
    });

    it('ends in my own chair, and does not get up on its other side', () => {
      inAisle();
      for (const k of ['ArrowLeft', 'ArrowLeft', 'ArrowUp', 'ArrowUp']) press(k);
      keydown('ArrowRight');
      vi.advanceTimersByTime(1500);
      expect(document.querySelector('.or-walker')).toBeNull();
      expect(mineOut()).toBe(true);
    });

    it('sitting down, the view goes on to clear my desk of the panel that came out', () => {
      const had = ['clientWidth', 'clientHeight', 'offsetWidth'].map(k => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)]);
      const size = { clientWidth: 1440, clientHeight: 852, offsetWidth: 1000 };
      for (const k in size) Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => size[k] });
      try {
        // My desk is the last of the row, at the right: under the panel unless the view moves.
        const row = three();
        row[0].seat = 2; row[2].seat = 0;
        window.matchMedia = () => ({ matches: false, addEventListener() {} });
        setRoomState(office(row));
        for (const k of ['ArrowDown', 'ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowUp', 'ArrowUp']) press(k);      // two cells from my chair: it sits down in mid-walk
        vi.advanceTimersByTime(2000);
        const scroll = vi.spyOn(document.querySelector('.or-scroller'), 'scrollTo');
        keydown('ArrowLeft');
        vi.advanceTimersByTime(3000);
        expect(mineOut()).toBe(true);
        const z = roomView(1440, 852).z, right = (1440 - WW * z) / 2 + (plan.desks[2].x + DESK.w / 2) * z;
        expect(right - (scroll.mock.calls.at(-1)?.[0].left || 0)).toBeLessThan(440);
      } finally {
        for (const [k, d] of had) { if (d) Object.defineProperty(HTMLElement.prototype, k, d); else delete HTMLElement.prototype[k]; }
      }
    });

    it('tells the office at most 5 times a second, and always where it ended', () => {
      inAisle();
      vi.advanceTimersByTime(1000);
      fetch.mockClear();
      keydown('ArrowRight');
      vi.advanceTimersByTime(2000);
      keyup('ArrowRight');
      vi.advanceTimersByTime(500);
      expect(sent().length).toBeGreaterThan(8);
      expect(sent().length).toBeLessThanOrEqual(12);
      for (const s of sent()) expect(s.cell.every(Number.isInteger)).toBe(true);
      expect(sent().at(-1)).toEqual({ cell: feet('You') });
    });

    it('with reduced motion it goes cell by cell, at the same pace, with no slide', () => {
      setRoomState(office(three()));
      press('ArrowDown');
      keydown('ArrowRight');
      for (const x of frames(1000)) expect((x - home.x) % 32).toBe(0);
      expect(cells()).toBeGreaterThanOrEqual(8);
      expect(cells()).toBeLessThanOrEqual(9);
      keyup('ArrowRight');
    });

    it('a teammate\'s, which comes as cells, is drawn without a stop between them', () => {
      inAisle();
      let x = home.x + 480;
      setRoomState(office(three({ b: { cell: [x, DOWN] } })));
      vi.advanceTimersByTime(3000);
      const at = [];
      for (let i = 0; i < 8; i++) {
        setRoomState(office(three({ b: { cell: [x -= i % 3 === 2 ? 64 : 32, DOWN] } })));
        for (let t = 0; t < 208; t += 16) { vi.advanceTimersByTime(16); at.push(feet('Mara')[0]); }
      }
      // Over two frames: the one in which a cell arrives may be a short one.
      const steps = at.slice(14).map((p, i) => at[12 + i] - p);
      expect(Math.min(...steps)).toBeGreaterThan(2);
      vi.advanceTimersByTime(400);
      expect(feet('Mara')[0]).toBe(x);
    });
  });

  it('a click walks to the spot right of the seat, then left if that is taken, then behind; my desk takes me home', () => {
    const mara = plan.desks[1];
    setRoomState(office(three()));
    desk('Mara').click();
    vi.advanceTimersByTime(250);
    expect(sent()).toEqual([{ desk: 'b' }]);
    expect(feet('You')).toEqual([spotPoint(mara, 0).x, spotPoint(mara, 0).y]);
    expect(visiting()).toBe('Mara');
    // The office gave that spot to someone else in the meantime: its answer is where I stand.
    setRoomState(office(three({ me: { desk: 'b', spot: 1 }, c: { desk: 'b', spot: 0 } })));
    expect(feet('You')).toEqual([spotPoint(mara, 1).x, spotPoint(mara, 1).y]);
    expect(feet('Aiko')).toEqual([spotPoint(mara, 0).x, spotPoint(mara, 0).y]);
    expect(visiting()).toBe('Mara');
    // Home: seated, their panel away, mine out.
    desk('Sam').click();
    expect(document.querySelector('.or-walker.is-me')).toBeNull();
    expect(visiting()).toBe(null);
    expect(mineOut()).toBe(true);
    // With both sides of the seat taken, a click goes behind the chair.
    setRoomState(office(three({ c: { desk: 'b', spot: 0 } })));
    vi.advanceTimersByTime(2000);
    setRoomState(office([...three({ c: { desk: 'b', spot: 0 } }), seated(member('d', 'Deniz', 'idle'), 3, { cell: [spotPoint(roomPlan(4).desks[1], 1).x, spotPoint(roomPlan(4).desks[1], 1).y] })]));
    walkTo('b');
    const behind = spotPoint(roomPlan(4).desks[1], 2);
    expect(feet('You')).toEqual([behind.x, behind.y]);
  });

  it('a visitor is drawn at my desk with its name, its own chair empty; an Away or misplaced agent is at its own desk', () => {
    setRoomState(office(three({ b: { desk: 'me', spot: 0 }, c: { desk: 'me', spot: 1 } })));
    const mine = plan.desks[0];
    expect(feet('Mara')).toEqual([spotPoint(mine, 0).x, spotPoint(mine, 0).y]);
    expect(feet('Aiko')).toEqual([spotPoint(mine, 1).x, spotPoint(mine, 1).y]);
    expect(desk('Mara').classList.contains('is-empty')).toBe(true);
    expect(walker('Mara').getAttribute('aria-hidden')).toBe('true');
    // The whole notice: no toast, no banner, nothing else added to the page.
    expect(document.querySelector('[class*="toast"], [role="alert"]:not(:empty), .or-notice:not([hidden])')).toBeNull();
    expect(visiting()).toBe(null);
    // Gone home again.
    setRoomState(office(three()));
    expect(document.querySelector('.or-walker')).toBeNull();
    expect(desk('Mara').classList.contains('is-empty')).toBe(false);
    // What the office may not say: a desk nobody has, a cell inside a desk or a wall or off the picture, an Away visitor.
    for (const bad of [{ desk: 'nobody', spot: 0 }, { cell: [mine.x + 100, mine.y + 100] }, { cell: [4, 500] }, { cell: [9999, 9999] }, { cell: 'x' }, null, { desk: 'me', spot: -4 }]) {
      setRoomState(office(three({ b: bad })));
      if (bad?.spot === -4) expect(feet('Mara')).toEqual([spotPoint(mine, 0).x, spotPoint(mine, 0).y]);
      else expect(walker('Mara'), JSON.stringify(bad)).toBeUndefined();
    }
    setRoomState(office([three()[0], { ...seated(member('b', 'Mara', 'away'), 1, { desk: 'me', spot: 0 }) }]));
    expect(document.querySelector('.or-walker')).toBeNull();
  });

  it('a visitor\'s name with markup in it stays text, on the floor and in the panel', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const list = three({ b: { desk: 'me', spot: 0 } });
    list[1] = { ...list[1], name: evil, status: { ...list[1].status, line: `<b>${evil}</b>` } };
    setRoomState(office(list));
    expect(walker(evil).nextElementSibling.textContent).toBe(evil);
    walkTo('b');
    expect(visiting()).toBe(evil);
    expect(document.querySelector('#office-visit .billion-status-text').textContent).toBe(`<b>${evil}</b>`);
    expect(document.querySelector('#office-visit .ask-dir b').textContent).toBe(`You ask ${evil}’s agent.`);
    expect(document.querySelector('.or-walker img, #office-visit img, #office-visit b b')).toBeNull();
  });

  it('what the office says about my own agent: taken up on loading and from another page, not while my own steps come back', () => {
    const mara = plan.desks[1];
    // Loading the page mid-visit: standing there, the panel out.
    setRoomState(office(three({ me: { desk: 'b', spot: 0 } })));
    expect(feet('You')).toEqual([spotPoint(mara, 0).x, spotPoint(mara, 0).y]);
    expect(visiting()).toBe('Mara');
    // I walk off; the office still says the desk for a moment.
    press('ArrowDown'); press('ArrowDown');
    const stood = feet('You');
    setRoomState(office(three({ me: { desk: 'b', spot: 0 } })));
    expect(feet('You')).toEqual(stood);
    // Later, another page of mine walks it home.
    vi.advanceTimersByTime(2000);
    setRoomState(office(three()));
    expect(document.querySelector('.or-walker')).toBeNull();
    // And to a teammate's desk: drawn there, without pulling a panel out on this page.
    setRoomState(office(three({ me: { desk: 'c', spot: 0 } })));
    expect(feet('You')).toEqual([spotPoint(plan.desks[2], 0).x, spotPoint(plan.desks[2], 0).y]);
    expect(visiting()).toBe(null);
  });

  it('"My Agent" and a teammate\'s panel are never out together, and Esc puts either away', () => {
    setRoomState(office(three()));
    walkTo('b');
    expect(visiting()).toBe('Mara');
    document.getElementById('btn-my-agent').click();
    expect(visiting()).toBe(null);
    expect(mineOut()).toBe(true);
    expect(feet('You')).not.toBeNull();                          // my agent stays where it is
    walkTo('b');                                                 // already there: the panel again
    expect(visiting()).toBe('Mara');
    expect(mineOut()).toBe(false);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(visiting()).toBe(null);
    expect(feet('You')).not.toBeNull();
    // Esc with the focus on the panel's own page switch closes it too (the app's tab row keeps its Esc).
    walkTo('b');
    expect(visiting()).toBe('Mara');
    document.querySelector('.office-visit .ov-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(visiting()).toBe(null);
  });

  it('a second-row desk\'s bubble sits under its own plate, where it covers no name', () => {
    const six = Array.from({ length: 6 }, (_, i) => seated(member(i ? `m${i}` : 'me', `Member ${i}`, 'idle'), i));
    setRoomState(office(six));
    expect([...document.querySelectorAll('.or-desk')].map(d => d.classList.contains('is-low'))).toEqual([false, false, false, true, true, true]);
    setRoomState(office(six.slice(0, 3)));
    expect(document.querySelector('.or-desk.is-low')).toBeNull();
  });

  it('on a phone a tap opens the panel straight away, and my own desk is the Agents view', () => {
    window.innerWidth = 390;
    setRoomState(office(three()));
    walkTo('b');
    expect(visiting()).toBe('Mara');
    expect(document.body.dataset.view).toBe('office');
    vi.advanceTimersByTime(250);
    expect(sent()).toEqual([{ desk: 'b' }]);
    walkTo('me');
    expect(visiting()).toBe(null);
    expect(document.body.dataset.view).toBe('terminal');
  });

  it('leaving the office takes the walkers and the panel with it', () => {
    const before = document.body.innerHTML;
    setRoomState(office(three({ c: { desk: 'me', spot: 0 } })));
    walkTo('b');
    setRoomState(office([], { connection: 'out' }));
    expect(document.body.innerHTML).toBe(before);
    expect(document.body.className).toBe('');
    setRoomState(office(three()));
    expect(document.querySelector('.or-walker')).toBeNull();     // back in: at my own desk, as the office says
    expect(visiting()).toBe(null);
  });
});

describe('My Agent', () => {
  const pressed = () => document.getElementById('btn-my-agent').getAttribute('aria-pressed');
  const open = () => document.body.classList.contains('office-panel-open');

  it('pulls my own panel out and puts it away, and the choice is remembered', () => {
    setRoomState(office([member('me', 'Sam', 'idle')]));
    expect(open()).toBe(false);
    expect(pressed()).toBe('false');
    document.getElementById('btn-my-agent').click();
    expect(open()).toBe(true);
    expect(pressed()).toBe('true');
    expect(localStorage.getItem('agent007-office-panel')).toBe('1');
    setRoomState(office([], { connection: 'out' }));
    setRoomState(office([member('me', 'Sam', 'idle')]));
    expect(open()).toBe(true);
    document.getElementById('office-panel-close').click();
    expect(open()).toBe(false);
    expect(localStorage.getItem('agent007-office-panel')).toBe('0');
  });

  it('is named and lit as Job Board is, and unlit however the panel is closed', () => {
    setRoomState(office([member('me', 'Sam', 'idle')]));
    const btn = document.getElementById('btn-my-agent'), board = () => document.getElementById('btn-job-board').getAttribute('aria-pressed');
    expect(btn.textContent).toBe('My Agent');
    for (const close of [
      () => btn.click(),
      () => document.getElementById('office-panel-close').click(),
      () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
    ]) {
      btn.click();
      expect([open(), pressed(), board()]).toEqual([true, 'true', 'false']);
      close();
      expect([open(), pressed(), board()]).toEqual([false, 'false', 'false']);
    }
  });

  it('is not lit while the panel shows the board', () => {
    setRoomState(office([member('me', 'Sam', 'idle')]));
    setBoardActive(true);
    try {
      localStorage.setItem('agent007-office-panel', '1');
      setRoomState(office([], { connection: 'out' }));
      setRoomState(office([member('me', 'Sam', 'idle')]));
      expect([open(), pressed()]).toEqual([true, 'false']);
      expect(document.getElementById('btn-job-board').getAttribute('aria-pressed')).toBe('true');
    } finally { setBoardActive(false); }
  });

  it('a view the owner opens from outside the panel pulls it out; one that changes by itself does not', async () => {
    await new Promise(r => setTimeout(r, 5));   // the last test's click is over
    setRoomState(office([member('me', 'Sam', 'idle')]));
    officeViewSwitched();                       // the page restoring a tab, an agent ending
    expect(open()).toBe(false);
    document.getElementById('btn-job-board').onclick = () => officeViewSwitched();
    document.getElementById('btn-job-board').click();
    expect(open()).toBe(true);
  });

  it('on a phone the room is one of three views, and leaving the office goes back to Agents', () => {
    window.innerWidth = 390;
    setRoomState(office([member('me', 'Sam', 'idle')]));
    expect(document.body.dataset.view).toBe('office');
    setRoomState(office([], { connection: 'stopped' }));
    expect(document.body.dataset.view).toBe('terminal');
  });
});

describe('the art', () => {
  const dir = join(__dirname, '..', 'public', 'assets', 'office');
  it('has every file the room draws, and stays small enough to ship', () => {
    const files = ['room.jpg', 'surround.jpg', 'window.png', 'desk.png', 'chair.png', 'plant.png', 'rug.png', 'lounge.png',
      'sky_dawn.jpg', 'sky_day.jpg', 'sky_evening.jpg', 'sky_night.jpg', ...[0, 1, 2, 3, 4, 5].flatMap(i => [`person_${i}.png`, `seat_${i}.png`])];
    for (const f of files) expect(existsSync(join(dir, f)), f).toBe(true);
    // The floor plan is in the picture's own pixels, and the picture has room for the deepest aisle (roomView).
    const size = (f) => { const jpg = readFileSync(join(dir, f)), sof = jpg.findIndex((b, k) => b === 0xff && jpg[k + 1] === 0xc0); return [jpg.readUInt16BE(sof + 7), jpg.readUInt16BE(sof + 5)]; };
    expect(size('room.jpg')).toEqual([WW, 1320]);
    expect(size('surround.jpg')).toEqual([WW + 2 * 500, 1320]);
    const total = readdirSync(dir, { recursive: true }).map(f => statSync(join(dir, f))).filter(s => s.isFile()).reduce((n, s) => n + s.size, 0);
    expect(total).toBeLessThan(2.05 * 1024 * 1024);      // 1.9 MB until the six turning seats (about 150 KB)
  });
});

describe('Invite teammates in the room (office-invite.js)', () => {
  it('is there for the host only', () => {
    setRoomState(office([member('me', 'Sam', 'idle')], { hosting: true }));
    const invite = document.querySelector('.office-room .or-invite');
    expect(invite.hidden).toBe(false);
    expect(invite.textContent).toBe('Invite teammates');
    setRoomState(office([member('me', 'Sam', 'idle')], { hosting: false }));
    expect(document.querySelector('.office-room .or-invite').hidden).toBe(true);
  });
});

describe('the drawer', () => {
  it('each panel gets one left edge, the saved width comes back, and leaving takes both away', () => {
    localStorage.setItem('agent007-drawer-width', '812');
    setRoomState(office([member('me', 'Sam', 'idle')]));
    expect(document.querySelectorAll('#terminal-panel > .office-resize, #office-visit > .office-resize')).toHaveLength(2);
    expect(document.body.style.getPropertyValue('--drawer-w')).toBe('812px');
    setRoomState({ type: 'office-state', joined: false, connection: 'off', members: [] });
    expect(document.querySelector('.office-resize')).toBeNull();
    expect(document.body.style.getPropertyValue('--drawer-w')).toBe('');
  });
});
