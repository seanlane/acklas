/** Great-circle claim arcs: region/country center → colo. */

export const FLIGHT_PATH_MAX = 20;
export const FLIGHT_PATH_POINTS = 32;
export const FLIGHT_PATH_FADE_MS = 10_000;

/**
 * @param {number} deg
 */
function toRad(deg) {
  return (deg * Math.PI) / 180;
}

/**
 * @param {number} rad
 */
function toDeg(rad) {
  return (rad * 180) / Math.PI;
}

/**
 * Spherical lerp along the short great-circle between two [lng, lat] points.
 * @param {[number, number]} a
 * @param {[number, number]} b
 * @param {number} n inclusive endpoint count (default 32)
 * @returns {[number, number][]}
 */
export function greatCircleLine(a, b, n = FLIGHT_PATH_POINTS) {
  const count = Math.max(2, Math.floor(n));
  const [lng1, lat1] = a;
  const [lng2, lat2] = b;
  const φ1 = toRad(lat1);
  const λ1 = toRad(lng1);
  const φ2 = toRad(lat2);
  const λ2 = toRad(lng2);
  const Δ =
    2 *
    Math.asin(
      Math.sqrt(
        Math.sin((φ2 - φ1) / 2) ** 2 +
          Math.cos(φ1) * Math.cos(φ2) * Math.sin((λ2 - λ1) / 2) ** 2,
      ),
    );
  if (!Number.isFinite(Δ) || Δ < 1e-9) {
    return [
      [lng1, lat1],
      [lng2, lat2],
    ];
  }
  const coords = [];
  for (let i = 0; i < count; i += 1) {
    const f = i / (count - 1);
    const A = Math.sin((1 - f) * Δ) / Math.sin(Δ);
    const B = Math.sin(f * Δ) / Math.sin(Δ);
    const x = A * Math.cos(φ1) * Math.cos(λ1) + B * Math.cos(φ2) * Math.cos(λ2);
    const y = A * Math.cos(φ1) * Math.sin(λ1) + B * Math.cos(φ2) * Math.sin(λ2);
    const z = A * Math.sin(φ1) + B * Math.sin(φ2);
    coords.push([toDeg(Math.atan2(y, x)), toDeg(Math.atan2(z, Math.sqrt(x * x + y * y)))]);
  }
  return coords;
}

/**
 * Stable key for a claim arc (dedupe within the fade window).
 * @param {{ region?: string, country?: string, colo?: string, time_ms?: number, name?: string }} row
 */
export function flightPathKey(row) {
  const origin = String(row?.region || row?.country || '').trim();
  const colo = String(row?.colo || '').trim();
  return `${origin}|${colo}|${row?.time_ms ?? ''}|${row?.name ?? ''}`;
}

/**
 * Build up to `max` arcs from recent claims. Newest first; skip missing coords.
 * @param {object} opts
 * @param {Array} opts.recents
 * @param {Record<string, [number, number]>} opts.centers territory id → [lng, lat]
 * @param {Record<string, [number, number]>} opts.coloLngLat colo → [lng, lat]
 * @param {number} [opts.max]
 * @param {number} [opts.nowMs]
 * @param {number} [opts.fadeMs]
 */
export function buildFlightPathFeatures({
  recents,
  centers,
  coloLngLat,
  max = FLIGHT_PATH_MAX,
  nowMs = Date.now(),
  fadeMs = FLIGHT_PATH_FADE_MS,
}) {
  const features = [];
  const seen = new Set();
  for (const row of recents || []) {
    if (features.length >= max) break;
    const timeMs = Number(row?.time_ms);
    if (!Number.isFinite(timeMs)) continue;
    if (nowMs - timeMs > fadeMs) continue;
    const originId = String(row?.region || row?.country || '').trim();
    const colo = String(row?.colo || '').trim();
    if (!originId || !colo) continue;
    const from = centers?.[originId];
    const to = coloLngLat?.[colo];
    if (!from || !to) continue;
    const key = flightPathKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    const age = Math.max(0, nowMs - timeMs);
    const opacity = Math.max(0, 1 - age / fadeMs);
    features.push({
      type: 'Feature',
      properties: {
        key,
        name: String(row?.name || ''),
        origin: originId,
        colo,
        time_ms: timeMs,
        opacity,
      },
      geometry: {
        type: 'LineString',
        coordinates: greatCircleLine(from, to),
      },
    });
  }
  return {
    type: 'FeatureCollection',
    features,
  };
}

/**
 * Index colo-points GeoJSON to colo → [lng, lat].
 * @param {{ features?: Array }} fc
 * @returns {Record<string, [number, number]>}
 */
export function coloPointsIndex(fc) {
  /** @type {Record<string, [number, number]>} */
  const out = {};
  for (const f of fc?.features || []) {
    const code = String(f?.properties?.colo || '').trim();
    const coords = f?.geometry?.coordinates;
    if (!code || !Array.isArray(coords) || coords.length < 2) continue;
    out[code] = [Number(coords[0]), Number(coords[1])];
  }
  return out;
}

/**
 * Feature flag helper. Flight paths are deferred (UI toggle removed); always false
 * until the deferred bead lands a better origin (likely CF `request.cf` lat/lon).
 * @returns {boolean}
 */
export function defaultFlightPathsEnabled() {
  return false;
}
