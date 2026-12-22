import { describe, it, expect, beforeEach } from 'vitest';
import { greatCircleLine } from './flightPaths';
import {
  buildPreviewFlightPathFeatures,
  clearFlightPathPreview,
  getFlightPathPreview,
  setFlightPathPreview,
  subscribeFlightPathPreview,
} from './flightPathsPreview';

describe('flightPathsPreview', () => {
  beforeEach(() => {
    clearFlightPathPreview();
  });

  it('set/get/clear and notify subscribers', () => {
    let n = 0;
    const unsub = subscribeFlightPathPreview(() => {
      n += 1;
    });
    setFlightPathPreview({ region: 'US-TX', colo: 'DFW' });
    expect(getFlightPathPreview()).toEqual([{ region: 'US-TX', colo: 'DFW' }]);
    expect(n).toBe(1);
    clearFlightPathPreview();
    expect(getFlightPathPreview()).toEqual([]);
    expect(n).toBe(2);
    unsub();
  });

  it('builds arcs from territory id or lat/lon', () => {
    const centers = { 'US-TX': [-99.3, 31.5] };
    const coloLngLat = { DFW: [-97.0, 32.9], SJC: [-121.9, 37.3] };
    const fromRegion = buildPreviewFlightPathFeatures({
      specs: [{ region: 'US-TX', colo: 'DFW' }],
      centers,
      coloLngLat,
      greatCircleLine,
    });
    expect(fromRegion.features).toHaveLength(1);
    expect(fromRegion.features[0].geometry.coordinates.length).toBeGreaterThan(2);

    const fromGeo = buildPreviewFlightPathFeatures({
      specs: [{ lat: 30.27, lon: -97.74, colo: 'DFW' }],
      centers,
      coloLngLat,
      greatCircleLine,
    });
    expect(fromGeo.features).toHaveLength(1);
    expect(fromGeo.features[0].geometry.coordinates[0][0]).toBeCloseTo(-97.74, 4);

    const miss = buildPreviewFlightPathFeatures({
      specs: [{ region: 'NOPE', colo: 'DFW' }],
      centers,
      coloLngLat,
      greatCircleLine,
    });
    expect(miss.features).toHaveLength(0);
  });
});
