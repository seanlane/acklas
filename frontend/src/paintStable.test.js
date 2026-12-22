import { describe, expect, it } from 'vitest';
import {
  coloBannerSignature,
  edgeStateEqual,
  hatchPaintSignature,
  paintByIdEqual,
  paintEntryEqual,
  reusePaintById,
} from './paintStable';

describe('paintEntryEqual / paintByIdEqual', () => {
  const a = {
    US: {
      claimant: 'sean',
      fill: '#1',
      fill_opacity: 0.4,
      stroke: '#2',
      stroke_width: 1.8,
      has_hatch: false,
      hatch_image: 'none',
    },
  };

  it('treats identical paint maps as equal', () => {
    const b = {
      US: { ...a.US },
    };
    expect(paintEntryEqual(a.US, b.US)).toBe(true);
    expect(paintByIdEqual(a, b)).toBe(true);
    expect(reusePaintById(a, b)).toBe(a);
  });

  it('detects claimant / fill changes', () => {
    expect(paintByIdEqual(a, { US: { ...a.US, claimant: 'bob' } })).toBe(false);
    expect(paintByIdEqual(a, { US: { ...a.US, fill: '#9' } })).toBe(false);
  });

  it('detects added / removed territories', () => {
    expect(paintByIdEqual(a, {})).toBe(false);
    expect(paintByIdEqual(a, { ...a, CA: { ...a.US } })).toBe(false);
  });
});

describe('hatchPaintSignature', () => {
  it('ignores solid fills and is order-independent', () => {
    expect(
      hatchPaintSignature({
        B: { has_hatch: true, hatch_image: 'h2' },
        A: { has_hatch: true, hatch_image: 'h1' },
        C: { has_hatch: false, hatch_image: 'x' },
      }),
    ).toBe('A:h1|B:h2');
  });
});

describe('coloBannerSignature', () => {
  it('hashes colo→claimant stably', () => {
    const feats = [
      { properties: { colo: 'FRA', claimant: 'sean' } },
      { properties: { colo: 'DEN', claimant: '' } },
    ];
    expect(coloBannerSignature(feats)).toBe('DEN:|FRA:sean');
    expect(coloBannerSignature([...feats].reverse())).toBe('DEN:|FRA:sean');
  });
});

describe('edgeStateEqual', () => {
  it('compares mode and stroke fields', () => {
    const s = {
      mode: 'dual',
      left_stroke: '#1',
      right_stroke: '#2',
      single_stroke: '#1',
      left_claimed: true,
      right_claimed: true,
    };
    expect(edgeStateEqual(s, { ...s })).toBe(true);
    expect(edgeStateEqual(s, { ...s, mode: 'merge' })).toBe(false);
  });
});
