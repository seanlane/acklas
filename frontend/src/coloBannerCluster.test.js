import { describe, it, expect } from 'vitest';
import {
  buildColoIndex,
  clustersForMap,
  isClusterFeature,
  CLUSTER_MAX_ZOOM,
} from './coloBannerCluster';

function feat(colo, lon, lat) {
  return {
    type: 'Feature',
    properties: { colo, lon, lat, name: colo },
    geometry: { type: 'Point', coordinates: [lon, lat] },
  };
}

describe('buildColoIndex / clustersForMap', () => {
  it('merges nearby points at low zoom and splits when zoomed in', () => {
    // ~few km apart in the Bay Area — one cluster at z2, separate at high z.
    const features = [
      feat('SJC', -121.93, 37.36),
      feat('SFO', -122.38, 37.62),
      feat('OAK', -122.22, 37.72),
    ];
    const index = buildColoIndex(features);
    const world = {
      getZoom: () => 2,
      getBounds: () => ({
        getWest: () => -180,
        getSouth: () => -85,
        getEast: () => 180,
        getNorth: () => 85,
      }),
    };
    const low = clustersForMap(index, world);
    expect(low.some(isClusterFeature)).toBe(true);
    expect(low.reduce((n, f) => n + (f.properties.point_count || 1), 0)).toBe(3);

    const close = {
      getZoom: () => CLUSTER_MAX_ZOOM + 1,
      getBounds: () => ({
        getWest: () => -123,
        getSouth: () => 36,
        getEast: () => -121,
        getNorth: () => 39,
      }),
    };
    const high = clustersForMap(index, close);
    expect(high.every((f) => !isClusterFeature(f))).toBe(true);
    expect(high).toHaveLength(3);
  });

  it('exposes expansion zoom for a cluster', () => {
    const features = [
      feat('SJC', -121.93, 37.36),
      feat('SFO', -122.38, 37.62),
    ];
    const index = buildColoIndex(features);
    const map = {
      getZoom: () => 2,
      getBounds: () => ({
        getWest: () => -180,
        getSouth: () => -85,
        getEast: () => 180,
        getNorth: () => 85,
      }),
    };
    const cluster = clustersForMap(index, map).find(isClusterFeature);
    expect(cluster).toBeTruthy();
    const z = index.getClusterExpansionZoom(cluster.properties.cluster_id);
    expect(z).toBeGreaterThan(2);
  });
});
