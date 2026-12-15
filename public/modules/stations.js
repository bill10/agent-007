// The tab row's art: each tab is that agent's workstation, drawn as the old
// pixel office drew its desks (same sprites, the desk at 3x, the character at
// 2x, the same monitor, glow and "…" bubble). No layout, no walking: one canvas
// per tab, repainted on a shared clock.
//
// The row sits over a night skyline in both themes, so the art always uses
// the dark theme's gold accent (the office read --accent; dark is #d4a847).

const Z = 3;                 // desks: 32px-tile art at 3x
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

// Agent007's own tab draws it in the office's art (office-room.js), from the
// office's own sheets: 252×570, 3 columns × 5 rows of 84×114 cells. Rows: 0
// facing us, 1 away, 2 right, 3 left, 4 seated from behind, typing; columns
// 0-2 a stride, standing (1), the other stride. The workers keep the sheets
// above, so they read apart from the teammates in the office.
// The art is drawn dense, about 2 of its pixels to one of the desk's: at half
// size it stands as tall as the old 2x character and, on a 2x screen, each of
// its pixels lands on one screen pixel.
export const PERSON_SHEETS = 6;
export const PERSON_CELL = { w: 84, h: 114 };
const PERSON_SCALE = 0.5;
const PERSON_ROW_DOWN = 0, PERSON_ROW_SEATED = 4;
const personPath = (n) => `assets/office/person_${n}.png`;
// Which of them is mine: the solo office's Agent007 wears 0; a joined office
// says (office-room.js calls setOwnCharacter).
let ownCharacter = 0;
export const ownSheet = (n) => (Number.isInteger(n) && n >= 0 && n < PERSON_SHEETS ? n : 0);

// Desk sprite: its own monitor is in the top 12 rows; that part is skipped
// and a procedural monitor drawn in its place.
const DESK_CROP_Y = 13;
const DESK_MON_X = 3;    // desk.png: monitor at x=3-16
const DESK2_MON_X = 13;  // desk2.png: monitor at x=13-26
const DESK_CHAR_X = 5;   // character x on desk.png (centred on the keyboard)
const DESK2_CHAR_X = 15; // on desk2.png
const DESK_CHAR_Y = 13;  // character y below the workstation top (both desks)

// An agent tab's canvas: the workstation on its own mat, 2Z wider than the
// desk each side, from 4Z above the monitor to below the character's feet, 1px
// in from the canvas edge so the border draws whole.
export const MAT = { x: 1, y: 1, w: (WS_W + 4) * Z, h: 38 * Z };
export const STATION_W = MAT.w + 2;   // 110
export const STATION_H = MAT.h + 2;   // 116
const SX = MAT.x + 2 * Z, SY = 4;     // the workstation's top left on that canvas

// The office's monitor and stand were near-black against a lit floor; over
// the night sky that vanishes and the monitor reads as cut off, so slate.
const BEZEL = '#454a57', STAND = '#3a3e49';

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

// The office sheet frame Agent007 draws in a state: { col, row }, or null for
// the empty chair. At work it sits with its back to us and types (one arm
// out and back, every 300ms, as the old sheet's typing steps); the
// sheet has no seated frame facing us, so asking or idle it stands facing us,
// the "…" bubble and the screen telling the two apart. (The sheet's arms-out-
// left frame swings the whole arm wide of the desk: too much for a keystroke.)
export function ownFrame(state, now = Date.now(), reduced = prefersReducedMotion) {
  const pose = stationPose(state);
  if (pose.ended) return null;
  if (pose.typing) return { col: reduced ? 1 : 1 + (Math.floor(now / 300) % 2), row: PERSON_ROW_SEATED };
  return { col: 1, row: PERSON_ROW_DOWN };
}

export const SPRITES = {};   // loaded images by SPRITE_PATHS key, and person0-5 as asked for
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

// One office sheet, loaded the first time Agent007's tab wears it.
const personLoads = new Map();
function loadPerson(n) {
  if (personLoads.has(n)) return personLoads.get(n);
  const done = typeof Image === 'undefined' ? Promise.resolve() : new Promise((resolve) => {
    const img = new Image();
    img.onload = () => { SPRITES['person' + n] = img; resolve(); };
    img.onerror = () => { console.warn(`stations: sprite failed to load: ${personPath(n)}`); resolve(); };
    img.src = personPath(n);
  });
  personLoads.set(n, done);
  return done;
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
  ctx.fillStyle = BEZEL;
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
  ctx.fillStyle = STAND;
  ctx.fillRect(standX, my + mh * z, 2 * z, z);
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

// The old office's rug, under one desk: a faint gold fill and a double border,
// in fixed gold like the rest of the art. The strokes sit on half pixels so
// each is one crisp line: over the night sky a smeared one all but disappears.
function drawMat(ctx) {
  const z = Z, { x, y, w, h } = MAT;
  ctx.fillStyle = rgba(0.10);
  roundRect(ctx, x, y, w, h, 3 * z);
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = rgba(0.32);
  roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 3 * z);
  ctx.stroke();
  ctx.strokeStyle = rgba(0.16);
  roundRect(ctx, x + 2 * z + 0.5, y + 2 * z + 0.5, w - 4 * z - 1, h - 4 * z - 1, 2 * z);
  ctx.stroke();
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

const SEATED_LIFT = 12;   // how far a seated cell rises over a standing one

// Where Agent007's office frame goes: centred where the old character stood,
// its feet on the old character's floor line. Seated, the cell rises so the
// cut at its waist sits on the desk's front edge, as the old typing frames did.
export function ownBox(frame, charX, sy) {
  const w = PERSON_CELL.w * PERSON_SCALE, h = PERSON_CELL.h * PERSON_SCALE;
  const x = charX - 1 + (CHAR_FRAME_W * CHAR_SCALE - w) / 2;
  const floor = sy + DESK_CHAR_Y * Z + CHAR_FRAME_H * CHAR_SCALE;
  const y = floor - h - (frame.row === PERSON_ROW_SEATED ? SEATED_LIFT : 0);
  return { x, y, w, h };
}

// False when its sheet is not there (still loading, or failed): the caller
// then draws the old character, so the desk is never left empty.
function drawOwn(ctx, state, charX, sy, now) {
  const frame = ownFrame(state, now);
  const sheet = SPRITES['person' + ownCharacter];
  if (!sheet) return false;
  if (!frame) return true;
  const { x, y, w, h } = ownBox(frame, charX, sy);
  // Dense art drawn down: averaged, not nearest-pixel, or its outlines break up
  // on a 1x screen. On a 2x one it lands pixel for pixel either way.
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sheet, frame.col * PERSON_CELL.w, frame.row * PERSON_CELL.h, PERSON_CELL.w, PERSON_CELL.h, x, y, w, h);
  ctx.restore();
  return true;
}

// My Agent007's character in the office: its tab wears the same one.
// It changes once that sheet has loaded, so the tab keeps the one it has
// meanwhile; a sheet that fails to load is not worn.
let wantedCharacter = 0;
export function setOwnCharacter(n) {
  const next = ownSheet(n);
  if (next === wantedCharacter) return;
  wantedCharacter = next;
  loadPerson(next).then(() => {
    if (wantedCharacter !== next || !SPRITES['person' + next]) return;
    ownCharacter = next;
    for (const [c, m] of live) if (m.own && c.isConnected) paint(c, m);
  });
}

// One agent at its desk. model: { id, state, additions, removals, conflicts, own }
// own: Agent007's own tab, drawn in the office's art.
export function drawStation(ctx, model, now = Date.now()) {
  const sx = SX, sy = SY;
  const state = model.state;
  const pose = stationPose(state);
  const variant = deskVariant(model.id);
  const charX = sx + (variant === 0 ? DESK_CHAR_X : DESK2_CHAR_X) * Z;
  const sheet = SPRITES['char' + charVariant(model.id)] || SPRITES.char0;
  drawMat(ctx);
  drawWorkstation(ctx, sx, sy, state, variant, model, now);
  drawMonitorGlow(ctx, sx, sy, state, now);
  if (!model.own || !drawOwn(ctx, state, charX, sy, now)) {
    const frame = stationFrame(state, now);
    if (frame && sheet) {
      ctx.drawImage(sheet, frame.col * CHAR_FRAME_W, frame.row * CHAR_FRAME_H, CHAR_FRAME_W, CHAR_FRAME_H,
        charX - 1, sy + DESK_CHAR_Y * Z, CHAR_FRAME_W * CHAR_SCALE, CHAR_FRAME_H * CHAR_SCALE);
    }
  }
  if (pose.bubble) drawMessageBubble(ctx, charX + 5 * Z, sy + 5 * Z);
  if (pose.ended) {
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(ctx, MAT.x, MAT.y, MAT.w, MAT.h, 3 * Z);
    ctx.fill();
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

// --- Canvases: one per tab, all repainted on one clock ---
const live = new Map();   // canvas -> model
let clock = null;

function paint(canvas, model) {
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return;
  const k = canvas.width / STATION_W;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.imageSmoothingEnabled = false;
  drawStation(ctx, model);
}

function tick() {
  if (typeof document !== 'undefined' && document.hidden) return;
  for (const [canvas, model] of live) {
    if (!canvas.isConnected) { live.delete(canvas); continue; }
    paint(canvas, model);
  }
}

// Draw a model into a tab's canvas and keep it animated while it is in the
// page. model: { id, state, additions, removals, conflicts }.
export function mountStation(canvas, model) {
  const dpr = Math.max(1, Math.round((typeof window !== 'undefined' && window.devicePixelRatio) || 1));
  canvas.width = STATION_W * dpr;
  canvas.height = STATION_H * dpr;
  // Tabs are rebuilt on every update; with no clock running (reduced motion)
  // nothing else drops the old canvases.
  for (const c of live.keys()) if (!c.isConnected) live.delete(c);
  live.set(canvas, model);
  paint(canvas, model);
  Promise.all([loadSprites(), model.own ? loadPerson(ownCharacter) : null])
    .then(() => { if (canvas.isConnected) paint(canvas, model); });
  // Reduced motion: drawn once (and again on every tab re-render), no clock.
  if (!clock && !prefersReducedMotion && typeof setInterval !== 'undefined') clock = setInterval(tick, 100);
}
