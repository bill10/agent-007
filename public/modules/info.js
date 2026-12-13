// The (i) beside a setting: its explanation, out of the way until asked for.
// Hover shows it; a click, tap, Enter or Space keeps it open until Esc, a
// click elsewhere, scrolling, or the focus leaving. The text sits right after
// the button and describes it, so a screen reader has it without opening it.
//
// infoHtml gives the markup (its `body` is HTML: escape what is not yours), and
// index.html writes one as <span data-info="what">text</span>. setupInfo, once,
// draws those and makes every one on the page work.

import { escapeHtml } from './auth.js';

const ICON = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5.6" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7 6.4v3.4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="7" cy="4.2" r=".8" fill="currentColor"/></svg>';
let ids = 0;

export function infoHtml(about, body) {
  const id = `info-${++ids}`;
  return `<span class="info"><button type="button" class="info-btn" aria-label="About ${escapeHtml(about)}" aria-expanded="false" aria-describedby="${id}">${ICON}</button><span class="info-tip" id="${id}" hidden>${body}</span></span>`;
}

// The same as a node, with its text set later through `say(text)`.
export function infoNode(about, text = '') {
  const box = document.createElement('span');
  box.innerHTML = infoHtml(about, '');
  const node = box.firstChild, tip = node.querySelector('.info-tip');
  // Unchanged text is left alone, so an open one is not disturbed by an update.
  const say = (next) => { if (tip.textContent !== next) tip.textContent = next; node.hidden = !next; };
  say(text);
  return { node, say };
}

let open = null;      // the .info that is showing
let pinned = false;   // by a click, not only a hover
// A section drawn again takes its open one with it: that one is closed.
const isOpen = () => { if (open && !open.isConnected) { open = null; pinned = false; } return !!open; };

function close() {
  if (!open) return;
  open.querySelector('.info-tip').hidden = true;
  open.querySelector('.info-btn').setAttribute('aria-expanded', 'false');
  open = null;
  pinned = false;
}

const GAP = 6, EDGE = 8;
function show(info) {
  if (open !== info) close();
  open = info;
  const btn = info.querySelector('.info-btn'), tip = info.querySelector('.info-tip');
  btn.setAttribute('aria-expanded', 'true');
  tip.hidden = false;
  // Fixed, so the panel's own scrolling does not cut it: under the icon, or above it when there is no room.
  const r = btn.getBoundingClientRect();
  const x = Math.max(EDGE, Math.min(r.left - 12, window.innerWidth - tip.offsetWidth - EDGE));
  const below = r.bottom + GAP;
  const y = below + tip.offsetHeight > window.innerHeight - EDGE ? Math.max(EDGE, r.top - GAP - tip.offsetHeight) : below;
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

let ready = false;
export function setupInfo() {
  if (ready) return;
  ready = true;
  for (const el of document.querySelectorAll('[data-info]')) el.outerHTML = infoHtml(el.dataset.info, el.innerHTML);
  const infoOf = (e) => e.target?.closest?.('.info') || null;
  document.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('.info-btn');
    if (!btn) return;
    e.preventDefault();      // inside a <label>, it must not flip the switch
    const info = btn.parentElement;
    if (isOpen() && open === info && pinned) return close();
    show(info);
    pinned = true;
  });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && infoOf(e) !== open) close(); });
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || (isOpen() && pinned)) return;
    const info = infoOf(e);
    if (info) { if (info !== open) show(info); } else close();
  });
  // Focus gone nowhere is a press on the text itself, to select it: pointerdown has the presses elsewhere.
  document.addEventListener('focusout', (e) => { if (isOpen() && pinned && e.relatedTarget && !open.contains(e.relatedTarget)) close(); });
  // Esc puts the explanation away and leaves the window behind it open.
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.stopPropagation(); e.preventDefault(); close(); } }, true);
  document.addEventListener('scroll', (e) => { if (isOpen() && e.target?.contains?.(open)) close(); }, true);
  window.addEventListener('resize', close);
}
