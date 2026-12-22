import { describe, it, expect } from 'vitest';
import { territoryGeoJsonKey } from './Territory';
import { GEOJSON_URLS } from '../hooks/useGeojson';

describe('territoryGeoJsonKey', () => {
  it('is stable for same territory/geometry and changes on navigation or asset', () => {
    const a = territoryGeoJsonKey('colo', 'SJC', GEOJSON_URLS.colo);
    expect(a).toBe(territoryGeoJsonKey('colo', 'SJC', GEOJSON_URLS.colo));
    expect(a).not.toBe(territoryGeoJsonKey('colo', 'SLC', GEOJSON_URLS.colo));
    expect(a).not.toBe(territoryGeoJsonKey('country', 'US', GEOJSON_URLS.country));
    expect(a).not.toBe(territoryGeoJsonKey('colo', 'SJC', GEOJSON_URLS.region));
  });
});
