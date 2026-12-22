/**
 * DEV/staging preview arcs for flight paths (parked live toggle).
 * Specs are claim-like rows or explicit { lat, lon, colo }.
 */

/** @typedef {{ region?: string, country?: string, colo: string, lat?: number, lon?: number, lng?: number, name?: string, time_ms?: number }} FlightPathPreviewSpec */

/** @type {FlightPathPreviewSpec[]} */
let previewSpecs = [];
/** @type {Set<() => void>} */
const listeners = new Set();

function notify() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      /* ignore subscriber errors */
    }
  });
}

/** @returns {FlightPathPreviewSpec[]} */
export function getFlightPathPreview() {
  return previewSpecs.slice();
}

/**
 * Replace preview arcs. Pass [] / null to clear.
 * @param {FlightPathPreviewSpec[] | FlightPathPreviewSpec | null | undefined} specs
 */
export function setFlightPathPreview(specs) {
  if (specs == null) {
    previewSpecs = [];
  } else if (Array.isArray(specs)) {
    previewSpecs = specs.filter(Boolean);
  } else {
    previewSpecs = [specs];
  }
  notify();
}

export function clearFlightPathPreview() {
  setFlightPathPreview([]);
}

/**
 * @param {() => void} fn
 * @returns {() => void} unsubscribe
 */
export function subscribeFlightPathPreview(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Turn preview specs into GeoJSON features (territory centers and/or lat/lon).
 * @param {object} opts
 * @param {FlightPathPreviewSpec[]} opts.specs
 * @param {Record<string, [number, number]>} opts.centers
 * @param {Record<string, [number, number]>} opts.coloLngLat
 * @param {(a: [number, number], b: [number, number], n?: number) => [number, number][]} opts.greatCircleLine
 */
export function buildPreviewFlightPathFeatures({
  specs,
  centers,
  coloLngLat,
  greatCircleLine,
}) {
  const features = [];
  const now = Date.now();
  for (const raw of specs || []) {
    if (!raw || typeof raw !== 'object') continue;
    const colo = String(raw.colo || '').trim();
    if (!colo) continue;
    const to = coloLngLat?.[colo];
    if (!to) continue;

    const lat = Number(raw.lat);
    const lon = Number(raw.lon ?? raw.lng);
    let from = null;
    let origin = '';
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      from = [lon, lat];
      origin = `geo:${lat.toFixed(4)},${lon.toFixed(4)}`;
    } else {
      const originId = String(raw.region || raw.country || '').trim();
      if (!originId) continue;
      from = centers?.[originId];
      origin = originId;
    }
    if (!from) continue;

    const timeMs = Number.isFinite(Number(raw.time_ms)) ? Number(raw.time_ms) : now;
    features.push({
      type: 'Feature',
      properties: {
        key: `preview|${origin}|${colo}|${timeMs}`,
        name: String(raw.name || 'preview'),
        origin,
        colo,
        time_ms: timeMs,
        opacity: 0.95,
        preview: true,
      },
      geometry: {
        type: 'LineString',
        coordinates: greatCircleLine(from, to),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}
