import { describe, it, expect } from 'vitest';
import {
  namePaletteIndex,
  factionVar,
  strokeVar,
  strokePaletteIndex,
  hatchPattern,
  factionMonogram,
  factionKit,
  featuredSet,
  bannerTextColor,
  HATCH_PATTERNS,
  FEATURED_STROKE_WEIGHT,
} from './faction';

describe('namePaletteIndex', () => {
  it('freezes the unsigned djb2-ish vectors (case-sensitive, no lower-case)', () => {
    expect(namePaletteIndex('alice')).toBe(0);
    expect(namePaletteIndex('bob')).toBe(1);
    expect(namePaletteIndex('quartzlobe')).toBe(5);
    expect(namePaletteIndex('')).toBe(0);
    expect(namePaletteIndex('Alice')).toBe(4);
  });
});

describe('factionVar', () => {
  it('maps index 0..11 to --f1..--f12', () => {
    expect(factionVar('alice')).toBe('--f1');
    expect(factionVar('bob')).toBe('--f2');
    expect(factionVar('quartzlobe')).toBe('--f6');
    expect(factionVar('Alice')).toBe('--f5');
  });
});

describe('strokeVar', () => {
  it('never equals fill for sample names', () => {
    for (const name of ['alice', 'bob', 'quartzlobe', 'Alice', 'Nova Peak', 'atlas-9']) {
      expect(strokeVar(name)).not.toBe(factionVar(name));
      expect(strokePaletteIndex(name)).not.toBe(namePaletteIndex(name));
    }
  });

  it('scatters sequential similar names across stroke slots', () => {
    const names = Array.from({ length: 60 }, (_, i) => `loadtest-${i}`);
    const counts = Array(12).fill(0);
    for (const name of names) {
      counts[strokePaletteIndex(name)]++;
      expect(strokePaletteIndex(name)).not.toBe(namePaletteIndex(name));
    }
    // Old (hash >>> 8) % 12 pinned most loadtest-* strokes on one slot.
    const used = counts.filter((n) => n > 0).length;
    expect(used).toBeGreaterThanOrEqual(10);
    expect(Math.max(...counts)).toBeLessThanOrEqual(12);
  });
});

describe('hatchPattern', () => {
  it('returns a known pattern with roughly even split (~20% each)', () => {
    const names = Array.from({ length: 500 }, (_, i) => `empire-${i}`);
    const counts = Object.fromEntries(HATCH_PATTERNS.map((p) => [p, 0]));
    for (const name of names) {
      const p = hatchPattern(name);
      expect(HATCH_PATTERNS).toContain(p);
      counts[p]++;
    }
    for (const p of HATCH_PATTERNS) {
      expect(counts[p] / names.length, p).toBeGreaterThan(0.12);
      expect(counts[p] / names.length, p).toBeLessThan(0.28);
    }
  });

  it('scatters sequential similar names across all hatch kinds', () => {
    const names = Array.from({ length: 60 }, (_, i) => `loadtest-${i}`);
    const counts = Object.fromEntries(HATCH_PATTERNS.map((p) => [p, 0]));
    for (const name of names) counts[hatchPattern(name)]++;
    for (const p of HATCH_PATTERNS) {
      expect(counts[p], p).toBeGreaterThan(0);
    }
  });
});

describe('factionMonogram', () => {
  it('derives 2-letter marks', () => {
    expect(factionMonogram('Nova Peak')).toBe('NP');
    expect(factionMonogram('atlas-9')).toBe('A9');
    expect(factionMonogram('seanlane')).toBe('SE');
    expect(factionMonogram('')).toBe('??');
  });
});

describe('factionKit', () => {
  it('bundles fill × stroke × pattern × monogram', () => {
    const kit = factionKit('quartzlobe');
    expect(kit.fillVar).toBe('--f6');
    expect(kit.strokeVar).toMatch(/^--f(1[0-2]|[1-9])$/);
    expect(kit.strokeVar).not.toBe(kit.fillVar);
    expect(HATCH_PATTERNS).toContain(kit.pattern);
    expect(kit.monogram).toBe('QU');
  });
});

describe('FEATURED_STROKE_WEIGHT', () => {
  it('is thicker than the old 1.0 featured weight', () => {
    expect(FEATURED_STROKE_WEIGHT).toBeGreaterThan(1);
  });
});

describe('featuredSet', () => {
  it('takes the first n names (default 8) from rank-ordered rows', () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({ name: `n${i}` }));
    expect(featuredSet(rows)).toEqual(
      new Set(['n0', 'n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7']),
    );
    expect(featuredSet(rows, 2)).toEqual(new Set(['n0', 'n1']));
    expect(featuredSet([])).toEqual(new Set());
    expect(featuredSet(null)).toEqual(new Set());
  });
});

describe('bannerTextColor', () => {
  it('uses black on light fills --f4, --f11, and --fo; white otherwise', () => {
    expect(bannerTextColor('--f4')).toBe('#000');
    expect(bannerTextColor('--f11')).toBe('#000');
    expect(bannerTextColor('--fo')).toBe('#000');
    expect(bannerTextColor('--f1')).toBe('#fff');
    expect(bannerTextColor('--f2')).toBe('#fff');
    expect(bannerTextColor('--me')).toBe('#fff');
  });
});
