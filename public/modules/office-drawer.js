// The width of the two panels that pull out over the office room (office-room.js),
// above 900px: 70% of the window until the owner drags or arrows the left edge,
// then what they chose, remembered in this browser. office-room.css does the
// showing (`--drawer-w`) and clamps it again, so a smaller window never loses
// the choice made on a bigger one.

import { fitActiveTerminal } from './terminal.js';

export const DRAWER_KEY = 'agent007-drawer-width';
export const DRAWER_MIN = 480;
export const DRAWER_ROOM = 160;      // of the room, always left in sight
const SHARE = 0.7;
const STEP = 24, BIG_STEP = 96;      // one arrow press, and with Shift

const roomLeft = () => parseFloat(document.body.style.getPropertyValue('--office-left')) || 0;
const widest = (windowWidth, left) => Math.max(DRAWER_MIN, windowWidth - left - DRAWER_ROOM);

export function clampDrawer(want, windowWidth, left = 0) {
  return Math.round(Math.min(widest(windowWidth, left), Math.max(DRAWER_MIN, want)));
}

export function savedDrawer() {
  try {
    const n = Number(localStorage.getItem(DRAWER_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch { return null; }
}

// null is the default: the stylesheet's own 70%.
export function applyDrawer(px) {
  if (px === null) document.body.style.removeProperty('--drawer-w');
  else document.body.style.setProperty('--drawer-w', `${px}px`);
}

function remember(px) {
  try {
    if (px === null) localStorage.removeItem(DRAWER_KEY);
    else localStorage.setItem(DRAWER_KEY, String(px));
  } catch {}
}

// One panel's left edge. `onResize` runs when a resize has ended.
export function drawerHandle(onResize) {
  const handle = document.createElement('div');
  handle.className = 'office-resize';
  handle.tabIndex = 0;
  handle.title = 'Drag to resize. Double-click for the default width.';
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-orientation', 'vertical');
  handle.setAttribute('aria-label', 'Panel width');

  const fit = (want) => clampDrawer(want, window.innerWidth, roomLeft());
  const current = () => handle.parentElement?.offsetWidth || fit(savedDrawer() ?? window.innerWidth * SHARE);
  const describe = (now = current()) => {
    handle.setAttribute('aria-valuemin', String(DRAWER_MIN));
    handle.setAttribute('aria-valuemax', String(widest(window.innerWidth, roomLeft())));
    handle.setAttribute('aria-valuenow', String(now));
  };
  const done = (width) => {
    applyDrawer(width);
    remember(width);
    describe(width ?? current());
    fitActiveTerminal();
    onResize?.();
  };

  let drag = null;      // { x, from, to }
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // Arrows then fine-tune the width instead of walking my agent; a box being typed in keeps the keyboard.
    if (!document.activeElement?.matches('input, textarea')) handle.focus({ preventScroll: true });
    drag = { x: e.clientX, from: current(), to: null };
    handle.setPointerCapture?.(e.pointerId);
    // Holds the pty's size until the drag ends (terminal.js fitActiveTerminal).
    document.body.classList.add('office-drawer-dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (drag && !(e.buttons & 1)) return drop();      // let go while the handle was off the page
    if (!drag || (e.clientX === drag.x && drag.to === null)) return;
    drag.to = fit(drag.from + drag.x - e.clientX);
    applyDrawer(drag.to);
  });
  const drop = () => {
    if (!drag) return;
    const { to } = drag;
    drag = null;
    document.body.classList.remove('office-drawer-dragging');
    if (to !== null) done(to);      // a plain click changes nothing
  };
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) handle.addEventListener(type, drop);
  handle.addEventListener('dblclick', () => done(null));
  handle.addEventListener('focus', () => describe());
  // The edge moves the way the arrow points; Home and End are narrowest and widest.
  handle.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') return e.preventDefault();      // or they walk my agent
    const step = e.shiftKey ? BIG_STEP : STEP;
    const to = { ArrowLeft: () => fit(current() + step), ArrowRight: () => fit(current() - step), Home: () => DRAWER_MIN, End: () => widest(window.innerWidth, roomLeft()), Enter: () => null }[e.key];
    if (!to) return;
    e.preventDefault();      // and the room's arrow keys do not walk my agent
    done(to());
  });
  describe();
  return handle;
}
