import { describe, it, expect } from 'vitest';
import { phaseFor, skylineSvg, sunAt } from '../public/modules/skyline.js';

describe('skyline phase', () => {
  it('follows the local hour', () => {
    expect([5, 6, 7, 9, 12, 16, 17, 18, 20, 23, 0].map(phaseFor)).toEqual(
      ['night', 'morning', 'morning', 'day', 'day', 'day', 'evening', 'evening', 'night', 'night', 'night']);
  });

  it('keeps the same city silhouette in every phase', () => {
    const shapes = (svg) => svg.match(/<rect x="[-\d]+" y="\d+" width="\d+" height="\d+" fill="#[0-9a-f]+"\/>/g).length;
    const n = shapes(skylineSvg('night'));
    for (const ph of ['morning', 'day', 'evening']) expect(shapes(skylineSvg(ph))).toBe(n);
  });

  it('moves the sun left to right on an arc by day, and has none at night', () => {
    const at = (h, m = 0) => sunAt(new Date(2026, 5, 1, h, m));
    expect(at(5, 59)).toBeNull();
    expect(at(20)).toBeNull();
    expect(at(23)).toBeNull();
    expect(at(6)).toEqual({ x: 0, y: 1 });
    expect(at(13).x).toBeCloseTo(0.5);
    expect(at(13).y).toBeCloseTo(0);
    expect(at(9).x).toBeLessThan(at(17).x);
    expect(at(9).y).toBeGreaterThan(at(12).y);
    expect(at(19, 59).y).toBeGreaterThan(0.95);
  });
});
