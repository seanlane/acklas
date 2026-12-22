import { describe, it, expect } from 'vitest';
import { FACTION_HEX, resolveColor, paintPropsFromStyle } from './factionColors';

describe('resolveColor', () => {
  it('maps CSS vars and --tokens to DESIGN hex', () => {
    expect(resolveColor('var(--f1)')).toBe('#c0392b');
    expect(resolveColor('--me')).toBe(FACTION_HEX['--f2']);
    expect(resolveColor('#abc')).toBe('#abc');
    expect(resolveColor(null)).toBe(FACTION_HEX['--fog']);
  });
});

describe('paintPropsFromStyle', () => {
  it('converts Leaflet-ish style into GL paint props', () => {
    expect(
      paintPropsFromStyle({
        fillColor: 'var(--f2)',
        fillOpacity: 0.28,
        color: 'var(--f2)',
        weight: 1,
      }),
    ).toEqual({
      fill: '#2e64c8',
      fill_opacity: 0.28,
      stroke: '#2e64c8',
      stroke_width: 1,
      pattern: 'solid',
      has_hatch: false,
      hatch_image: 'hatch-none',
    });
  });

  it('attaches hatch sprite id when pattern is set', () => {
    const paint = paintPropsFromStyle({
      fillColor: 'var(--f1)',
      fillOpacity: 0.28,
      color: 'var(--f2)',
      weight: 1.8,
      pattern: 'slash',
    });
    expect(paint.has_hatch).toBe(true);
    expect(paint.hatch_image).toBe('hatch-v3-slash-c0392b');
  });
});
