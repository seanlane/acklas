import { describe, expect, it } from 'vitest';
import {
  EDGE_INSET,
  edgePaintState,
  insetSignForGrain,
} from './TerritoryEdgesOverlay';

describe('EDGE_INSET', () => {
  it('keeps every wash band strictly inside the border arc (zero outward bleed)', () => {
    for (const style of [EDGE_INSET.dual, EDGE_INSET.single]) {
      expect(style.rim.offset - style.rim.width / 2).toBeGreaterThanOrEqual(0);
      for (const band of style.washes) {
        expect(band.offset).toBeGreaterThan(style.rim.offset);
        expect(band.offset - band.width / 2 - band.blur).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('keeps fog thinner than faction rims', () => {
    expect(EDGE_INSET.fogWidth).toBeLessThan(EDGE_INSET.single.rim.width);
  });
});

describe('insetSignForGrain', () => {
  it('flips colo relative to country/region', () => {
    expect(insetSignForGrain('country')).toBe(1);
    expect(insetSignForGrain('region')).toBe(1);
    expect(insetSignForGrain('colo')).toBe(-1);
  });
});

describe('edgePaintState', () => {
  const paint = {
    US: { claimant: 'alice', stroke: '#111' },
    CA: { claimant: 'alice', stroke: '#111' },
    MX: { claimant: 'bob', stroke: '#222' },
    BR: { claimant: 'carol', stroke: '#333' },
  };

  it('merges same-holder neighbors', () => {
    const s = edgePaintState('US', 'CA', paint);
    expect(s.mode).toBe('merge');
  });

  it('duals different holders without contested fields', () => {
    const s = edgePaintState('US', 'MX', paint);
    expect(s.mode).toBe('dual');
    expect(s.left_stroke).toBe('#111');
    expect(s.right_stroke).toBe('#222');
  });

  it('singles claimed vs unclaimed', () => {
    const s = edgePaintState('BR', 'ZZ', paint);
    expect(s.mode).toBe('single');
    expect(s.single_stroke).toBe('#333');
    expect(s.left_claimed).toBe(true);
    expect(s.right_claimed).toBe(false);
  });

  it('fogs both unclaimed', () => {
    const s = edgePaintState('AA', 'BB', paint);
    expect(s.mode).toBe('fog');
  });
});
