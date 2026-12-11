// Live (docs/office-spec.md, sections 3.6, 3.7 and 8.3).
//
// As visitor: the Live page of a teammate's panel. One screen of their
// Agent007 terminal as it is now: read-only, no history, no input. The page
// asks its own app for it while it is showing and at no other time, and says
// so the moment it is not.
//
// A frame is drawn as text nodes and spans whose colours are computed here
// from whole numbers the frame carries (office-frame.js checks them again).
// Nothing in a frame is ever read as HTML, CSS or an escape code: a hostile
// host can make the screen look odd and nothing else.
//
// As host: the Pause Live button in my own Agent007 bar (section 8.3).

import { send } from './ws.js';
import { call, onOfficeState } from './office-settings.js';
import { addVisitPage } from './office-room.js';
import { getTerminalTheme } from './terminal.js';
import { F_BOLD, F_DIM, F_HIDDEN, F_INVERSE, F_ITALIC, F_STRIKE, F_UNDERLINE, cleanFrame } from './office-frame.js';

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids);
  return node;
};

const RETRY_MS = 5000;      // while the page shows no screen, it asks again this often
const QUIET_MS = 4000;      // how long "Opening…" waits before saying nothing came
const FONT_MAX = 13, FONT_MIN = 3, LINE = 1.3;

// The one sentence the page says when there is no screen (section 3.6).
export function liveSentence(reason, name) {
  return {
    away: `${name}’s app is not connected, so there is no screen to show.`,
    off: `${name} is not sharing their Agent007 screen.`,      // blocked: told no more than that
    paused: `${name} has paused Live.`,
    'not-running': `${name}’s Agent007 is not running.`,
    'too-big': `${name}’s Agent007 screen is too large to show.`,
    disconnected: 'The office is not connected.',
    'not-there': `Walk to ${name}’s desk to see its screen.`,
    opening: `Opening ${name}’s screen…`,
    quiet: `No screen from ${name}’s app yet.`,
  }[reason] || `${name} is not sharing their Agent007 screen.`;
}

// A frame's colour number as CSS, or '' for the terminal's default. Only ever
// a colour from this page's own theme or "rgb(n,n,n)" built from numbers.
const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
export function frameColor(n, theme = getTerminalTheme()) {
  if (!Number.isInteger(n) || n < 0) return '';
  if (n < 8) return theme[NAMES[n]];
  if (n < 16) return theme[`bright${NAMES[n - 8][0].toUpperCase()}${NAMES[n - 8].slice(1)}`];
  if (n < 232) { const c = [Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(v => (v ? 55 + v * 40 : 0)); return `rgb(${c[0]},${c[1]},${c[2]})`; }
  if (n < 256) { const g = 8 + (n - 232) * 10; return `rgb(${g},${g},${g})`; }
  const rgb = n - 256;
  return `rgb(${(rgb >> 16) & 255},${(rgb >> 8) & 255},${rgb & 255})`;
}

// The host's colours were picked for the host's theme. Ink too close to the
// ground it sits on here (a dark bullet on this page's dark terminal) would be
// text nobody can read, so it falls back to this page's own text colour.
const channels = (c) => (c.startsWith('#') ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : (c.match(/\d+/g) || []).map(Number));
const luminance = (c) => { const [r, g, b] = channels(c).map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export function readable(ink, ground) {
  const a = luminance(ink), b = luminance(ground);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) >= 2;
}

// One row's nodes: text, and a span for each run that is not plain.
export function rowNodes(text, runs = [], name = '', theme = getTerminalTheme()) {
  const nodes = [];
  let at = 0;
  for (let i = 0; i < runs.length; i += 4) {
    const [length, fg, bg, flags] = runs.slice(i, i + 4);
    const piece = text.slice(at, at + length);
    at += length;
    if (flags & F_HIDDEN) {
      // What the host's app hid: a grey block as wide as what was there.
      const label = `hidden by ${name}’s app`;
      const mark = el('span', { className: 'ol-hid', title: label, textContent: length >= label.length + 2 ? label : length >= 8 ? 'hidden' : '' });
      mark.style.width = `${length}ch`;
      mark.setAttribute('aria-label', label);
      nodes.push(mark);
      continue;
    }
    if (fg < 0 && bg < 0 && !flags) { nodes.push(piece); continue; }
    const span = el('span', { textContent: piece });
    const inverse = !!(flags & F_INVERSE);
    let ink = frameColor(inverse ? bg : fg, theme) || (inverse ? 'var(--bg-terminal)' : '');
    const ground = frameColor(inverse ? fg : bg, theme) || (inverse ? 'var(--text)' : '');
    const inkOn = ground.startsWith('var') ? theme.foreground : ground || theme.background;
    if (ink && !ink.startsWith('var') && !readable(ink, inkOn)) ink = luminance(inkOn) > 0.4 ? '#111' : ground ? '#eee' : '';
    if (ink) span.style.color = ink;
    if (ground) span.style.backgroundColor = ground;
    if (flags & F_BOLD) span.style.fontWeight = '700';
    if (flags & F_DIM) span.style.opacity = '0.6';
    if (flags & F_ITALIC) span.style.fontStyle = 'italic';
    const lines = [flags & F_UNDERLINE ? 'underline' : '', flags & F_STRIKE ? 'line-through' : ''].filter(Boolean).join(' ');
    if (lines) span.style.textDecoration = lines;
    nodes.push(span);
  }
  if (at < text.length) nodes.push(text.slice(at));
  return nodes;
}

let page = null;      // { node, what, screen, note, legend }
let host = null;      // the member whose Live page is showing: { id, name, online }
let got = false;      // a frame is on screen
let reason = '';      // why there is none
let keys = [];        // per row, what is drawn, so only rows that changed are redrawn
let shape = '';
let retry = null, quiet = null;

function build() {
  const what = el('span', { className: 'ol-what' });
  const legend = el('span', { className: 'ol-legend', hidden: true });
  const screen = el('div', { className: 'ol-screen', hidden: true });
  screen.setAttribute('role', 'group');
  const note = el('p', { className: 'ol-note' });
  note.setAttribute('role', 'status');
  const stage = el('div', { className: 'ol-stage' }, screen, note);
  const node = el('div', { className: 'ol-page' }, el('div', { className: 'ol-bar' }, el('i', { className: 'ol-dot' }), el('b', { textContent: 'Live' }), what, legend), stage);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => fit()).observe(stage);
  return { node, what, screen, note, legend, stage };
}

// The host's column count is kept and the text scaled down to fit, so lines
// break where they break for the host (section 3.6).
let cell = 0;      // a character's width, as a share of the font size
function fit() {
  if (!page || !got) return;
  const [cols, rows] = shape.split('x').map(Number);
  if (!cell) {
    const probe = el('span', { className: 'ol-probe', textContent: 'M'.repeat(50) });
    page.stage.append(probe);
    cell = probe.getBoundingClientRect().width / 50 / 100 || 0.6;
    probe.remove();
  }
  const style = getComputedStyle(page.stage);
  const w = page.stage.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0);
  const h = page.stage.clientHeight - parseFloat(style.paddingTop || 0) - parseFloat(style.paddingBottom || 0);
  if (!(w > 0 && h > 0)) return;
  const size = Math.max(FONT_MIN, Math.min(FONT_MAX, w / (cols * cell), h / (rows * LINE)));
  page.screen.style.fontSize = `${Math.floor(size * 10) / 10}px`;
}

function say(why) {
  reason = why;
  got = false;
  keys = [];
  shape = '';
  // Nothing of the last screen stays behind a sentence.
  page.screen.replaceChildren();
  page.screen.hidden = true;
  page.legend.hidden = true;
  page.note.textContent = liveSentence(why, host.name);
  page.note.hidden = false;
  page.node.dataset.live = why === 'opening' ? 'opening' : 'none';
}

function draw(frame) {
  const next = `${frame.cols}x${frame.rows}`;
  if (!got || next !== shape) {
    shape = next;
    keys = [];
    page.screen.replaceChildren(...frame.lines.map(() => el('div', { className: 'ol-row' })));
    page.screen.style.width = `${frame.cols}ch`;
  }
  clearTimeout(quiet);
  got = true;
  reason = '';
  page.note.hidden = true;
  page.screen.hidden = false;
  page.node.dataset.live = 'on';
  const theme = getTerminalTheme();
  let hidden = false;
  frame.lines.forEach(([text, runs], y) => {
    for (let i = 3; i < runs.length; i += 4) if (runs[i] & F_HIDDEN) hidden = true;
    const key = `${text}\u0000${runs.join(',')}`;
    if (keys[y] === key) return;
    keys[y] = key;
    page.screen.children[y].replaceChildren(...rowNodes(text, runs, host.name, theme));
  });
  page.legend.textContent = hidden ? `Grey blocks were hidden by ${host.name}’s app.` : '';
  page.legend.hidden = !hidden;
  fit();
}

function ask() {
  if (!host) return;
  if (!host.online) return say('away');
  send({ type: 'office-live', open: true });
}
function label() {
  page.what.textContent = `${host.name}’s Agent007 screen, right now. Read-only, no history.`;
  page.screen.setAttribute('aria-label', `${host.name}’s Agent007 screen`);
}

function show(m) {
  host = { id: m.id, name: m.name, online: m.online };
  label();
  say('opening');
  ask();
  clearInterval(retry);
  // Paused, blocked, not running: asked again while the page is open, so the
  // screen comes back when the host unpauses or unblocks.
  retry = setInterval(() => { if (host && !got) ask(); }, RETRY_MS);
  clearTimeout(quiet);
  quiet = setTimeout(() => { if (host && !got && reason === 'opening') say('quiet'); }, QUIET_MS);
}
function hide() {
  if (!host) return;
  clearInterval(retry);
  clearTimeout(quiet);
  send({ type: 'office-live', open: false });
  host = null;
  got = false;
  keys = [];
  page.screen.replaceChildren();
  page.screen.hidden = true;
}
function update(m) {
  if (!host || m.id !== host.id) return;
  const was = host;
  host = { id: m.id, name: m.name, online: m.online };
  if (was.name !== m.name) { label(); if (!got) say(reason); }
  if (was.online && !m.online) say('away');
  else if (!was.online && m.online) { say('opening'); ask(); }
}

// `office-live` from my own app: a frame of the screen I have open, or why there is none.
export function onLiveMessage(msg) {
  if (!host || !page) return;
  if (msg.off) { if (!msg.from || msg.from === host.id) say(String(msg.off)); return; }
  if (msg.from !== host.id) return;
  const frame = cleanFrame(msg.frame);
  if (frame) draw(frame);
}
// The page's socket came back: my app forgot this page had Live open.
export function liveReconnected() { if (host) ask(); }

// ---- As host: Pause Live in my own Agent007 bar ----
let pause = null;
function paintPause(s) {
  if (!pause) return;
  pause.hidden = !(s.joined && !s.out);
  if (pause.hidden) return;
  const n = s.watching?.length || 0;
  pause.setAttribute('aria-pressed', String(!!s.livePaused));
  pause.textContent = s.livePaused ? 'Live paused' : n ? `Pause Live · ${n} watching` : 'Pause Live';
  pause.title = s.livePaused
    ? 'Teammates see no screen. Click to let them watch again.'
    : 'Teammates at your desk can open Live to watch this agent’s screen. Click to blank it for everyone.';
  pause.dataset.watched = n && !s.livePaused ? '1' : '';
  pause.onclick = async () => { pause.disabled = true; await call('/live', { paused: !s.livePaused }); pause.disabled = false; };
}

export function setupOfficeLive() {
  page ||= build();
  addVisitPage({ id: 'live', label: 'Live', node: page.node, show, hide, update });
  pause = el('button', { type: 'button', className: 'live-pause', id: 'live-pause', hidden: true });
  document.getElementById('billion-cli')?.before(pause);
  onOfficeState(paintPause);
}
