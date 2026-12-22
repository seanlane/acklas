import { useEffect, useState } from 'react';

/** Asset paths for each geo dimension. Filenames stay as-is (C2 regenerates in place). */
export const GEOJSON_URLS = {
  colo: '/simplified-fixed-colo.geojson',
  region: '/simplified-regions-extended.geojson',
  country: '/simplified-countries-no-antartica-extended.geojson',
  atlas: '/simplified-atlas-extended.geojson',
};

/** Module-level promise cache shared by MapComponent and Territory. */
const cache = new Map();

/**
 * Resolve a geo filter to a known dimension key.
 * @param {keyof typeof GEOJSON_URLS | string | null | undefined} geoParam
 */
export function resolveGeoParam(geoParam) {
  return GEOJSON_URLS[geoParam] ? geoParam : 'country';
}

/**
 * Stable resource key for the active boundary asset (not object identity).
 * Changes only when the active dimension / asset URL changes.
 */
export function geometryVersionFor(geoParam) {
  const key = resolveGeoParam(geoParam);
  return GEOJSON_URLS[key];
}

/**
 * Fetch (and cache) a single GeoJSON dimension. Concurrent callers share one promise.
 * @param {keyof typeof GEOJSON_URLS | string | null | undefined} geoParam
 * @returns {Promise<object>} FeatureCollection
 */
export function loadGeojson(geoParam) {
  const key = resolveGeoParam(geoParam);
  if (!cache.has(key)) {
    const url = GEOJSON_URLS[key];
    cache.set(
      key,
      fetch(url)
        .then((r) => {
          if (!r.ok) {
            throw new Error(`Failed to load ${url}: ${r.status}`);
          }
          return r.json();
        })
        .catch((err) => {
          // Drop failed promise so a later caller can retry.
          cache.delete(key);
          throw err;
        }),
    );
  }
  return cache.get(key);
}

/** Test helper: clear the shared promise cache. */
export function clearGeojsonCache() {
  cache.clear();
}

/**
 * Lazy-load the active dimension's GeoJSON. Map tiles can mount while this is pending.
 * Retains prior FeatureCollection across dimension switches, but tags it so consumers
 * can refuse to join mismatched geometry/scores (assets share country/region props).
 * @param {keyof typeof GEOJSON_URLS | string | null | undefined} geoParam
 * @returns {{
 *   data: object | null,
 *   loading: boolean,
 *   error: Error | null,
 *   geometryVersion: string,
 *   loadedGeo: string | null,
 *   ready: boolean,
 * }}
 */
export function useGeojson(geoParam, { enabled = true } = {}) {
  const key = resolveGeoParam(geoParam);
  const requestedVersion = geometryVersionFor(key);
  // Data is tagged with the dimension it came from. Consumers must not pair a
  // FeatureCollection from one dimension with another dimension's scores — the
  // assets share `country`/`region` properties, so the mismatch silently
  // "succeeds" and renders the wrong geometry.
  const [loaded, setLoaded] = useState(null); // { geo, version, json }
  const [loading, setLoading] = useState(Boolean(enabled));
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      setError(null);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    loadGeojson(key)
      .then((json) => {
        if (!cancelled) {
          setLoaded({ geo: key, version: GEOJSON_URLS[key], json });
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err : new Error(String(err)));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [key, enabled]);

  if (!enabled) {
    return {
      data: null,
      loading: false,
      error: null,
      geometryVersion: requestedVersion,
      loadedGeo: null,
      ready: false,
    };
  }

  return {
    data: loaded?.json ?? null,
    loading,
    error,
    // Reflects the geometry actually in `data` — never the pending request, so a
    // remount key built from it can never label old geometry as the new dimension.
    geometryVersion: loaded?.version ?? requestedVersion,
    /** Dimension of `data`; !== requested while a switch is in flight. */
    loadedGeo: loaded?.geo ?? null,
    /** True once `data` corresponds to the requested dimension. */
    ready: loaded?.geo === key,
  };
}

export default useGeojson;
