import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import {
  useGeojson,
  loadGeojson,
  clearGeojsonCache,
  GEOJSON_URLS,
  geometryVersionFor,
} from './useGeojson';

const coloFc = { type: 'FeatureCollection', features: [{ id: 'colo' }] };
const regionFc = { type: 'FeatureCollection', features: [{ id: 'region' }] };
const countryFc = { type: 'FeatureCollection', features: [{ id: 'country' }] };

describe('useGeojson / loadGeojson', () => {
  beforeEach(() => {
    clearGeojsonCache();
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        let body = coloFc;
        if (url === GEOJSON_URLS.region) body = regionFc;
        if (url === GEOJSON_URLS.country) body = countryFc;
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve(body),
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearGeojsonCache();
  });

  it('fetches only the active dimension URL', async () => {
    const { result } = renderHook(() => useGeojson('colo'));

    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
    expect(result.current.ready).toBe(false);
    expect(result.current.loadedGeo).toBeNull();

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.data).toEqual(coloFc);
    expect(result.current.ready).toBe(true);
    expect(result.current.loadedGeo).toBe('colo');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(GEOJSON_URLS.colo);
  });

  it('shares the module-level promise cache across loaders', async () => {
    const a = loadGeojson('colo');
    const b = loadGeojson('colo');
    expect(a).toBe(b);

    const [da, db] = await Promise.all([a, b]);
    expect(da).toBe(db);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('Territory and Map consumers reuse cache (no duplicate fetch)', async () => {
    const { result: mapHook } = renderHook(() => useGeojson('colo'));
    await waitFor(() => expect(mapHook.current.loading).toBe(false));

    const { result: territoryHook } = renderHook(() => useGeojson('colo'));
    await waitFor(() => expect(territoryHook.current.loading).toBe(false));

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mapHook.current.data).toBe(territoryHook.current.data);
  });

  it('loads a different URL when dimension changes', async () => {
    const { result, rerender } = renderHook(({ geo }) => useGeojson(geo), {
      initialProps: { geo: 'colo' },
    });
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      rerender({ geo: 'region' });
    });
    await waitFor(() => expect(result.current.data).toEqual(regionFc));

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenNthCalledWith(1, GEOJSON_URLS.colo);
    expect(fetch).toHaveBeenNthCalledWith(2, GEOJSON_URLS.region);
    expect(result.current.ready).toBe(true);
    expect(result.current.loadedGeo).toBe('region');
  });

  it('reports ready===false and old geometryVersion while a switch is pending', async () => {
    let resolveCountry;
    const countryDeferred = new Promise((resolve) => {
      resolveCountry = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        if (url === GEOJSON_URLS.colo) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve(coloFc),
          });
        }
        if (url === GEOJSON_URLS.country) {
          return countryDeferred.then((body) => ({
            ok: true,
            json: () => Promise.resolve(body),
          }));
        }
        return Promise.reject(new Error(`unexpected url ${url}`));
      }),
    );

    const { result, rerender } = renderHook(({ geo }) => useGeojson(geo), {
      initialProps: { geo: 'colo' },
    });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.geometryVersion).toBe(GEOJSON_URLS.colo);
    expect(result.current.loadedGeo).toBe('colo');

    await act(async () => {
      rerender({ geo: 'country' });
    });

    // Retained colo data; not ready for country yet; version tags the held asset.
    expect(result.current.ready).toBe(false);
    expect(result.current.loadedGeo).toBe('colo');
    expect(result.current.data).toEqual(coloFc);
    expect(result.current.geometryVersion).toBe(GEOJSON_URLS.colo);
    expect(result.current.loading).toBe(true);

    await act(async () => {
      resolveCountry(countryFc);
    });
    await waitFor(() => expect(result.current.ready).toBe(true));

    expect(result.current.loadedGeo).toBe('country');
    expect(result.current.data).toEqual(countryFc);
    expect(result.current.geometryVersion).toBe(GEOJSON_URLS.country);
    expect(result.current.loading).toBe(false);
  });

  it('exposes a stable geometryVersion per asset, not object identity', async () => {
    expect(geometryVersionFor('colo')).toBe(GEOJSON_URLS.colo);
    expect(geometryVersionFor('colo')).toBe(geometryVersionFor('colo'));
    expect(geometryVersionFor('region')).not.toBe(geometryVersionFor('colo'));

    const { result, rerender } = renderHook(() => useGeojson('colo'));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const v1 = result.current.geometryVersion;
    rerender();
    expect(result.current.geometryVersion).toBe(v1);
    expect(result.current.geometryVersion).toBe(GEOJSON_URLS.colo);
  });
});
