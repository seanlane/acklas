import { describe, it, expect } from 'vitest';
import {
  boundsFromFeatures,
  revealBoundsFromFeatures,
  revealIdForGrain,
  withAtlasFlashId,
  FLASH_HEX,
  FLIP_FLASH_HEX,
  FLASH_PULSE,
  flashActiveExpr,
  flashColorExpr,
} from './flashTerritory';
import { resolveRevealBounds } from './components/ClaimRevealController';

describe('revealIdForGrain', () => {
  it('returns the id for the selected grain only', () => {
    const ids = { country: 'US', region: 'US-UT', colo: 'SLC' };
    expect(revealIdForGrain(ids, 'country')).toBe('US');
    expect(revealIdForGrain(ids, 'region')).toBe('US-UT');
    expect(revealIdForGrain(ids, 'colo')).toBe('SLC');
    expect(revealIdForGrain(ids, 'atlas')).toBe('US-UT');
    expect(revealIdForGrain({ country: 'GT', region: 'GT-01' }, 'atlas')).toBe('GT');
    expect(revealIdForGrain(ids, 'nope')).toBeNull();
    expect(revealIdForGrain({}, 'colo')).toBeNull();
  });
});

describe('withAtlasFlashId', () => {
  it('fills atlas from a claim triple', () => {
    expect(withAtlasFlashId({ country: 'US', region: 'US-UT', colo: 'SLC' })).toEqual({
      country: 'US',
      region: 'US-UT',
      colo: 'SLC',
      atlas: 'US-UT',
    });
    expect(withAtlasFlashId({ country: 'GT', region: 'GT-01' }).atlas).toBe('GT');
  });

  it('keeps an explicit atlas id', () => {
    const ids = { atlas: ['US-CA', 'GT'] };
    expect(withAtlasFlashId(ids)).toBe(ids);
  });
});

describe('boundsFromFeatures', () => {
  it('returns lon/lat bounds', () => {
    const b = boundsFromFeatures([
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-112, 40],
              [-111, 40],
              [-111, 41],
              [-112, 41],
              [-112, 40],
            ],
          ],
        },
      },
    ]);
    expect(b).toEqual([
      [-112, 40],
      [-111, 41],
    ]);
  });

  it('pads a point', () => {
    const b = boundsFromFeatures([
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-111.9, 40.7] },
      },
    ]);
    expect(b[0][0]).toBeLessThan(-111.9);
    expect(b[1][1]).toBeGreaterThan(40.7);
  });

  it('merges multi-tile polygon fragments', () => {
    const b = boundsFromFeatures([
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-120, 35],
              [-115, 35],
              [-115, 40],
              [-120, 40],
              [-120, 35],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-115, 35],
              [-110, 35],
              [-110, 40],
              [-115, 40],
              [-115, 35],
            ],
          ],
        },
      },
    ]);
    expect(b).toEqual([
      [-120, 35],
      [-110, 40],
    ]);
  });
});

describe('FLASH_PULSE', () => {
  it('alternates on/off and ends on', () => {
    expect(FLASH_PULSE.map((s) => s.on)).toEqual([true, false, true, false, true]);
  });
});

describe('flash colors', () => {
  it('keeps claim amber distinct from muted flip red', () => {
    expect(FLASH_HEX).toBe('#f5d76e');
    expect(FLIP_FLASH_HEX).toBe('#c45c5c');
    expect(FLASH_HEX).not.toBe(FLIP_FLASH_HEX);
  });

  it('builds MapLibre exprs that branch on flipFlash vs flash', () => {
    expect(flashActiveExpr()[0]).toBe('any');
    expect(flashColorExpr()).toEqual([
      'case',
      ['boolean', ['feature-state', 'flipFlash'], false],
      FLIP_FLASH_HEX,
      FLASH_HEX,
    ]);
  });
});

describe('revealBoundsFromFeatures', () => {
  it('uses the largest component when union spans the antimeridian (US-like)', () => {
    const b = revealBoundsFromFeatures([
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            // CONUS-ish
            [
              [
                [-125, 24],
                [-67, 24],
                [-67, 49],
                [-125, 49],
                [-125, 24],
              ],
            ],
            // Alaska-ish
            [
              [
                [-170, 55],
                [-130, 55],
                [-130, 70],
                [-170, 70],
                [-170, 55],
              ],
            ],
            // Antimeridian strip that poisons a naive union to ±180
            [
              [
                [-180, 50],
                [-179, 50],
                [-179, 52],
                [-180, 52],
                [-180, 50],
              ],
            ],
            [
              [
                [179, 50],
                [180, 50],
                [180, 52],
                [179, 52],
                [179, 50],
              ],
            ],
          ],
        },
      },
    ]);
    expect(b).toEqual([
      [-125, 24],
      [-67, 49],
    ]);
  });

  it('still unions compact multi-tile fragments', () => {
    const b = revealBoundsFromFeatures([
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-120, 35],
              [-115, 35],
              [-115, 40],
              [-120, 40],
              [-120, 35],
            ],
          ],
        },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-115, 35],
              [-110, 35],
              [-110, 40],
              [-115, 40],
              [-115, 35],
            ],
          ],
        },
      },
    ]);
    expect(b).toEqual([
      [-120, 35],
      [-110, 40],
    ]);
  });

  it('clamps Russia-like overwide main landmass instead of fitting 150°+', () => {
    // Mirrors shipped RU geo: one huge 26→180 poly + a small Chukotka west of -180.
    const b = revealBoundsFromFeatures([
      {
        type: 'Feature',
        geometry: {
          type: 'MultiPolygon',
          coordinates: [
            [
              [
                [26, 41],
                [180, 41],
                [180, 81],
                [26, 81],
                [26, 41],
              ],
            ],
            [
              [
                [-180, 64],
                [-169, 64],
                [-169, 69],
                [-180, 69],
                [-180, 64],
              ],
            ],
          ],
        },
      },
    ]);
    expect(b[0][0]).toBe(26);
    expect(b[1][0] - b[0][0]).toBe(100);
    expect(b[1][0]).toBe(126);
  });
});

describe('revealBoundsFromFeatures vs shipped country geojson', () => {
  it('RU does not collapse to ±180 / 0,0', async () => {
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const { dirname, join } = await import('node:path');
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    const data = JSON.parse(
      readFileSync(
        join(root, 'public/simplified-countries-no-antartica-extended.geojson'),
        'utf8',
      ),
    );
    const feats = data.features.filter(
      (f) => String(f?.properties?.country) === 'RU',
    );
    expect(feats.length).toBe(1);
    const naive = boundsFromFeatures(feats);
    const reveal = revealBoundsFromFeatures(feats);
    expect(naive[1][0] - naive[0][0]).toBeGreaterThanOrEqual(180);
    expect(reveal).not.toBeNull();
    expect(reveal[1][0] - reveal[0][0]).toBeLessThanOrEqual(100);
    // Not parked on the Gulf of Guinea.
    const lonMid = (reveal[0][0] + reveal[1][0]) / 2;
    expect(lonMid).toBeGreaterThan(40);
    expect(lonMid).toBeLessThan(140);
  });
});

describe('resolveRevealBounds', () => {
  it('unions polygon source features and ignores points', () => {
    const feats = [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-111.97, 40.78] },
      },
      {
        type: 'Feature',
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [-122, 37],
              [-121, 37],
              [-121, 38],
              [-122, 38],
              [-122, 37],
            ],
          ],
        },
      },
    ];
    const bounds = resolveRevealBounds({
      grain: 'colo',
      id: 'SJC',
      map: {
        getSource: () => ({}),
        querySourceFeatures: () => feats,
      },
      sourceId: 'territories_mvt',
    });
    expect(bounds).toEqual([
      [-122, 37],
      [-121, 38],
    ]);
  });
});
