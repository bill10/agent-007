// The team office's floor plan (docs/office-spec.md 3.1a, 3.5, 4): where the
// desks stand, what blocks a step, where "at a desk" is, where visitors stand
// and how a click walks there. No page and no server in it: the room draws
// from it (office-room.js) and the office server checks a `move` against it
// (server/office.js), so both ends agree.
//
// Everything is in the room picture's own pixels ("u"). A person's place is
// its feet: the bottom centre of its 84 by 114 cell.
//
// Desks are in seat order, the same for every member. A floor cell means one
// place only if every screen draws the same room.

export const WW = 1536, WH = 1158;
export const DESK = { w: 202, h: 139 };
export const CELL = { w: 84, h: 114 }, PLANT = { w: 78, h: 165 };
export const ROW_Y = [252, 496];                  // the top of each desk row (its monitors)
export const STATION_H = 184;                     // monitor top to the chair's castors
export const TUCKED_Y = 88;                       // the top of an idle agent's chair, pushed in: its back over the desktop's front edge, clear of the keyboard
const SPREAD = 1312;                              // how wide a desk row may be: the floor, less a lane to walk at each end
const GAP = 170;                                  // between two desks of a row, while the row fits in that
export const REACH = 33;                                 // how far past a desk's side someone is still standing at it
// ponytail: the picture seats twelve; a bigger office needs a bigger picture (spec 6.3), so later members are not drawn
export const SEATS = 12;
export const STEP = 32;                           // one arrow press: a floor cell
const FLOOR_Y = 262;                              // where the wall ends and the floor begins
const EDGE = 24;                                  // how near the room's sides feet may come
const WALL = 14;                                  // the top of the low wall along the bottom edge
const AISLE = STATION_H + 30;                     // where feet walk under a row, from the desk's top
// The standing area at a desk, from its top: y 145 down to the aisle. The
// spec's 206 left 24u behind the chair, which a 32u step can pass over; up to
// the aisle the strip is 32u, so any walk up to a chair's back lands in it.
const AREA = { top: DESK.h + 6, bottom: AISLE };
// One footprint for every look: it holds the chair in use (castors at 184) and
// pushed in (castors at 161, its idle agent standing in front of it), so a
// change of state never moves what blocks a step.
const CHAIR = { x0: 67, x1: 134, bottom: STATION_H - 2 };   // the chair's footprint inside that area
// What stands on the floor in the picture: [x0, y0, x1, y1]. Feet cannot enter.
const SOLID = [
  [130, 150, 395, 280], [1145, 150, 1405, 280], [30, 225, 100, 300], [1436, 225, 1506, 300],        // bookshelves, corner plants
  [95, 829, 340, 939], [15, 849, 135, 1019], [145, 929, 295, 1019], [60, 1009, 180, 1094],              // the left lounge
  [1196, 829, 1441, 939], [1401, 849, 1521, 1019], [1241, 929, 1391, 1019], [1356, 1009, 1476, 1094],   // the right lounge
  [395, 976, 470, 1076], [1066, 976, 1141, 1076], [480, 798, 1055, WH],                                // planters, the meeting room (from its back wall's top rail: the door is in that wall, and nobody stands against the glass)
];

// A window deeper than the room shows more floor between the desks and the
// lounges, so the lounges and the meeting room are at its bottom edge and the
// desks stay where they are. This is only how it is drawn: where everyone
// stands is the same on every screen. A place in the open aisle is drawn as far
// down the longer aisle as it is down this one; below it everything moves as one.
const OPEN = [712, 796];                          // the open aisle: under the desks' own walking lane, above the lounges and the meeting room
const low = (y) => Math.max(0, Math.min(1, (y - OPEN[0]) / (OPEN[1] - OPEN[0])));      // 0 at the desks, 1 from the lounges down
export const drawnY = (y, extra) => y + extra * low(y);
// A window wider than the room shows `side` more floor at each side, and the
// lounges stand in its two bottom corners. So beside them the room is drawn
// wider: what is at a lounge moves out with it, the floor between the lounge
// and the planter by the meeting room is drawn that much wider, and the
// meeting room stays. At the desks nothing moves; down the aisle it comes in.
const BESIDE = [345, 392];                        // that floor, from the left; the right is the same from the other edge
export const drawnX = (x, y, side) => {
  const out = (d) => side * low(y) * Math.max(0, Math.min(1, (BESIDE[1] - d) / (BESIDE[1] - BESIDE[0])));
  return x - out(x) + out(WW - x);
};
// The other way: which place in the room is drawn at x, y.
export function placeAt(x, y, { side, extra }) {
  const deep = OPEN[1] - OPEN[0], py = y <= OPEN[0] ? y : y >= OPEN[1] + extra ? y - extra : OPEN[0] + (y - OPEN[0]) * deep / (deep + extra);
  const s = side * low(py), [a, b] = BESIDE;
  const inner = (d) => (d >= b ? d : d <= a - s ? d + s : b - (b - d) * (b - a) / (b - a + s));
  return { x: x < WW / 2 ? inner(x) : WW - inner(WW - x), y: py };
}

// Where n desks stand: two rows on the open floor, every desk facing the wall.
// One to three members are one row. The desks stand as far apart as the row has
// room for, up to GAP, with a planter in every gap that is wide enough for one:
// six across have a hand's width between them and none.
export function deskLayout(count) {
  const n = Math.max(0, Math.min(SEATS, count));
  const cols = n <= 3 ? n : Math.min(6, Math.ceil(n / 2)), gap = cols < 2 ? GAP : Math.min(GAP, Math.floor((SPREAD - cols * DESK.w) / (cols - 1)));
  const x0 = Math.round((WW - (cols * DESK.w + (cols - 1) * gap)) / 2);
  const desks = Array.from({ length: n }, (_, i) => ({ x: x0 + (i % cols) * (DESK.w + gap), y: ROW_Y[Math.floor(i / cols)] }));
  const planters = [];
  if (gap >= PLANT.w - 4) for (let r = 0; r * cols < n; r++) for (let c = 1; c < cols; c++) {
    planters.push({ x: x0 + c * (DESK.w + gap) - gap + (gap - PLANT.w) / 2, y: ROW_Y[r], flip: (c + r) % 2 === 1 });
  }
  return { cols, gap, desks, planters };
}

// The layout with what walking needs: the blocks, the aisle under each row and
// the lane between the rows, left of the desks.
const plans = new Map();
export function roomPlan(count) {
  const n = Math.max(0, Math.min(SEATS, count));
  if (plans.has(n)) return plans.get(n);
  const lay = deskLayout(n);
  const plan = {
    ...lay,
    blocks: [...SOLID, ...lay.planters.map(p => [p.x + 8, p.y + DESK.h - 44, p.x + PLANT.w - 8, p.y + DESK.h + 10])],
    aisles: [...new Set(lay.desks.map(d => d.y + AISLE))],
    laneX: (lay.desks[0]?.x ?? WW / 2) - 70,
  };
  plans.set(n, plan);
  return plan;
}

// On its feet just behind its own chair: where an agent gets up to.
export const homePoint = (d) => ({ x: d.x + DESK.w / 2, y: d.y + STATION_H + 2 });

// Where visitors stand, in the order they are given out (3.5): right of the
// seat, left of it, then behind the chair: its left and right first, a full
// figure apart, so the host's own figure (its pose is its state) is covered
// only by a fifth visitor, who takes the middle.
// ponytail: a sixth visitor waits in the aisle under the desk, and past the ninth they share places
export function spotPoint(d, n) {
  const beside = d.y + STATION_H - 8, behind = d.y + STATION_H + 22;
  if (n === 0) return { x: d.x + 170, y: beside };
  if (n === 1) return { x: d.x + 31, y: beside };
  if (n <= 4) return { x: d.x + BEHIND_X[n - 2], y: behind };
  return { x: d.x + 26 + ((n - 5) % 4) * 50, y: d.y + AISLE };
}
const BEHIND_X = [36, 166, 101];
export const SPOTS = 9;
// Which way a visitor at spot n looks: at the seat.
export const spotFacing = (n) => (n === 0 ? 'left' : n === 1 ? 'right' : 'up');

// Whether feet may stand here. Walls, desks, chairs, planters and the
// picture's furniture block; `own` is the walker's own desk, whose chair does
// not (that is where it sits down).
export function feetBlocked(plan, f, own = -1) {
  if (!(f.x >= EDGE && f.x <= WW - EDGE && f.y >= FLOOR_Y + 8 && f.y <= WH - WALL - 4)) return true;
  for (let i = 0; i < plan.desks.length; i++) {
    const d = plan.desks[i];
    if (f.x > d.x && f.x < d.x + DESK.w && f.y > d.y + 50 && f.y < d.y + AREA.top) return true;
    if (i !== own && f.x > d.x + CHAIR.x0 && f.x < d.x + CHAIR.x1 && f.y >= d.y + AREA.top && f.y < d.y + CHAIR.bottom) return true;
  }
  return plan.blocks.some(([x0, y0, x1, y1]) => f.x > x0 && f.x < x1 && f.y > y0 && f.y < y1);
}

// Which desk feet are "at": a teammate's while beside its seat on either side
// or just behind its chair (the desk's width plus REACH each side, or half the
// gap to a nearer neighbour, from y 145 to just short of the aisle); my own only in my chair. -1 for none.
export function deskAt(plan, f, own = -1) {
  const half = DESK.w / 2 + Math.min(plan.gap / 2, REACH);
  for (let i = 0; i < plan.desks.length; i++) {
    const d = plan.desks[i], cx = d.x + DESK.w / 2;
    if (f.y < d.y + AREA.top) continue;
    if (i === own ? f.x > d.x + 60 && f.x < d.x + 141 && f.y < d.y + CHAIR.bottom
      : f.x >= cx - half && f.x < cx + half && f.y < d.y + AREA.bottom) return i;
  }
  return -1;
}

// Which way someone standing at a desk looks: left when right of the seat,
// right when left of it, up when behind the chair.
export function facingSeat(d, f) {
  return f.y >= d.y + CHAIR.bottom ? 'up' : f.x > d.x + DESK.w / 2 ? 'left' : 'right';
}

// The spot a key-walker in a desk's area is standing on, so a click-walker is
// not sent to the same one.
export function spotNear(d, f) {
  if (f.y < d.y + CHAIR.bottom) return f.x > d.x + DESK.w / 2 ? 0 : 1;
  return f.x < d.x + 69 ? 2 : f.x > d.x + 133 ? 3 : 4;
}

// The first spot nobody has.
export function freeSpot(taken) {
  for (let n = 0; n < SPOTS; n++) if (!taken.has(n)) return n;
  return SPOTS - 1;
}

// One arrow press from `from`: where the feet end up, whether the step was
// blocked (the agent only turns), and whose desk they are now at. A step is
// STEP as this window draws the room (`view`: its `side` and `extra`), so it is
// as long, and as straight, where the floor is drawn wider or deeper.
export function keyStep(plan, from, dx, dy, own = -1, view = { side: 0, extra: 0 }) {
  from = { x: Math.round(from.x), y: Math.round(from.y) };      // a key can take over in the middle of a walk; a floor cell is whole numbers
  const p = placeAt(drawnX(from.x, from.y, view.side) + dx * STEP, drawnY(from.y, view.extra) + dy * STEP, view);
  // The floor comes in from the lounges up to the desks: going up along its edge slides in with it.
  const to = { x: Math.round(dx ? p.x : Math.max(EDGE, Math.min(WW - EDGE, p.x))), y: Math.round(p.y) };
  if (feetBlocked(plan, to, own)) return { pos: from, blocked: true, at: deskAt(plan, from, own) };
  return { pos: to, blocked: false, at: deskAt(plan, to, own) };
}

const clear = (plan, a, b, own) => {
  const n = Math.max(1, Math.ceil((Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / 8));
  for (let i = 0; i <= n; i++) if (feetBlocked(plan, { x: a.x + (b.x - a.x) * i / n, y: a.y + (b.y - a.y) * i / n }, own)) return false;
  return true;
};
const nearestAisle = (plan, y) => plan.aisles.reduce((best, a) => (Math.abs(a - y) < Math.abs(best - y) ? a : best), plan.aisles[0]);

// A click's walk, as straight legs: down to the aisle behind the desk row,
// along it, by the lane left of the desks when the other row is the target,
// then up onto `to` (a spot, or a home point). `own` is the walker's desk.
// From somewhere the arrow keys reached that has furniture between it and the
// aisle, it first steps round that furniture, cell by cell.
export function route(plan, from, to, own = -1) {
  if (!plan.aisles.length) return [from, to];
  const down = (p) => ({ x: p.x, y: nearestAisle(plan, p.y) });
  let lead = [from];
  if (!clear(plan, from, down(from), own)) {
    // Breadth first over floor cells, to the nearest one with a clear way down (or up) to an aisle.
    const key = (p) => `${p.x},${p.y}`, seen = new Map([[key(from), null]]), queue = [from];
    let found = null;
    while (queue.length && !found) {
      const p = queue.shift();
      for (const [dx, dy] of [[0, 1], [0, -1], [-1, 0], [1, 0]]) {
        const q = { x: p.x + dx * STEP, y: p.y + dy * STEP };
        if (seen.has(key(q)) || feetBlocked(plan, q, own)) continue;
        seen.set(key(q), p);
        if (clear(plan, q, down(q), own)) { found = q; break; }
        queue.push(q);
      }
    }
    if (found) { lead = []; for (let p = found; p; p = seen.get(key(p))) lead.unshift(p); }
  }
  const last = lead[lead.length - 1], a0 = down(last).y, a1 = nearestAisle(plan, to.y);
  const pts = [...lead, { x: last.x, y: a0 }];
  if (a0 !== a1) pts.push({ x: plan.laneX, y: a0 }, { x: plan.laneX, y: a1 });
  pts.push({ x: to.x, y: a1 }, to);
  // Drop a point that only repeats the one before it, or lies on a straight line between its neighbours.
  return pts.filter((p, i) => {
    const a = pts[i - 1], b = pts[i + 1];
    if (!a) return true;
    if (a.x === p.x && a.y === p.y) return false;
    return !(b && ((a.x === p.x && p.x === b.x && (p.y - a.y) * (b.y - p.y) > 0) || (a.y === p.y && p.y === b.y && (p.x - a.x) * (b.x - p.x) > 0)));
  });
}

// A floor cell as it travels: whole numbers, inside the picture.
export function cleanCell(cell) {
  if (!Array.isArray(cell) || cell.length !== 2 || !cell.every(Number.isInteger)) return null;
  const [x, y] = cell;
  return x >= 0 && x <= WW && y >= 0 && y <= WH ? { x, y } : null;
}
