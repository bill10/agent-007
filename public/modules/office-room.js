// The team office's room (docs/office-spec.md 3.1 to 3.3, 3.5, 3.9, 3.10, 5).
//
// While this app is connected to an office the main area is the room: one
// generated picture with the desks, chairs, planters and people as sprites
// over it, and each monitor's screen drawn in code for the agent's state. The
// owner's own pages (the tab row and what it shows) become a panel that pulls
// out from the right, opened by "My Agent" (an agent) and "Job Board"
// in the top bar.
//
// My agent walks (section 4): a click on a desk or a teammate's row, or the
// arrow keys. Arriving at a teammate's desk pulls out that teammate's panel;
// at my own, mine. Where everyone stands comes with `office-state`, and each
// page draws the walk itself. The floor plan is office-geometry.js, which the
// office server checks every move against.
//
// Not in an office yet, the room is the solo room (3.11): the same room with
// one desk, my own Agent007's, drawn from this app's own status with no server
// and no connection, and a card with the two ways in: Invite teammates and
// Join my team (office-onboard.js). Stepped out, or the office unreachable for
// 10 seconds, none of this is in the page: the button, the room and the
// phone's Office button are taken out again and the layout is today's. With
// user accounts on there is no Agent007 and no office, solo or not.
//
// Names and status lines come from other people's apps: text nodes only.

import { authHeaders } from './auth.js';
import { memberLine } from './office-settings.js';
import { openInvite } from './office-invite.js';
import { askPage, showThread, hideThread, focusAsk } from './office-chat.js';
import { mountSay, say } from './office-say.js';
import { setView, billionStatus, waitingItems, boardActive, boardBehind } from './state.js';
// Circular with both, which is fine: each is called only at event time.
import { viewOnScreen, showAgentView, viewSwitched } from './terminal.js';
import { setOwnCharacter } from './stations.js';
import { showJobBoard } from './jobs.js';
import { openJoin, takeJoinLink } from './office-onboard.js';
import { applyDrawer, drawerHandle, savedDrawer } from './office-drawer.js';
import {
  WW, WH, DESK, CELL, PLANT, STATION_H, SEATS, SPOTS, STEP, cleanCell, deskAt, deskLayout, drawnX, drawnY, facingSeat, feetBlocked, freeSpot, homePoint, keyStep, placeAt,
  roomPlan, route, spotFacing, spotNear, spotPoint,
} from './office-geometry.js';

export { WW, DESK, SEATS, deskLayout };

// Everything is placed in the room picture's own pixels ("u") and drawn at one
// scale, --z CSS px per u (roomView below).
const ART = 'assets/office/';
const SHRINK = 0.78;                              // how big the room is drawn, of the scale at which its picture fills the area
const FILL_H = 1024;                              // the height that scale is reckoned from; the room is deeper (WH)
const PICTURE_H = 1320;                           // room.jpg: the room with the most extra aisle floor a window can show (roomView, `extra`)
const SEAM = 777;                                 // the line between two rows of planks where that floor comes in
const MIN_ZOOM = 0.55;                            // in a small window, no smaller than this: names still fit their desks
const MEETING_Y = 793;                            // the top of the meeting room in the picture
const SURROUND = { w: 2536, x: 500 };             // the floor and wall past the picture's sides, as deep as it; the picture starts at x, and it repeats sideways
const WIN = { x: 146, y: 10, w: 1245, h: 136 };   // the window band: the sky shows through its panes
const LOUNGE = { x: 13, bottom: 17, w: 368, h: 319 };   // a lounge in its corner: from the window's side, from the room's bottom edge
const CHAIR = { w: 67, h: 73 }, RUG = { w: 174, h: 98 };
const SCR = { x: 61, y: 5, w: 81, h: 39 };        // the screen inside the desk sprite's bezel
const SW = 27, SH = 13;                           // the screen canvas: 3u a pixel, the art's own pixel size
const SEAT = { x: 59, y: 36 };                    // a working agent's cell at its desk: seated, from behind
// Waiting and idle: one sprite of the agent on its chair, turned round (seat_N.png,
// 8 cells of 96 by 128 in one row, clockwise seen from above from the back: the
// front view is cell 4). Castors on the cell's bottom edge, the chair's post on
// its centre line: where the working look's chair stands.
// Waiting rests on the front view, facing the room: the one look that wants
// its owner, so it alone faces us. Idle rests on a direction of its own
// (pickRest): any of the other 7 cells, each drawn in its own right (back to
// the room facing its desk, the back and front three-quarters, the sides),
// none a mirror of another.
const TURNED = { x: DESK.w / 2 - 48, y: STATION_H - 128, w: 96, h: 128 }, FRONT = 4;
export const RESTS = [0, 1, 2, 3, 5, 6, 7];
// An idle agent spins its chair now and then: a pause, then round (a turn
// takes 1.5 to 4 s), sometimes a whole turn more, to a new resting direction.
const SPIN = { pause: [3000, 20000], first: [1000, 15000], turn: [1500, 4000], twice: 0.3 };
const FALLBACK_MS = 10_000;                       // unreachable this long: back to today's layout (spec 3.9)
const PANEL_KEY = 'agent007-office-panel';
const STATE_WORDS = { working: 'Working', waiting: 'Needs its owner', idle: 'Idle', away: 'Away' };
const MOODS = { working: 'busy', waiting: 'stuck', idle: 'idle', away: 'gone' };   // the bar's dot, as the Agent007 bar names them
const FACE = { down: 0, up: 1, right: 2, left: 3 };   // the sheet's rows: towards us, away, right, left
const KEY_MS = 125;                               // a floor cell by arrow key: 8 a second
const VIEW_MS = 90;                               // how far behind a key-walk the room's view trails
const ARROWS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
const SEND_MS = 200;                              // `move` at most 5 a second, under the office's 6
const ECHO_MS = 1500;                             // my own steps are ahead of what the office says back
const NOTICE_MS = 7000;                           // how long a refusal stays written in the room

// Which of the four looks a member's desk has: working, waiting, idle or away.
export const lookOf = (m) => memberLine(m).state;

// An idle agent's resting direction, a cell of RESTS: not `from` (a spin
// ends somewhere new), and none of `near` (its neighbours' rests) while there
// is a choice.
export function pickRest(near = [], from = null, rand = Math.random) {
  const fresh = RESTS.filter(c => c !== from), free = fresh.filter(c => !near.includes(c));
  const pool = free.length ? free : fresh;
  return pool[Math.min(pool.length - 1, Math.floor(rand() * pool.length))];
}

// A spin from one rest to the next: clockwise, the way the sheet runs, in
// cells. A nudge of a cell or two is no spin, so that goes a whole turn more,
// as `twice` does.
export function spinSteps(from, to, twice = false) {
  const steps = (((to - from) % 8) + 8) % 8;
  return steps + (twice || steps < 3 ? 8 : 0);
}

// Whether the room is what the main area shows. `lostFor` is how long the
// office has been unreachable, null when this page never saw it connected.
export function roomShown(state, lostFor = null) {
  if (!state?.joined) return state?.allowed === true;      // the solo room
  if (state.connection === 'online') return true;
  return ['connecting', 'retrying'].includes(state.connection) && lostFor !== null && lostFor < FALLBACK_MS;
}

const ago = (at, now) => {
  const min = Math.floor((now - new Date(at || NaN).getTime()) / 60000);
  if (!(min >= 1)) return 'just now';
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} h ago`;
};

// The solo room's one member: my own Agent007, as this app sees it. The state
// is the one the app would tell an office (server.js officeFacts): its terminal
// asks something, or it rests with questions open, is "waiting".
export const SOLO = 'solo';
export function soloMember(s = billionStatus, items = waitingItems) {
  const open = Array.isArray(items) && items.some(i => i?.status === 'open');
  const state = !s?.running ? 'idle' : s.question ? 'waiting' : s.working ? 'working' : open ? 'waiting' : 'idle';
  const workers = Math.max(0, Math.trunc(Number(s?.workers)) || 0);
  return {
    id: SOLO, name: 'Agent007', seat: 0, character: 0, online: true, lastSeen: null, position: { desk: SOLO },
    status: { state, line: (typeof s?.text === 'string' && s.text) || STATE_WORDS[state], by: 'server', workers, at: null },
  };
}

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
let solo = false;        // the room shown is the solo room
let joinLink = null;     // a team link handed over in the address, waiting for the office-state to open Join with
let lostAt = null, fallbackTimer = null;
let panelOpen = false;
let dom = null;          // { room, scroller, floor, spacer, mine, close, navOffice }
let zoom = 1, left0 = 0, extra = 0;  // CSS px per u, where the picture's left edge is on the ground, and the aisle's extra floor in u
let side = 0;            // the floor beside the picture, each side, in u: how far out the lounges are drawn
let ticker = null;
let spinTimer = 0;       // the next idle chair to spin (syncSpins)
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
const me = { at: null, to: null, arrive: null, via: null, acted: 0 };
let opener = null;       // what had the keyboard when a panel was asked for: it gets it back on close
let visit = null;        // the teammate whose panel is out
let visitMode = 'ask';   // 'ask': my thread with their agent; 'asked': theirs with mine
const slotOf = (id) => order.findIndex(m => m.id === id);

function build() {
  const sky = el('div', { className: 'or-sky' });
  box(sky, WIN.x, WIN.y, WIN.w, WIN.h);
  const spacer = el('i', { className: 'or-spacer' });
  // Everything from the aisle down hangs from the bottom edge (layout below).
  const floorLow = el('div', { className: 'or-low' }), groundLow = el('div', { className: 'or-low' });
  // The lounges stand in the window's bottom corners (layout below); the right one is the left one, turned round.
  const lounges = ['or-lounge', 'or-lounge or-flip'].map(cls => art('lounge', cls, 0, 0, LOUNGE));
  for (const l of lounges) l.style.top = `calc(100% - ${LOUNGE.bottom + LOUNGE.h}px * var(--z))`;
  const floor = el('div', { className: 'or-floor' }, floorLow, ...lounges, sky, art('window', 'or-win', WIN.x, WIN.y, WIN), spacer);
  const ground = el('div', { className: 'or-ground' }, groundLow, floor);
  const scroller = el('div', { className: 'or-scroller' }, ground);
  const room = el('div', { className: 'office-room', id: 'office-room' }, scroller);
  room.setAttribute('role', 'region');
  room.setAttribute('aria-label', 'The office');
  // The room is a picture. Its text is the desks: each is a button whose name
  // says who sits there, in what state, with what status line, and who stands
  // at it. This line says how to move.
  const hint = el('p', { className: 'sr-only or-hint' });
  // A refusal with no other place to be said (walking faster than the office follows).
  const notice = el('p', { className: 'or-notice', hidden: true });
  notice.setAttribute('role', 'status');
  room.prepend(hint);
  // The solo room's two ways in, at the room's foot, clear of my own desk.
  const invite = el('button', { type: 'button', className: 'or-solo-btn is-primary', textContent: 'Invite teammates' });
  invite.onclick = () => openInvite();
  const joinBtn = el('button', { type: 'button', className: 'or-solo-btn', textContent: 'Join my team' });
  joinBtn.onclick = () => openJoinHere('', joinBtn);
  const soloCard = el('section', { className: 'or-solo', hidden: true },
    el('h2', { id: 'or-solo-title', textContent: 'Just you so far' }),
    el('p', { textContent: 'Invite your teammates to this office, or join the one your team already has.' }),
    el('div', { className: 'or-solo-actions' }, invite, joinBtn));
  soloCard.setAttribute('aria-labelledby', 'or-solo-title');
  // The host's way back to the team link (office-invite.js); a member who does not host has none.
  const hostInvite = el('button', { type: 'button', className: 'or-invite', textContent: 'Invite teammates', hidden: true });
  hostInvite.onclick = () => openInvite();
  room.append(notice, hostInvite, soloCard);

  const mine = el('button', { type: 'button', className: 'topbar-btn', id: 'btn-my-agent', title: 'Pull out your own agent’s panel' });
  mine.innerHTML = '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="1" y="1.5" width="10" height="9" rx="1"/><path d="M6.5 1.5v9"/></svg>My Agent';
  mine.setAttribute('aria-controls', 'terminal-panel');
  mine.onclick = () => toggleView('agent');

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
  const visitEl = el('section', { className: 'office-visit', id: 'office-visit', tabIndex: -1 },
    el('div', { className: 'billion-bar' },
      el('span', { className: 'ov-name' }),
      el('div', { className: 'billion-subtabs ov-tabs', hidden: true }),
      el('div', { className: 'billion-status' }, el('span', { className: 'billion-status-dot' }), el('span', { className: 'billion-status-text' })),
      visitClose),
    );
  // Both panels' left edge; mine is put on the terminal panel by show().
  visitEl.append(drawerHandle(() => follow()));
  const grip = drawerHandle(() => follow());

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
  return { room, scroller, ground, groundLow, floor, floorLow, lounges, spacer, mine, close, grip, navOffice, visit: visitEl, hint, notice, invite: hostInvite, soloCard };
}

// One desk: back to front, my rug, the desk and its screen, the agent, the
// chair's back over it. Waiting or idle, the agent has turned its chair round
// to face the room: one sprite of the two (TURNED), with the empty chair kept
// under it for when the agent walks off. Idle, the chair spins now and then
// (syncSpins), and comes to rest facing somewhere new. `rest` is where an
// idle agent already rests, kept when its desk is redrawn.
function buildDesk(m, mine, look, rest) {
  // Solo, there is no office to keep a name in: my plate is a plain plate.
  const renames = mine && !solo;
  const node = el('div', { className: `or-desk is-${look}${mine ? ' is-you' : ''}`, tabIndex: 0 });
  // My own holds the rename button, so it is a group; both walk there on a click or Enter.
  node.setAttribute('role', renames ? 'group' : 'button');
  node.onclick = (e) => { if (!e.target.closest('.or-plate, .or-rename')) walkTo(m.id, node); };
  node.onkeydown = (e) => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); walkTo(m.id, node); } };
  const bubble = el('span', { className: 'or-bubble' },
    el('i', { className: 'or-dot' }), el('span', { className: 'or-bubble-full' }), el('span', { className: 'or-bubble-meta' }));
  bubble.setAttribute('aria-hidden', 'true');

  const turned = look === 'idle' || look === 'waiting';
  const sheet = Number.isInteger(m.character) && m.character >= 0 && m.character <= 5 ? m.character : 0;
  const person = el('span', { className: turned ? 'or-person or-seat' : 'or-person' });
  if (look !== 'idle') rest = undefined;
  else if (!RESTS.includes(rest)) rest = pickRest(nearRests(m.id));
  if (turned) {
    person.style.backgroundImage = `url(${ART}seat_${sheet}.png)`;
    person.style.setProperty('--rest', look === 'idle' ? rest : FRONT);
    box(person, TURNED.x, TURNED.y, TURNED.w, TURNED.h);
  } else {
    person.style.backgroundImage = `url(${ART}person_${sheet}.png)`;
    // The sheet: 3 columns (stride, stand, stride) by 5 rows; row 4 is seated from behind.
    person.style.backgroundPosition = `calc(${-CELL.w}px * var(--z)) calc(${-4 * CELL.h}px * var(--z))`;
    box(person, SEAT.x, SEAT.y, CELL.w, CELL.h);
  }

  const canvas = el('canvas', { className: 'or-screen', width: SW, height: SH });
  canvas.setAttribute('aria-hidden', 'true');
  box(canvas, SCR.x, SCR.y, SCR.w, SCR.h);

  const chairX = (DESK.w - CHAIR.w) / 2, chairY = STATION_H - CHAIR.h;
  const shade = el('span', { className: 'or-shade' });     // under the castors
  box(shade, chairX - 8, STATION_H - 22, CHAIR.w + 16, 22);
  node.append(bubble);
  if (mine) node.append(art('rug', 'or-rug', (DESK.w - RUG.w) / 2, STATION_H - RUG.h + 14, RUG));
  node.append(shade);
  // Turned round, the chair is in the agent's sprite; this one shows only while the agent is away from it.
  const chair = art('chair', turned ? 'or-chair is-spare' : 'or-chair', chairX, chairY, CHAIR);
  node.append(art('desk', 'or-d', 0, 0, DESK), canvas, ...(turned ? [chair, person] : [person, chair]));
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
  const plate = el(renames ? 'button' : 'span', { className: 'or-plate' },
    el('span', { className: 'or-plate-name', textContent: mine ? `${m.name} (you)` : m.name }));
  if (renames) {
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

  const entry = { el: node, look, ctx: canvas.getContext?.('2d') || null, m, seat: look === 'idle' ? person : null, rest };
  if (entry.seat) {
    const done = () => { if (!entry.spinning) return; person.classList.remove('is-spinning'); entry.spinning = false; entry.spinAt = Date.now() + between(SPIN.pause); syncSpins(); };
    person.addEventListener('animationend', done);
    person.addEventListener('animationcancel', done);
  }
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
  labelDesk(d);
}

// A desk's name for a screen reader: who sits there, in what state, its status
// line, and who is standing at it. With every desk's, that is the room in words.
const listed = (names) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
function labelDesk(d) {
  const line = memberLine(d.m), mine = d.m.id === state?.you, slot = slotOf(d.m.id);
  const here = order.filter(m => m.id !== state.you && whereIs(m)?.at === slot)
    .map(m => (mine && state.watching?.includes(m.id) ? `${m.name}, watching your agent’s screen,` : m.name));
  const meHere = !mine && me.at === d.m.id && !me.to, gone = mine && walkers.has(d.m.id);
  const said = STATE_WORDS[line.state] === line.text ? `${line.text}.` : `${STATE_WORDS[line.state]}. ${line.text}`;
  d.el.setAttribute('aria-label', [
    `${d.m.name}${mine ? ' (you)' : ''}: ${said}`,
    here.length ? `${listed(here)} ${here.length === 1 ? 'is' : 'are'} standing at this desk.` : '',
    meHere ? 'Your agent is standing here.' : gone ? (me.at && !me.to ? `Your agent is at ${order.find(m => m.id === me.at)?.name || 'another'}’s desk.` : 'Your agent is away from its desk.') : '',
    mine ? 'Your desk: Enter walks your agent back to it.' : meHere ? 'Enter opens this agent’s panel.' : 'Enter walks your agent to this desk.',
  ].filter(Boolean).join(' '));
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
  dom.invite.hidden = !state?.hosting;
  // Every member draws the same room: desks in seat order. A floor cell then
  // means the same place on every screen (spec 4).
  order = [...members].sort((a, b) => a.seat - b.seat).slice(0, SEATS);
  // My Agent007's tab above its terminal wears the character my desk has.
  setOwnCharacter(members.find(m => m.id === state?.you)?.character);
  plan = roomPlan(order.length);
  dom.floor.style.setProperty('--gap', plan.gap);      // a name plate may use the planter's width too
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
    const sig = [look, m.name, m.character, mine, solo, look === 'away' ? 0 : Math.min(5, Number(m.status?.workers) || 0)].join('\n');
    let d = desks.get(m.id);
    // A desk is rebuilt only when what it draws changed, so a status arriving
    // moves neither the keyboard focus nor a name being typed.
    if (!d || (d.sig !== sig && !(mine && renaming))) {
      const next = buildDesk(m, mine, look, d?.rest);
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
  const hint = solo ? 'Just your agent so far: its desk is a button, Enter on it opens your agent’s panel, and the arrow keys walk it. Under the room: Invite teammates, and Join my team.' : `${order.length} desk${order.length === 1 ? '' : 's'}, ${order.filter(m => m.online).length} in. Each desk is a button that says who is there. Enter on one walks your agent to it; the arrow keys walk it by hand.`;
  if (dom.hint.textContent !== hint) dom.hint.textContent = hint;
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
  for (const node of [w.el, w.tag]) { node.style.setProperty('--x', drawnX(p.x, p.y, side)); node.style.setProperty('--y', drawnY(p.y, extra)); }
  w.el.style.zIndex = Math.round(p.y) + 1;
}
// Where a visitor's name goes (3.5), so it covers neither the host nor another
// name. Walking, and on the open floor, it is over the head. Beside a seat it
// is over the head and kept to that side of the desk. Behind a chair it is on
// the floor under the host's own name plate, where the host's head is not.
function seatTag(w, at = -1, pt = null) {
  const d = at >= 0 ? plan.desks[at] : null;
  const side = d ? facingSeat(d, pt) : '';
  const where = !side ? '' : side !== 'up' ? (side === 'left' ? 'right' : 'left') : `behind${[null, null, '-l', '-r', ''][spotNear(d, pt)]}`;
  if (where) w.tag.dataset.at = where; else delete w.tag.dataset.at;
  if (d) w.tag.style.setProperty('--plate', d.y + 180);
}

// An agent away from its own desk: on its feet, with its name. Its chair is empty meanwhile (3.2).
// A visitor's name tag. While it has Live open on my agent, it says so (3.7).
const tagText = (m) => (m.id === state.you ? 'You' : `${m.name}${state.watching?.includes(m.id) ? ' · watching' : ''}`);
function addWalker(m, pos) {
  const mine = m.id === state.you;
  const sheet = Number.isInteger(m.character) && m.character >= 0 && m.character <= 5 ? m.character : 0;
  const sprite = el('span', { className: 'or-person' });
  sprite.style.backgroundImage = `url(${ART}person_${sheet}.png)`;
  // The name is not part of the figure: names are a layer over every figure, so no body covers one.
  const tag = el('span', { className: `or-tag${mine ? ' is-me' : ''}`, textContent: tagText(m) });
  const node = el('div', { className: `or-walker${mine ? ' is-me' : ''}` }, sprite);
  for (const n of [node, tag]) n.setAttribute('aria-hidden', 'true');      // each desk's own name says who stands at it
  const w = { el: node, sprite, tag, pos, key: '', run: 0, face: 'down', stride: 1 };
  dom.floor.append(node, tag);
  place(w, pos);
  pose(sprite, 1, 'down');
  walkers.set(m.id, w);
  desks.get(m.id)?.el.classList.add('is-empty');
  syncSpins();
  return w;
}
function dropWalker(id) {
  const w = walkers.get(id);
  if (!w) return;
  w.run++;
  w.el.remove();
  w.tag.remove();
  walkers.delete(id);
  desks.get(id)?.el.classList.remove('is-empty');
  syncSpins();
}

// Walk straight legs at 300u a second, faster for a long walk so none takes
// more than about 2.4 seconds; frames change every 150ms. Reduced motion: the
// agent appears at the end. `ms`: how long this one walk takes instead.
function walk(w, pts, done, ms = 0) {
  const run = ++w.run;
  seatTag(w);
  const legs = [];
  // In short pieces, each as long as it is drawn: the pace is even where the floor is drawn wider or deeper.
  const drawn = (p) => [drawnX(p.x, p.y, side), drawnY(p.y, extra)];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 12)), at = (k) => ({ x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n });
    for (let k = 0; k < n; k++) {
      const p = at(k), q = at(k + 1), [px, py] = drawn(p), [qx, qy] = drawn(q);
      legs.push([p, q, Math.hypot(qx - px, qy - py)]);
    }
  }
  const total = legs.reduce((sum, l) => sum + l[2], 0);
  if (still() || !total || !window.requestAnimationFrame) { place(w, pts[pts.length - 1]); return done(); }
  const speed = ms ? total / ms * 1000 : Math.max(300, total / 2.4), t0 = performance.now();
  const frame = (now) => {
    if (run !== w.run) return;
    const gone = Math.max(0, now - t0) / 1000 * speed;
    let left = Math.min(total, gone), leg = legs[0];
    for (const l of legs) { leg = l; if (left <= l[2]) break; left -= l[2]; }
    const [a, b, len] = leg, k = len ? Math.min(1, left / len) : 1;
    place(w, { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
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
    else seatTag(w, t.at, t.pt), pose(w.sprite, 1, t.spot !== undefined ? spotFacing(t.spot) : t.at >= 0 ? facingSeat(plan.desks[t.at], t.pt) : w.face);
    done?.();
  };
  if (jump) { w.run++; place(w, t ? t.pt : home); return end(); }
  if (!t || t.spot !== undefined) return walk(w, route(plan, w.pos, t ? t.pt : home, own), end);
  // A key-walk arrives as cells, one or two at a time, SEND_MS apart: each takes a little longer than that, so the next one is there before it ends.
  const near = Math.hypot(t.pt.x - w.pos.x, t.pt.y - w.pos.y) <= 4 * STEP;
  walk(w, [w.pos, t.pt], end, near ? SEND_MS * 1.3 : 0);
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
  // Solo, where my agent stands is only what I did here: there is no office to say otherwise.
  if (solo && !jump) return markTarget();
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
  for (const [id, d] of desks) { d.el.classList.toggle('is-target', id === at); labelDesk(d); }
}

// `move` to my own app, which passes it to the office: at most 5 a second, the last one always sent.
let sendTimer = null, sendNext = null, sentAt = 0;
function sendMove(target) {
  if (solo) return;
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
// `asked`: by a click or Enter, not by stepping there with the arrow keys. Then
// the panel takes the keyboard (the question box), unless the owner has moved on
// to something else meanwhile. Stepping there leaves the keys to the walking.
function arrive(id, asked = false) {
  if (id !== state.you) {
    openVisit(id);
    const name = order.find(m => m.id === id)?.name;
    if (visit === id && name) say(`Your agent is at ${name}’s desk. ${name}’s panel is open.`);
    const active = document.activeElement;
    if (asked && wide() && visit === id && (!active || active === document.body || active === opener)) focusAsk();
    return;
  }
  hideVisit();
  // Opening it here shows my agent, whatever it was shut on.
  if (!wide()) setView('terminal');
  else if (!panelOpen) { setPanel(true, { remember: false }); me.via = 'desk'; }
  else return;
  if (boardActive) showAgentView();
}
// The first step away closes it. My own panel only if arriving opened it:
// pulled out with "My Agent" or "Job Board", it stays while I walk.
function leave(was) {
  if (visit && (was === undefined || was === visit)) hideVisit();
  if (me.via === 'desk' && panelOpen) setPanel(false, { remember: false, away: true });
  me.via = null;
}

// A click on a desk or a teammate's row: walk there along the aisles; the
// panel pulls out on arrival. On a phone it opens straight away, and the
// agent still walks for everyone else to see.
// `from` is what was clicked (a desk, a row of the list): the panel that opens
// takes the keyboard, and gives it back there when it closes.
export function walkTo(id, from = null) {
  if (!shown || !(solo || state?.connection === 'online')) return;
  letGo();
  opener = from;
  const host = slotOf(id), own = slotOf(state.you);
  if (host < 0 || own < 0) return;
  if (document.body.dataset.view !== 'office' && !wide()) setView('office');
  if (me.to === id) return;
  if (me.at === id && !me.to) return arrive(id, true);
  leave();
  let t = null;
  if (id !== state.you) {
    const spot = freeSpot(takenAt(host));
    t = { key: `d${id}:${spot}`, pt: spotPoint(plan.desks[host], spot), at: host, spot };
  }
  me.to = id;
  me.at = null;
  const phone = !wide();
  me.arrive = () => { me.to = me.arrive = null; me.at = id; markTarget(); if (!phone) arrive(id, true); follow(); };
  sendMove({ desk: id });
  markTarget();
  moveWalker(order[own], t, false, me.arrive);
  if (phone) arrive(id);
}

// ---- The arrow keys (spec 4) ----

// The page keeps track of which arrows are down, not the system's key repeat:
// that waits after the first press and then comes at a pace of its own. While
// one is down my agent glides cell after cell at one speed; let go, it ends the
// cell it is on.
const held = [];         // the arrows down now, the latest last
let pressed = null;      // the latest press that has not had its cell yet: a tap gets one even if it is over by then
let glide = null;        // the cell being walked: { w, run, from, to, gone (ms), slide }
let gliding = 0, last = 0;           // the frame loop: the frame asked for (0: not running), and when it last ran
let view = { left: 0, top: 0 };      // where a key-walk has the room's view, in fractions of a px
let seen = null;                     // the view's size as last measured (follow)
const letGo = () => { held.length = 0; pressed = null; };

// A key that belongs to a terminal, a text box or something open over the page is not the room's.
function elsewhere(e) {
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest('input, textarea, select, [contenteditable], .xterm, dialog, .settings-panel, #spawn-form, .tab-menu, [role="tablist"]:not(.ov-tabs), [role="menu"]')) return true;
  if (document.body.classList.contains('diff-open')) return true;
  const modal = document.getElementById('dir-browser-modal');
  return !!document.querySelector('.settings-panel:not([hidden])') || (!!modal && modal.style.display !== 'none');
}
const mayStep = (target) => shown && wide() && (solo || state?.connection === 'online') && !elsewhere({ target }) && !target?.closest?.('.ov-tabs, .office-resize');      // those two use the arrows themselves

// The next cell, if an arrow is down and none is being walked. Asked again at
// every cell, so anything that takes the keys away also ends the walk.
function drive(on = false) {
  if (glide || !(pressed || held.length)) return;
  if (!mayStep(document.activeElement)) return letGo();
  const key = pressed || held[held.length - 1];
  pressed = null;
  step(...ARROWS[key], on);
}

// One floor cell of 32u. What blocks turns the agent and moves nothing.
// Stepping into a teammate's standing area is arriving, as a click is; into my
// own chair is sitting down. `on`: straight on from the cell before.
function step(dx, dy, on) {
  const own = slotOf(state.you);
  if (own < 0) return;
  const face = dy < 0 ? 'up' : dy > 0 ? 'down' : dx < 0 ? 'left' : 'right';
  let w = walkers.get(state.you);
  const walking = !!me.to, was = walking ? null : me.at;
  const s = keyStep(plan, w ? w.pos : homePoint(plan.desks[own]), dx, dy, own, { side, extra });
  if (s.blocked && !walking) { if (w) { w.face = face; pose(w.sprite, 1, face); } return; }
  // A key takes over from a click-walk, where the agent is.
  me.to = me.arrive = null;
  const at = s.at < 0 ? null : order[s.at].id;
  if (at === state.you) {
    // Seated is where a held arrow ends too: not up again on the chair's other side.
    if (w) letGo();
    dropWalker(state.you);
    if (was !== at) sendMove({ desk: state.you });
  } else {
    w ||= addWalker(order[own], homePoint(plan.desks[own]));
    const from = w.pos, slide = !still();
    glide = { w, run: ++w.run, from, to: s.pos, at: s.at, gone: 0, slide };
    if (!slide) place(w, s.pos);
    seatTag(w, s.at, s.pos);
    w.key = `c${s.pos.x},${s.pos.y}`;
    w.face = face;
    // A frame a cell, so the feet keep to the floor. From standing it starts on a stride, the other foot each time.
    w.stride = on ? (w.stride + 1) % 3 : w.stride === 0 ? 2 : 0;
    pose(w.sprite, w.stride, face);
    sendMove({ cell: [s.pos.x, s.pos.y] });
  }
  me.at = at;
  if (at !== was) { leave(); if (at) arrive(at); }
  markTarget();
  const starting = !gliding;
  glideFrames();
  if (starting || at !== was) follow();      // it measures the view, which only a panel or the window changes
}

// On from keydown to keyup: every frame of a key-walk, and after it until the view has caught up.
function glideFrames() {
  if (gliding || !glide) return;
  last = performance.now();
  view = { left: dom.scroller.scrollLeft, top: dom.scroller.scrollTop };
  const frame = (now) => {
    // A frame that comes late is not made up for with a leap.
    const dt = Math.max(0, Math.min(100, now - last));
    last = now;
    // The view before the figure: scrolling after it has moved would lay the page out twice.
    trail(dt);
    if (glide && glide.w.run !== glide.run) { glide = null; drive(); }      // a click, or the office, has put my agent elsewhere
    if (glide) glide.gone += dt;
    if (glide?.gone >= KEY_MS) {
      const { w, to, at, gone } = glide;
      place(w, to);
      // Standing at a desk it is turned to the seat; on the open floor, the way it walked.
      pose(w.sprite, 1, at >= 0 ? facingSeat(plan.desks[at], to) : w.face);
      glide = null;
      drive(true);
      if (glide) glide.gone = gone - KEY_MS;
    }
    if (glide?.slide) {
      // Even as it is drawn: the floor is drawn wider and deeper in places.
      const { w, from, to, gone } = glide, k = gone / KEY_MS, mix = (a, b) => a + (b - a) * k;
      place(w, placeAt(mix(drawnX(from.x, from.y, side), drawnX(to.x, to.y, side)), mix(drawnY(from.y, extra), drawnY(to.y, extra)), { side, extra }));
    }
    // Asked last: the cell just begun, or the panel it opened, may have given the view somewhere new to go.
    gliding = glide || astray() ? window.requestAnimationFrame(frame) : 0;
  };
  gliding = window.requestAnimationFrame(frame);
}

// The room's view goes after a key-walk by a share of what is left each frame,
// so it neither starts nor stops with a jerk.
const astray = () => { const to = seen && aim(); return !!to && (to.left !== view.left || to.top !== view.top); };
function trail(dt) {
  if (!astray()) return;
  const to = aim(), k = still() ? 1 : 1 - Math.exp(-dt / VIEW_MS);
  const dx = to.left - view.left, dy = to.top - view.top;
  const near = Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5;
  view = near ? to : { left: view.left + dx * k, top: view.top + dy * k };
  dom.scroller.scrollTo?.({ ...view, behavior: 'auto' });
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
  tabs.setAttribute('aria-label', 'This agent’s pages');
  // A tablist: the arrows move between its tabs, Tab leaves it for the page.
  tabs.onkeydown = (e) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!step) return;
    const all = [...tabs.children], next = all[(all.indexOf(document.activeElement) + step + all.length) % all.length];
    e.preventDefault();
    next.click();
    next.focus();
  };
  for (const p of visitPages) {
    if (p.node.parentNode !== dom.visit) { p.node.hidden = true; dom.visit.append(p.node); }
    p.node.id ||= `office-page-${p.id}`;
    p.node.setAttribute('role', 'tabpanel');
    p.node.setAttribute('aria-label', p.label);
  }
  for (const b of tabs.children) b.setAttribute('aria-controls', `office-page-${b.dataset.page}`);
  markVisitPage();
}
function markVisitPage() {
  const id = visitPage?.id || '';
  for (const b of dom.visit.querySelectorAll('.ov-tabs button')) { b.setAttribute('aria-selected', String(b.dataset.page === id)); b.tabIndex = b.dataset.page === id ? 0 : -1; }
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
  opener = document.activeElement?.closest?.('.team-asked') || null;
  openVisit(id, 'asked');
  // Read-only: the panel itself takes the keyboard, so its title is read and Tab goes on into it.
  if (visit === id && wide()) dom.visit.focus({ preventScroll: true });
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
  // The keyboard goes back to what asked for the panel, or to the desk I am at.
  if (had) (opener?.isConnected ? opener : desks.get(me.at)?.el)?.focus({ preventScroll: true });
  opener = null;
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
  syncSpins();
}

// The resting directions of the idle agents at the desks either side of this
// member's and in front of or behind it, so pickRest can give it another.
function nearRests(id) {
  const i = slotOf(id), cols = plan?.cols || 1;
  if (i < 0) return [];
  const near = [i - cols, i + cols];
  if (i % cols) near.push(i - 1);
  if ((i + 1) % cols) near.push(i + 1);
  return near.map(j => order[j] && desks.get(order[j].id)).filter(d => d && d.look === 'idle').map(d => d.rest);
}

// Idle agents spin their chairs (spec 3.2): each desk waits a while of its
// own, then turns round at a speed of its own, so no two keep step, and comes
// to rest facing a new direction. The turn itself is a CSS animation over
// the sprite's cells; one timer for the room starts the next one due. None
// while the tab is hidden, the room is not on screen or motion is reduced:
// the agent sits still where it rests, and on coming back each desk draws a
// new wait.
const between = ([lo, hi]) => lo + Math.random() * (hi - lo);
function syncSpins() {
  clearTimeout(spinTimer);
  spinTimer = 0;
  // On a phone the room is one view of three: off screen under the others (office-room.css).
  const onScreen = wide() || document.body.dataset.view === 'office';
  const run = shown && onScreen && !document.hidden && !still(), now = Date.now();
  let next = Infinity;
  for (const d of desks.values()) {
    if (!d.seat) continue;
    if (!run || d.el.classList.contains('is-empty')) {
      d.spinAt = 0;
      if (d.spinning) { d.spinning = false; d.seat.classList.remove('is-spinning'); }
      continue;
    }
    if (d.spinning) continue;
    d.spinAt ||= now + between(SPIN.first);
    if (d.spinAt > now) { next = Math.min(next, d.spinAt); continue; }
    // It rests at the new direction from the start, under the animation, so the end shows no jump back.
    const from = d.rest, to = pickRest(nearRests(d.m.id), from), steps = spinSteps(from, to, Math.random() < SPIN.twice);
    d.spinning = true;
    d.rest = to;
    d.seat.style.setProperty('--from', from);
    d.seat.style.setProperty('--steps', steps);
    d.seat.style.setProperty('--spin', `${Math.round(between(SPIN.turn) * steps / 8)}ms`);
    d.seat.style.setProperty('--rest', to);
    d.seat.classList.add('is-spinning');
  }
  if (next < Infinity) spinTimer = setTimeout(syncSpins, next - now);
}

// How big the room is drawn in an area of rw by rh, and where. The one scale is
// SHRINK of what would fill the area with a picture WW by FILL_H, or less where
// the room would not fit the height: its bottom edge is in view, unless the
// area is too short even at MIN_ZOOM (under 637px), where the room scrolls. A
// deeper area shows more of the aisle's floor (`extra`, in u), so the lounges
// and the meeting room stand at its bottom edge. Where the room is narrower
// than the area it is centred, with more floor and wall each side, twice
// SURROUND's at most (it repeats); what does not fit scrolls.
export function roomView(rw, rh) {
  const cover = Math.max(rw / WW, rh / FILL_H);
  const z = Math.min(cover, Math.max(Math.min(cover * SHRINK, rh / WH), rw / (WW + 4 * SURROUND.x), MIN_ZOOM));
  const w = Math.max(rw, WW * z), h = Math.max(rh, WH * z);
  return { z, w, h, left: (w - WW * z) / 2, extra: h / z - WH };
}
function layout() {
  if (!shown) return;
  const rw = dom.room.clientWidth, rh = dom.room.clientHeight;
  // The panel covers the room from the room's own left edge in a narrow window.
  document.body.style.setProperty('--office-left', `${dom.room.offsetLeft}px`);
  if (!rw || !rh) return;
  const view = roomView(rw, rh);
  zoom = view.z; left0 = view.left;
  if (extra !== view.extra || side !== left0 / zoom) {
    extra = view.extra; side = left0 / zoom;
    for (const w of walkers.values()) place(w, w.pos);
  }
  const corner = LOUNGE.x - side;
  dom.lounges.forEach((l, right) => { l.style.left = `${(right ? WW - corner - LOUNGE.w : corner) * zoom}px`; });
  dom.floor.style.setProperty('--z', zoom);
  Object.assign(dom.floor.style, { left: `${left0}px`, width: `${WW * zoom}px`, height: `${view.h}px`, backgroundSize: `${WW * zoom}px ${PICTURE_H * zoom}px` });
  const around = { backgroundPositionX: `${left0 - SURROUND.x * zoom}px`, backgroundSize: `${SURROUND.w * zoom}px ${PICTURE_H * zoom}px` };
  Object.assign(dom.ground.style, around, { width: `${view.w}px`, height: `${view.h}px` });
  Object.assign(dom.groundLow.style, around);
  for (const low of [dom.groundLow, dom.floorLow]) low.style.top = `${SEAM * zoom}px`;
  // The solo card stands in the open aisle, clear of the meeting room; in a very short window, at the room's foot.
  dom.soloCard.style.bottom = `${Math.round(Math.max(20, rh - (MEETING_Y + extra) * zoom + 12))}px`;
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
  Object.assign(dom.spacer.style, { left: `${WW * zoom + left0}px`, width: `${pw}px` });
  dom.room.style.setProperty('--covered', `${pw}px`);      // the solo card centres in what is left
  seen = { vw: dom.room.clientWidth - pw, vh: dom.room.clientHeight };
  if (gliding && !jump) return;      // a key-walk's frames take the view there (trail)
  view = aim();
  dom.scroller.scrollTo?.({ ...view, behavior: jump || still() ? 'auto' : 'smooth' });
}
// Where the view should be, from sizes already measured: nothing here reads the page.
function aim() {
  const { vw, vh } = seen;
  const at = plan.desks[me.at && !me.to ? slotOf(me.at) : -1], w = walkers.get(state?.you);
  const p = at ? { x: at.x + DESK.w / 2, y: at.y + 90 } : w ? w.pos : { x: WW / 2, y: 0 };
  const px = left0 + drawnX(p.x, p.y, side) * zoom, y = drawnY(p.y, extra) * zoom, maxL = Math.max(0, WW * zoom + 2 * left0 - vw), maxT = Math.max(0, (WH + extra) * zoom - vh), m = Math.min(110 * zoom, vw / 3);
  const fit = (c, lo, hi, max) => Math.max(0, Math.min(max, Math.max(hi, Math.min(lo, c))));
  return { left: fit(maxL / 2, px - m, px + m - vw, maxL), top: fit(0, y - m, y + m - vh, maxT) };
}

const savedPanel = () => { try { return localStorage.getItem(PANEL_KEY) === '1'; } catch { return false; } };

// My own panel: the tab row and the open tab's page, pulled out from the right.
function setPanel(open, { remember = true, away = remember } = {}) {
  panelOpen = !!open;
  if (panelOpen) hideVisit();      // one panel at a time; my agent stays where it is
  document.body.classList.toggle('office-panel-open', panelOpen);
  document.dispatchEvent(new Event('view-shown'));      // terminal.js: the two buttons
  if (remember) { try { localStorage.setItem(PANEL_KEY, panelOpen ? '1' : '0'); } catch {} }
  // Out of sight, it keeps neither the keyboard nor a blinking caret.
  const panel = document.getElementById('terminal-panel');
  if (!panelOpen && wide() && panel?.contains(document.activeElement)) (boardActive && document.getElementById('btn-job-board') || dom.mine).focus();
  // The mic and the chat's reading have their buttons in the panel (app.js stops them).
  if (!panelOpen && away) document.dispatchEvent(new Event('office-panel-away'));
  follow();
}

// The top bar's My Agent ('agent') and Job Board ('board'): each shows its own
// view, or puts it away when that is what is on screen. Over the office that
// shuts the panel. With no panel (no office, a phone) the board gives way to
// what it was opened over.
export function toggleView(view) {
  const on = viewOnScreen() === view, from = document.body.dataset.view;
  if (shown && wide()) {
    me.via = null;
    setPanel(!on);
    if (on) return;
  } else if (on) {
    if (view === 'board') showAgentView();
    if (!wide()) setView(boardBehind.view === 'office' && !shown ? 'terminal' : boardBehind.view);
    return;
  }
  if (view === 'board') { setView('terminal'); showJobBoard({ from }); }
  else if (boardActive) showAgentView();
  else if (viewOnScreen() !== view) viewSwitched();      // a diff is over it: that closes it
}

function show() {
  if (shown) return;
  shown = true;
  if (!dom) { dom = build(); mountVisitPages(); }
  document.getElementById('btn-job-board')?.before(dom.mine);
  document.getElementById('terminal-panel')?.before(dom.room);
  document.getElementById('terminal-panel')?.after(dom.visit);
  document.querySelector('#terminal-panel .tabs-wrap')?.append(dom.close);
  document.getElementById('terminal-panel')?.append(dom.grip);
  applyDrawer(savedDrawer());
  // The phone's bar becomes Team | Office | Agents.
  // Solo there is no Teammates list: Projects stays Projects.
  const files = document.querySelector('#mobile-nav [data-view="files"]');
  if (files && solo) files.after(dom.navOffice);
  else if (files) {
    filesLabel = files.innerHTML;
    files.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><circle cx="5" cy="4.5" r="2"/><path d="M1.5 12c0-2.2 1.5-3.5 3.5-3.5S8.5 9.8 8.5 12"/><circle cx="10" cy="5.5" r="1.5"/><path d="M10 8.5c1.6 0 2.5 1.1 2.5 2.8"/></svg>Team';
    files.after(dom.navOffice);
  }
  document.body.classList.add('in-office');
  mountSay(true);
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
  letGo();
  window.cancelAnimationFrame(gliding);
  glide = null;
  gliding = 0;
  syncTicker();
  mountSay(false);
  clearTimeout(noticeTimer);
  dom.notice.hidden = true;
  heard = null;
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
  document.dispatchEvent(new Event('view-shown'));
  document.body.style.removeProperty('--office-left');
  dom.mine.remove(); dom.room.remove(); dom.close.remove(); dom.navOffice.remove(); dom.visit.remove(); dom.grip.remove();
  applyDrawer(null);
  document.body.classList.remove('office-drawer-dragging');
  opener = null;
  const files = document.querySelector('#mobile-nav [data-view="files"]');
  if (files && filesLabel !== null) files.innerHTML = filesLabel;
  filesLabel = null;
  if (document.body.dataset.view === 'office') setView('terminal');
}

// `office-state` from the app's socket.
export function setRoomState(next) {
  const alone = !next?.joined && next?.allowed === true;
  state = alone ? { ...next, you: SOLO, members: [] } : next;
  const online = !!next?.joined && next.connection === 'online';
  if (online || alone) lostAt = null;
  // Stepping out or leaving is the owner's doing; coming back in starts over. An outage does not.
  if (!next?.joined || ['off', 'out', 'stopped'].includes(next.connection)) entered = false;
  else if (shown && lostAt === null) lostAt = Date.now();
  clearTimeout(fallbackTimer);
  fallbackTimer = null;
  if (!roomShown(next, shown && lostAt !== null ? Date.now() - lostAt : null)) { lostAt = null; handOff(); return hide(); }
  // Solo to joined and back: the room is built again for what it now is.
  if (shown && alone !== solo) hide();
  solo = alone;
  if (solo) members = [soloMember()];
  else if (online) members = Array.isArray(next.members) ? next.members : [];
  // Unreachable: the room stays as last heard for 10 seconds, then gives way
  // to today's layout until the office answers. A stale room is never kept.
  else fallbackTimer = setTimeout(() => setRoomState(state), FALLBACK_MS - (Date.now() - lostAt) + 1);
  show();
  dom.soloCard.hidden = !solo;
  render();
  if (online) announce(next);
  handOff();
}

// My own Agent007's state changed (billion-status, waiting-list): the solo desk shows it.
export function soloChanged() {
  if (!shown || !solo) return;
  members = [soloMember()];
  render();
}

// Join my team: the dialog, and on joining the room becomes the joined room.
function openJoinHere(link, from = null) {
  return openJoin(state, { link, from, done: (joined) => { if (joined) setRoomState(joined); } });
}

// A team link's page opened this app with the link in the address. The
// address is cleared at once (takeJoinLink); the dialog opens with the link
// filled in once the app has said whether it is in an office. Nothing joins
// until the owner presses Join.
function handOff() {
  // With user accounts on the app may be in no office: the link waits, unused.
  if (joinLink === null || !(state?.joined || state?.allowed)) return;
  const link = joinLink;
  joinLink = null;
  openJoinHere(link);
}

// What changed that the picture shows and a screen reader cannot see (3.7): a
// teammate arrived at my desk, started or stopped watching my agent's screen,
// or asked my agent something. Said once each, politely; nothing on the first
// state heard, and nothing about anyone merely walking about.
let heard = null;      // { you, at: Set, watching: Set, unread: Map } as last heard
function announce(s) {
  const name = (id) => s.members.find(m => m.id === id)?.name;
  const now = {
    you: s.you,
    at: new Set(s.members.filter(m => m.id !== s.you && m.online && m.position?.desk === s.you).map(m => m.id)),
    watching: new Set(s.watching || []),
    unread: new Map(Object.entries(s.asks || {}).map(([id, c]) => [id, Number(c?.unread) || 0])),
  };
  const was = heard;
  heard = now;
  if (!was || was.you !== now.you) return;
  for (const id of now.at) if (!was.at.has(id) && name(id)) say(`${name(id)} is at your desk.`);
  for (const id of now.watching) if (!was.watching.has(id) && name(id)) say(`${name(id)} is watching your agent’s screen.`);
  for (const id of was.watching) if (!now.watching.has(id) && name(id)) say(`${name(id)} stopped watching your agent’s screen.`);
  // Not while that thread is the one on screen: its own page says what arrived.
  for (const [id, n] of now.unread) if (n > (was.unread.get(id) || 0) && name(id) && !(visit === id && visitMode === 'asked')) say(`${name(id)} asked your agent a question.`);
}

// `office-notice` from my own app: a sentence the office refused something with, written in the room for a few seconds.
let noticeTimer = null;
export function roomNotice(text) {
  if (!shown || typeof text !== 'string' || !text) return;
  dom.notice.textContent = text.slice(0, 300);
  dom.notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { dom.notice.hidden = true; }, NOTICE_MS);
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
  document.addEventListener('keydown', (e) => {
    if (!Object.hasOwn(ARROWS, e.key) || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !mayStep(e.target)) return;
    e.preventDefault();
    if (e.repeat) return;      // the system's; the walk has its own pace
    lift(e.key);
    held.push(pressed = e.key);
    drive();
  });
  // What ends a held arrow is heard on the window, before a terminal or a box
  // can keep it to itself. While Cmd is down macOS says nothing of other keys going up.
  const lift = (key) => { const i = held.indexOf(key); if (i >= 0) held.splice(i, 1); };
  // Fn, Shift or Num Lock pressed meanwhile gives an arrow going up another name (Home, 4): then all of them end.
  window.addEventListener('keyup', (e) => {
    if (/^(Home|End|Page(Up|Down))$/.test(e.key) || (e.code?.startsWith('Numpad') && !held.includes(e.key))) letGo();
    lift(e.key);
    drive();
  }, true);
  window.addEventListener('keydown', (e) => { if (e.metaKey || e.ctrlKey || e.altKey) letGo(); }, true);
  // A native menu or a drag keeps the key going up to itself, some without a blur.
  window.addEventListener('blur', letGo);      // not in the capture phase: that hears every element's blur
  for (const type of ['contextmenu', 'dragstart']) window.addEventListener(type, letGo, true);
  document.addEventListener('focusin', (e) => { if (!mayStep(e.target)) letGo(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
  document.addEventListener('visibilitychange', syncTicker);
  document.addEventListener('view-shown', syncSpins);      // state.js setView: the phone's Office view on or off
  // A team link handed over in the address: now, and when the page is already open.
  const takeLink = () => { const link = takeJoinLink(); if (link !== null) { joinLink = link; handOff(); } };
  takeLink();
  window.addEventListener('hashchange', takeLink);
  // Settings → Office's buttons open the same dialogs.
  document.addEventListener('office-action', (e) => {
    const { what, from } = e.detail || {};
    if (what === 'invite') openInvite();
    else if (what === 'join') openJoinHere('', from);
  });
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => { if (shown) { paint(true); syncTicker(); } });
}
