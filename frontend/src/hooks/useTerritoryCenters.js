import { useEffect, useState } from 'react';

const TERRITORY_CENTERS_URL = '/territory-centers.json';

let cached = null;
let inflight = null;

async function loadTerritoryCenters() {
  if (cached) return cached;
  if (!inflight) {
    inflight = fetch(TERRITORY_CENTERS_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`territory-centers ${r.status}`);
        return r.json();
      })
      .then((obj) => {
        cached = obj && typeof obj === 'object' ? obj : {};
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Compact id → [lng, lat] from public/territory-centers.json (~93KB). */
export function useTerritoryCenters({ enabled = true } = {}) {
  const [data, setData] = useState(cached);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    loadTerritoryCenters()
      .then((obj) => {
        if (!cancelled) setData(obj);
      })
      .catch((err) => {
        if (!cancelled) setError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return { data, error, ready: Boolean(data) };
}

export { TERRITORY_CENTERS_URL };
