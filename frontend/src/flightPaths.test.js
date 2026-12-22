import { describe, expect, it } from 'vitest';
import {
  FLIGHT_PATH_MAX,
  buildFlightPathFeatures,
  coloPointsIndex,
  flightPathKey,
  greatCircleLine,
} from './flightPaths';

describe('greatCircleLine', () => {
  it('returns n points including endpoints', () => {
    const pts = greatCircleLine([-111.9, 40.7], [-122.4, 37.8], 32);
    expect(pts).toHaveLength(32);
    expect(pts[0][0]).toBeCloseTo(-111.9, 3);
    expect(pts[0][1]).toBeCloseTo(40.7, 3);
    expect(pts.at(-1)[0]).toBeCloseTo(-122.4, 3);
    expect(pts.at(-1)[1]).toBeCloseTo(37.8, 3);
  });

  it('handles coincident points', () => {
    const pts = greatCircleLine([10, 20], [10, 20], 8);
    expect(pts).toHaveLength(2);
  });
});

describe('buildFlightPathFeatures', () => {
  const centers = { 'US-CA': [-119.4, 37.1], US: [-98.5, 39.8] };
  const coloLngLat = { SJC: [-121.9, 37.3], SLC: [-111.9, 40.7] };
  const now = 1_700_000_010_000;

  it('builds arcs for fresh recents and caps at max', () => {
    const recents = Array.from({ length: 30 }, (_, i) => ({
      name: `n${i}`,
      region: 'US-CA',
      colo: 'SJC',
      time_ms: now - i * 100,
    }));
    const fc = buildFlightPathFeatures({
      recents,
      centers,
      coloLngLat,
      max: FLIGHT_PATH_MAX,
      nowMs: now,
    });
    expect(fc.features).toHaveLength(FLIGHT_PATH_MAX);
    expect(fc.features[0].geometry.coordinates.length).toBeGreaterThan(2);
  });

  it('skips stale and missing coords; prefers region over country', () => {
    const fc = buildFlightPathFeatures({
      recents: [
        { name: 'a', region: 'US-CA', colo: 'SJC', time_ms: now },
        { name: 'b', region: 'NOPE', colo: 'SJC', time_ms: now },
        { name: 'c', country: 'US', colo: 'SLC', time_ms: now },
        { name: 'd', region: 'US-CA', colo: 'SJC', time_ms: now - 60_000 },
      ],
      centers,
      coloLngLat,
      nowMs: now,
      fadeMs: 10_000,
    });
    expect(fc.features.map((f) => f.properties.name)).toEqual(['a', 'c']);
    expect(fc.features[0].properties.origin).toBe('US-CA');
  });
});

describe('coloPointsIndex / flightPathKey', () => {
  it('indexes colo geojson', () => {
    const idx = coloPointsIndex({
      features: [
        {
          properties: { colo: 'SLC' },
          geometry: { type: 'Point', coordinates: [-111.9, 40.7] },
        },
      ],
    });
    expect(idx.SLC).toEqual([-111.9, 40.7]);
  });

  it('keys by origin|colo|time|name', () => {
    expect(
      flightPathKey({ region: 'US-CA', colo: 'SJC', time_ms: 1, name: 'x' }),
    ).toBe('US-CA|SJC|1|x');
  });
});
