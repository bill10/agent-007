import { describe, it, expect } from 'vitest';
import { phaseFor, skylineSvg } from '../public/modules/skyline.js';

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
});
