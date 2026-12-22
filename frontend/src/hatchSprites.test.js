import { describe, it, expect } from 'vitest';
import { hatchImageId, HATCH_NONE_ID, drawHatchImageData } from './hatchSprites';

describe('hatchImageId', () => {
  it('returns hatch-none for solid', () => {
    expect(hatchImageId('solid', '#c0392b')).toBe(HATCH_NONE_ID);
  });

  it('encodes pattern and hex', () => {
    expect(hatchImageId('slash', '#c0392b')).toBe('hatch-v3-slash-c0392b');
    expect(hatchImageId('dots', '#2E64C8')).toBe('hatch-v3-dots-2e64c8');
  });
});

describe('drawHatchImageData', () => {
  it('returns ImageData for each hatch pattern when canvas 2d is available', () => {
    const probe = document.createElement('canvas').getContext('2d');
    if (!probe) return; // happy-dom without canvas package
    for (const pattern of ['slash', 'backslash', 'cross', 'dots']) {
      const img = drawHatchImageData(pattern, '#2e64c8', 16);
      expect(img).toBeInstanceOf(ImageData);
      expect(img.width).toBe(16);
      expect(img.height).toBe(16);
    }
  });
});
