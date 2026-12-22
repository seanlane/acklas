import { describe, it, expect } from 'vitest';
import { bannerPaint } from './ColoBanners';
import { resolveColor } from '../factionColors';

describe('bannerPaint', () => {
  it('fades unclaimed with fog / hair / muted (not black chrome)', () => {
    const p = bannerPaint(null);
    expect(p.fillHex).toBe(resolveColor('--fog'));
    expect(p.strokeHex).toBe(resolveColor('--hair'));
    expect(p.ink).toBe(resolveColor('--muted'));
    expect(p.kind).toBe('fog');
    expect(p.styleKey).toBe('fog');
  });

  it('paints every held colo with the full faction kit', () => {
    const p = bannerPaint('sean');
    expect(p.fillHex).toBe(resolveColor('--f4')); // sean → f4
    expect(p.strokeHex).toBe(resolveColor('--f5'));
    expect(p.kind).toBe('featured');
    expect(p.styleKey).toBe('--f4:--f5:feat');
  });
});
