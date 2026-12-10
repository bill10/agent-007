// The team office's room (docs/office-spec.md 3.1 to 3.3, 3.5, 3.9, 3.10, 5).
//
// While this app is connected to an office the main area is the room: one
// generated picture with the desks, chairs, planters and people as sprites
// over it, and each monitor's screen drawn in code for the agent's state. The
// owner's own pages (the tab row and what it shows) become a panel that pulls
// out from the right, opened by "My agent" in the top bar.
//
// My agent walks (section 4): a click on a desk or a teammate's row, or the
// arrow keys. Arriving at a teammate's desk pulls out that teammate's panel;
// at my own, mine. Where everyone stands comes with `office-state`, and each
// page draws the walk itself. The floor plan is office-geometry.js, which the
// office server checks every move against.
//
// With no office, stepped out, or the office unreachable for 10 seconds, none
// of this is in the page: the button, the room and the phone's Office button
// are taken out again and the layout is today's.
//
// Names and status lines come from other people's apps: text nodes only.

import { authHeaders } from './auth.js';
import { memberLine } from './office-settings.js';
import { askPage, showThread, hideThread } from './office-chat.js';
import { setView } from './state.js';
import {
  WW, WH, DESK, CELL, PLANT, STATION_H, SEATS, SPOTS, cleanCell, deskAt, deskLayout, facingSeat, feetBlocked, freeSpot, homePoint, keyStep,
  roomPlan, route, spotFacing, spotNear, spotPoint,
} from './office-geometry.js';

export { WW, DESK, SEATS, deskLayout };

// Everything is placed in the room picture's own pixels ("u") and drawn at one
// scale, --z CSS px per u, chosen so the picture covers the room area.
const ART = 'assets/office/';
const WIN = { x: 146, y: 10, w: 1245, h: 136 };   // the window band: the sky shows through its panes
const CHAIR = { w: 67, h: 73 }, RUG = { w: 174, h: 98 };
const SCR = { x: 61, y: 5, w: 81, h: 39 };        // the screen inside the desk sprite's bezel
const SW = 27, SH = 13;                           // the screen canvas: 3u a pixel, the art's own pixel size
const SEAT = { x: 59, y: 36 }, STAND = { x: 59, y: 72 };   // a person's cell at its desk: seated; idle, on its feet
const FALLBACK_MS = 10_000;                       // unreachable this long: back to today's layout (spec 3.9)
const PANEL_KEY = 'agent007-office-panel';
const STATE_WORDS = { working: 'Working', waiting: 'Needs its owner', idle: 'Idle', away: 'Away' };
const MOODS = { working: 'busy', waiting: 'stuck', idle: 'idle', away: 'gone' };   // the bar's dot, as the Agent007 bar names them
const FACE = { down: 0, up: 1, right: 2, left: 3 };   // the sheet's rows: towards us, away, right, left
const KEY_MS = 125;                               // a held arrow: at most 8 steps a second
const SEND_MS = 200;                              // `move` at most 5 a second, under the office's 6
const ECHO_MS = 1500;                             // my own steps are ahead of what the office says back

// Which of the four looks a member's desk has: working, waiting, idle or away.
export const lookOf = (m) => memberLine(m).state;

// Whether the room is what the main area shows. `lostFor` is how long the
// office has been unreachable, null when this page never saw it connected.
export function roomShown(state, lostFor = null) {
  if (!state?.joined) return false;
  if (state.connection === 'online') return true;
  return ['connecting', 'retrying'].includes(state.connection) && lostFor !== null && lostFor < FALLBACK_MS;
}

const ago = (at, now) => {
  const min = Math.floor((now - new Date(at || NaN).getTime()) / 60000);
  if (!(min >= 1)) return 'just now';
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
};

// The small line under the status in the hover bubble.
export function bubbleMeta(m, now = Date.now()) {
  const line = memberLine(m);
  if (line.state === 'away') return 'Its app is not connected';
  const n = Number(m.status?.workers) || 0, workers = n ? `${n} worker${n === 1 ? '' : 's'} running` : '';
  // A line the office server filled in has nothing under it but the workers, and not those twice.
  if (line.fallback) return line.text.includes(workers) ? '' : workers;
  return `Set by the agent ${ago(m.status?.at, now)}` + (workers && ` · ${workers}`);
}

// The screen is the status display: every agent sits with its back to the
// room, so its monitor faces us. One desk sprite serves every state; this draws
// the state on it, as stations.js draws the tab row's monitor. `still` is
// reduced motion: one frame, the cursor on.
export function drawScreen(ctx, look, now, still = false) {
  ctx.fillStyle = look === 'away' ? '#23262e' : look === 'idle' ? '#141824' : '#10162a';
  ctx.fillRect(0, 0, SW, SH);
  if (look === 'working') {            // code lines, scrolling
    const k = still ? 0 : Math.floor(now / 400), colours = ['#f0c040', '#6fb1ff', '#98c379', '#ff7b86', '#dfe6f5'];
    for (let l = 0; l < 6; l++) {
      ctx.fillStyle = colours[(l + k) % 5];
      ctx.fillRect(2 + ((l + k) % 3 === 2 ? 3 : 0), 1 + l * 2, 6 + ((l * 7 + k * 3) % 14), 1);
    }
  } else if (look === 'waiting') {     // two lines and a prompt, waiting on its owner
    ctx.fillStyle = '#dfe6f5'; ctx.fillRect(2, 2, 16, 1); ctx.fillRect(2, 4, 10, 1);
    ctx.fillStyle = '#f0c040'; ctx.fillRect(2, 8, 1, 1); ctx.fillRect(3, 9, 1, 1); ctx.fillRect(2, 10, 1, 1);
    if (still || Math.floor(now / 800) % 2) ctx.fillRect(6, 8, 2, 3);
  } else if (look === 'idle') {        // dark, one drifting dot
    const k = still ? 0 : now / 2000;
    ctx.fillStyle = 'rgba(240, 192, 64, 0.55)';
    ctx.fillRect(1 + Math.floor((Math.sin(k) * 0.5 + 0.5) * (SW - 3)), 1 + Math.floor((Math.cos(k * 0.7) * 0.5 + 0.5) * (SH - 3)), 1, 1);
  }
}

// ---- The page ----

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};
const box = (node, x, y, w, h) => Object.assign(node.style, {
  left: `calc(${x}px * var(--z))`, top: `calc(${y}px * var(--z))`, width: `calc(${w}px * var(--z))`, height: `calc(${h}px * var(--z))`,
});
const art = (name, cls, x, y, size) => {
  const img = el('img', { src: `${ART}${name}.png`, alt: '', className: `or-furn ${cls}`, draggable: false });
  box(img, x, y, size.w, size.h);
  return img;
};
const still = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const wide = () => window.innerWidth > 700;       // not a phone: the panel pulls out over the room

let state = null;        // the last office-state
let members = [];        // who is drawn: the last list heard while connected
let shown = false;
let lostAt = null, fallbackTimer = null;
let panelOpen = false;
let dom = null;          // { room, scroller, floor, spacer, mine, close, navOffice }
let zoom = 1;
let ticker = null;
let renaming = false;
let entered = false, collapsedLeft = false;
let filesLabel = null;   // the phone bar's Projects button as it was
const desks = new Map(); // member id -> { el, sig, look, ctx, m }
let planterKey = '';
let order = [];          // the members drawn, in seat order: the index is the desk
let plan = roomPlan(0);
let placed = false;      // the first positions after the room comes on screen are placed, not walked
const walkers = new Map();   // member id -> { el, sprite, tag, pos, key, run, face, stride }: everyone not at its own desk
// My agent: whose desk it is at (my own id when seated, null on the floor) and whose it is walking to.
const me = { at: null, to: null, arrive: null, via: null, acted: 0, stepped: 0 };
let visit = null;        // the teammate whose panel is out
let visitMode = 'ask';   // 'ask': my thread with their agent; 'asked': theirs with mine
const slotOf = (id) => order.findIndex(m => m.id === id);

function build() {
  const sky = el('div', { className: 'or-sky' });
  box(sky, WIN.x, WIN.y, WIN.w, WIN.h);
  const spacer = el('i', { className: 'or-spacer' });
  const floor = el('div', { className: 'or-floor' }, sky, art('window', 'or-win', WIN.x, WIN.y, WIN), spacer);
  const scroller = el('div', { className: 'or-scroller' }, floor);
  const room = el('div', { className: 'office-room', id: 'office-room' }, scroller);
  room.setAttribute('role', 'region');
  room.setAttribute('aria-label', 'The office');

  const mine = el('button', { type: 'button', className: 'topbar-btn', id: 'btn-my-agent', title: 'Pull out your own agent’s panel' });
  mine.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1" y="1.5" width="10" height="9" rx="1"/><path d="M6.5 1.5v9"/></svg>My agent';
  mine.onclick = () => { me.via = null; setPanel(!panelOpen); };

  const close = el('button', { type: 'button', className: 'or-close', id: 'office-panel-close', title: 'Close (Esc)' });
  close.setAttribute('aria-label', 'Close panel');
  close.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  close.onclick = () => { me.via = null; setPanel(false); };

  const navOffice = el('button', { type: 'button' });
  navOffice.dataset.view = 'office';
  navOffice.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="3.5" y="2" width="7" height="4.5"/><path d="M1.5 9h11M3 9v3M11 9v3M7 6.5V9"/></svg>Office';

  // A teammate's panel (3.5): its name and status line, and a tab row for its
  // pages (visitPages below). Chat is the first, and is always there.
  const chat = askPage();
  chat.classList.add('ov-page');
  addVisitPage({ id: 'chat', label: 'Chat', first: true, node: chat });
  const visitClose = el('button', { type: 'button', className: 'ov-close', title: 'Close (Esc)' });
  visitClose.setAttribute('aria-label', 'Close panel');
  visitClose.innerHTML = close.innerHTML;
  visitClose.onclick = () => closeVisit(true);
  const visitEl = el('section', { className: 'office-visit', id: 'office-visit' },
    el('div', { className: 'billion-bar' },
      el('span', { className: 'ov-name' }),
      el('div', { className: 'billion-subtabs ov-tabs', hidden: true }),
      el('div', { className: 'billion-status' }, el('span', { className: 'billion-status-dot' }), el('span', { className: 'billion-status-text' })),
      visitClose),
    );

  // What does not fit scrolls: wheel and touch natively, and a mouse drag.
  // A drag that ends over a desk is not a click on it.
  let drag = null, dragged = false;
  scroller.addEventListener('pointerdown', (e) => {
    dragged = false;
    if (e.pointerType === 'mouse' && e.button === 0 && !e.target.closest('input, button')) drag = { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
  });
  window.addEventListener('pointermove', (e) => {
    if (drag && !(e.buttons & 1)) drag = null;
    if (!drag) return;
    if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) dragged = true;
    scroller.scrollTo(drag.left - (e.clientX - drag.x), drag.top - (e.clientY - drag.y));
  });
  window.addEventListener('pointerup', () => { drag = null; });
  scroller.addEventListener('click', (e) => { if (dragged) { e.stopPropagation(); dragged = false; } }, true);

  if (window.ResizeObserver) new ResizeObserver(() => layout()).observe(room);
  else window.addEventListener('resize', () => layout());
  return { room, scroller, floor, spacer, mine, close, navOffice, visit: visitEl };
}

// One desk: back to front, my rug, the desk and its screen, the agent, the
// chair's back over it. An idle agent has pushed its chair in under the desk
// and stands in front of it, facing the room.
function buildDesk(m, mine, look) {
  const node = el('div', { className: `or-desk is-${look}${mine ? ' is-you' : ''}`, tabIndex: 0 });
  // My own holds the rename button, so it is a group; both walk there on a click or Enter.
  node.setAttribute('role', mine ? 'group' : 'button');
  node.onclick = (e) => { if (!e.target.closest('.or-plate, .or-rename')) walkTo(m.id); };
  node.onkeydown = (e) => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); walkTo(m.id); } };
  const bubble = el('span', { className: 'or-bubble' },
    el('i', { className: 'or-dot' }), el('span', { className: 'or-bubble-full' }), el('span', { className: 'or-bubble-meta' }));
  bubble.setAttribute('aria-hidden', 'true');

  const idle = look === 'idle';
  const sheet = Number.isInteger(m.character) && m.character >= 0 && m.character <= 5 ? m.character : 0;
  const person = el('span', { className: 'or-person' });
  person.style.backgroundImage = `url(${ART}person_${sheet}.png)`;
  // The sheet: 3 columns (stride, stand, stride) by 5 rows; row 0 faces us, row 4 is seated from behind.
  person.style.backgroundPosition = `calc(${-CELL.w}px * var(--z)) calc(${-(idle ? 0 : 4) * CELL.h}px * var(--z))`;
  box(person, (idle ? STAND : SEAT).x, (idle ? STAND : SEAT).y, CELL.w, CELL.h);

  const canvas = el('canvas', { className: 'or-screen', width: SW, height: SH });
  canvas.setAttribute('aria-hidden', 'true');
  box(canvas, SCR.x, SCR.y, SCR.w, SCR.h);

  const chairX = (DESK.w - CHAIR.w) / 2;
  const shade = el('span', { className: 'or-shade' });
  box(shade, chairX - 8, STATION_H - 22, CHAIR.w + 16, 22);
  node.append(bubble);
  if (mine) node.append(art('rug', 'or-rug', (DESK.w - RUG.w) / 2, STATION_H - RUG.h + 14, RUG));
  node.append(shade);
  if (idle) node.append(art('chair', 'or-chair', chairX, 68, CHAIR), art('desk', 'or-d', 0, 0, DESK), canvas, person);
  else node.append(art('desk', 'or-d', 0, 0, DESK), canvas, person, art('chair', 'or-chair', chairX, STATION_H - CHAIR.h, CHAIR));
  if (look === 'waiting') {
    const dots = el('span', { className: 'or-dots' }, el('i'), el('i'), el('i'));
    dots.setAttribute('aria-hidden', 'true');
    node.append(dots);
  }
  if (look === 'away') {
    const zz = el('span', { className: 'or-zz' }, el('b', { textContent: 'z' }), el('b', { textContent: 'z' }));
    zz.setAttribute('aria-hidden', 'true');
    node.append(zz);
  }

  // The name: a dark plate under the chair. My own is a button that renames in place.
  const plate = el(mine ? 'button' : 'span', { className: 'or-plate' },
    el('span', { className: 'or-plate-name', textContent: mine ? `${m.name} (you)` : m.name }));
  if (mine) {
    plate.type = 'button';
    plate.title = 'Rename your agent';
    plate.setAttribute('aria-label', `Rename your agent, ${m.name}`);
    plate.insertAdjacentHTML('beforeend', '<svg class="or-pen" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 9l.6-2.6L7 1l2 2-5.4 5.4z" fill="none" stroke="currentColor" stroke-width="1.1"/></svg>');
    plate.onclick = () => startRename(node, plate);
  }
  const workers = look === 'away' ? 0 : Math.min(5, Number(m.status?.workers) || 0);
  if (workers) {
    const pips = el('span', { className: 'or-pips' }, ...Array.from({ length: workers }, () => el('i')));
    pips.setAttribute('aria-hidden', 'true');
    plate.append(pips);
  }
  node.append(plate);

  const entry = { el: node, look, ctx: canvas.getContext?.('2d') || null, m };
  // "4 min ago" is as old as the last message; bring it up to date when it is read.
  node.addEventListener('pointerenter', () => { fillBubble(entry); fitBubble(entry); });
  node.addEventListener('focus', () => { fillBubble(entry); fitBubble(entry); });
  return entry;
}

function fillBubble(d) {
  const line = memberLine(d.m), mine = d.m.id === state?.you;
  const bubble = d.el.querySelector('.or-bubble');
  bubble.classList.toggle('is-fallback', line.fallback);
  bubble.querySelector('.or-bubble-full').textContent = line.text;
  bubble.querySelector('.or-bubble-meta').textContent = bubbleMeta(d.m);
  d.el.setAttribute('aria-label', `${d.m.name}${mine ? ' (you)' : ''}: ${STATE_WORDS[line.state]}. ${line.text} ${mine ? 'Your desk' : 'Walk to this desk'}`);
}

// The bubble covers no name plate: over a first-row desk it sits above the
// desk, on the wall; over a second-row desk that is where the first row's
// plates are, so it sits under the desk's own plate, on the open floor. And it
// stays inside the room: pushed sideways from an edge, with its pointer still
// on the desk, and turned under the desk when the top of the room would cut it.
function fitBubble(d) {
  const bubble = d.el.querySelector('.or-bubble');
  d.el.classList.toggle('is-low', d.low);
  bubble.style.removeProperty('--shift');
  if (!bubble.getBoundingClientRect || !bubble.offsetWidth) return;
  const room = dom.room.getBoundingClientRect(), right = room.right - coveredRight();
  let box = bubble.getBoundingClientRect();
  if (!d.low && box.top < room.top + 4) { d.el.classList.add('is-low'); box = bubble.getBoundingClientRect(); }
  const shift = Math.max(room.left + 6 - box.left, 0) || Math.min(right - 6 - box.right, 0);
  if (shift) bubble.style.setProperty('--shift', `${Math.round(shift)}px`);
}

// Renaming my agent from my desk's label (spec 6.3): Enter or clicking away
// saves, Esc cancels, a refused name says why under the box.
function startRename(desk, plate) {
  if (renaming) return;
  renaming = true;
  const input = el('input', { type: 'text', className: 'or-rename', maxLength: 40, spellcheck: false, autocomplete: 'off', value: state.name });
  input.setAttribute('aria-label', 'Your agent’s name in the office');
  for (const a of ['data-1p-ignore', 'data-lpignore', 'data-bwignore']) input.setAttribute(a, 'true');
  const problem = el('span', { className: 'or-rename-err' });
  problem.setAttribute('role', 'alert');
  plate.hidden = true;
  desk.append(input, problem);
  let busy = false;
  const end = async (save) => {
    if (busy || !renaming) return;
    const name = input.value.trim();
    let saved = null;
    if (save && name && name !== state.name) {
      busy = true;
      const result = await fetch('/api/office/name', {
        method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      }).then(r => r.json()).catch(() => null);
      busy = false;
      if (!result || result.error) {
        problem.textContent = result?.error || 'Could not reach Agent 007.';
        if (input.isConnected && document.activeElement === document.body) input.focus();
        return;
      }
      saved = result.state;
    }
    renaming = false;
    input.remove(); problem.remove();
    plate.hidden = false;
    if (saved) setRoomState(saved);
    else if (shown) render();
  };
  input.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') end(true);
    else if (e.key === 'Escape') end(false);
  };
  input.oninput = () => { problem.textContent = ''; };
  input.onblur = () => end(!problem.textContent);
  input.focus();
  input.select();
}

function render() {
  // Every member draws the same room: desks in seat order. A floor cell then
  // means the same place on every screen (spec 4).
  order = [...members].sort((a, b) => a.seat - b.seat).slice(0, SEATS);
  plan = roomPlan(order.length);
  const key = `${order.length}`;
  const moved = key !== planterKey;
  if (moved) {
    planterKey = key;
    for (const old of dom.floor.querySelectorAll('.or-set')) old.remove();
    for (const p of plan.planters) {
      const shade = el('span', { className: 'or-shade or-set' });
      box(shade, p.x + 6, p.y + DESK.h - 8, PLANT.w - 12, 20);
      const plant = art('plant', `or-set${p.flip ? ' or-flip' : ''}`, p.x, p.y + DESK.h - PLANT.h + 4, PLANT);
      plant.style.zIndex = Math.round(p.y + DESK.h);
      dom.floor.append(shade, plant);
    }
  }
  const seen = new Set();
  order.forEach((m, i) => {
    seen.add(m.id);
    const mine = m.id === state.you, look = lookOf(m);
    const sig = [look, m.name, m.character, mine, look === 'away' ? 0 : Math.min(5, Number(m.status?.workers) || 0)].join('\n');
    let d = desks.get(m.id);
    // A desk is rebuilt only when what it draws changed, so a status arriving
    // moves neither the keyboard focus nor a name being typed.
    if (!d || (d.sig !== sig && !(mine && renaming))) {
      const next = buildDesk(m, mine, look);
      next.sig = sig;
      if (d) {
        const focused = d.el === document.activeElement;
        d.el.replaceWith(next.el);
        if (focused) next.el.focus({ preventScroll: true });
      } else dom.floor.append(next.el);
      desks.set(m.id, d = next);
    }
    d.m = m;
    d.low = plan.desks[i].y > plan.desks[0].y;
    d.el.classList.toggle('is-low', d.low);
    box(d.el, plan.desks[i].x, plan.desks[i].y, DESK.w, STATION_H);
    d.el.style.setProperty('--row', Math.round(plan.desks[i].y + DESK.h));
    d.el.classList.toggle('is-empty', walkers.has(m.id));
    fillBubble(d);
  });
  for (const [id, d] of desks) if (!seen.has(id)) { d.el.remove(); desks.delete(id); }
  syncWalkers(moved || !placed);
  placed = true;
  if (visit) fillVisit();
  paint(true);
  syncTicker();
  if (moved) follow(true);
}

// ---- Walking (spec 4) ----

// A person's frame: column 0 to 2 is stride, stand, stride.
const pose = (sprite, col, face) => { sprite.style.backgroundPosition = `calc(${-col * CELL.w}px * var(--z)) calc(${-FACE[face] * CELL.h}px * var(--z))`; };
// Feet are the cell's bottom centre; whoever stands lower on the floor is drawn in front.
function place(w, p) {
  w.pos = { x: p.x, y: p.y };
  w.el.style.setProperty('--x', p.x);
  w.el.style.setProperty('--y', p.y);
  w.el.style.zIndex = Math.round(p.y) + 1;
}

// An agent away from its own desk: on its feet, with its name. Its chair is empty meanwhile (3.2).
// A visitor's name tag. While it has Live open on my agent, it says so (3.7).
const tagText = (m) => (m.id === state.you ? 'You' : `${m.name}${state.watching?.includes(m.id) ? ' · watching' : ''}`);
function addWalker(m, pos) {
  const mine = m.id === state.you;
  const sheet = Number.isInteger(m.character) && m.character >= 0 && m.character <= 5 ? m.character : 0;
  const sprite = el('span', { className: 'or-person' });
  sprite.style.backgroundImage = `url(${ART}person_${sheet}.png)`;
  const tag = el('span', { className: 'or-tag', textContent: tagText(m) });
  const node = el('div', { className: `or-walker${mine ? ' is-me' : ''}` }, sprite, tag);
  node.setAttribute('aria-hidden', 'true');      // the Teammates list says who is at whose desk
  const w = { el: node, sprite, tag, pos, key: '', run: 0, face: 'down', stride: 1 };
  dom.floor.append(node);
  place(w, pos);
  pose(sprite, 1, 'down');
  walkers.set(m.id, w);
  desks.get(m.id)?.el.classList.add('is-empty');
  return w;
}
function dropWalker(id) {
  const w = walkers.get(id);
  if (!w) return;
  w.run++;
  w.el.remove();
  walkers.delete(id);
  desks.get(id)?.el.classList.remove('is-empty');
}

// Walk straight legs at 300u a second, faster for a long walk so none takes
// more than about 2.4 seconds; frames change every 150ms. Reduced motion: the
// agent appears at the end.
function walk(w, pts, done) {
  const run = ++w.run;
  w.el.classList.remove('is-keys');
  const legs = [];
  for (let i = 1; i < pts.length; i++) legs.push([pts[i - 1], pts[i], Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y)]);
  const total = legs.reduce((sum, l) => sum + l[2], 0);
  if (still() || !total || !window.requestAnimationFrame) { place(w, pts[pts.length - 1]); return done(); }
  const speed = Math.max(300, total / 2.4), t0 = performance.now();
  const frame = (now) => {
    if (run !== w.run) return;
    const gone = Math.max(0, now - t0) / 1000 * speed;
    let left = Math.min(total, gone), leg = legs[0];
    for (const l of legs) { leg = l; if (left <= l[2]) break; left -= l[2]; }
    const [a, b, len] = leg, k = len ? Math.min(1, left / len) : 1;
    place(w, { x: Math.round(a.x + (b.x - a.x) * k), y: Math.round(a.y + (b.y - a.y) * k) });
    w.face = Math.abs(b.y - a.y) > Math.abs(b.x - a.x) ? (b.y < a.y ? 'up' : 'down') : (b.x < a.x ? 'left' : 'right');
    pose(w.sprite, Math.floor(now / 150) % 3, w.face);
    if (w === walkers.get(state?.you)) follow(true);
    if (gone < total) window.requestAnimationFrame(frame); else done();
  };
  window.requestAnimationFrame(frame);
}

// Where a member's agent is, checked again here whatever the office said: at
// a desk that is in the room, or on a floor cell feet may stand on. null is
// its own desk, which is also where an Away agent is shown.
function whereIs(m) {
  const p = m.position, own = slotOf(m.id);
  if (!m.online || !p || own < 0) return null;
  const pt = cleanCell(p.cell);
  if (pt) {
    if (feetBlocked(plan, pt, own)) return null;
    const at = deskAt(plan, pt, own);
    return at === own ? null : { key: `c${pt.x},${pt.y}`, pt, at };
  }
  const at = typeof p.desk === 'string' && p.desk !== m.id ? slotOf(p.desk) : -1;
  if (at < 0) return null;
  const spot = Number.isInteger(p.spot) && p.spot >= 0 && p.spot < SPOTS ? p.spot : 0;
  return { key: `d${p.desk}:${spot}`, pt: spotPoint(plan.desks[at], spot), at, spot };
}

// Draw a member's agent going to `t` (null: home to its own desk). To a desk
// it takes the aisles, as a click does; to a floor cell it goes straight, cell
// to cell. `jump` places it there without the walk.
function moveWalker(m, t, jump, done) {
  let w = walkers.get(m.id);
  if (!w && !t) return;
  const own = slotOf(m.id), home = homePoint(plan.desks[own]), key = t ? t.key : '';
  if (w) w.tag.textContent = tagText(m);
  if (w && w.key === key && !jump) return;
  w ||= addWalker(m, home);
  w.key = key;
  const end = () => {
    if (!t) dropWalker(m.id);
    // Standing at a desk it is turned to the seat; on the open floor, the way it walked.
    else pose(w.sprite, 1, t.spot !== undefined ? spotFacing(t.spot) : t.at >= 0 ? facingSeat(plan.desks[t.at], t.pt) : w.face);
    done?.();
  };
  if (jump) { w.run++; w.el.classList.remove('is-keys'); place(w, t ? t.pt : home); return end(); }
  walk(w, !t || t.spot !== undefined ? route(plan, w.pos, t ? t.pt : home, own) : [w.pos, t.pt], end);
}

function syncWalkers(jump) {
  for (const m of order) if (m.id !== state.you) moveWalker(m, whereIs(m), jump);
  for (const id of [...walkers.keys()]) if (slotOf(id) < 0) dropWalker(id);
  const mine = order[slotOf(state.you)];
  if (!mine) return;
  // My own agent is drawn from what I did. What the office says about it is
  // taken up when it differs and is not just my own steps coming back: on
  // loading the page, when another page of mine walked it, when the office
  // gave my click another spot, or when it sent my agent home.
  const t = whereIs(mine), w = walkers.get(mine.id);
  if ((t ? t.key : '') === (w ? w.key : '') && !jump) return markTarget();
  const going = me.to || me.at;
  const answer = !!t && t.spot !== undefined && going === order[t.at].id && !!w && w.key.startsWith('d');
  if (!jump && !answer && Date.now() - me.acted < ECHO_MS) return;
  const was = me.to ? null : me.at, to = t ? (t.at >= 0 ? order[t.at].id : null) : mine.id;
  if (answer && me.to) return moveWalker(mine, t, false, me.arrive);
  me.to = me.arrive = null;
  me.at = to;
  moveWalker(mine, t, jump || still(), () => { markTarget(); follow(); });
  if (was !== to) {
    leave(was);
    // Loading the page at a teammate's desk: its panel is out, as on arriving.
    if (!placed && to && to !== mine.id && wide()) openVisit(to);
  }
  markTarget();
}

// The desk I am visiting glows lightly (3.2), and its row in the list is marked.
function markTarget() {
  const at = me.at && !me.to && me.at !== state?.you ? me.at : null;
  for (const [id, d] of desks) d.el.classList.toggle('is-target', id === at);
}

// `move` to my own app, which passes it to the office: at most 5 a second, the last one always sent.
let sendTimer = null, sendNext = null, sentAt = 0;
function sendMove(target) {
  sendNext = target;
  me.acted = Date.now();
  sendTimer ||= setTimeout(() => {
    sendTimer = null;
    sentAt = me.acted = Date.now();
    fetch('/api/office/move', { method: 'POST', headers: { ...authHeaders(), 'Content-Type': 'application/json' }, body: JSON.stringify(sendNext) }).catch(() => {});
  }, Math.max(0, sentAt + SEND_MS - Date.now()));
}

// The spots at a desk that someone else has, as the office counts them.
function takenAt(host) {
  const taken = new Set();
  for (const m of order) {
    const t = m.id === state.you ? null : whereIs(m);
    if (t && t.at === host) taken.add(t.spot ?? spotNear(plan.desks[host], t.pt));
  }
  return taken;
}

// Arriving opens the desk's panel: a teammate's, or at my own desk mine.
function arrive(id) {
  if (id !== state.you) return openVisit(id);
  hideVisit();
  if (!wide()) return setView('terminal');
  if (!panelOpen) { setPanel(true, { remember: false }); me.via = 'desk'; }
}
// The first step away closes it. My own panel only if arriving opened it:
// pulled out with "My agent", it stays while I walk.
function leave(was) {
  if (visit && (was === undefined || was === visit)) hideVisit();
  if (me.via === 'desk' && panelOpen) setPanel(false, { remember: false, away: true });
  me.via = null;
}

// A click on a desk or a teammate's row: walk there along the aisles; the
// panel pulls out on arrival. On a phone it opens straight away, and the
// agent still walks for everyone else to see.
export function walkTo(id) {
  if (!shown || state?.connection !== 'online') return;
  const host = slotOf(id), own = slotOf(state.you);
  if (host < 0 || own < 0) return;
  if (document.body.dataset.view !== 'office' && !wide()) setView('office');
  if (me.to === id) return;
  if (me.at === id && !me.to) return arrive(id);
  leave();
  let t = null;
  if (id !== state.you) {
    const spot = freeSpot(takenAt(host));
    t = { key: `d${id}:${spot}`, pt: spotPoint(plan.desks[host], spot), at: host, spot };
  }
  me.to = id;
  me.at = null;
  const phone = !wide();
  me.arrive = () => { me.to = me.arrive = null; me.at = id; markTarget(); if (!phone) arrive(id); follow(); };
  sendMove({ desk: id });
  markTarget();
  moveWalker(order[own], t, false, me.arrive);
  if (phone) arrive(id);
}

// One arrow press: a 32u step. What blocks turns the agent and moves nothing.
// Stepping into a teammate's standing area is arriving, as a click is; into my
// own chair is sitting down.
function step(dx, dy) {
  const own = slotOf(state.you), now = Date.now();
  if (own < 0 || now - me.stepped < KEY_MS) return;
  me.stepped = now;
  const face = dy < 0 ? 'up' : dy > 0 ? 'down' : dx < 0 ? 'left' : 'right';
  let w = walkers.get(state.you);
  const walking = !!me.to, was = walking ? null : me.at;
  const s = keyStep(plan, w ? w.pos : homePoint(plan.desks[own]), dx, dy, own);
  if (s.blocked && !walking) { if (w) { w.face = face; pose(w.sprite, 1, face); } return; }
  // A key takes over from a click-walk, where the agent is.
  me.to = me.arrive = null;
  const at = s.at < 0 ? null : order[s.at].id;
  if (at === state.you) {
    dropWalker(state.you);
    if (was !== at) sendMove({ desk: state.you });
  } else {
    w ||= addWalker(order[own], s.pos);
    w.run++;
    w.el.classList.add('is-keys');
    place(w, s.pos);
    w.key = `c${s.pos.x},${s.pos.y}`;
    w.face = face;
    w.stride = (w.stride + 1) % 3;
    if (at) pose(w.sprite, 1, facingSeat(plan.desks[s.at], s.pos)); else pose(w.sprite, w.stride, face);
    sendMove({ cell: [s.pos.x, s.pos.y] });
  }
  me.at = at;
  if (at !== was) { leave(); if (at) arrive(at); }
  markTarget();
  follow();
}

// ---- A teammate's panel (3.5) ----

// Its pages (3.6: "Chat | Live"), one tab each in the panel's bar. This is the
// one place the tab row lives. A card adds its page with addVisitPage:
//   { id, label, node, show(member), update(member), hide() }
// `first: true` puts it before the others (Chat). With one page there is no tab row.
const visitPages = [];
let visitPage = null;      // the page showing
export function addVisitPage(page) {
  if (visitPages.some(p => p.id === page.id)) return;
  if (page.first) visitPages.unshift(page); else visitPages.push(page);
  if (dom) mountVisitPages();
}
function mountVisitPages() {
  const tabs = dom.visit.querySelector('.ov-tabs');
  const tab = (id, label) => {
    const b = el('button', { type: 'button', textContent: label });
    b.setAttribute('role', 'tab');
    b.dataset.page = id;
    b.onclick = () => showVisitPage(id);
    return b;
  };
  tabs.replaceChildren(...visitPages.map(p => tab(p.id, p.label)));
  tabs.hidden = visitPages.length < 2;      // one page needs no row
  tabs.setAttribute('role', 'tablist');
  for (const p of visitPages) { if (p.node.parentNode !== dom.visit) { p.node.hidden = true; dom.visit.append(p.node); } }
  markVisitPage();
}
function markVisitPage() {
  const id = visitPage?.id || '';
  for (const b of dom.visit.querySelectorAll('.ov-tabs button')) b.setAttribute('aria-selected', String(b.dataset.page === id));
  for (const p of visitPages) p.node.hidden = p !== visitPage;
}
// One page at a time. A page is told when it goes, so Live stops the moment it is out of sight.
function showVisitPage(id) {
  const next = visitPages.find(p => p.id === id) || null;
  if (next === visitPage) return;
  visitPage?.hide?.();
  visitPage = next;
  markVisitPage();
  const m = order.find(x => x.id === visit);
  if (m) visitPage?.show?.(m);
}

function fillVisit() {
  const m = order.find(x => x.id === visit);
  if (!m) return hideVisit();
  const line = memberLine(m), v = dom.visit, asked = visitMode === 'asked';
  const title = asked ? `${m.name} asked your agent` : m.name;
  v.setAttribute('aria-label', asked ? title : `${m.name}’s agent`);
  v.dataset.mode = visitMode;
  v.querySelector('.ov-name').textContent = title;
  v.querySelector('.ov-tabs').hidden = asked || visitPages.length < 2;
  const status = v.querySelector('.billion-status');
  status.hidden = asked;
  status.dataset.mood = MOODS[line.state];
  status.classList.toggle('is-fallback', line.fallback);
  status.querySelector('.billion-status-text').textContent = line.text;
  v.dataset.state = line.state;
  showThread(asked ? 'asked' : 'ask', m);
  visitPage?.update?.(m);
}
// Two uses of the one panel: `ask`, my thread with the agent whose desk I am
// at; `asked`, what that teammate asked my agent (opened from their row).
function openVisit(id, mode = 'ask') {
  if (panelOpen) setPanel(false, { remember: false, away: true });
  const arriving = visit !== id;
  visit = id;
  visitMode = mode;
  // Every arrival opens on Chat: a screen is watched only by opening Live. The thread of what they asked my agent has no other page.
  if (arriving || mode === 'asked') showVisitPage('chat');
  fillVisit();
  if (!visit) return;
  document.body.classList.add('office-visit-open');
  document.dispatchEvent(new CustomEvent('office-visit', { detail: mode === 'ask' ? id : null }));
  document.dispatchEvent(new CustomEvent('office-asked', { detail: mode === 'asked' ? id : null }));
  follow();
}
// The read-only thread of what a teammate asked my agent (3.7). No walking:
// it is about my own agent. Its row's button again puts it away.
export function openAsked(id) {
  if (!shown || !order.some(m => m.id === id) || id === state.you) return;
  if (visit === id && visitMode === 'asked') return closeVisit();
  if (!wide()) setView('office');
  openVisit(id, 'asked');
}
// Out of sight. I am still standing there, and they still see me.
function hideVisit() {
  if (!visit) return;
  const had = dom.visit.contains(document.activeElement);
  showVisitPage('');
  visit = null;
  hideThread();
  document.body.classList.remove('office-visit-open');
  document.dispatchEvent(new CustomEvent('office-visit', { detail: null }));
  document.dispatchEvent(new CustomEvent('office-asked', { detail: null }));
  if (had) desks.get(me.at)?.el.focus({ preventScroll: true });
}
function closeVisit() {
  hideVisit();
  follow();
}

// Only the screens move. Away screens are off: drawn once.
function paint(all = false) {
  const now = Date.now(), frozen = still();
  for (const d of desks.values()) if (d.ctx && (all || d.look !== 'away')) drawScreen(d.ctx, d.look, now, frozen);
}

// One timer for every screen; none while the tab is hidden, the room is not on
// screen, motion is reduced or everyone is Away.
function syncTicker() {
  const run = shown && !document.hidden && !still() && [...desks.values()].some(d => d.look !== 'away');
  if (run && !ticker) ticker = setInterval(() => { if (dom.room.offsetParent !== null) paint(); }, 400);
  else if (!run && ticker) { clearInterval(ticker); ticker = null; }
}

// Cover: the picture fills the room area at one scale; what does not fit scrolls.
function layout() {
  if (!shown) return;
  const rw = dom.room.clientWidth, rh = dom.room.clientHeight;
  // The panel covers the room from the room's own left edge in a narrow window.
  document.body.style.setProperty('--office-left', `${dom.room.offsetLeft}px`);
  if (!rw || !rh) return;
  zoom = Math.max(rw / WW, rh / WH);
  dom.floor.style.setProperty('--z', zoom);
  Object.assign(dom.floor.style, { width: `${WW * zoom}px`, height: `${WH * zoom}px` });
  follow(true);
}

// The view follows what matters: the desk I am at, or my agent while it
// walks. At rest the room is centred; it moves only as far as it must to keep
// that spot clear of the edges, and of whichever panel is out.
// How much of the room's right side the panel that is out covers.
function coveredRight() {
  const panel = visit ? dom.visit : panelOpen ? document.getElementById('terminal-panel') : null;
  return window.innerWidth > 900 && panel ? panel.offsetWidth : 0;
}
function follow(jump = false) {
  if (!shown || !dom.room.clientWidth) return;
  const pw = coveredRight();
  Object.assign(dom.spacer.style, { left: `${WW * zoom}px`, width: `${pw}px` });
  const at = plan.desks[me.at && !me.to ? slotOf(me.at) : -1], w = walkers.get(state?.you);
  const p = at ? { x: at.x + DESK.w / 2, y: at.y + 90 } : w ? w.pos : { x: WW / 2, y: 0 };
  const vw = dom.room.clientWidth - pw, vh = dom.room.clientHeight;
  const maxL = Math.max(0, WW * zoom - vw), maxT = Math.max(0, WH * zoom - vh), m = Math.min(110 * zoom, vw / 3);
  const fit = (c, lo, hi, max) => Math.max(0, Math.min(max, Math.max(hi, Math.min(lo, c))));
  const left = fit(maxL / 2, p.x * zoom - m, p.x * zoom + m - vw, maxL), top = fit(0, p.y * zoom - m, p.y * zoom + m - vh, maxT);
  dom.scroller.scrollTo?.({ left, top, behavior: jump || still() ? 'auto' : 'smooth' });
}

const savedPanel = () => { try { return localStorage.getItem(PANEL_KEY) === '1'; } catch { return false; } };

// My own panel: the tab row and the open tab's page, pulled out from the right.
function setPanel(open, { remember = true, away = remember } = {}) {
  panelOpen = !!open;
  if (panelOpen) hideVisit();      // one panel at a time; my agent stays where it is
  document.body.classList.toggle('office-panel-open', panelOpen);
  dom.mine.setAttribute('aria-pressed', String(panelOpen));
  if (remember) { try { localStorage.setItem(PANEL_KEY, panelOpen ? '1' : '0'); } catch {} }
  // Out of sight, it keeps neither the keyboard nor a blinking caret.
  const panel = document.getElementById('terminal-panel');
  if (!panelOpen && wide() && panel?.contains(document.activeElement)) dom.mine.focus();
  // The mic and the chat's reading have their buttons in the panel (app.js stops them).
  if (!panelOpen && away) document.dispatchEvent(new Event('office-panel-away'));
  follow();
}

function show() {
  if (shown) return;
  shown = true;
  if (!dom) { dom = build(); mountVisitPages(); }
  document.getElementById('btn-job-board')?.before(dom.mine);
  document.getElementById('terminal-panel')?.before(dom.room);
  document.getElementById('terminal-panel')?.after(dom.visit);
  document.querySelector('#terminal-panel .tabs-wrap')?.append(dom.close);
  // The phone's bar becomes Team | Office | Agents.
  const files = document.querySelector('#mobile-nav [data-view="files"]');
  if (files) {
    filesLabel = files.innerHTML;
    files.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><circle cx="5" cy="4.5" r="2"/><path d="M1.5 12c0-2.2 1.5-3.5 3.5-3.5S8.5 9.8 8.5 12"/><circle cx="10" cy="5.5" r="1.5"/><path d="M10 8.5c1.6 0 2.5 1.1 2.5 2.8"/></svg>Team';
    files.after(dom.navOffice);
  }
  document.body.classList.add('in-office');
  setPanel(savedPanel(), { remember: false });
  // A window between phone and desktop width starts with the left panel hidden (spec 3.9).
  // Once per visit: an office that comes back after an outage does not move the owner again.
  // After this message's other listeners: the Teammates list opens an empty left panel on joining.
  if (!entered && wide() && window.innerWidth <= 900) queueMicrotask(() => {
    if (!shown || document.getElementById('explorer-panel')?.classList.contains('collapsed')) return;
    document.getElementById('btn-toggle-explorer')?.click();
    collapsedLeft = true;
  });
  // A phone shows one view: the room, or my own pages if that is what was open last.
  if (!entered && !wide()) setView(panelOpen ? 'terminal' : 'office');
  entered = true;
  layout();
}

function hide() {
  if (!shown) return;
  shown = false;
  syncTicker();
  // Nobody is walking in a room that is not there; the office says where everyone is when it is back.
  hideVisit();
  for (const id of [...walkers.keys()]) dropWalker(id);
  clearTimeout(sendTimer);
  sendTimer = sendNext = null;
  Object.assign(me, { at: null, to: null, arrive: null, via: null, acted: 0 });
  placed = false;
  if (renaming) {
    renaming = false;
    for (const n of dom.room.querySelectorAll('.or-rename, .or-rename-err')) n.remove();
    dom.room.querySelector('.or-plate[hidden]')?.removeAttribute('hidden');
  }
  // Today's layout gets its left panel back if entering the office hid it.
  if (collapsedLeft && document.getElementById('explorer-panel')?.classList.contains('collapsed')) document.getElementById('btn-toggle-explorer')?.click();
  collapsedLeft = false;
  document.body.classList.remove('in-office', 'office-panel-open');
  document.body.style.removeProperty('--office-left');
  dom.mine.remove(); dom.room.remove(); dom.close.remove(); dom.navOffice.remove(); dom.visit.remove();
  const files = document.querySelector('#mobile-nav [data-view="files"]');
  if (files && filesLabel !== null) files.innerHTML = filesLabel;
  filesLabel = null;
  if (document.body.dataset.view === 'office') setView('terminal');
}

// `office-state` from the app's socket.
export function setRoomState(next) {
  state = next;
  const online = !!next?.joined && next.connection === 'online';
  if (online) lostAt = null;
  // Stepping out or leaving is the owner's doing; coming back in starts over. An outage does not.
  if (!next?.joined || ['off', 'out', 'stopped'].includes(next.connection)) entered = false;
  else if (shown && lostAt === null) lostAt = Date.now();
  clearTimeout(fallbackTimer);
  fallbackTimer = null;
  if (!roomShown(next, shown && lostAt !== null ? Date.now() - lostAt : null)) { lostAt = null; return hide(); }
  if (online) members = Array.isArray(next.members) ? next.members : [];
  // Unreachable: the room stays as last heard for 10 seconds, then gives way
  // to today's layout until the office answers. A stale room is never kept.
  else fallbackTimer = setTimeout(() => setRoomState(state), FALLBACK_MS - (Date.now() - lostAt) + 1);
  show();
  render();
}

// The page lost its own app (ws.js): nothing is known, so the room has its 10 seconds.
export function roomLost() {
  if (state?.joined && state.connection === 'online') setRoomState({ ...state, connection: 'retrying' });
}

// The open view changed (an agent, Agent007 or Jobs). When the owner did that
// from outside the panel (the Job Board button, an agent in Projects, a
// shortcut, starting an agent), the panel comes out to show it.
let gesture = false, spawnUntil = 0;
export function officeViewSwitched() {
  if (!shown || panelOpen || !wide()) { spawnUntil = 0; return; }
  if (!gesture && Date.now() > spawnUntil) return;
  spawnUntil = 0;
  setPanel(true);
}

if (typeof document !== 'undefined') {
  const mark = (e) => {
    if (!shown) return;
    gesture = true;
    setTimeout(() => { gesture = false; }, 0);
    // A new agent's tab arrives from the server a moment after Start.
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('#spawn-form') && (e.type === 'click' ? target.closest('#btn-spawn-start') : e.key === 'Enter')) spawnUntil = Date.now() + 30_000;
  };
  document.addEventListener('click', mark, true);
  document.addEventListener('keydown', mark, true);
  // A key that belongs to a terminal, a text box or something open over the page is not the room's.
  const elsewhere = (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('input, textarea, select, [contenteditable], .xterm, dialog, .settings-panel, #spawn-form, .tab-menu, [role="tablist"], [role="menu"]')) return true;
    if (document.body.classList.contains('diff-open')) return true;
    const modal = document.getElementById('dir-browser-modal');
    return !!document.querySelector('.settings-panel:not([hidden])') || (!!modal && modal.style.display !== 'none');
  };
  // Esc puts the panel away. I stay where I am.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !shown || !(panelOpen || visit) || e.defaultPrevented || elsewhere(e)) return;
    if (visit) return closeVisit();
    if (!wide()) return;
    me.via = null;
    setPanel(false);
  });
  // The arrow keys walk my agent, and the page does not scroll with them.
  // Not while a text field or the terminal has them, with Cmd, Ctrl or Alt
  // held, on a phone, or while the office is not answering.
  const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
  document.addEventListener('keydown', (e) => {
    const dir = Object.hasOwn(ARROWS, e.key) ? ARROWS[e.key] : null;
    if (!dir || !shown || !wide() || state?.connection !== 'online' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || elsewhere(e)) return;
    e.preventDefault();
    step(...dir);
  });
  document.addEventListener('visibilitychange', syncTicker);
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => { if (shown) { paint(true); syncTicker(); } });
}
