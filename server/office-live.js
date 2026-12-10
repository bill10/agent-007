// Live, the host's side (docs/office-spec.md, sections 8.3 and 8.4): what is
// on Agent007's terminal screen right now, as frames of plain text with
// colour runs, for the teammates watching at this desk.
//
// - The screen model is a headless terminal emulator (@xterm/headless, the
//   emulator the page already draws terminals with) fed the output the page
//   gets. It exists only while someone is watching (createLiveHost). It keeps
//   no scrollback at all, so there is none to read or send. Nothing it emits
//   (a terminal answers some queries) goes anywhere: it never writes to the pty.
// - A frame is the whole visible screen. The secret filter runs over the whole
//   screen on every frame, with rows the terminal wrapped joined first, and
//   only then is the frame built. Never a piece of output.
// - At most one frame every FRAME_MS, and only when the screen changed.
//
// The filter is a net, not a wall (server/secret-filter.js). A secret it has
// no value or shape for is on the frame like any other text.

import xterm from '@xterm/headless';
import { filterSecrets } from './secret-filter.js';
import {
  COLOR_DEFAULT, FRAME_MAX_BYTES, FRAME_MAX_COLS, FRAME_MAX_ROWS, F_BOLD, F_DIM, F_HIDDEN, F_INVERSE, F_ITALIC, F_STRIKE,
  F_UNDERLINE, inertText,
} from '../public/modules/office-frame.js';

const { Terminal } = xterm;

// 300 ms, so the office server's limit of 4 a second (section 6.4) is never met.
export const FRAME_MS = 300;
// Room for the envelope the office server adds.
const FRAME_BUDGET = FRAME_MAX_BYTES - 1024;
// What filterSecrets turns a hidden character into here: a private-use
// character no screen cell is let to hold.
const MASK = '\ue000';
const MIN_KNOWN = 8;      // as the filter: shorter values are not matched
// Not part of a value: spaces and the lines a TUI draws its boxes with.
// Combining marks too: one put inside a value must not keep it from matching.
const FILLER = /[\s\u2500-\u257f\u23bf\p{M}]/u;

function colour(cell, fg) {
  if (fg ? cell.isFgDefault() : cell.isBgDefault()) return COLOR_DEFAULT;
  const value = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return 256 + (value & 0xffffff);
  return value >= 0 && value <= 255 ? value : COLOR_DEFAULT;
}

// The visible rows of a terminal, each as text plus one style per UTF-16 unit.
// Invisible (concealed) text is blanks: the host cannot see it either.
function readRows(term) {
  const buffer = term.buffer.active, cell = buffer.getNullCell();
  const rows = [];
  for (let y = 0; y < term.rows; y++) {
    // baseY: the live screen, wherever a viewport might be scrolled to.
    const line = buffer.getLine(buffer.baseY + y);
    let text = '', cursorAt = -1;
    const styles = [];
    for (let x = 0; line && x < term.cols; x++) {
      if (x === buffer.cursorX) cursorAt = text.length;
      line.getCell(x, cell);
      if (cell.getWidth() === 0) continue;      // the second half of a wide character
      const chars = inertText((cell.isInvisible() ? '' : cell.getChars()) || ' ').replaceAll(MASK, ' ');
      const flags = (cell.isBold() ? F_BOLD : 0) | (cell.isDim() ? F_DIM : 0) | (cell.isItalic() ? F_ITALIC : 0)
        | (cell.isUnderline() ? F_UNDERLINE : 0) | (cell.isInverse() ? F_INVERSE : 0) | (cell.isStrikethrough() ? F_STRIKE : 0);
      const style = [colour(cell, true), colour(cell, false), flags];
      text += chars;
      for (let i = 0; i < chars.length; i++) styles.push(style);
    }
    rows.push({ text, styles, wrapped: !!line?.isWrapped, cursor: y === buffer.cursorY ? cursorAt : -1 });
  }
  return rows;
}

// Which characters of the screen to hide: one flag per character of `screen`,
// the rows joined into one text (a row the terminal wrapped onto the next has
// no line break after it). Every pass only adds: too much rather than too little.
function hiddenFlags(rows, known, cursor = -1) {
  const starts = [];
  let screen = '';
  rows.forEach((row, y) => {
    starts.push(screen.length);
    if (row.cursor >= 0) cursor = screen.length + row.cursor;
    screen += row.text + (rows[y + 1]?.wrapped ? '' : '\n');
  });
  const hide = new Uint8Array(screen.length);
  const filler = (i) => FILLER.test(screen[i]);
  // The filter over `text`, whose character i is the screen's character at[i].
  const pass = (text, at) => {
    const masked = filterSecrets(text, known, { mask: MASK });
    for (let i = 0; i < text.length; i++) if (masked[i] === MASK) hide[at ? at[i] : i] = 1;
  };
  pass(screen);

  // A program that wraps a long line by itself (a line break, an indent, a
  // box's border in the middle of a value, as the CLIs' own text boxes do):
  // the filter again, with each row run straight into the next one.
  const blank = rows.map(row => !/[^\s─-╿⎿]/.test(row.text));
  const at = [];
  let joined = '';
  rows.forEach((row, y) => {
    const joinsUp = y > 0 && !row.wrapped && !blank[y] && !blank[y - 1];
    const joinsDown = y + 1 < rows.length && !rows[y + 1].wrapped && !blank[y] && !blank[y + 1];
    let from = starts[y], to = starts[y] + row.text.length;
    if (joinsUp) while (from < to && filler(from)) from++;
    if (joinsDown) while (to > from && filler(to - 1)) to--;
    else if (screen[to] === '\n') to++;
    for (let i = from; i < to; i++) { at.push(i); joined += screen[i]; }
  });
  pass(joined, at);

  // A known value with spaces or box lines anywhere inside it.
  const packedAt = [];
  let packed = '';
  for (let i = 0; i < screen.length; i++) if (!filler(i)) { packedAt.push(i); packed += screen[i]; }
  // The end of the text on the line a character is in, and where the cursor is.
  const lineEnd = (i) => { let end = screen.indexOf('\n', i); if (end < 0) end = screen.length; while (end > i && filler(end - 1)) end--; return end; };
  for (const value of known) {
    const v = typeof value === 'string' ? value.replace(/\s+/g, '') : '';
    if (v.length < MIN_KNOWN) continue;
    for (let i = packed.indexOf(v); i >= 0; i = packed.indexOf(v, i + 1)) {
      for (let k = packedAt[i]; k <= packedAt[i + v.length - 1]; k++) if (!filler(k)) hide[k] = 1;
    }
    // A known value still being typed or printed: its start, where the line
    // or the text before the cursor ends with it.
    const head = v.slice(0, MIN_KNOWN);
    for (let i = screen.indexOf(head); i >= 0; i = screen.indexOf(head, i + 1)) {
      for (const end of [lineEnd(i), cursor]) {
        if (end - i >= MIN_KNOWN && v.startsWith(screen.slice(i, end))) for (let k = i; k < end; k++) hide[k] = 1;
      }
    }
  }

  // A private key taller than the screen: its END line with no BEGIN above it
  // hides everything above, and three or more rows of nothing but base64 are
  // hidden wherever they are.
  const pemEnd = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY/.exec(screen);
  if (pemEnd && screen.lastIndexOf('-----BEGIN ', pemEnd.index) < 0) hide.fill(1, 0, pemEnd.index + pemEnd[0].length);
  // Capitals, small letters and digits all there: not a rule of "=" or a row of one letter.
  const dense = rows.map(({ text }) => /^[\s─-╿⎿]*[A-Za-z0-9+/=]{48,}[\s─-╿⎿]*$/.test(text) && /[A-Z]/.test(text) && /[a-z]/.test(text) && /[0-9]/.test(text));
  for (let y = 0; y < rows.length; y++) {
    if (!dense[y]) continue;
    let last = y;
    while (dense[last + 1]) last++;
    if (last - y >= 2) for (let r = y; r <= last; r++) for (let i = 0; i < rows[r].text.length; i++) if (!filler(starts[r] + i)) hide[starts[r] + i] = 1;
    y = last;
  }

  // What is hidden goes to the end of its word: a password with ";" or "@"
  // in it is not cut short where a pattern stopped.
  for (let i = 0; i + 1 < screen.length; i++) if (hide[i] && !hide[i + 1] && !/[\s"'`─-╿⎿]/.test(screen[i + 1])) hide[i + 1] = 1;
  return { hide, starts };
}

const PLAIN = [COLOR_DEFAULT, COLOR_DEFAULT, 0];
function buildLines(rows, hide, starts, colours) {
  return rows.map((row, y) => {
    // A hidden cell carries nothing of what was there: not its text, not its colour.
    const styleAt = (i) => (hide[starts[y] + i] ? [COLOR_DEFAULT, COLOR_DEFAULT, F_HIDDEN] : colours ? row.styles[i] : PLAIN);
    // Trailing blanks with nothing drawn on them say nothing.
    let length = row.text.length;
    while (length && row.text[length - 1] === ' ' && styleAt(length - 1)[1] === COLOR_DEFAULT && !styleAt(length - 1)[2]) length--;
    let text = '';
    const runs = [];
    let last = null;
    for (let i = 0; i < length; i++) {
      const [fg, bg, flags] = styleAt(i);
      text += flags & F_HIDDEN ? ' ' : row.text[i];
      if (last && last[1] === fg && last[2] === bg && last[3] === flags) last[0]++;
      else runs.push(last = [1, fg, bg, flags]);
    }
    const plain = runs.every(r => r[1] === COLOR_DEFAULT && r[2] === COLOR_DEFAULT && !r[3]);
    return plain ? [text] : [text, runs.flat()];
  });
}

// A frame of what `term` shows now, filtered: { cols, rows, lines }, or
// { tooBig: true } for a screen no frame can carry.
export function screenFrame(term, known = []) {
  const { cols, rows: count } = term;
  if (cols > FRAME_MAX_COLS || count > FRAME_MAX_ROWS) return { tooBig: true };
  const rows = readRows(term);
  const { hide, starts } = hiddenFlags(rows, Array.isArray(known) ? known : []);
  for (const colours of [true, false]) {      // too big with colours: without
    const frame = { cols, rows: count, lines: buildLines(rows, hide, starts, colours) };
    if (Buffer.byteLength(JSON.stringify(frame)) <= FRAME_BUDGET) return frame;
  }
  return { tooBig: true };
}

// The screen model: a terminal the size of the pty, fed its output.
export function createScreenModel({ cols, rows }) {
  const term = new Terminal({ cols, rows, scrollback: 0, allowProposedApi: true });
  return {
    term,
    get cols() { return term.cols; },
    get rows() { return term.rows; },
    write: (data, done) => term.write(data, done),
    resize: (c, r) => { if (c !== term.cols || r !== term.rows) term.resize(c, r); },
    frame: (known) => screenFrame(term, known),
    dispose: () => term.dispose(),
  };
}

// The stream for one app. Nothing here exists between stop() and start():
// no terminal, no timer, no tap on the pty.
//   session()   Agent007's live session ({ pty, ringBuffer }) or null
// start({ send, gone, known }): send(frame) for each new frame; gone(reason)
// when there is no screen to show ('not-running', 'too-big'), after which it
// has stopped; known() is the exact secret values for the filter.
export function createLiveHost({ session, frameMs = FRAME_MS }) {
  let model = null, from = null, timer = null, out = null;
  let dirty = false, fresh = false, ready = false, last = '', sentAt = 0;

  function detach() {
    if (from?.screenTap) delete from.screenTap;
    model?.dispose();
    model = from = null;
    ready = false;
    last = '';
  }
  function attach(s) {
    detach();
    from = s;
    const mine = model = createScreenModel({ cols: s.pty.cols, rows: s.pty.rows });
    const drawn = () => { if (model === mine) dirty = true; };
    // What the page is replayed when it opens this terminal, so the model
    // shows the screen as it is now. No frame is made until all of it is
    // drawn: a frame from the middle of it would be a screen from the past.
    for (const chunk of s.ringBuffer.getAll()) mine.write(chunk);
    mine.write('', () => { if (model === mine) ready = dirty = true; });
    // From here on, every read of the pty (server/pty.js), at the pty's size.
    s.screenTap = (data) => {
      if (model !== mine) return;
      mine.resize(s.pty.cols, s.pty.rows);
      mine.write(data, drawn);
    };
  }
  function tick() {
    if (!out) return;
    const s = session();
    if (!s) return end('not-running');
    if (s !== from) attach(s);
    if (model.cols !== s.pty.cols || model.rows !== s.pty.rows) { model.resize(s.pty.cols, s.pty.rows); dirty = true; }
    if (!ready || !(dirty || fresh) || Date.now() - sentAt < frameMs) return;
    dirty = false;
    const frame = model.frame(out.known?.() || []);
    if (frame.tooBig) return end('too-big');
    const key = JSON.stringify(frame);
    if (key === last && !fresh) return;      // nothing on screen changed
    last = key;
    fresh = false;
    sentAt = Date.now();
    out.send(frame);
  }
  function end(reason) {
    const { gone } = out;
    stop();
    gone(reason);
  }
  function stop() {
    clearInterval(timer);
    timer = out = null;
    dirty = fresh = false;
    detach();
  }

  return {
    running: () => !!session(),
    get watching() { return !!out; },
    start(handlers) {
      if (out) return;
      out = handlers;
      sentAt = 0;
      timer = setInterval(() => { try { tick(); } catch (err) { console.error(`office: Live stopped: ${err.message}`); end('not-running'); } }, Math.max(20, Math.floor(frameMs / 3)));
      timer.unref?.();
      tick();
    },
    // A new viewer: the next frame goes out whether or not the screen changed (section 6.4).
    refresh() { fresh = true; },
    stop,
  };
}
