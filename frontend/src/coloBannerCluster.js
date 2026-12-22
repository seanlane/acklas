import Supercluster from 'supercluster';

/** Cluster until this zoom; above it every colo is its own leaf. */
export const CLUSTER_MAX_ZOOM = 3;

/** Screen-px merge radius (Supercluster). Smaller = pins stay separate longer. */
export const CLUSTER_RADIUS = 26;

/**
 * Build a Supercluster index from colo Point / lat-lon features.
 * @param {object[]} features
 */
export function buildColoIndex(features) {
  const index = new Supercluster({
    radius: CLUSTER_RADIUS,
    maxZoom: CLUSTER_MAX_ZOOM,
  });
  const points = [];
  for (const feature of features ?? []) {
    const props = feature.properties || {};
    const lat = Number(props.lat);
    const lon = Number(props.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !props.colo) continue;
    points.push({
      type: 'Feature',
      properties: { ...props },
      geometry: { type: 'Point', coordinates: [lon, lat] },
    });
  }
  index.load(points);
  return index;
}

/**
 * Clusters + leaves for the current map view.
 * @param {import('supercluster').default} index
 * @param {object} map MapLibre map
 */
export function clustersForMap(index, map) {
  if (!index || !map) return [];
  const b = map.getBounds();
  const z = Math.max(0, Math.floor(map.getZoom()));
  // Pad so edge pins don't pop when panning.
  const pad = 0.15;
  const w = b.getEast() - b.getWest();
  const h = b.getNorth() - b.getSouth();
  const bbox = [
    b.getWest() - w * pad,
    b.getSouth() - h * pad,
    b.getEast() + w * pad,
    b.getNorth() + h * pad,
  ];
  return index.getClusters(bbox, z);
}

export function isClusterFeature(f) {
  return Boolean(f?.properties?.cluster);
}
