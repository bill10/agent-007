/* The office's own art, drawn into each tab.
 *
 * Images come straight from the app (../../public/assets/...), nothing copied.
 * The drawing below follows public/modules/office.js line for line where it
 * matters: Z = 3 for desks and the job board, CHAR_SCALE = 2 for 16x32
 * character frames (32x64 CSS px), the desk sprite cropped below its baked-in
 * monitor with the office's own edgeless monitor on top, the character at
 * DESK_CHAR_X/Y, and the same per-state frames, screens, glow and bubble.
 *
 * States, as the office has them today:
 *   WORKING       back to you, typing (sheet cols 3/4, 300ms), code scrolls on the screen
 *   MESSAGE       chair turned to you (col 3), white "..." bubble by the head: needs you
 *   WAITING       chair turned to you (col 3), prompt + blinking cursor (or +/- counts)
 *   IDLE          standing at the desk (col 1), screen dark with one drifting dot
 *   DISCONNECTED  dark overlay and a red X
 */
(function () {
  const Z = 3;
  const CHAR_FRAME_W = 16, CHAR_FRAME_H = 32, CHAR_SCALE = 2;
  const CHAR_ROW_DOWN = 0, CHAR_ROW_UP = 1;
  const CHAR_COL_STAND = 1, CHAR_COL_SIT = 3;
  const DESK_CROP_Y = 13;
  const DESK_MON_X = 3, DESK2_MON_X = 13;
  const DESK_CHAR_X = 5, DESK2_CHAR_X = 15, DESK_CHAR_Y = 13;
  const WS_W = 32;

  // The tab shows the workstation from 6px below its top (nothing is drawn
  // higher than the monitor at 3Z) down to the character's feet.
  const ART_W = WS_W * Z;          // 96
  const ART_H = 98;
  const TOP = -6;

  // The skyline row is night in both themes, so the art always uses the dark
  // theme's accent (the office reads --accent; dark is #d4a847).
  const THEME = { accent: '#d4a847', ar: 212, ag: 168, ab: 71 };

  const ROOT = '../../public/assets/';
  const PATHS = {
    desk: 'furniture/desk.png', desk2: 'furniture/desk2.png',
    char0: 'characters/char_0.png', char1: 'characters/char_1.png', char2: 'characters/char_2.png',
    char3: 'characters/char_3.png', char4: 'characters/char_4.png', char5: 'characters/char_5.png',
  };
  const SPRITES = {};
  const ready = Promise.all(Object.entries(PATHS).map(([k, p]) => new Promise(res => {
    const img = new Image();
    img.onload = () => { SPRITES[k] = img; res(); };
    img.onerror = () => { console.warn('sprite failed to load: ' + p); res(); };
    img.src = ROOT + p;
  })));

  const reduced = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A frozen clock for screenshots (?t=ms) so the frames are reproducible.
  const fixed = new URLSearchParams(location.search).get('t');
  const now = () => (fixed != null ? +fixed : Date.now());

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r); ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h); ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r); ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y); ctx.closePath();
  }

  /* office.js drawWorkstation: desk sprite bottom half + procedural monitor */
  function drawWorkstation(ctx, sx, sy, state, variant, agent) {
    const z = Z, theme = THEME;
    const deskSprite = variant === 0 ? SPRITES.desk : SPRITES.desk2;
    if (deskSprite) {
      const cropH = 32 - DESK_CROP_Y;
      ctx.drawImage(deskSprite, 0, DESK_CROP_Y, 32, cropH, sx, sy + DESK_CROP_Y * z, 32 * z, cropH * z);
    }
    const monX = variant === 0 ? DESK_MON_X : DESK2_MON_X;
    const mw = 14, mh = 9;
    const mx = sx + monX * z, my = sy + 3 * z;
    ctx.fillStyle = '#1a1a1a';
    ctx.fillRect(mx, my, mw * z, mh * z);
    const scrX = mx + z, scrY = my + z, scrW = (mw - 2) * z, scrH = (mh - 2) * z;
    const glowScreen = (a, blur) => {
      ctx.shadowColor = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, ${a})`;
      ctx.shadowBlur = blur;
      ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, 0.03)`;
      ctx.fillRect(scrX, scrY, scrW, scrH);
      ctx.shadowBlur = 0;
    };
    const counts = () => {
      const adds = (agent && agent.additions) || 0, dels = (agent && agent.removals) || 0;
      if (!adds && !dels) return false;
      ctx.font = `bold ${z * 2.5}px monospace`;
      ctx.textAlign = 'center';
      const cx = scrX + scrW / 2;
      if (adds) { ctx.fillStyle = '#3fb950'; ctx.fillText(`+${adds}`, cx, scrY + 3 * z); }
      if (dels) { ctx.fillStyle = '#f85149'; ctx.fillText(`-${dels}`, cx, scrY + 5.5 * z); }
      ctx.textAlign = 'start';
      return true;
    };

    if (state === 'DISCONNECTED') {
      ctx.fillStyle = '#111'; ctx.fillRect(scrX, scrY, scrW, scrH);
    } else if (state === 'WORKING') {
      ctx.fillStyle = '#0d1117'; ctx.fillRect(scrX, scrY, scrW, scrH);
      const t = Math.floor(now() / 400);
      const lc = [theme.accent, '#f0c040', '#4a90d9', '#e06c75', '#98c379'];
      for (let line = 0; line < Math.min(5, mh - 2); line++) {
        ctx.fillStyle = lc[(line + t) % lc.length] + '90';
        const lw = (2 + ((line + t) % 4)) * z;
        ctx.fillRect(scrX + z, scrY + line * z, Math.min(lw, scrW - z), z - 1);
      }
      glowScreen(0.35, 10);
    } else if (state === 'MESSAGE') {
      ctx.fillStyle = '#0d1117'; ctx.fillRect(scrX, scrY, scrW, scrH);
      ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, 0.5)`;
      for (let line = 0; line < 3; line++) {
        ctx.fillRect(scrX + z, scrY + line * z, Math.min((3 + (line % 3)) * z, scrW - z), z - 1);
      }
      glowScreen(0.3, 6);
    } else if (state === 'WAITING') {
      ctx.fillStyle = '#0d1117'; ctx.fillRect(scrX, scrY, scrW, scrH);
      if (!counts()) {
        ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, 0.7)`;
        ctx.fillRect(scrX + z, scrY + 2 * z, z, z - 1);
        ctx.fillRect(scrX + 2 * z, scrY + 3 * z, z, z - 1);
        ctx.fillRect(scrX + z, scrY + 4 * z, z, z - 1);
        if (Math.floor(now() / 600) % 2) { ctx.fillStyle = theme.accent; ctx.fillRect(scrX + 4 * z, scrY + 3 * z, 2 * z, z); }
      }
      glowScreen(0.3, 8);
    } else {
      ctx.fillStyle = '#0a0a0a'; ctx.fillRect(scrX, scrY, scrW, scrH);
      if (!counts()) {
        const t = now() / 2000;
        const dotX = scrX + z + Math.floor((Math.sin(t) * 0.5 + 0.5) * (scrW - 3 * z));
        const dotY = scrY + z + Math.floor((Math.cos(t * 0.7) * 0.5 + 0.5) * (scrH - 3 * z));
        ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, 0.3)`;
        ctx.fillRect(dotX, dotY, z, z);
      }
    }
    const standX = mx + Math.floor(mw / 2) * z - z;
    ctx.fillStyle = '#2a2a2a'; ctx.fillRect(standX, my + mh * z, 2 * z, z);
    ctx.fillStyle = '#222'; ctx.fillRect(standX - z, my + mh * z + z, 4 * z, z);
  }

  /* office.js drawMonitorGlow */
  function drawMonitorGlow(ctx, sx, sy, state) {
    if (state === 'IDLE' || state === 'DISCONNECTED') return;
    const z = Z, theme = THEME;
    const deskY = sy + 12 * z, floorY = deskY + 10 * z;
    const glowX = sx + 5 * z, glowW = 22 * z;
    let deskAlpha, floorAlpha;
    if (state === 'WORKING') {
      const pulse = reduced ? 0 : Math.sin(now() / 800) * 0.02;
      deskAlpha = 0.10 + pulse; floorAlpha = 0.04 + pulse * 0.5;
    } else if (state === 'MESSAGE') { deskAlpha = 0.08; floorAlpha = 0.03; }
    else { deskAlpha = 0.05; floorAlpha = 0.02; }
    ctx.shadowColor = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, ${deskAlpha * 2})`;
    ctx.shadowBlur = 15;
    ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, ${deskAlpha})`;
    ctx.fillRect(glowX, deskY, glowW, 3 * z);
    ctx.shadowBlur = 0;
    ctx.fillStyle = `rgba(${theme.ar}, ${theme.ag}, ${theme.ab}, ${floorAlpha})`;
    ctx.beginPath();
    ctx.ellipse(sx + 16 * z, floorY + 3 * z, glowW / 2.2, 4 * z, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  /* office.js drawMessageBubble */
  function drawMessageBubble(ctx, x, y) {
    const z = Z, bw = 10 * z, bh = 7 * z;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    roundRect(ctx, x, y, bw, bh, 4); ctx.fill();
    ctx.beginPath(); ctx.arc(x + 2 * z, y + bh + 2 * z, z * 1.2, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(x + z, y + bh + 4 * z, z * 0.8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = THEME.accent;
    for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(x + (3 + i * 2) * z, y + bh / 2, z, 0, Math.PI * 2); ctx.fill(); }
  }

  /* One agent at its desk, as the office's desk pass draws it. */
  function drawDesk(ctx, a) {
    const sx = 0, sy = TOP, state = a.state;
    const variant = a.desk;
    const charX = sx + (variant === 0 ? DESK_CHAR_X : DESK2_CHAR_X) * Z;
    const sheet = SPRITES['char' + a.char] || SPRITES.char0;
    drawWorkstation(ctx, sx, sy, state, variant, a);
    drawMonitorGlow(ctx, sx, sy, state);
    if (state !== 'DISCONNECTED' && sheet) {
      let row, col;
      if (state === 'WORKING') { row = CHAR_ROW_UP; col = CHAR_COL_SIT + (reduced ? 0 : Math.floor(now() / 300) % 2); }
      else if (state === 'IDLE') { row = CHAR_ROW_DOWN; col = CHAR_COL_STAND; }
      else { row = CHAR_ROW_DOWN; col = CHAR_COL_SIT; }
      ctx.drawImage(sheet, col * CHAR_FRAME_W, row * CHAR_FRAME_H, CHAR_FRAME_W, CHAR_FRAME_H,
        charX - 1, sy + DESK_CHAR_Y * Z, CHAR_FRAME_W * CHAR_SCALE, CHAR_FRAME_H * CHAR_SCALE);
    }
    if (state === 'MESSAGE') drawMessageBubble(ctx, charX + 5 * Z, sy + 5 * Z);
    if (state === 'DISCONNECTED') {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(0, 0, ART_W, ART_H);
      const cx = sx + Math.floor(WS_W / 2) * Z, cy = sy + Math.floor(36 / 2) * Z - 2 * Z;
      ctx.fillStyle = '#ff4444';
      for (let i = -3; i <= 3; i++) { ctx.fillRect(cx + i * Z, cy + i * Z, Z, Z); ctx.fillRect(cx + i * Z, cy - i * Z, Z, Z); }
    }
  }

  /* ---- The Jobs tab: the office's own job board on its A-frame stand ---- */
  const BOARD_W = 26, BOARD_H = 19, BOARD_LEG_H = 9, BOARD_FRAME = 1, BOARD_BRACE_H = 3;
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

  function drawBoardStand(ctx, centerX, topY, footY, boardW) {
    const z = Z;
    const legTop = Math.round(boardW * 0.18), legFoot = Math.round(boardW * 0.42);
    const lw = Math.max(2, Math.round(z * 0.8));
    ctx.fillStyle = 'rgba(0,0,0,0.13)';
    ctx.fillRect(centerX - Math.round(boardW * 0.36), footY, Math.round(boardW * 0.72), z);
    ctx.fillStyle = 'rgba(0,0,0,0.09)';
    ctx.fillRect(centerX - Math.round(boardW * 0.22), footY + z, Math.round(boardW * 0.44), z);
    const leg = dir => {
      ctx.beginPath();
      ctx.moveTo(centerX + dir * legTop - lw / 2, topY); ctx.lineTo(centerX + dir * legTop + lw / 2, topY);
      ctx.lineTo(centerX + dir * legFoot + lw / 2, footY); ctx.lineTo(centerX + dir * legFoot - lw / 2, footY);
      ctx.closePath(); ctx.fill();
    };
    ctx.fillStyle = '#9aa1ab'; leg(-1); leg(1);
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
    ctx.fillStyle = 'rgba(0,0,0,0.14)'; ctx.fillRect(x + 1, y + 1, w, h);
    ctx.fillStyle = PAPER_TINTS[idx % PAPER_TINTS.length]; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.10)'; ctx.fillRect(x, y + h - 1, w, 1);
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

  // The middle board of the three ("IN PROGRESS", red ink), one post per job.
  function drawBoard(ctx, jobCount) {
    const z = Z, w = BOARD_W * z, h = BOARD_H * z, fb = BOARD_FRAME * z;
    const x = (ART_W - w) / 2, y = 4;
    const footY = y + h + BOARD_LEG_H * z;
    drawBoardStand(ctx, ART_W / 2, y + h, footY, w);
    ctx.fillStyle = 'rgba(0,0,0,0.16)'; ctx.fillRect(x + z, y + z, w, h);
    ctx.fillStyle = '#b9c0c9'; ctx.fillRect(x, y, w, h);
    ctx.fillStyle = '#d5dae1'; ctx.fillRect(x, y, w, Math.max(1, Math.round(fb / 2)));
    ctx.fillStyle = '#8d949d'; ctx.fillRect(x, y + h - Math.max(1, Math.round(fb / 2)), w, Math.max(1, Math.round(fb / 2)));
    const sx = x + fb, sy = y + fb, sw = w - 2 * fb, sh = h - 2 * fb;
    ctx.fillStyle = '#f7f8f5'; ctx.fillRect(sx, sy, sw, sh);
    ctx.fillStyle = 'rgba(0,0,0,0.05)'; ctx.fillRect(sx, sy + sh - z, sw, z);
    ctx.fillStyle = 'rgba(255,255,255,0.55)'; ctx.fillRect(sx, sy, sw, Math.max(1, Math.round(z / 2)));
    ctx.save();
    ctx.fillStyle = '#b0392b';
    ctx.font = `bold ${3 * Z}px monospace`;
    ctx.textAlign = 'center';
    const maxW = sw - 2 * z, title = 'IN PROGRESS';
    ctx.fillText(title, sx + sw / 2, sy + 3 * z, maxW);
    const titleW = Math.min(maxW, Math.round(ctx.measureText(title).width));
    ctx.fillRect(Math.round(sx + (sw - titleW) / 2), sy + 4 * z, titleW, 1);
    ctx.restore();
    const shown = Math.min(jobCount, POST_SLOTS.length);
    for (let pi = 0; pi < shown; pi++) {
      const p = POST_SLOTS[pi];
      drawJobPost(ctx, Math.round(sx + p.x * sw), Math.round(sy + p.y * sh),
        Math.max(4, Math.round(p.w * sw)), Math.max(4, Math.round(p.h * sh)), p.lines, 3 + pi);
    }
    const trayW = Math.round(w * 0.5), trayX = x + Math.round((w - trayW) / 2);
    ctx.fillStyle = '#a7aeb8'; ctx.fillRect(trayX, y + h, trayW, z);
    ctx.fillStyle = 'rgba(0,0,0,0.2)'; ctx.fillRect(trayX, y + h + z, trayW, 1);
    ctx.fillStyle = '#c0392b'; ctx.fillRect(trayX + z, y + h, Math.round(trayW * 0.28), Math.max(1, Math.round(z * 0.7)));
    ctx.fillStyle = '#2980b9'; ctx.fillRect(trayX + Math.round(trayW * 0.5), y + h, Math.round(trayW * 0.28), Math.max(1, Math.round(z * 0.7)));
  }

  /* ---- canvases: <canvas data-art> elements, redrawn on a shared clock ---- */
  const live = new Set();
  function mount(canvas, model, scale = 1) {
    const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    canvas.width = ART_W * scale * dpr;
    canvas.height = ART_H * scale * dpr;
    canvas.style.width = ART_W * scale + 'px';
    canvas.style.height = ART_H * scale + 'px';
    const entry = { canvas, model, k: scale * dpr };
    live.add(entry);
    paint(entry);
    return entry;
  }
  function paint({ canvas, model, k }) {
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.imageSmoothingEnabled = false;
    if (model.kind === 'board') drawBoard(ctx, model.jobs || 0);
    else drawDesk(ctx, model);
  }
  function tick() {
    for (const e of live) {
      if (!e.canvas.isConnected) { live.delete(e); continue; }
      paint(e);
    }
  }
  ready.then(() => {
    tick();
    if (!reduced && fixed == null) setInterval(tick, 100);
  });

  window.OfficeArt = { mount, ready, ART_W, ART_H };
})();
