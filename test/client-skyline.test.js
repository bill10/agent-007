import { describe, it, expect } from 'vitest';
import { phaseFor, placeFor, skylineSvg, sunAt, sunTimes } from '../public/modules/skyline.js';

// Seattle, in Seattle's clock, whatever zone the test machine is in.
const seattle = placeFor('America/Los_Angeles');
const pt = (iso) => new Date(iso); // ISO strings carry the PST/PDT offset
const hhmm = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit' }).format(d);
const mins = (d) => { const [h, m] = hhmm(d).split(':').map(Number); return h * 60 + m; };
const dec = sunTimes(pt('2026-12-03T12:00:00-08:00'), ...seattle);
const jun = sunTimes(pt('2026-06-21T12:00:00-07:00'), ...seattle);

describe('sun times', () => {
  // NOAA tables: Dec 3 rises 7:39, sets 16:19; Jun 21 rises 5:11, sets 21:10.
  it('gives Seattle its short December day and long June one', () => {
    expect(Math.abs(mins(dec.rise) - (7 * 60 + 39))).toBeLessThanOrEqual(5);
    expect(mins(dec.set)).toBeGreaterThanOrEqual(16 * 60 + 15);
    expect(mins(dec.set)).toBeLessThanOrEqual(16 * 60 + 25);
    expect(Math.abs(mins(jun.rise) - (5 * 60 + 10))).toBeLessThanOrEqual(5);
    expect(Math.abs(mins(jun.set) - (21 * 60 + 10))).toBeLessThanOrEqual(5);
  });

  it('clamps polar night and polar day', () => {
    expect(sunTimes(new Date(2026, 11, 21, 12), 78, 15)).toEqual({ allDay: 'night' });
    expect(sunTimes(new Date(2026, 5, 21, 12), 78, 15)).toEqual({ allDay: 'day' });
    expect(phaseFor(new Date(), { allDay: 'night' })).toBe('night');
    expect(sunAt(new Date(), { allDay: 'night' })).toBeNull();
    expect(phaseFor(new Date(), { allDay: 'day' })).toBe('day');
  });

  it('guesses a place for an unknown zone from its UTC offset', () => {
    expect(placeFor('Nowhere/Special', { getTimezoneOffset: () => -120 })).toEqual([40, 30]);
  });
});

describe('skyline phase', () => {
  it('follows sunrise and sunset, not fixed hours', () => {
    const at = (t) => phaseFor(pt(`2026-12-03T${t}:00-08:00`), dec);
    expect(['06:00', '07:30', '08:15', '12:00', '15:00', '16:10', '17:00', '17:30', '21:00'].map(at)).toEqual(
      ['night', 'morning', 'morning', 'day', 'day', 'evening', 'evening', 'night', 'night']);
  });

  it('keeps the same city silhouette in every phase', () => {
    const shapes = (svg) => svg.match(/<rect x="[-\d]+" y="\d+" width="\d+" height="\d+" fill="#[0-9a-f]+"\/>/g).length;
    const n = shapes(skylineSvg('night'));
    for (const ph of ['morning', 'day', 'evening']) expect(shapes(skylineSvg(ph))).toBe(n);
  });

  it('moves the sun left to right from sunrise to sunset, highest at solar noon', () => {
    const at = (t) => sunAt(pt(`2026-12-03T${t}:00-08:00`), dec);
    expect(sunAt(new Date(dec.rise - 60000), dec)).toBeNull();
    expect(sunAt(dec.set, dec)).toBeNull();
    expect(at('17:00')).toBeNull();
    expect(sunAt(dec.rise, dec)).toEqual({ x: 0, y: 1 });
    expect(sunAt(dec.noon, dec).y).toBeCloseTo(0);
    expect(sunAt(dec.noon, dec).x).toBeCloseTo(0.5, 1);
    expect(at('09:00').x).toBeLessThan(at('15:00').x);
    expect(at('09:00').y).toBeGreaterThan(at('12:00').y);
    expect(sunAt(new Date(dec.set - 60000), dec).y).toBeGreaterThan(0.95);
  });
});
