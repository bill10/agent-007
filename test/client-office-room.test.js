// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { WW, DESK, SEATS, deskLayout, lookOf, roomShown, bubbleMeta, drawScreen, setRoomState, officeViewSwitched, roomLost } from '../public/modules/office-room.js';

// The room (docs/office-spec.md, build card 4). The page's own parts are in
// index.html; these are the ones the room module touches.
const PAGE = `
  <header class="app-topbar"><button id="btn-job-board"></button></header>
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

  it('twelve sit six across as one bench, desks touching, no planters, inside the picture', () => {
    const twelve = deskLayout(12);
    expect(twelve).toMatchObject({ cols: 6, gap: 0, planters: [] });
    expect(twelve.desks[1].x - twelve.desks[0].x).toBe(DESK.w);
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
    expect(bubbleMeta(member('a', 'A', 'idle'), now)).toBe('From the office server');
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

describe('when the room is the main area', () => {
  it('only while connected, or for 10 seconds after the office stops answering', () => {
    expect(roomShown(null)).toBe(false);
    expect(roomShown({ joined: false, connection: 'off' })).toBe(false);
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

  it('connected: the room before the terminal panel, My agent first in the top bar, Office in the phone bar', () => {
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
  it('my desk comes first with the rug and "(you)"; each state has its pose', () => {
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
    // An idle agent's chair is pushed in behind the desk; a seated one's is in front of it.
    const order = (d) => [...d.children].map(n => n.className).filter(c => /or-chair|or-d\b|or-person/.test(c)).map(c => c.split(' ').pop());
    expect(order(desk('Aiko'))).toEqual(['or-chair', 'or-d', 'or-person']);
    expect(order(mine)).toEqual(['or-d', 'or-person', 'or-chair']);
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
    expect(desk('Sam').querySelector('.or-person').style.backgroundImage).toContain('person_0.png');
  });

  it('nothing is written over a head: the status is in the bubble, with the workers as dots on the plate', () => {
    setRoomState(office([member('me', 'Sam', 'idle'), member('b', 'Mara', 'working', { by: 'agent', line: 'Rebasing billing-export', workers: 7 })]));
    const d = desk('Mara');
    expect(d.querySelector('.or-bubble-full').textContent).toBe('Rebasing billing-export');
    expect(d.querySelector('.or-bubble').getAttribute('aria-hidden')).toBe('true');
    expect(d.getAttribute('aria-label')).toBe('Mara: Working. Rebasing billing-export');
    expect(d.querySelectorAll('.or-pips i')).toHaveLength(5);
    expect(d.querySelector('.or-plate').tagName).toBe('SPAN');           // a teammate's desk has no control yet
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

describe('My agent', () => {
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
    const files = ['room.jpg', 'window.png', 'desk.png', 'chair.png', 'plant.png', 'rug.png',
      'sky_dawn.jpg', 'sky_day.jpg', 'sky_evening.jpg', 'sky_night.jpg', ...[0, 1, 2, 3, 4, 5].map(i => `person_${i}.png`)];
    for (const f of files) expect(existsSync(join(dir, f)), f).toBe(true);
    const total = readdirSync(dir, { recursive: true }).map(f => statSync(join(dir, f))).filter(s => s.isFile()).reduce((n, s) => n + s.size, 0);
    expect(total).toBeLessThan(1.7 * 1024 * 1024);
  });
});
