/* Placeholder pixel art for the redesign mock (final art comes later).
 *
 * Sprite size: every station is 22 x 20 art pixels (a 1px window frame around
 * a 20 x 18 room), drawn at an integer 2x scale = 44 x 40 CSS px in the tab
 * row. The character itself is 8 art px wide, 11 tall. Close-ups use 6x.
 * All SVG with shape-rendering: crispEdges plus image-rendering: pixelated.
 *
 * Maps are 20 x 18 strings; '.' is empty. Letters are looked up in the
 * palette below (per-agent letters H/S/B/T come from the agent's look).
 */
(function () {
  const BASE = {
    E: '#14161b', // eyes
    L: '#9aa3b5', // laptop lid
    g: '#d4a847', // laptop logo
    D: '#8a5c38', // desk top
    d: '#5c3b22', // desk front + legs
    W: '#e0853a', // waiting bubble (state-message orange)
    X: '#1a1206', // "!" in the bubble
    Z: '#aab3c2', // sleeping z
    M: '#e8e4d8', // mug
    G: '#d4a847', // martini glass (Agent007)
    F: '#7b5a3a', // board frame (Jobs)
    C: '#b48a5c', // cork
    Y: '#e9d27a', // sticky notes
    P: '#e59aa8',
    N: '#8fd1a8',
  };

  const DESK = [
    '..DDDDDLLLLLLDDDDD..',
    '..dddddddddddddddd..',
    '..d..............d..',
    '..d..............d..',
    '..d..............d..',
  ];

  const WORKING = [
    '....................',
    '....................',
    '....................',
    '........HHHH........',
    '.......HHHHHH.......',
    '......HHSSSSHH......',
    '......HSESSESH......',
    '.......SSSSSS.......',
    '........SSSS........',
    '......BBBTTBBB......',
    '.....BBBBTTBBBB.....',
    '.....BBLLLLLLBB.....',
    '.....BBLLggLLBB.....',
    ...DESK,
  ];

  const WAITING = [
    '..WWW...............',
    '.WWXWW..............',
    '.WWXWW..HHHH........',
    '.WWWWW.HHHHHH.SS....',
    '.WWXWWHHSSSSHHSS....',
    '..WWW.HSESSESHB.....',
    '.......SSSSSS.B.....',
    '........SSSS..B.....',
    '......BBBTTBBB......',
    '.....BBBBTTBBB......',
    '.....BBBBTTBBB......',
    '.....BBLLLLLLB......',
    '.....BBLLggLLB......',
    ...DESK,
  ];

  const IDLE = [
    '..............ZZZZ..',
    '................Z...',
    '...............Z....',
    '..............ZZZZ..',
    '............Z.......',
    '....................',
    '....................',
    '........HHHH........',
    '.......HHHHHH.......',
    '......HHHHHHHH......',
    '.....BBHHHHHHBB.....',
    '....BBBSHHHHSBBBMM..',
    '....BBBBBBBBBBBBMM..',
    '..DDDDDDDDDDDDDDDD..',
    ...DESK.slice(1),
  ];

  // Hands for the two typing frames (x, y).
  const TYPE_A = [[6, 13], [13, 12]];
  const TYPE_B = [[6, 12], [13, 13]];
  // Waiting: the free hand rests on the desk.
  const WAIT_HAND = [[6, 13]];

  const MARTINI = [[15, 10], [16, 10], [17, 10], [16, 11], [16, 12], [15, 13], [16, 13], [17, 13]];

  const BOARD = [
    '....................',
    '....................',
    '..FFFFFFFFFFFFFFFF..',
    '..FCCCCCCCCCCCCCCF..',
    '..FCYYYCPPPCNNNCCF..',
    '..FCYYYCPPPCNNNCCF..',
    '..FCYYYCCCCCNNNCCF..',
    '..FCCCCCCCCCCCCCCF..',
    '..FCPPPCYYYCCCCCCF..',
    '..FCPPPCYYYCCCCCCF..',
    '..FCCCCCCCCCCCCCCF..',
    '..FFFFFFFFFFFFFFFF..',
    '.....F........F.....',
    '.....F........F.....',
    '.....F........F.....',
    '.....F........F.....',
    '.....F........F.....',
    '....FFF......FFF....',
  ];

  // Window room colours by state: lit warm, lit, dimmed.
  const ROOM = { working: '#3b3122', waiting: '#3b3122', idle: '#1b1e27', board: '#2a2a33' };
  const FRAME = '#454c5c';

  function rects(map, pal, ox, oy) {
    let out = '';
    for (let y = 0; y < map.length; y++) {
      const row = map[y];
      for (let x = 0; x < row.length; x++) {
        const c = row[x];
        if (c === '.') continue;
        const fill = pal[c] || BASE[c];
        if (fill) out += `<rect x="${x + ox}" y="${y + oy}" width="1" height="1" fill="${fill}"/>`;
      }
    }
    return out;
  }
  function dots(list, fill, ox, oy) {
    return list.map(([x, y]) => `<rect x="${x + ox}" y="${y + oy}" width="1" height="1" fill="${fill}"/>`).join('');
  }

  /**
   * station(look, pose, scale) -> SVG string.
   * look: { H: hair, S: skin, B: shirt, T: collar, martini?: true }
   * pose: 'working' | 'waiting' | 'idle' | 'board'
   */
  function station(look, pose, scale = 2) {
    const pal = Object.assign({}, BASE, look || {});
    const w = 22, h = 20;
    let body = `<rect x="0" y="0" width="${w}" height="${h}" fill="${FRAME}"/>`;
    body += `<rect x="1" y="1" width="20" height="18" fill="${ROOM[pose] || ROOM.idle}"/>`;
    // window light from above, a single lighter row
    if (pose === 'working' || pose === 'waiting') body += `<rect x="1" y="1" width="20" height="1" fill="#5a4a2e"/>`;
    if (pose === 'board') {
      body += rects(BOARD, pal, 1, 1);
    } else if (pose === 'working') {
      body += rects(WORKING, pal, 1, 1);
      body += `<g class="px-frame-a">${dots(TYPE_A, pal.S, 1, 1)}</g>`;
      body += `<g class="px-frame-b">${dots(TYPE_B, pal.S, 1, 1)}</g>`;
    } else if (pose === 'waiting') {
      // The bubble bobs; split it out so CSS can move it.
      const bubble = WAITING.slice(0, 6).map(r => r.slice(0, 6) + '.'.repeat(14));
      const rest = WAITING.map((r, i) => (i < 6 ? '......' + r.slice(6) : r));
      body += rects(rest, pal, 1, 1);
      body += dots(WAIT_HAND, pal.S, 1, 1);
      body += `<g class="px-bubble">${rects(bubble, pal, 1, 1)}</g>`;
    } else {
      const zs = IDLE.slice(0, 6);
      const rest = IDLE.map((r, i) => (i < 6 ? '.'.repeat(20) : r));
      body += rects(rest, pal, 1, 1);
      body += `<g class="px-z">${rects(zs, pal, 1, 1)}</g>`;
    }
    if (look && look.martini && pose !== 'board') body += dots(MARTINI, BASE.G, 1, 1);
    return `<svg class="px px-${pose}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w * scale}" height="${h * scale}" shape-rendering="crispEdges" aria-hidden="true">${body}</svg>`;
  }

  /* Night skyline for the tab row, 1 art px = 2 CSS px, tiles sideways.
   * Seeded so the city is the same on every load. */
  function skyline() {
    const W = 320, H = 30;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let s = '';
    // sky: three flat bands, darker at the top (pixel style, no smooth gradient)
    s += `<rect width="${W}" height="${H}" fill="#070a13"/>`;
    s += `<rect y="8" width="${W}" height="8" fill="#0d1226"/>`;
    s += `<rect y="16" width="${W}" height="14" fill="#1c2452"/>`;
    // far layer
    let x = 0;
    while (x < W) {
      const bw = 6 + Math.floor(rnd() * 10);
      const bh = 9 + Math.floor(rnd() * 11);
      s += `<rect x="${x}" y="${H - bh}" width="${bw}" height="${bh}" fill="#131a3c"/>`;
      x += bw;
    }
    // near layer with lit windows
    x = -2;
    while (x < W) {
      const bw = 8 + Math.floor(rnd() * 14);
      const bh = 5 + Math.floor(rnd() * 13);
      const top = H - bh;
      s += `<rect x="${x}" y="${top}" width="${bw}" height="${bh}" fill="#05070d"/>`;
      if (rnd() < 0.3) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 3}" width="1" height="3" fill="#05070d"/>`;
      if (rnd() < 0.15) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 4}" width="1" height="1" fill="#c44040"/>`;
      for (let wy = top + 2; wy < H - 1; wy += 3) {
        for (let wx = x + 2; wx < x + bw - 1; wx += 3) {
          const r = rnd();
          if (r < 0.07) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#d4a847" opacity="0.8"/>`;
          else if (r < 0.09) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#7f95c4" opacity="0.7"/>`;
        }
      }
      x += bw + (rnd() < 0.25 ? 2 : 0);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" shape-rendering="crispEdges">${s}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  /* One crescent moon, drawn once (not tiled), top right of the row. */
  function moon() {
    const px = ['..XX', '.XX.', 'XX..', 'XX..', '.XX.', '..XX'];
    let s = '';
    px.forEach((r, y) => [...r].forEach((c, x) => { if (c === 'X') s += `<rect x="${x}" y="${y}" width="1" height="1"/>`; }));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 6" width="8" height="12" shape-rendering="crispEdges" fill="#d7dce6">${s}</svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  }

  window.Pixel = { station, skyline, moon };
})();
