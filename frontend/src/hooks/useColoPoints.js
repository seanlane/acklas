import { useEffect, useState } from 'react';

const COLO_POINTS_URL = '/colo-points.geojson';

let cached = null;
let inflight = null;

async function loadColoPoints() {
  if (cached) return cached;
  if (!inflight) {
    inflight = fetch(COLO_POINTS_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`colo-points ${r.status}`);
        return r.json();
      })
      .then((fc) => {
        cached = fc;
        return fc;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** Lightweight Point FC for colo banners (lat/lon props). ~80KB. */
export function useColoPoints({ enabled = true } = {}) {
  const [data, setData] = useState(cached);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    loadColoPoints()
      .then((fc) => {
        if (!cancelled) setData(fc);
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

export { COLO_POINTS_URL };
