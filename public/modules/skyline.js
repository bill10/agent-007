// The pixel night city behind the tab row. 320 × 76 art px drawn at 2x
// (640 × 152 CSS px, the row's height), tiled sideways. Seeded, so the city
// is the same on every load. Night in both themes: it is a scene, not chrome.

export const SKY_W = 320, SKY_H = 76;

export function skylineSvg() {
  const W = SKY_W, H = SKY_H;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let s = '';
  // Sky: flat bands, darker at the top (pixel style, no smooth gradient)
  s += `<rect width="${W}" height="${H}" fill="#070a13"/>`;
  s += `<rect y="${H - 44}" width="${W}" height="14" fill="#0b1022"/>`;
  s += `<rect y="${H - 30}" width="${W}" height="30" fill="#141b3d"/>`;
  // A few faint stars, top band only
  for (let i = 0; i < 18; i++) {
    s += `<rect x="${Math.floor(rnd() * W)}" y="${Math.floor(rnd() * (H - 44))}" width="1" height="1" fill="#c9d1e4" opacity="${(0.25 + rnd() * 0.35).toFixed(2)}"/>`;
  }
  // Far layer
  let x = 0;
  while (x < W) {
    const bw = 6 + Math.floor(rnd() * 10);
    const bh = 18 + Math.floor(rnd() * 22);
    s += `<rect x="${x}" y="${H - bh}" width="${bw}" height="${bh}" fill="#111735"/>`;
    x += bw;
  }
  // Near layer with sparse lit windows, the odd antenna and its red light
  x = -2;
  while (x < W) {
    const bw = 8 + Math.floor(rnd() * 14);
    const bh = 10 + Math.floor(rnd() * 24);
    const top = H - bh;
    s += `<rect x="${x}" y="${top}" width="${bw}" height="${bh}" fill="#05070d"/>`;
    if (rnd() < 0.3) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 3}" width="1" height="3" fill="#05070d"/>`;
    if (rnd() < 0.15) s += `<rect x="${x + Math.floor(bw / 2)}" y="${top - 4}" width="1" height="1" fill="#c44040"/>`;
    for (let wy = top + 2; wy < H - 1; wy += 3) {
      for (let wx = x + 2; wx < x + bw - 1; wx += 3) {
        const r = rnd();
        if (r < 0.06) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#d4a847" opacity="0.7"/>`;
        else if (r < 0.08) s += `<rect x="${wx}" y="${wy}" width="1" height="1" fill="#7f95c4" opacity="0.6"/>`;
      }
    }
    x += bw + (rnd() < 0.25 ? 2 : 0);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W * 2}" height="${H * 2}" shape-rendering="crispEdges">${s}</svg>`;
}

// One round moon, drawn once (not tiled), top right of the row: an 8 × 8
// pixel disc with the corners cut, at 2x.
export function moonSvg() {
  const px = ['..XXXX..', '.XXXXXX.', 'XXXXXXXX', 'XXXXXXXX', 'XXXXXXXX', 'XXXXXXXX', '.XXXXXX.', '..XXXX..'];
  let s = '';
  px.forEach((r, y) => [...r].forEach((c, x) => { if (c === 'X') s += `<rect x="${x}" y="${y}" width="1" height="1"/>`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" width="16" height="16" shape-rendering="crispEdges" fill="#d7dce6">${s}</svg>`;
}

const cssUrl = (svg) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;

// Sets --skyline and --moon, which style.css paints behind #terminal-tabs.
export function applySkyline(root = document.documentElement) {
  root.style.setProperty('--skyline', cssUrl(skylineSvg()));
  root.style.setProperty('--moon', cssUrl(moonSvg()));
}
