// The pixel city behind the tab row. 320 × 76 art px drawn at 2x
// (640 × 152 CSS px, the row's height), tiled sideways. Seeded, so the city
// is the same on every load. Its sky follows today's sunrise and sunset
// where the browser is (morning, day, evening, night), the same in both
// themes: it is a scene, not chrome.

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

// Rough lat/lon for the browser's time zone: no permission prompt, and
// close enough for the sky's phases. The Pacific zone uses Seattle (about
// 47.6°N): a northern point, so its winter days aren't an hour too long.
const PLACES = {
  'America/Los_Angeles': [47.6, -122.3], 'America/Vancouver': [49.3, -123.1],
  'America/Denver': [39.7, -105.0], 'America/Phoenix': [33.4, -112.1],
  'America/Chicago': [41.9, -87.6], 'America/New_York': [40.7, -74.0],
  'America/Toronto': [43.7, -79.4], 'America/Anchorage': [61.2, -149.9],
  'Pacific/Honolulu': [21.3, -157.9], 'America/Mexico_City': [19.4, -99.1],
  'America/Sao_Paulo': [-23.6, -46.6], 'America/Argentina/Buenos_Aires': [-34.6, -58.4],
  'Europe/London': [51.5, -0.1], 'Europe/Dublin': [53.3, -6.3], 'Europe/Lisbon': [38.7, -9.1],
  'Europe/Paris': [48.9, 2.4], 'Europe/Madrid': [40.4, -3.7], 'Europe/Berlin': [52.5, 13.4],
  'Europe/Amsterdam': [52.4, 4.9], 'Europe/Rome': [41.9, 12.5], 'Europe/Stockholm': [59.3, 18.1],
  'Europe/Oslo': [59.9, 10.8], 'Europe/Helsinki': [60.2, 24.9], 'Europe/Warsaw': [52.2, 21.0],
  'Europe/Athens': [38.0, 23.7], 'Europe/Istanbul': [41.0, 29.0], 'Europe/Moscow': [55.8, 37.6],
  'Africa/Cairo': [30.0, 31.2], 'Africa/Johannesburg': [-26.2, 28.0], 'Africa/Lagos': [6.5, 3.4],
  'Asia/Dubai': [25.2, 55.3], 'Asia/Kolkata': [19.1, 72.9], 'Asia/Singapore': [1.3, 103.8],
  'Asia/Bangkok': [13.8, 100.5], 'Asia/Shanghai': [31.2, 121.5], 'Asia/Hong_Kong': [22.3, 114.2],
  'Asia/Taipei': [25.0, 121.5], 'Asia/Seoul': [37.6, 127.0], 'Asia/Tokyo': [35.7, 139.7],
  'Australia/Perth': [-31.95, 115.9], 'Australia/Adelaide': [-34.9, 138.6],
  'Australia/Brisbane': [-27.5, 153.0], 'Australia/Sydney': [-33.9, 151.2],
  'Australia/Melbourne': [-37.8, 145.0], 'Pacific/Auckland': [-36.8, 174.8],
};

// [lat, lon] for a zone; an unknown one gets latitude 40 and the longitude
// of its UTC offset (15 degrees an hour).
export function placeFor(tz, date = new Date()) {
  return PLACES[tz] || [40, -date.getTimezoneOffset() / 4];
}

// Sunrise, solar noon and sunset (Dates) on `date`'s local day, from the
// NOAA / Wikipedia sunrise equation. Where the sun never rises or never sets
// that day, { allDay: 'night' | 'day' } instead.
export function sunTimes(date, lat, lon) {
  const rad = Math.PI / 180, J2000 = 2451545;
  const noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  const n = Math.round(noon / 864e5 + 2440587.5 - J2000 + lon / 360);
  const j = n - lon / 360;
  const M = (357.5291 + 0.98560028 * j) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 282.9372) % 360;
  const transit = J2000 + j + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const sinD = Math.sin(L * rad) * Math.sin(23.4397 * rad), cosD = Math.sqrt(1 - sinD * sinD);
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sinD) / (Math.cos(lat * rad) * cosD);
  if (cosW > 1) return { allDay: 'night' };
  if (cosW < -1) return { allDay: 'day' };
  const w = Math.acos(cosW) / rad / 360;
  const at = (jd) => new Date((jd - 2440587.5) * 864e5);
  return { rise: at(transit - w), noon: at(transit), set: at(transit + w) };
}

const MIN = 60000;

// Morning from 45 min before sunrise to 1.5 h after; day until 1 h before
// sunset; evening to 45 min after (civil dusk); night the rest.
export function phaseFor(date, sun) {
  if (sun.allDay) return sun.allDay;
  const t = date.getTime(), rise = sun.rise.getTime(), set = sun.set.getTime();
  if (t < rise - 45 * MIN || t >= set + 45 * MIN) return 'night';
  if (t < rise + 90 * MIN) return 'morning';
  if (t < set - 60 * MIN) return 'day';
  return 'evening';
}

// Where the sun is, as fractions of the row: x from 0 (left, sunrise) to 1
// (right, sunset), y from 0 (highest, solar noon) to 1 (on the horizon).
// Null while it is down, when the moon sits still at the top right.
export function sunAt(date, sun) {
  if (sun.allDay === 'night') return null;
  if (sun.allDay === 'day') {
    const x = (date.getHours() + date.getMinutes() / 60) / 24;
    return { x, y: 1 - Math.sin(Math.PI * x) };
  }
  const t = date.getTime(), rise = sun.rise.getTime(), set = sun.set.getTime(), noon = sun.noon.getTime();
  if (t < rise || t >= set) return null;
  const x = (t - rise) / (set - rise);
  // Two half-arcs meeting at solar noon, which is not quite mid-day.
  const half = t < noon ? (t - rise) / (noon - rise) / 2 : 0.5 + (t - noon) / (set - noon) / 2;
  return { x, y: 1 - Math.sin(Math.PI * half) };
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
// style.css paints behind #terminal-tabs. `?at=7:30` pins the clock and
// `?date=2026-06-21` the day, to look at one time of day or season.
export function applySkyline(root = document.documentElement) {
  const q = new URLSearchParams(location.search), at = q.get('at'), day = q.get('date');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let shown;
  const paint = () => {
    const now = new Date();
    if (/^\d{4}-\d\d-\d\d$/.test(day)) now.setFullYear(...day.split('-').map((v, i) => Number(v) - (i === 1)));
    if (at) now.setHours(...at.split(':').map(Number), 0, 0);
    const times = sunTimes(now, ...placeFor(tz, now));
    const phase = phaseFor(now, times);
    const p = PHASES[phase];
    const sun = sunAt(now, times);
    // Once the sun is down the disc is the pale moon, even in a dusk or dawn
    // sky, so nothing reads as a sun after dark.
    const disc = sun ? p.disc : PHASES.night.disc;
    if (phase + disc !== shown) {
      shown = phase + disc;
      root.style.setProperty('--skyline', cssUrl(skylineSvg(phase)));
      root.style.setProperty('--moon', cssUrl(discSvg(disc)));
      root.style.setProperty('--sky', p.sky);
      // The team office's windows show the same phase (office-room.css).
      if (root.dataset) root.dataset.sky = phase;
    }
    // The sun climbs from 52px over the horizon to 8px at solar noon: a tile's
    // art starts 8px down, so the sun never shows above a tile (or its frame).
    // The moon stays put.
    root.style.setProperty('--moon-pos', sun ? `${(sun.x * 100).toFixed(1)}% ${Math.round(8 + sun.y * 44)}px` : 'right 68px top 12px');
  };
  paint();
  setInterval(paint, 5 * 60 * 1000);
}
