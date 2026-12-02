// The tab row's art: each tab is that agent's workstation, drawn as the old
// pixel office drew its desks (same sprites, the desk at 3x, the character at
// 2x, the same monitor, glow and "…" bubble), and the Jobs tab is the office's
// "In progress" board on its A-frame stand. No layout, no walking: one canvas
// per tab, repainted on a shared clock.
//
// The row sits over a night skyline in both themes, so the art always uses
// the dark theme's gold accent (the office read --accent; dark is #d4a847).

const Z = 3;                 // desks and the board: 32px-tile art at 3x
const WS_W = 32, WS_H = 36;  // a workstation, in Z units

// Desks: Free Furniture Office Equipment Set by Antea (CC-BY 4.0)
// Characters: pixel-agents (MIT), based on JIK-A-4 "Metro City" pack (CC0).
// Each char sheet is 112×96: 7 columns × 3 rows of 16×32 frames.
// Rows: 0 = facing down (viewer), 1 = facing up (back), 2 = facing right.
// Columns: 0-2 walk cycle (1 = standing), 3-4 seated typing, 5-6 reading.
export const SPRITE_PATHS = {
  desk:  'assets/furniture/desk.png',    // 32×32 computer desk with monitor
  desk2: 'assets/furniture/desk2.png',   // 32×32 alt desk layout
  char0: 'assets/characters/char_0.png',
  char1: 'assets/characters/char_1.png',
  char2: 'assets/characters/char_2.png',
  char3: 'assets/characters/char_3.png',
  char4: 'assets/characters/char_4.png',
  char5: 'assets/characters/char_5.png',
};
export const CHAR_VARIANTS = Object.keys(SPRITE_PATHS).filter((k) => k.startsWith('char')).length;
export const CHAR_FRAME_W = 16;
const CHAR_FRAME_H = 32;
const CHAR_SCALE = 2; // 16px art beside 32px-tile desks: 2x keeps pixels square
const CHAR_ROW_DOWN = 0, CHAR_ROW_UP = 1;
// 1 is the standing frame (legs and feet); 3-4 the seated typing frames
// (torso only, flat bottom).
export const CHAR_COL_STAND = 1;
export const CHAR_COL_SIT = 3;

// Desk sprite: its own monitor is in the top 12 rows; that part is skipped
// and a procedural monitor drawn in its place.
const DESK_CROP_Y = 13;
const DESK_MON_X = 3;    // desk.png: monitor at x=3-16
const DESK2_MON_X = 13;  // desk2.png: monitor at x=13-26
const DESK_CHAR_X = 5;   // character x on desk.png (centred on the keyboard)
const DESK2_CHAR_X = 15; // on desk2.png
const DESK_CHAR_Y = 13;  // character y below the workstation top (both desks)

// What a tab shows: the workstation from 6px below its top (nothing is drawn
// higher than the monitor at 3Z) down to the character's feet.
export const ART_W = WS_W * Z;   // 96
export const ART_H = 98;
const TOP = -6;

const ACCENT = '#d4a847', AR = 212, AG = 168, AB = 71;

const prefersReducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;

// Deterministic variant per agent id, stable across renders and reorders.
export function charVariant(id) {
  let h = 0;
  const s = String(id);
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % CHAR_VARIANTS;
}
// The desk keys on the id too, so an unrelated exit never restyles a desk.
export const deskVariant = (id) => charVariant(id) % 2;

// How an agent's state shows at its desk, as the office had it:
//   WORKING       back to you, typing (columns 3/4), code scrolling on screen
//   MESSAGE       chair turned to you (column 3), the "…" bubble: needs you
//   WAITING       chair turned to you, prompt on screen (or +/- line counts)
//   IDLE          standing at the desk (column 1), a dark screen
//   DISCONNECTED  empty chair, dark overlay and a red X
// Anything unknown draws as IDLE.
export function stationPose(state) {
  switch (state) {
    case 'WORKING': return { row: CHAR_ROW_UP, col: CHAR_COL_SIT, typing: true, bubble: false, ended: false };
    case 'MESSAGE': return { row: CHAR_ROW_DOWN, col: CHAR_COL_SIT, typing: false, bubble: true, ended: false };
    case 'WAITING': return { row: CHAR_ROW_DOWN, col: CHAR_COL_SIT, typing: false, bubble: false, ended: false };
    case 'DISCONNECTED': return { row: null, col: null, typing: false, bubble: false, ended: true };
    default: return { row: CHAR_ROW_DOWN, col: CHAR_COL_STAND, typing: false, bubble: false, ended: false };
  }
}

// The character sheet frame a state draws at a moment: { col, row }, or null
// for the empty chair. Typing steps between columns 3 and 4 every 300ms.
export function stationFrame(state, now = Date.now(), reduced = prefersReducedMotion) {
  const pose = stationPose(state);
  if (pose.ended) return null;
  return { col: pose.col + (pose.typing && !reduced ? Math.floor(now / 300) % 2 : 0), row: pose.row };
}

const SPRITES = {};
let spritesReady = null;
function loadSprites() {
  if (spritesReady) return spritesReady;
  if (typeof Image === 'undefined') return (spritesReady = Promise.resolve());
  spritesReady = Promise.all(Object.entries(SPRITE_PATHS).map(([key, path]) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { SPRITES[key] = img; resolve(); };
    img.onerror = () => { console.warn(`stations: sprite failed to load: ${path}`); resolve(); };
    img.src = path;
  })));
  return spritesReady;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

const rgba = (a) => `rgba(${AR}, ${AG}, ${AB}, ${a})`;

// +additions / -removals as pixel text on the screen; false when there are none.
function drawLineCounts(ctx, agent, scrX, scrY, scrW) {
  const adds = (agent && agent.additions) || 0;
  const dels = (agent && agent.removals) || 0;
  if (adds <= 0 && dels <= 0) return false;
  const z = Z;
  ctx.font = `bold ${z * 2.5}px monospace`;
  ctx.textAlign = 'center';
  const centerX = scrX + scrW / 2;
  if (adds > 0) { ctx.fillStyle = '#3fb950'; ctx.fillText(`+${adds}`, centerX, scrY + 3 * z); }
  if (dels > 0) { ctx.fillStyle = '#f85149'; ctx.fillText(`-${dels}`, centerX, scrY + 5.5 * z); }
  ctx.textAlign = 'start';
  return true;
}

function glowScreen(ctx, scrX, scrY, scrW, scrH, alpha, blur) {
  ctx.shadowColor = rgba(alpha);
  ctx.shadowBlur = blur;
  ctx.fillStyle = rgba(0.03);
  ctx.fillRect(scrX, scrY, scrW, scrH);
  ctx.shadowBlur = 0;
}

// Desk sprite's bottom half and the edgeless procedural monitor on top.
function drawWorkstation(ctx, sx, sy, state, variant, agent, now) {
  const z = Z;
  const deskSprite = variant === 0 ? SPRITES.desk : SPRITES.desk2;
  if (deskSprite) {
    const cropH = 32 - DESK_CROP_Y;
    ctx.drawImage(deskSprite, 0, DESK_CROP_Y, 32, cropH, sx, sy + DESK_CROP_Y * z, 32 * z, cropH * z);
  }

  const mw = 14, mh = 9;  // monitor outer size in Z units
  const mx = sx + (variant === 0 ? DESK_MON_X : DESK2_MON_X) * z;
  const my = sy + 3 * z;
  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(mx, my, mw * z, mh * z);
  const scrX = mx + z, scrY = my + z;
  const scrW = (mw - 2) * z, scrH = (mh - 2) * z;

  if (state === 'DISCONNECTED') {
    ctx.fillStyle = '#111';
    ctx.fillRect(scrX, scrY, scrW, scrH);
  } else if (state === 'WORKING') {
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(scrX, scrY, scrW, scrH);
    const t = Math.floor(now / 400);
    const lc = [ACCENT, '#f0c040', '#4a90d9', '#e06c75', '#98c379'];
    for (let line = 0; line < Math.min(5, mh - 2); line++) {
      ctx.fillStyle = lc[(line + t) % lc.length] + '90';
      const lw = (2 + ((line + t) % 4)) * z;
      ctx.fillRect(scrX + z, scrY + line * z, Math.min(lw, scrW - z), z - 1);
    }
    glowScreen(ctx, scrX, scrY, scrW, scrH, 0.35, 10);
  } else if (state === 'MESSAGE') {
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(scrX, scrY, scrW, scrH);
    ctx.fillStyle = rgba(0.5);
    for (let line = 0; line < 3; line++) {
      ctx.fillRect(scrX + z, scrY + line * z, Math.min((3 + (line % 3)) * z, scrW - z), z - 1);
    }
    glowScreen(ctx, scrX, scrY, scrW, scrH, 0.3, 6);
  } else if (state === 'WAITING') {
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(scrX, scrY, scrW, scrH);
    if (!drawLineCounts(ctx, agent, scrX, scrY, scrW)) {
      // Prompt chevron with a blinking cursor
      ctx.fillStyle = rgba(0.7);
      ctx.fillRect(scrX + z, scrY + 2 * z, z, z - 1);
      ctx.fillRect(scrX + 2 * z, scrY + 3 * z, z, z - 1);
      ctx.fillRect(scrX + z, scrY + 4 * z, z, z - 1);
      if (Math.floor(now / 600) % 2) {
        ctx.fillStyle = ACCENT;
        ctx.fillRect(scrX + 4 * z, scrY + 3 * z, 2 * z, z);
      }
    }
    glowScreen(ctx, scrX, scrY, scrW, scrH, 0.3, 8);
  } else {
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(scrX, scrY, scrW, scrH);
    if (!drawLineCounts(ctx, agent, scrX, scrY, scrW)) {
      // One dim dot drifting across a dark screen
      const t = now / 2000;
      const dotX = scrX + z + Math.floor((Math.sin(t) * 0.5 + 0.5) * (scrW - 3 * z));
      const dotY = scrY + z + Math.floor((Math.cos(t * 0.7) * 0.5 + 0.5) * (scrH - 3 * z));
      ctx.fillStyle = rgba(0.3);
      ctx.fillRect(dotX, dotY, z, z);
    }
  }

  // Monitor stand: thin neck and slim base
  const standX = mx + Math.floor(mw / 2) * z - z;
  ctx.fillStyle = '#2a2a2a';
  ctx.fillRect(standX, my + mh * z, 2 * z, z);
  ctx.fillStyle = '#222';
  ctx.fillRect(standX - z, my + mh * z + z, 4 * z, z);
}

function drawMonitorGlow(ctx, sx, sy, state, now) {
  if (state !== 'WORKING' && state !== 'MESSAGE' && state !== 'WAITING') return;
  const z = Z;
  const deskY = sy + 12 * z;
  const floorY = deskY + 10 * z;
  const glowX = sx + 5 * z, glowW = 22 * z;
  let deskAlpha, floorAlpha;
  if (state === 'WORKING') {
    const pulse = prefersReducedMotion ? 0 : Math.sin(now / 800) * 0.02;
    deskAlpha = 0.10 + pulse;
    floorAlpha = 0.04 + pulse * 0.5;
  } else if (state === 'MESSAGE') {
    deskAlpha = 0.08; floorAlpha = 0.03;
  } else {
    deskAlpha = 0.05; floorAlpha = 0.02;
  }
  ctx.shadowColor = rgba(deskAlpha * 2);
  ctx.shadowBlur = 15;
  ctx.fillStyle = rgba(deskAlpha);
  ctx.fillRect(glowX, deskY, glowW, 3 * z);
  ctx.shadowBlur = 0;
  ctx.fillStyle = rgba(floorAlpha);
  ctx.beginPath();
  ctx.ellipse(sx + 16 * z, floorY + 3 * z, glowW / 2.2, 4 * z, 0, 0, Math.PI * 2);
  ctx.fill();
}

// The white "…" bubble by the head: the agent is waiting on the owner.
function drawMessageBubble(ctx, x, y) {
  const z = Z;
  const bw = 10 * z, bh = 7 * z;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
  roundRect(ctx, x, y, bw, bh, 4);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + 2 * z, y + bh + 2 * z, z * 1.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x + z, y + bh + 4 * z, z * 0.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = ACCENT;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.arc(x + (3 + i * 2) * z, y + bh / 2, z, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawConflictBadge(ctx, sx, sy) {
  const z = Z;
  ctx.fillStyle = '#f0c040';
  ctx.font = `bold ${z * 4}px monospace`;
  ctx.fillText('⚠', sx + WS_W * z - 5 * z, sy + 8 * z);
}

// One agent at its desk. model: { id, state, additions, removals, conflicts }
export function drawStation(ctx, model, now = Date.now()) {
  const sx = 0, sy = TOP;
  const state = model.state;
  const pose = stationPose(state);
  const variant = deskVariant(model.id);
  const charX = sx + (variant === 0 ? DESK_CHAR_X : DESK2_CHAR_X) * Z;
  const sheet = SPRITES['char' + charVariant(model.id)] || SPRITES.char0;
  drawWorkstation(ctx, sx, sy, state, variant, model, now);
  drawMonitorGlow(ctx, sx, sy, state, now);
  const frame = stationFrame(state, now);
  if (frame && sheet) {
    ctx.drawImage(sheet, frame.col * CHAR_FRAME_W, frame.row * CHAR_FRAME_H, CHAR_FRAME_W, CHAR_FRAME_H,
      charX - 1, sy + DESK_CHAR_Y * Z, CHAR_FRAME_W * CHAR_SCALE, CHAR_FRAME_H * CHAR_SCALE);
  }
  if (pose.bubble) drawMessageBubble(ctx, charX + 5 * Z, sy + 5 * Z);
  if (pose.ended) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, 0, ART_W, ART_H);
    const cx = sx + Math.floor(WS_W / 2) * Z;
    const cy = sy + Math.floor(WS_H / 2) * Z - 2 * Z;
    ctx.fillStyle = '#ff4444';
    for (let i = -3; i <= 3; i++) {
      ctx.fillRect(cx + i * Z, cy + i * Z, Z, Z);
      ctx.fillRect(cx + i * Z, cy - i * Z, Z, Z);
    }
  }
  if (model.conflicts && model.conflicts.length > 0) drawConflictBadge(ctx, sx, sy);
}

// --- The Jobs tab: the office's "In progress" board on its A-frame stand ---
const BOARD_W = 26, BOARD_H = 19, BOARD_LEG_H = 9, BOARD_FRAME = 1, BOARD_BRACE_H = 3; // Z units
export const BOARD_TITLE = 'IN PROGRESS';
const BOARD_INK = '#b0392b';
const BOARD_TITLE_FONT = `bold ${3 * Z}px monospace`;
// Pin slots for job posts, fractions of the writable surface, slightly
// jittered so a full board reads as pinned paper, not a spreadsheet.
const POST_SLOTS = [
  { x: 0.05, y: 0.33, w: 0.28, h: 0.28, lines: 3 },
  { x: 0.37, y: 0.31, w: 0.27, h: 0.31, lines: 4 },
  { x: 0.68, y: 0.34, w: 0.27, h: 0.27, lines: 3 },
  { x: 0.06, y: 0.66, w: 0.27, h: 0.27, lines: 2 },
  { x: 0.36, y: 0.68, w: 0.28, h: 0.25, lines: 3 },
  { x: 0.67, y: 0.66, w: 0.27, h: 0.28, lines: 2 },
];
const PAPER_TINTS = ['#f6f3ea', '#eef1f7', '#fbf6e4', '#f2f4ef'];
const PIN_COLORS = ['#c0392b', '#2980b9', '#27ae60', '#d4a847'];

// One post per job, capped at the slots; the rest is a "+N" note.
export function boardPostPlan(count) {
  const n = Math.max(0, count | 0);
  const shown = Math.min(n, POST_SLOTS.length);
  return { shown, overflow: n - shown };
}

function drawBoardStand(ctx, centerX, topY, footY, boardW) {
  const z = Z;
  const legTop = Math.round(boardW * 0.18);
  const legFoot = Math.round(boardW * 0.42);
  const lw = Math.max(2, Math.round(z * 0.8));
  // Contact shadow: stacked rects, hard-edged like the rest of the art
  ctx.fillStyle = 'rgba(0,0,0,0.13)';
  ctx.fillRect(centerX - Math.round(boardW * 0.36), footY, Math.round(boardW * 0.72), z);
  ctx.fillStyle = 'rgba(0,0,0,0.09)';
  ctx.fillRect(centerX - Math.round(boardW * 0.22), footY + z, Math.round(boardW * 0.44), z);
  const leg = (dir) => {
    ctx.beginPath();
    ctx.moveTo(centerX + dir * legTop - lw / 2, topY);
    ctx.lineTo(centerX + dir * legTop + lw / 2, topY);
    ctx.lineTo(centerX + dir * legFoot + lw / 2, footY);
    ctx.lineTo(centerX + dir * legFoot - lw / 2, footY);
    ctx.closePath();
    ctx.fill();
  };
  ctx.fillStyle = '#9aa1ab';
  leg(-1);
  leg(1);
  ctx.fillRect(centerX - lw / 2, topY, lw, Math.max(0, footY - BOARD_BRACE_H * z - topY));
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(centerX - legFoot - lw / 2, footY - z, lw, z);
  ctx.fillRect(centerX + legFoot - lw / 2, footY - z, lw, z);
  const braceY = footY - BOARD_BRACE_H * z;
  ctx.fillStyle = '#8b929c';
  ctx.fillRect(centerX - Math.round(boardW * 0.34), braceY, Math.round(boardW * 0.68), Math.max(1, Math.round(z * 0.6)));
  ctx.fillStyle = '#5a6068';
  ctx.fillRect(centerX - legFoot - lw, footY - 1, lw * 2, Math.max(1, Math.round(z * 0.7)));
  ctx.fillRect(centerX + legFoot - lw, footY - 1, lw * 2, Math.max(1, Math.round(z * 0.7)));
}

function drawJobPost(ctx, x, y, w, h, lines, idx) {
  const z = Z;
  ctx.fillStyle = 'rgba(0,0,0,0.14)';
  ctx.fillRect(x + 1, y + 1, w, h);
  ctx.fillStyle = PAPER_TINTS[idx % PAPER_TINTS.length];
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = 'rgba(0,0,0,0.10)';
  ctx.fillRect(x, y + h - 1, w, 1);
  const pad = Math.max(2, Math.round(w * 0.12));
  let ly = y + Math.max(2, Math.round(h * 0.22));
  ctx.fillStyle = 'rgba(45, 50, 58, 0.75)';
  ctx.fillRect(x + pad, ly, Math.max(2, Math.round((w - 2 * pad) * 0.7)), 2);
  ctx.fillStyle = 'rgba(70, 76, 86, 0.45)';
  const gap = Math.max(2, Math.floor((h - (ly - y) - 4) / Math.max(1, lines - 1)));
  for (let i = 1; i < lines; i++) {
    ly += gap;
    if (ly + 1 > y + h - 2) break;
    ctx.fillRect(x + pad, ly, Math.max(2, Math.round((w - 2 * pad) * (i === lines - 1 ? 0.55 : 0.9))), 1);
  }
  ctx.fillStyle = PIN_COLORS[idx % PIN_COLORS.length];
  const pinS = Math.max(2, Math.round(z * 0.7));
  ctx.fillRect(x + Math.round(w / 2) - Math.round(pinS / 2), y - Math.round(pinS / 2), pinS, pinS);
}

// The board with one pinned post per job in progress.
export function drawJobsStation(ctx, jobCount) {
  const z = Z, w = BOARD_W * z, h = BOARD_H * z, fb = BOARD_FRAME * z;
  const x = (ART_W - w) / 2, y = 4;
  const footY = y + h + BOARD_LEG_H * z;
  drawBoardStand(ctx, ART_W / 2, y + h, footY, w);
  ctx.fillStyle = 'rgba(0,0,0,0.16)';
  ctx.fillRect(x + z, y + z, w, h);
  ctx.fillStyle = '#b9c0c9';
  ctx.fillRect(x, y, w, h);
  const edge = Math.max(1, Math.round(fb / 2));
  ctx.fillStyle = '#d5dae1';
  ctx.fillRect(x, y, w, edge);
  ctx.fillStyle = '#8d949d';
  ctx.fillRect(x, y + h - edge, w, edge);
  const sx = x + fb, sy = y + fb, sw = w - 2 * fb, sh = h - 2 * fb;
  ctx.fillStyle = '#f7f8f5';
  ctx.fillRect(sx, sy, sw, sh);
  ctx.fillStyle = 'rgba(0,0,0,0.05)';
  ctx.fillRect(sx, sy + sh - z, sw, z);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.fillRect(sx, sy, sw, Math.max(1, Math.round(z / 2)));
  ctx.save();
  ctx.fillStyle = BOARD_INK;
  ctx.font = BOARD_TITLE_FONT;
  ctx.textAlign = 'center';
  const maxW = sw - 2 * z;
  ctx.fillText(BOARD_TITLE, sx + sw / 2, sy + 3 * z, maxW);
  const titleW = Math.min(maxW, Math.round(ctx.measureText(BOARD_TITLE).width));
  ctx.fillRect(Math.round(sx + (sw - titleW) / 2), sy + 4 * z, titleW, 1);
  ctx.restore();
  const { shown, overflow } = boardPostPlan(jobCount);
  for (let pi = 0; pi < shown; pi++) {
    const p = POST_SLOTS[pi];
    drawJobPost(ctx, Math.round(sx + p.x * sw), Math.round(sy + p.y * sh),
      Math.max(4, Math.round(p.w * sw)), Math.max(4, Math.round(p.h * sh)), p.lines, 3 + pi);
  }
  if (overflow > 0) {
    ctx.save();
    ctx.font = BOARD_TITLE_FONT;
    ctx.textAlign = 'right';
    const label = `+${overflow}`;
    const labelMax = Math.round(sw / 2);
    const labelW = Math.min(labelMax, Math.ceil(ctx.measureText(label).width));
    ctx.fillStyle = '#f7f8f5';
    ctx.fillRect(sx + sw - labelW - 2 * z, sy + sh - 4 * z, labelW + 2 * z, 4 * z);
    ctx.fillStyle = BOARD_INK;
    ctx.fillText(label, sx + sw - z, sy + sh - z, labelMax);
    ctx.restore();
  }
  // Marker tray with two markers
  const trayW = Math.round(w * 0.5), trayX = x + Math.round((w - trayW) / 2);
  ctx.fillStyle = '#a7aeb8';
  ctx.fillRect(trayX, y + h, trayW, z);
  ctx.fillStyle = 'rgba(0,0,0,0.2)';
  ctx.fillRect(trayX, y + h + z, trayW, 1);
  ctx.fillStyle = '#c0392b';
  ctx.fillRect(trayX + z, y + h, Math.round(trayW * 0.28), Math.max(1, Math.round(z * 0.7)));
  ctx.fillStyle = '#2980b9';
  ctx.fillRect(trayX + Math.round(trayW * 0.5), y + h, Math.round(trayW * 0.28), Math.max(1, Math.round(z * 0.7)));
}

// --- Canvases: one per tab, all repainted on one clock ---
const live = new Map();   // canvas -> model
let clock = null;

function paint(canvas, model) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  const k = canvas.width / ART_W;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.imageSmoothingEnabled = false;
  if (model.kind === 'jobs') drawJobsStation(ctx, model.jobs || 0);
  else drawStation(ctx, model);
}

function tick() {
  if (typeof document !== 'undefined' && document.hidden) return;
  for (const [canvas, model] of live) {
    if (!canvas.isConnected) { live.delete(canvas); continue; }
    paint(canvas, model);
  }
}

// Draw a model into a tab's canvas and keep it animated while it is in the
// page. model: { kind: 'jobs', jobs } or { id, state, additions, removals, conflicts }.
export function mountStation(canvas, model) {
  const dpr = Math.max(1, Math.round((typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  canvas.width = ART_W * dpr;
  canvas.height = ART_H * dpr;
  // Tabs are rebuilt on every update; with no clock running (reduced motion)
  // nothing else drops the old canvases.
  for (const c of live.keys()) if (!c.isConnected) live.delete(c);
  live.set(canvas, model);
  paint(canvas, model);
  loadSprites().then(() => { if (canvas.isConnected) paint(canvas, model); });
  // Reduced motion: drawn once (and again on every tab re-render), no clock.
  if (!clock && !prefersReducedMotion && typeof setInterval !== 'undefined') clock = setInterval(tick, 100);
}
