import { atlasPlaceForClaim } from './atlasCountries';

/** Radar-style claim flash: on/off durations (ms); cleared after last on. */
export const FLASH_PULSE = [
  { on: true, ms: 220 },
  { on: false, ms: 130 },
  { on: true, ms: 220 },
  { on: false, ms: 130 },
  { on: true, ms: 280 },
];

/** Total pulse length (for cleanup timeouts). */
export const FLASH_MS = FLASH_PULSE.reduce((sum, step) => sum + step.ms, 0) + 80;

/**
 * High-contrast radar amber — must NOT match faction fills (`--f7` etc. ≈ `--hot`),
 * or the pulse is invisible on claimed territory. Used for own-claim reveal only.
 */
export const FLASH_HEX = '#f5d76e';

/** Board flip flash: muted red, quieter than claim amber. */
export const FLIP_FLASH_HEX = '#c45c5c';

export const FLASH_KIND_CLAIM = 'claim';
export const FLASH_KIND_FLIP = 'flip';

/** MapLibre case arm: flip → muted red, else claim amber (caller gates on active flash). */
export function flashColorExpr() {
  return [
    'case',
    ['boolean', ['feature-state', 'flipFlash'], false],
    FLIP_FLASH_HEX,
    FLASH_HEX,
  ];
}

/** True when claim or flip feature-state flash is on. */
export function flashActiveExpr() {
  return [
    'any',
    ['boolean', ['feature-state', 'flash'], false],
    ['boolean', ['feature-state', 'flipFlash'], false],
  ];
}

/** Fill opacity while flashing (flip quieter than claim). */
export const FLASH_FILL_OPACITY_CLAIM = 0.88;
export const FLASH_FILL_OPACITY_FLIP = 0.48;

/** Line width while flashing. */
export const FLASH_LINE_WIDTH_CLAIM = 7;
export const FLASH_LINE_WIDTH_FLIP = 3.5;

/**
 * Opacity / line-width case arms for flash kinds, then `rest`.
 * @param {number} claimVal
 * @param {number} flipVal
 * @param {unknown} rest
 */
export function flashMetricCase(claimVal, flipVal, rest) {
  return [
    'case',
    ['boolean', ['feature-state', 'flipFlash'], false],
    flipVal,
    ['boolean', ['feature-state', 'flash'], false],
    claimVal,
    rest,
  ];
}

/**
 * Territory id for the chart's current grain (keep selection; don't force colo).
 * @param {null | { country?: string, region?: string, colo?: string }} ids
 * @param {'country'|'region'|'colo'|string} grain
 * @returns {string|null}
 */
export function revealIdForGrain(ids, grain) {
  if (!ids || typeof ids !== 'object' || !grain) return null;
  if (grain === 'atlas') {
    const id = atlasPlaceForClaim(ids);
    return id || null;
  }
  const id = ids[grain];
  return id != null && String(id) !== '' ? String(id) : null;
}

/**
 * Claim reveal ids are country/region/colo. Atlas board looks up flashIds.atlas,
 * so fill that place id when the caller omitted it.
 * @param {null | Record<string, unknown>} ids
 * @returns {null | Record<string, unknown>}
 */
export function withAtlasFlashId(ids) {
  if (!ids || typeof ids !== 'object') return ids;
  if (ids.atlas != null && String(ids.atlas) !== '') return ids;
  const atlas = revealIdForGrain(ids, 'atlas');
  return atlas ? { ...ids, atlas } : ids;
}

/** Lon span that means "basically the whole world" (antimeridian junk / US+Aleutians). */
const WORLD_LON_SPAN = 180;

/**
 * Max lon span we will ask MapLibre to fit. Wider than this (main Russia poly ≈154°)
 * forces minZoom and looks like a broken world view even when center isn't 0,0.
 */
const MAX_FIT_LON_SPAN = 100;

/**
 * @param {number[]|number[][]|number[][][]} coords
 * @returns {{ west: number, south: number, east: number, north: number } | null}
 */
function bboxOfCoords(coords) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const visit = (c) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      const [lon, lat] = c;
      if (lon < west) west = lon;
      if (lat < south) south = lat;
      if (lon > east) east = lon;
      if (lat > north) north = lat;
      return;
    }
    c.forEach(visit);
  };
  visit(coords);
  if (west === Infinity) return null;
  return { west, south, east, north };
}

function bboxArea(b) {
  return Math.max(0, b.east - b.west) * Math.max(0, b.north - b.south);
}

function bboxLonSpan(b) {
  return b.east - b.west;
}

function isWorldLikeBounds(b) {
  if (!b) return true;
  return bboxLonSpan(b) >= WORLD_LON_SPAN || (b.west <= -179.5 && b.east >= 179.5);
}

function toFitBounds(b) {
  if (!b) return null;
  if (b.west === b.east && b.south === b.north) {
    const pad = 0.8;
    return [
      [b.west - pad, b.south - pad],
      [b.east + pad, b.north + pad],
    ];
  }
  return [
    [b.west, b.south],
    [b.east, b.north],
  ];
}

/**
 * One bbox per Polygon (MultiPolygon → each part). Tile fragments stay separate.
 * @param {import('geojson').Feature[]} features
 * @returns {{ west: number, south: number, east: number, north: number }[]}
 */
export function polygonComponentBboxes(features) {
  const out = [];
  for (const f of features || []) {
    const g = f?.geometry;
    if (!g) continue;
    if (g.type === 'Polygon') {
      const b = bboxOfCoords(g.coordinates);
      if (b) out.push(b);
    } else if (g.type === 'MultiPolygon') {
      for (const poly of g.coordinates || []) {
        const b = bboxOfCoords(poly);
        if (b) out.push(b);
      }
    } else if (g.type === 'Point') {
      const b = bboxOfCoords(g.coordinates);
      if (b) out.push(b);
    }
  }
  return out;
}

function unionBboxes(boxes) {
  if (!boxes.length) return null;
  return boxes.reduce(
    (acc, b) => ({
      west: Math.min(acc.west, b.west),
      south: Math.min(acc.south, b.south),
      east: Math.max(acc.east, b.east),
      north: Math.max(acc.north, b.north),
    }),
    { ...boxes[0] },
  );
}

/**
 * @param {import('geojson').Feature[]} features
 * @returns {[[number, number], [number, number]] | null} [[west,south],[east,north]]
 */
export function boundsFromFeatures(features) {
  const boxes = polygonComponentBboxes(features);
  return toFitBounds(unionBboxes(boxes));
}

/**
 * Narrow an overwide bbox so fitBounds stays above a usable zoom.
 * West-anchored: RU/US-style shapes keep the populated western mass in frame.
 * @param {{ west: number, south: number, east: number, north: number }} b
 */
function clampFitBbox(b) {
  if (!b || bboxLonSpan(b) <= MAX_FIT_LON_SPAN) return b;
  return { ...b, east: b.west + MAX_FIT_LON_SPAN };
}

/**
 * Fit bounds for claim reveal. Union when compact; if the union spans the world
 * (US/Russia/antimeridian tile clips), use the largest polygon component instead
 * of fitting ±180 → map center 0,0. Overwide single components (main RU poly)
 * are lon-clamped so the chart doesn't sit at minZoom over Siberia.
 * @param {import('geojson').Feature[]} features
 * @returns {[[number, number], [number, number]] | null}
 */
export function revealBoundsFromFeatures(features) {
  const boxes = polygonComponentBboxes(features).filter((b) => !isWorldLikeBounds(b));
  if (!boxes.length) return null;
  const union = unionBboxes(boxes);
  if (union && !isWorldLikeBounds(union)) return toFitBounds(clampFitBbox(union));
  let best = boxes[0];
  for (const b of boxes) {
    if (bboxArea(b) > bboxArea(best)) best = b;
  }
  return toFitBounds(clampFitBbox(best));
}

export function sleep(ms) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}
