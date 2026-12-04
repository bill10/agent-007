// The pixel city behind the tab row. 320 × 76 art px drawn at 2x
// (640 × 152 CSS px, the row's height), tiled sideways. Seeded, so the city
// is the same on every load. Its sky follows the browser's local hour
// (morning, day, evening, night), the same in both themes: it is a scene,
// not chrome.

export const SKY_W = 320, SKY_H = 76;

// Each phase only repaints: sky bands (top, middle, horizon), the two city
// layers, how many windows are lit, stars, and the disc (sun or moon).
// `sky` is the row's edge colour (--sky), matched to the top band.
const PHASES = {
  morning: { bands: ['#3d4a7c', '#b98aa0', '#f2bd84'], far: '#7a6a8a', near: '#2b2540', gold: 0.02, blue: 0, stars: false, disc: '#ffe2a8', sky: '#3d4a7c' },
  day:     { bands: ['#3f7fc8', '#5e98d6', '#8fbde6'], far: '#7f98bb', near: '#34415c', gold: 0,    blue: 0, stars: false, disc: '#ffd75e', sky: '#3f7fc8' },
  evening: { bands: ['#2b2352', '#7a3f6e', '#e47b4c'], far: '#4c2d52', near: '#1a1224', gold: 0.04, blue: 0.01, stars: false, disc: '#ffa65c', sky: '#2b2352' },
  night:   { bands: ['#070a13', '#0b1022', '#141b3d'], far: '#111735', near: '#05070d', gold: 0.06, blue: 0.02, stars: true, disc: '#d7dce6', sky: '#0a0d17' },
};

export function phaseFor(hour) {
  if (hour >= 6 && hour < 9) return 'morning';
  if (hour >= 9 && hour < 17) return 'day';
  if (hour >= 17 && hour < 20) return 'evening';
  return 'night';
}

// Where the sun is, as fractions of the row: x from 0 (left, 6:00) to 1
// (right, 20:00), y from 0 (highest, 13:00) to 1 (on the horizon). Null
// at night, when the moon sits still at the top right.
export function sunAt(date) {
  const t = (date.getHours() + date.getMinutes() / 60 - 6) / 14;
  if (t < 0 || t >= 1) return null;
  return { x: t, y: 1 - Math.sin(Math.PI * t) };
}

export function skylineSvg(phase = 'night') {
  const p = PHASES[phase];
  const W = SKY_W, H = SKY_H;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let s = '';
  // Sky: flat bands, top to horizon (pixel style, no smooth gradient)
  s += `<rect width="${W}" height="${H}" fill="${p.bands[0]}"/>`;
  s += `<rect y="${H - 44}" width="${W}" height="14" fill="${p.bands[1]}"/>`;
  s += `<rect y="${H - 30}" width="${W}" height="30" fill="${p.bands[2]}"/>`;
  // A few faint stars, top band only. rnd() runs in every phase so the
  // city below draws the same.
  for (let i = 0; i < 18; i++) {
    const sx = Math.floor(rnd() * W), sy = Math.floor(rnd() * (H - 44)), so = (0.25 + rnd() * 0.35).toFixed(2);
    if (p.stars) s += `<rect x="${sx}" y="${sy}" width="1" height="1" fill="#c9d1e4" opacity="${so}"/>`;
  }
  // Far layer
  let x = 0;
  while (x < W) {
    const bw = 6 + Math.floor(rnd() * 10);
    const bh = 18 + Math.floor(rnd() * 22);
    s += `<rect x="${x}" y="${H - bh}" width="${bw}" height="${bh}" fill="${p.far}"/>`;
    x += bw;
  }
  // Near layer with sparse lit windows, the odd antenna and its red light
  x = -2;
  while (x < W) {
    const bw = 8 + Math.floor(rnd() * 14);
    const bh = 10 + Math.floor(rnd() * 24);
    const top = H - bh;
    s += `<rect x="${x}" y="${top}" width="${bw}" height="${bh}" fill="${p.near}"/>`;
    if (rnd() < 0.3) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 3}" width="1" height="3" fill="${p.near}"/>`;
    if (rnd() < 0.15) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 4}" width="1" height="1" fill="#c44040"/>`;
    for (let wy = top + 2; wy < H - 1; wy += 3) {
      for (let wx = x + 2; wx < x + bw - 1; wx += 3) {
        const r = rnd();
        if (r < p.gold) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#d4a847" opacity="0.7"/>`;
        else if (r >= 0.06 && r < 0.06 + p.blue) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#7f95c4" opacity="0.6"/>`;
      }
    }
    x += bw + (rnd() < 0.25 ? 2 : 0);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" shape-rendering="crispEdges">${s}</svg>`;
}

// The sun or moon, drawn once (not tiled): an 8 × 8 pixel disc with the
// corners cut, at 2x.
export function discSvg(fill = '#d7dce6') {
  const px = ['..XXXX..', '.XXXXXX.', 'XXXXXXXX', 'XXXXXXXX', 'XXXXXXXX', 'XXXXXXXX', '.XXXXXX.', '..XXXX..'];
  let s = '';
  px.forEach((r, y) => [...r].forEach((c, x) => { if (c === 'X') s += `<rect x="${x}" y="${y}" width="1" height="1"/>`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="16" height="16" shape-rendering="crispEdges" fill="${fill}">${s}</svg>`;
}

const cssUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Sets --skyline, --moon (the sun by day), --moon-pos and --sky, which
// style.css paints behind #terminal-tabs. `?at=7:30` pins the clock, to
// look at one time of day.
export function applySkyline(root = document.documentElement) {
  const at = new URLSearchParams(location.search).get('at');
  let shown;
  const paint = () => {
    const now = new Date();
    if (at) now.setHours(...at.split(':').map(Number), 0, 0);
    const phase = phaseFor(now.getHours());
    const p = PHASES[phase];
    if (phase !== shown) {
      shown = phase;
      root.style.setProperty('--skyline', cssUrl(skylineSvg(phase)));
      root.style.setProperty('--moon', cssUrl(discSvg(p.disc)));
      root.style.setProperty('--sky', p.sky);
    }
    // The sun climbs from 52px over the horizon to 8px at midday: a tile's art
    // starts 8px down, so the sun never shows above a tile (or its frame).
    // The moon stays put.
    const sun = sunAt(now);
    root.style.setProperty('--moon-pos', sun ? `${(sun.x * 100).toFixed(1)}% ${Math.round(8 + sun.y * 44)}px` : 'right 68px top 12px');
  };
  paint();
  setInterval(paint, 5 * 60 * 1000);
}
