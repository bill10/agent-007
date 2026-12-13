// The office's floor plan (public/modules/office-geometry.js, docs/office-spec.md
// 3.5 and 4): what blocks a step, where "at a desk" is, and how a click walks
// there. Every desk, from every side, at every size of office.
import { describe, it, expect } from 'vitest';
import {
  DESK, REACH, SEATS, STATION_H, STEP, TUCKED_Y, WH, WW, cleanCell, deskAt, drawnX, drawnY, facingSeat, feetBlocked, freeSpot, homePoint, keyStep, roomPlan, route,
  spotFacing, spotNear, spotPoint,
} from '../public/modules/office-geometry.js';

const COUNTS = Array.from({ length: SEATS }, (_, i) => i + 1);
// Press one arrow `times` times, as the page does; the last result.
const press = (plan, from, dx, dy, own, times = 1) => {
  let s = { pos: from };
  for (let i = 0; i < times; i++) s = keyStep(plan, s.pos, dx, dy, own);
  return s;
};
// Every leg of a walk, sampled: nothing on it blocks.
const blockedOn = (plan, pts, own) => {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    expect(a.x === b.x || a.y === b.y, `a leg runs along the floor's lines: ${JSON.stringify([a, b])}`).toBe(true);
    const n = Math.ceil((Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / 4) || 1;
    for (let k = 0; k <= n; k++) {
      const f = { x: a.x + (b.x - a.x) * k / n, y: a.y + (b.y - a.y) * k / n };
      if (feetBlocked(plan, f, own)) return f;
    }
  }
  return null;
};

describe('arriving at a teammate\'s desk with the arrow keys', () => {
  for (const n of COUNTS) {
    it(`${n} member${n === 1 ? '' : 's'}: from the left, the right and behind, every desk`, () => {
      const plan = roomPlan(n);
      plan.desks.forEach((d, host) => {
        const own = (host + 1) % n === host ? -1 : (host + 1) % n;      // somebody else's desk
        const half = DESK.w / 2 + Math.min(plan.gap / 2, REACH), cx = d.x + DESK.w / 2, seatY = d.y + 160;

        // From the right, at the seat's height: one step in is arriving, turned left to the seat.
        const right = keyStep(plan, { x: cx + half + 8, y: seatY }, -1, 0, own);
        expect(right, `desk ${host} from the right`).toMatchObject({ blocked: false, at: host });
        expect(facingSeat(d, right.pos)).toBe('left');
        // Walking on stops at the chair, still at the desk.
        const atChair = press(plan, right.pos, -1, 0, own, 8);
        expect(atChair).toMatchObject({ blocked: true, at: host });
        expect(atChair.pos.x).toBeGreaterThanOrEqual(d.x + 134);

        // From the left: turned right.
        const left = keyStep(plan, { x: cx - half - 8, y: seatY }, 1, 0, own);
        expect(left, `desk ${host} from the left`).toMatchObject({ blocked: false, at: host });
        expect(facingSeat(d, left.pos)).toBe('right');
        expect(press(plan, left.pos, 1, 0, own, 8).pos.x).toBeLessThanOrEqual(d.x + 67);

        // From behind, out of the aisle a click-walk uses: turned up, and the chair stops the next step.
        const aisle = { x: cx, y: d.y + STATION_H + 30 };
        expect(deskAt(plan, aisle, own), 'the aisle is at no desk').toBe(-1);
        const behind = keyStep(plan, aisle, 0, -1, own);
        expect(behind, `desk ${host} from behind`).toMatchObject({ blocked: false, at: host });
        expect(facingSeat(d, behind.pos)).toBe('up');
        expect(keyStep(plan, behind.pos, 0, -1, own)).toMatchObject({ blocked: true, at: host, pos: behind.pos });

        // The first step away leaves.
        expect(keyStep(plan, behind.pos, 0, 1, own).at).toBe(-1);
        // Beside the seat from below, either side: up the side of the chair.
        for (const x of [d.x + 31, d.x + 170]) expect(press(plan, { x, y: aisle.y }, 0, -1, own, 2)).toMatchObject({ blocked: false, at: host });
      });
    });
  }

  it('wherever the steps fall, a walk across a desk\'s area lands in it', () => {
    for (const n of [6, 12]) {
      const plan = roomPlan(n);
      plan.desks.forEach((d, host) => {
        const own = (host + 1) % n;
        // Any offset of the 32u steps, in both directions.
        for (let off = 0; off < STEP; off++) {
          let s = { pos: { x: d.x + DESK.w / 2 - off, y: d.y + STATION_H + 6 + off } }, hit = deskAt(plan, s.pos, own) === host;
          while (!s.blocked) { s = keyStep(plan, s.pos, 0, -1, own); hit ||= s.at === host; }
          expect(hit, `desk ${host}, steps off by ${off}`).toBe(true);
        }
      });
    }
  });

  it('a held arrow along a row visits each desk in turn; areas touch where desks are close, with open floor between them where they are not', () => {
    for (const n of [6, 12]) {
      const plan = roomPlan(n), own = n - 1;        // my desk is the last one, in the other row
      const first = plan.desks[0];
      let s = { pos: { x: first.x - 80, y: first.y + STATION_H + 2 }, at: -1 };
      const seen = [];
      let between = 0;
      for (let i = 0; i < 80 && !s.blocked; i++) {
        s = keyStep(plan, s.pos, 1, 0, own);
        if (s.at >= 0 && seen[seen.length - 1] !== s.at) seen.push(s.at);
        if (s.at < 0 && seen.length && seen.length < plan.cols) between++;
      }
      expect(seen).toEqual([...Array(plan.cols).keys()]);
      expect(between > 0, `${n} members`).toBe(plan.gap > 2 * REACH);
    }
  });
});

describe('my own desk', () => {
  for (const n of COUNTS) {
    it(`${n} member${n === 1 ? '' : 's'}: my chair does not block me, and sits me down from the left, the right and behind`, () => {
      const plan = roomPlan(n);
      plan.desks.forEach((d, own) => {
        const seatY = d.y + 160;
        expect(keyStep(plan, { x: d.x + 37, y: seatY }, 1, 0, own), `desk ${own} from the left`).toMatchObject({ blocked: false, at: own });
        expect(keyStep(plan, { x: d.x + 165, y: seatY }, -1, 0, own), `desk ${own} from the right`).toMatchObject({ blocked: false, at: own });
        expect(keyStep(plan, homePoint(d), 0, -1, own), `desk ${own} from behind`).toMatchObject({ blocked: false, at: own });
        // Somebody else's chair does block.
        expect(keyStep(plan, { x: d.x + 37, y: seatY }, 1, 0, -1).blocked).toBe(true);
        // Getting up is on my feet behind the chair, at nobody's desk; beside my own seat is not "at" it either.
        expect(feetBlocked(plan, homePoint(d), own)).toBe(false);
        expect(deskAt(plan, homePoint(d), own)).toBe(-1);
        expect(deskAt(plan, { x: d.x + 20, y: seatY }, own)).toBe(-1);
        // The desk itself blocks me like any other.
        expect(keyStep(plan, { x: d.x + 101, y: d.y + 150 }, 0, -1, own).blocked).toBe(true);
      });
    });
  }
});

describe('what blocks a step', () => {
  it('walls, desks, planters and the furniture in the picture; never the open floor', () => {
    const plan = roomPlan(6);
    for (const f of [{ x: 10, y: 600 }, { x: WW - 10, y: 600 }, { x: 700, y: 262 }, { x: 700, y: WH - 2 }]) expect(feetBlocked(plan, f), `wall ${f.x},${f.y}`).toBe(true);
    for (const d of plan.desks) expect(feetBlocked(plan, { x: d.x + 100, y: d.y + 100 })).toBe(true);
    for (const p of plan.planters) expect(feetBlocked(plan, { x: p.x + 39, y: p.y + 120 })).toBe(true);
    for (const f of [{ x: 760, y: 1026 }, { x: 760, y: WH - 20 }, { x: 300, y: WH - 16 }, { x: 200, y: 889 }, { x: 1300, y: 889 }, { x: 250, y: 200 }]) expect(feetBlocked(plan, f), `furniture ${f.x},${f.y}`).toBe(true);
    for (const y of plan.aisles) for (let x = 60; x < WW - 60; x += 16) expect(feetBlocked(plan, { x, y }), `aisle ${x},${y}`).toBe(false);
    expect(feetBlocked(plan, { x: NaN, y: 500 })).toBe(true);
  });

  it('a clear aisle between the desks and the lounges, from wall to wall, at every size of office', () => {
    for (const n of COUNTS) {
      const plan = roomPlan(n), from = Math.max(...plan.desks.map(d => d.y)) + STATION_H + 2;
      for (let y = from; y <= 798; y += 8) for (let x = 40; x < WW - 40; x += 16) expect(feetBlocked(plan, { x, y }), `${n}: ${x},${y}`).toBe(false);
    }
  });

  it('the meeting room\'s door, in its top wall, is reached from every desk', () => {
    const door = { x: 767, y: 796 };
    for (const n of COUNTS) {
      const plan = roomPlan(n);
      expect(feetBlocked(plan, door)).toBe(false);
      expect(feetBlocked(plan, { x: door.x, y: door.y + 8 })).toBe(true);        // the glass itself
      plan.desks.forEach((d, own) => {
        const pts = route(plan, homePoint(d), door, own);
        expect(pts[pts.length - 1]).toEqual(door);
        expect(blockedOn(plan, pts, own), `${n}: desk ${own}`).toBe(null);
      });
    }
  });

  it('a deeper window draws more floor in the aisle: the desks stay, the lounges and the meeting room move down as one', () => {
    for (const n of COUNTS) for (const d of roomPlan(n).desks) for (let s = 0; s < 9; s++) expect(drawnY(spotPoint(d, s).y, 155)).toBe(spotPoint(d, s).y);
    for (const y of [796, 829, 1000, WH]) expect(drawnY(y, 155)).toBe(y + 155);      // beside the lounges, at the door
    for (let y = 700; y < 840; y++) expect(drawnY(y + 1, 155)).toBeGreaterThan(drawnY(y, 155));
    for (const y of [300, 770, 1000]) expect(drawnY(y, 0)).toBe(y);
  });

  it('a wider window has the lounges in its corners: they move out whole, the desks and the meeting room stay', () => {
    for (const side of [0, 216, 309, 1000]) {
      for (const n of COUNTS) for (const d of roomPlan(n).desks) for (let s = 0; s < 9; s++) { const p = spotPoint(d, s); expect(drawnX(p.x, p.y, side)).toBe(p.x); }
      for (const y of [796, 829, 1094, WH]) {
        for (const x of [0, 15, 95, 340]) { expect(drawnX(x, y, side)).toBeCloseTo(x - side, 6); expect(drawnX(WW - x, y, side)).toBeCloseTo(WW - x + side, 6); }
        for (const x of [395, 470, 767, 1066, 1141]) expect(drawnX(x, y, side)).toBe(x);
      }
      // Nobody changes places: further right in the room is further right on the screen, at any depth.
      for (let y = 700; y <= WH; y += 7) for (let x = 0; x < WW; x++) expect(drawnX(x + 1, y, side)).toBeGreaterThan(drawnX(x, y, side));
    }
  });

  it('an arrow press is as long and as straight where the floor is drawn wider and deeper, and reaches both lounges', () => {
    const plan = roomPlan(6);
    for (const view of [{ side: 216, extra: 8 }, { side: 309, extra: 0 }, { side: 216, extra: 155 }]) {
      const drawn = (p) => ({ x: drawnX(p.x, p.y, view.side), y: drawnY(p.y, view.extra) });
      let p = { x: 440, y: 790 };
      for (const [dx, dy, times] of [[-1, 0, 10], [0, 1, 4], [1, 0, 3], [0, -1, 6]]) for (let i = 0; i < times; i++) {
        const s = keyStep(plan, p, dx, dy, -1, view);
        if (s.blocked) continue;
        const a = drawn(p), b = drawn(s.pos);
        expect(Number.isInteger(s.pos.x) && Number.isInteger(s.pos.y)).toBe(true);      // a floor cell, as it travels
        expect(Math.abs(b.x - a.x - dx * STEP), JSON.stringify([view, p, s.pos])).toBeLessThan(5);
        expect(Math.abs(b.y - a.y - dy * STEP), JSON.stringify([view, p, s.pos])).toBeLessThan(3);
        p = s.pos;
      }
      // From the aisle down between the lounge and the planter, each side, and back to a desk.
      for (const [from, dx] of [[{ x: 366, y: 780 }, -1], [{ x: WW - 366, y: 780 }, 1]]) {
        let s = press(plan, from, 0, 1, -1, 0);
        for (let i = 0; i < 12; i++) { const t = keyStep(plan, s.pos, 0, 1, -1, view); if (!t.blocked) s = t; }
        expect(s.pos.y).toBeGreaterThan(1094);
        for (let i = 0; i < 20; i++) { const t = keyStep(plan, s.pos, dx, 0, -1, view); if (!t.blocked) s = t; }
        expect(dx < 0 ? s.pos.x : WW - s.pos.x).toBeLessThan(60);      // round the ottoman, to the corner
        const home = homePoint(plan.desks[0]), pts = route(plan, s.pos, home, 0);
        expect(pts[pts.length - 1]).toEqual(home);
        expect(blockedOn(plan, pts, 0)).toBe(null);
      }
    }
  });

  it('from above a lounge the Up key reaches the desks: the floor\'s edge comes in, and the agent with it', () => {
    const plan = roomPlan(6);
    for (const view of [{ side: 0, extra: 0 }, { side: 216, extra: 8 }, { side: 309, extra: 0 }, { side: 1000, extra: 155 }]) {
      for (const x of [24, 60, 200, 300, WW - 300, WW - 200, WW - 60, WW - 24]) {
        let s = { pos: { x, y: 800 } };
        for (let i = 0; i < 9 && s.pos.y >= 712; i++) { s = keyStep(plan, s.pos, 0, -1, -1, view); expect(s.blocked, JSON.stringify([view, x, s.pos])).toBe(false); }
        expect(s.pos.y).toBeLessThan(712);
        // The side itself still blocks.
        expect(keyStep(plan, { x: 24, y: 800 }, -1, 0, -1, view).blocked).toBe(true);
      }
    }
  });

  it('a key that takes over in the middle of a walk stops on a floor cell, also where the step is blocked', () => {
    const plan = roomPlan(6), d = plan.desks[1], from = { x: d.x + 170, y: d.y + 150.4 };
    const s = keyStep(plan, from, 0, -1, 0);
    expect(s).toMatchObject({ blocked: true, pos: { x: d.x + 170, y: d.y + 150 } });
    expect(cleanCell([s.pos.x, s.pos.y])).toEqual(s.pos);
  });

  it('a floor cell is two whole numbers inside the picture', () => {
    expect(cleanCell([400, 500])).toEqual({ x: 400, y: 500 });
    for (const bad of [null, [1], [1, 2, 3], [1.5, 2], ['1', 2], [-1, 5], [5, WH + 1], [WW + 1, 5], [NaN, 1], { 0: 1, 1: 2, length: 2 }]) expect(cleanCell(bad)).toBe(null);
  });
});

describe('where a click walks', () => {
  it('the spots are given out right of the seat, then left, then behind the chair: left, right, middle', () => {
    const d = roomPlan(6).desks[1];
    const pts = [0, 1, 2, 3, 4].map(n => spotPoint(d, n));
    expect(pts[0].x).toBeGreaterThan(d.x + 134);
    expect(pts[1].x).toBeLessThan(d.x + 67);
    expect(pts[0].y).toBe(pts[1].y);
    expect(pts.slice(2).map(p => p.y)).toEqual(Array(3).fill(pts[0].y + 30));
    // The middle, where a visitor covers the seated host, is the last of the three; they stand a figure apart.
    expect(pts[4].x).toBe(d.x + 101);
    expect(pts[2].x).toBeLessThan(d.x + 67);
    expect(pts[3].x).toBeGreaterThan(d.x + 134);
    expect(pts[4].x - pts[2].x).toBeGreaterThanOrEqual(65);
    expect(pts[3].x - pts[4].x).toBeGreaterThanOrEqual(65);
    expect([0, 1, 2, 3, 4].map(spotFacing)).toEqual(['left', 'right', 'up', 'up', 'up']);
    expect([0, 1, 2, 3, 4].map(n => spotNear(d, pts[n]))).toEqual([0, 1, 2, 3, 4]);
    expect(freeSpot(new Set())).toBe(0);
    expect(freeSpot(new Set([0]))).toBe(1);
    expect(freeSpot(new Set([0, 1]))).toBe(2);
    expect(freeSpot(new Set([1, 2]))).toBe(0);
  });

  for (const n of COUNTS) {
    it(`${n} member${n === 1 ? '' : 's'}: from every desk to every spot at every other and home again, never through furniture`, () => {
      const plan = roomPlan(n);
      plan.desks.forEach((mine, own) => plan.desks.forEach((d, host) => {
        if (host === own) return;
        for (let spot = 0; spot < 9; spot++) {
          const to = spotPoint(d, spot);
          expect(feetBlocked(plan, to, own), `spot ${spot} of desk ${host} is floor`).toBe(false);
          if (spot < 5) expect(deskAt(plan, to, own), `spot ${spot} of desk ${host} is at it`).toBe(host);
          const there = route(plan, homePoint(mine), to, own);
          expect(there[there.length - 1]).toEqual(to);
          expect(blockedOn(plan, there, own), `${own} to ${host}, spot ${spot}`).toBe(null);
          const back = route(plan, to, homePoint(mine), own);
          expect(back[back.length - 1]).toEqual(homePoint(mine));
          expect(blockedOn(plan, back, own), `${host} back to ${own}`).toBe(null);
        }
      }));
    });
  }

  it('from anywhere the arrow keys reach, six and twelve members: round the furniture, not through it', () => {
    for (const n of [6, 12]) {
      const plan = roomPlan(n), own = 0, home = homePoint(plan.desks[own]);
      // Everywhere a walk from my chair can end.
      const seen = new Map([[`${home.x},${home.y}`, home]]), queue = [home];
      while (queue.length) {
        const p = queue.shift();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const s = keyStep(plan, p, dx, dy, own);
          if (s.blocked || seen.has(`${s.pos.x},${s.pos.y}`)) continue;
          seen.set(`${s.pos.x},${s.pos.y}`, s.pos);
          queue.push(s.pos);
        }
      }
      expect(seen.size).toBeGreaterThan(400);
      const far = plan.desks.length - 1;
      for (const from of seen.values()) {
        for (const to of [spotPoint(plan.desks[far], 0), spotPoint(plan.desks[1], 1), home]) {
          const pts = route(plan, from, to, own);
          expect(pts[0]).toEqual(from);
          expect(pts[pts.length - 1]).toEqual(to);
          expect(blockedOn(plan, pts, own), `from ${from.x},${from.y}`).toBe(null);
        }
      }
    }
  });
});

describe('an idle agent\'s chair, pushed in', () => {
  const CHAIR_H = 73;                                        // chair.png
  it('is closer to the desk than one in use, over the desktop\'s front edge and clear of the keyboard', () => {
    expect(TUCKED_Y).toBeLessThan(STATION_H - CHAIR_H);
    expect(TUCKED_Y).toBeGreaterThan(86);                    // the keyboard's front edge in desk.png
    expect(TUCKED_Y).toBeLessThan(96);                       // the desktop's front edge
  });

  it('stands inside the footprint that blocks a step', () => {
    const plan = roomPlan(3), d = plan.desks[1];
    for (const x of [70, 101, 131]) expect(feetBlocked(plan, { x: d.x + x, y: d.y + TUCKED_Y + CHAIR_H })).toBe(true);
  });
});
