import { describe, it, expect } from 'vitest';
import { buildPaintById, hatchPaintFromIds } from './TerritoryMvtOverlay';
import { factionVar, hatchPattern } from '../faction';
import { HATCH_NONE_ID } from '../hatchSprites';

describe('buildPaintById', () => {
  it('maps claimed territories to paint props via styleFeature', () => {
    const scores = [{ name: 'alice', territories: 'US,CA' }];
    const featured = new Set(['alice']);
    const styleFeature = (f) => {
      const claimant = f.properties?.claimant;
      if (!claimant) return { fillColor: 'var(--fog)', fillOpacity: 0.28, color: '#b7b19c', weight: 0.6 };
      const cssVar = featured.has(claimant) ? factionVar(claimant) : '--fo';
      return {
        fillColor: `var(${cssVar})`,
        fillOpacity: 0.28,
        color: `var(${cssVar})`,
        weight: 1,
        pattern: hatchPattern(claimant),
      };
    };
    const paint = buildPaintById(scores, 'country', styleFeature);
    expect(Object.keys(paint).sort()).toEqual(['CA', 'US']);
    expect(paint.US.claimant).toBe('alice');
    expect(paint.US.fill).toMatch(/^#/);
    expect(paint.US.fill_opacity).toBe(0.28);
  });
});

describe('hatchPaintFromIds', () => {
  it('returns none when nobody has hatch', () => {
    expect(hatchPaintFromIds({ US: { has_hatch: false } }, 'country')).toEqual({
      pattern: HATCH_NONE_ID,
      opacity: 0,
    });
  });

  it('builds match expressions for hatched ids', () => {
    const { pattern, opacity } = hatchPaintFromIds(
      {
        US: { has_hatch: true, hatch_image: 'hatch-v3-dots-d9a520' },
        CA: { has_hatch: false, hatch_image: HATCH_NONE_ID },
      },
      'country',
    );
    expect(pattern[0]).toBe('match');
    expect(pattern).toContain('US');
    expect(pattern).toContain('hatch-v3-dots-d9a520');    expect(pattern[pattern.length - 1]).toBe(HATCH_NONE_ID);
    expect(opacity).toContain('US');
    expect(opacity[opacity.length - 1]).toBe(0);
  });
});
