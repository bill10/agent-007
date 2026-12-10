// A Live frame (docs/office-spec.md, sections 6.4 and 8.3): one screen of a
// teammate's Agent007 terminal as plain text with colour runs. This one module
// checks a frame in three places: the office server before it relays one, the
// visitor's app before a page gets it, and the page before it draws it. None
// trusts the one before.
//
//   { cols, rows, lines: [[text, runs], ...] }     exactly `rows` lines
//   runs: flat whole numbers, four per run: length (in the text's UTF-16
//   units), foreground, background, flags. Text past the last run is plain.
//   A colour is -1 (the default), 0 to 255 (the terminal palette) or
//   256 + 0xRRGGBB.
//
// A frame is text and numbers, never markup or escape codes: whatever a host
// sends, the worst it can be is odd-looking text.

export const FRAME_MAX_COLS = 500;
export const FRAME_MAX_ROWS = 200;
export const FRAME_MAX_BYTES = 64 * 1024;      // section 6.4
export const COLOR_DEFAULT = -1;
export const COLOR_MAX = 256 + 0xffffff;
export const F_BOLD = 1, F_DIM = 2, F_ITALIC = 4, F_UNDERLINE = 8, F_INVERSE = 16, F_STRIKE = 32;
// Cells the host's app hid (section 8.4). Their text is blanks: the mark is drawn by the page.
export const F_HIDDEN = 64;
const FLAGS_MAX = 127;
// One cell can hold a base character and a few combining ones.
const UNITS_PER_CELL = 4;

// Control, format (bidi overrides, zero-width) and line-break characters
// become blanks of the same length, so the runs still line up.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
export const inertText = (text) => text.replace(UNSAFE, (m) => ' '.repeat(m.length));

const whole = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

// The frame, rebuilt from only what was checked, or null: a frame that is
// wrong anywhere is dropped whole, never repaired.
export function cleanFrame(f) {
  if (!f || !whole(f.cols, 1, FRAME_MAX_COLS) || !whole(f.rows, 1, FRAME_MAX_ROWS)) return null;
  if (!Array.isArray(f.lines) || f.lines.length !== f.rows) return null;
  const lines = [];
  let size = 0;
  for (const line of f.lines) {
    if (!Array.isArray(line) || line.length > 2 || typeof line[0] !== 'string') return null;
    const text = line[0], runs = line[1] ?? [];
    if (text.length > f.cols * UNITS_PER_CELL) return null;
    if (!Array.isArray(runs) || runs.length % 4 || runs.length > text.length * 4) return null;
    let covered = 0;
    for (let i = 0; i < runs.length; i += 4) {
      if (!whole(runs[i], 1, text.length) || !whole(runs[i + 1], COLOR_DEFAULT, COLOR_MAX)
        || !whole(runs[i + 2], COLOR_DEFAULT, COLOR_MAX) || !whole(runs[i + 3], 0, FLAGS_MAX)) return null;
      covered += runs[i];
    }
    if (covered > text.length) return null;
    size += text.length + runs.length * 4;
    if (size > FRAME_MAX_BYTES) return null;
    lines.push([inertText(text), runs.slice()]);
  }
  return { cols: f.cols, rows: f.rows, lines };
}

// Why a host shows no screen, as the one sentence the page says (section 3.6).
export const LIVE_REASONS = ['off', 'paused', 'not-running', 'too-big'];
