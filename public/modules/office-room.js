// The team office's room (docs/office-spec.md 3.1 to 3.3, 3.5, 3.9, 3.10, 5).
//
// While this app is connected to an office the main area is the room: one
// generated picture with the desks, chairs, planters and people as sprites
// over it, and each monitor's screen drawn in code for the agent's state. The
// owner's own pages (the tab row and what it shows) become a panel that pulls
// out from the right, opened by "My agent" in the top bar.
//
// With no office, stepped out, or the office unreachable for 10 seconds, none
// of this is in the page: the button, the room and the phone's Office button
// are taken out again and the layout is today's.
//
// Names and status lines come from other people's apps: text nodes only.

import { authHeaders } from './auth.js';
import { memberLine, onOfficeState } from './office-settings.js';
import { setView } from './state.js';

// Everything is placed in the room picture's own pixels ("u") and drawn at one
// scale, --z CSS px per u, chosen so the picture covers the room area.
export const WW = 1536, WH = 1024;
const ART = 'assets/office/';
const WIN = { x: 146, y: 10, w: 1245, h: 136 };   // the window band: the sky shows through its panes
export const DESK = { w: 202, h: 139 };
const CHAIR = { w: 67, h: 73 }, CELL = { w: 84, h: 114 }, PLANT = { w: 78, h: 165 }, RUG = { w: 174, h: 98 };
const ROW_Y = [228, 452];                         // the top of each desk row (its monitors)
const STATION_H = 184;                            // monitor top to the chair's castors
const GAP = 66;                                   // a planter's width between desks, while there is room for it
const SCR = { x: 61, y: 5, w: 81, h: 39 };        // the screen inside the desk sprite's bezel
const SW = 27, SH = 13;                           // the screen canvas: 3u a pixel, the art's own pixel size
const SEAT = { x: 59, y: 36 }, STAND = { x: 59, y: 72 };   // a person's cell at its desk: seated; idle, on its feet
// ponytail: the picture seats twelve; a bigger office needs a bigger picture (spec 6.3), so later members are not drawn
export const SEATS = 12;
const FALLBACK_MS = 10_000;                       // unreachable this long: back to today's layout (spec 3.9)
const PANEL_KEY = 'agent007-office-panel';
const STATE_WORDS = { working: 'Working', waiting: 'Needs its owner', idle: 'Idle', away: 'Away' };

// Where n desks stand: two rows on the open floor, every desk facing the wall.
// One to three members are one row; up to four across there is a planter
// between desks; five and six across are one bench, desks touching.
export function deskLayout(count) {
  const n = Math.max(0, Math.min(SEATS, count));
  const cols = n <= 3 ? n : Math.min(6, Math.ceil(n / 2)), gap = cols <= 4 ? GAP : 0;
  const x0 = Math.round((WW - (cols * DESK.w + (cols - 1) * gap)) / 2);
  const desks = Array.from({ length: n }, (_, i) => ({ x: x0 + (i % cols) * (DESK.w + gap), y: ROW_Y[Math.floor(i / cols)] }));
  const planters = [];
  if (gap) for (let r = 0; r * cols < n; r++) for (let c = 1; c < cols; c++) {
    planters.push({ x: x0 + c * (DESK.w + gap) - gap + (gap - PLANT.w) / 2, y: ROW_Y[r], flip: (c + r) % 2 === 1 });
  }
  return { cols, gap, desks, planters };
}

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
  const workers = Number(m.status?.workers) || 0;
  return (line.fallback ? 'From the office server' : `Set by the agent ${ago(m.status?.at, now)}`)
    + (workers ? ` · ${workers} worker${workers === 1 ? '' : 's'} running` : '');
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
  mine.onclick = () => setPanel(!panelOpen);

  const close = el('button', { type: 'button', className: 'or-close', id: 'office-panel-close', title: 'Close (Esc)' });
  close.setAttribute('aria-label', 'Close panel');
  close.innerHTML = '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  close.onclick = () => setPanel(false);

  const navOffice = el('button', { type: 'button' });
  navOffice.dataset.view = 'office';
  navOffice.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="3.5" y="2" width="7" height="4.5"/><path d="M1.5 9h11M3 9v3M11 9v3M7 6.5V9"/></svg>Office';

  // What does not fit scrolls: wheel and touch natively, and a mouse drag.
  let drag = null;
  scroller.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 0 && !e.target.closest('input, button')) drag = { x: e.clientX, y: e.clientY, left: scroller.scrollLeft, top: scroller.scrollTop };
  });
  window.addEventListener('pointermove', (e) => { if (drag && !(e.buttons & 1)) drag = null; if (drag) scroller.scrollTo(drag.left - (e.clientX - drag.x), drag.top - (e.clientY - drag.y)); });
  window.addEventListener('pointerup', () => { drag = null; });

  if (window.ResizeObserver) new ResizeObserver(() => layout()).observe(room);
  else window.addEventListener('resize', () => layout());
  return { room, scroller, floor, spacer, mine, close, navOffice };
}

// One desk: back to front, my rug, the desk and its screen, the agent, the
// chair's back over it. An idle agent has pushed its chair in under the desk
// and stands in front of it, facing the room.
function buildDesk(m, mine, look) {
  const node = el('div', { className: `or-desk is-${look}${mine ? ' is-you' : ''}`, tabIndex: 0 });
  node.setAttribute('role', 'group');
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
  node.addEventListener('pointerenter', () => fillBubble(entry));
  node.addEventListener('focus', () => fillBubble(entry));
  return entry;
}

function fillBubble(d) {
  const line = memberLine(d.m), mine = d.m.id === state?.you;
  const bubble = d.el.querySelector('.or-bubble');
  bubble.classList.toggle('is-fallback', line.fallback);
  bubble.querySelector('.or-bubble-full').textContent = line.text;
  bubble.querySelector('.or-bubble-meta').textContent = bubbleMeta(d.m);
  d.el.setAttribute('aria-label', `${d.m.name}${mine ? ' (you)' : ''}: ${STATE_WORDS[line.state]}. ${line.text}`);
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
  const list = members.slice(0, SEATS);
  const lay = deskLayout(list.length);
  const key = `${list.length}`;
  const moved = key !== planterKey;
  if (moved) {
    planterKey = key;
    for (const old of dom.floor.querySelectorAll('.or-set')) old.remove();
    for (const p of lay.planters) {
      const shade = el('span', { className: 'or-shade or-set' });
      box(shade, p.x + 6, p.y + DESK.h - 8, PLANT.w - 12, 20);
      const plant = art('plant', `or-set${p.flip ? ' or-flip' : ''}`, p.x, p.y + DESK.h - PLANT.h + 4, PLANT);
      plant.style.zIndex = Math.round(p.y + DESK.h);
      dom.floor.append(shade, plant);
    }
  }
  const seen = new Set();
  list.forEach((m, i) => {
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
    box(d.el, lay.desks[i].x, lay.desks[i].y, DESK.w, STATION_H);
    d.el.style.zIndex = Math.round(lay.desks[i].y + DESK.h);
    fillBubble(d);
  });
  for (const [id, d] of desks) if (!seen.has(id)) { d.el.remove(); desks.delete(id); }
  paint(true);
  syncTicker();
  if (moved) follow(true);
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

// The view follows my agent, which sits at my desk. At rest the room is
// centred; it moves only as far as it must to keep my desk clear of the edges,
// and of the panel while that is out.
function follow(jump = false) {
  if (!shown || !dom.room.clientWidth) return;
  const panel = document.getElementById('terminal-panel');
  const pw = panelOpen && window.innerWidth > 900 && panel ? panel.offsetWidth : 0;
  Object.assign(dom.spacer.style, { left: `${WW * zoom}px`, width: `${pw}px` });
  const mine = members[0]?.id === state?.you ? deskLayout(Math.min(members.length, SEATS)).desks[0] : null;
  const p = mine ? { x: mine.x + DESK.w / 2, y: mine.y + 90 } : { x: WW / 2, y: 0 };
  const vw = dom.room.clientWidth - pw, vh = dom.room.clientHeight;
  const maxL = Math.max(0, WW * zoom - vw), maxT = Math.max(0, WH * zoom - vh), m = Math.min(110 * zoom, vw / 3);
  const fit = (c, lo, hi, max) => Math.max(0, Math.min(max, Math.max(hi, Math.min(lo, c))));
  const left = fit(maxL / 2, p.x * zoom - m, p.x * zoom + m - vw, maxL), top = fit(0, p.y * zoom - m, p.y * zoom + m - vh, maxT);
  dom.scroller.scrollTo?.({ left, top, behavior: jump || still() ? 'auto' : 'smooth' });
}

const savedPanel = () => { try { return localStorage.getItem(PANEL_KEY) === '1'; } catch { return false; } };

// My own panel: the tab row and the open tab's page, pulled out from the right.
function setPanel(open, { remember = true } = {}) {
  panelOpen = !!open;
  document.body.classList.toggle('office-panel-open', panelOpen);
  dom.mine.setAttribute('aria-pressed', String(panelOpen));
  if (remember) { try { localStorage.setItem(PANEL_KEY, panelOpen ? '1' : '0'); } catch {} }
  // Out of sight, it keeps neither the keyboard nor a blinking caret.
  const panel = document.getElementById('terminal-panel');
  if (!panelOpen && wide() && panel?.contains(document.activeElement)) dom.mine.focus();
  // The mic and the chat's reading have their buttons in the panel (app.js stops them).
  if (!panelOpen && remember) document.dispatchEvent(new Event('office-panel-away'));
  follow();
}

function show() {
  if (shown) return;
  shown = true;
  dom ||= build();
  document.getElementById('btn-job-board')?.before(dom.mine);
  document.getElementById('terminal-panel')?.before(dom.room);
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
  dom.mine.remove(); dom.room.remove(); dom.close.remove(); dom.navOffice.remove();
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
  // Every `office-state` from the app's socket, by the one listener list Settings and the Teammates list share.
  onOfficeState(setRoomState);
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
  // Esc puts the panel away, unless the key belongs to a terminal, a text box or something open over the page.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !shown || !panelOpen || !wide() || e.defaultPrevented) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest('input, textarea, select, [contenteditable], .xterm, dialog, .settings-panel, #spawn-form, .tab-menu')) return;
    if (document.body.classList.contains('diff-open')) return;
    const modal = document.getElementById('dir-browser-modal');
    if (document.querySelector('.settings-panel:not([hidden])') || (modal && modal.style.display !== 'none')) return;
    setPanel(false);
  });
  document.addEventListener('visibilitychange', syncTicker);
  window.matchMedia?.('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => { if (shown) { paint(true); syncTicker(); } });
}
