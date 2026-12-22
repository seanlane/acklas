/**
 * MapLibre fill-pattern sprites for faction hatch.
 * Transparent tile + sparse ink lines in the fill hue; wash stays on the solid fill layer.
 */

import { HATCH_PATTERNS } from './faction';

export const HATCH_NONE_ID = 'hatch-none';

/** Larger tile + wider step so cross/dots read as hatch, not noise, when tiled on polys. */
const SIZE = 24;

/** @param {string} pattern @param {string} fillHex */
export function hatchImageId(pattern, fillHex) {
  if (!pattern || pattern === 'solid') return HATCH_NONE_ID;
  // v3: denser dots; cross stays one-X-per-24px (v1 was noise, v2 dots too sparse).
  return `hatch-v3-${pattern}-${String(fillHex).replace(/^#/, '').toLowerCase()}`;
}

/**
 * @param {string} pattern
 * @param {string} fillHex
 * @param {number} [size]
 * @returns {ImageData}
 */
export function drawHatchImageData(pattern, fillHex, size = SIZE) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = fillHex;
  ctx.fillStyle = fillHex;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 1.5;
  ctx.lineCap = 'square';

  if (pattern === 'slash') {
    ctx.beginPath();
    for (let i = -size; i < size * 2; i += 8) {
      ctx.moveTo(i, 0);
      ctx.lineTo(i + size, size);
    }
    ctx.stroke();
  } else if (pattern === 'backslash') {
    ctx.beginPath();
    for (let i = -size; i < size * 2; i += 8) {
      ctx.moveTo(i + size, 0);
      ctx.lineTo(i, size);
    }
    ctx.stroke();
  } else if (pattern === 'cross') {
    // One X per tile — open lattice, not a filled diamond grid.
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(size, size);
    ctx.moveTo(size, 0);
    ctx.lineTo(0, size);
    ctx.stroke();
  } else if (pattern === 'dots') {
    for (let y = 3; y < size; y += 6) {
      for (let x = 3; x < size; x += 6) {
        ctx.beginPath();
        ctx.arc(x, y, 1.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  return ctx.getImageData(0, 0, size, size);
}

function transparentImageData(size = 1) {
  return new ImageData(size, size);
}

/**
 * Register hatch-none + every fillHex×pattern sprite (idempotent).
 * @param {import('maplibre-gl').Map} map
 * @param {string[]} fillHexes
 */
export function registerHatchImages(map, fillHexes = []) {
  if (!map || typeof map.addImage !== 'function') return;
  if (!map.hasImage(HATCH_NONE_ID)) {
    map.addImage(HATCH_NONE_ID, transparentImageData(1), { pixelRatio: 1 });
  }
  const patterns = HATCH_PATTERNS.filter((p) => p !== 'solid');
  for (const hex of fillHexes) {
    for (const pattern of patterns) {
      const id = hatchImageId(pattern, hex);
      if (map.hasImage(id)) continue;
      map.addImage(id, drawHatchImageData(pattern, hex), { pixelRatio: 1 });
    }
  }
}
