import { useEffect, useRef } from 'react';
import { useSnapshot } from '../SnapshotContext';
import { revealBoundsFromFeatures, revealIdForGrain, sleep } from '../flashTerritory';
import { useChartMap } from './ChartMap';

const MVT_SOURCE = 'territories_mvt';

function onceIdle(map) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    map.once('idle', done);
    window.setTimeout(done, 120);
  });
}

function fitBoundsAsync(map, bounds, opts) {
  return new Promise((resolve) => {
    const done = () => {
      map.off('moveend', done);
      resolve();
    };
    map.once('moveend', done);
    try {
      map.fitBounds(bounds, opts);
    } catch {
      map.off('moveend', done);
      resolve();
    }
  });
}

function isPolygonish(feature) {
  const t = feature?.geometry?.type;
  return t === 'Polygon' || t === 'MultiPolygon';
}

function queryGrainFeatures(map, grain, id, sourceId) {
  const source = map.getSource(sourceId);
  if (!source) return [];
  try {
    const opts = {
      filter: ['==', ['to-string', ['get', grain]], String(id)],
    };
    // Vector tiles need sourceLayer; GeoJSON sources reject it.
    if (source.type === 'vector') opts.sourceLayer = grain;
    return map.querySourceFeatures(sourceId, opts);
  } catch {
    return [];
  }
}

/**
 * Territory bounds from loaded vector/GeoJSON polygons.
 * Uses revealBoundsFromFeatures so antimeridian-spanning countries (US) don't
 * collapse to a world bbox / center 0,0.
 */
export function resolveRevealBounds({ grain, id, map, sourceId }) {
  const feats = queryGrainFeatures(map, grain, id, sourceId).filter(isPolygonish);
  return revealBoundsFromFeatures(feats);
}

async function waitForSource(map, sourceId, isCancelled) {
  for (let i = 0; i < 50; i += 1) {
    if (isCancelled()) return false;
    if (map.getSource(sourceId)) return true;
    await sleep(40);
  }
  return Boolean(map.getSource(sourceId));
}

/**
 * After a browser claim: keep the current grain, fly to that grain's scored
 * territory (full polygon), then radar-pulse flash.
 */
export default function ClaimRevealController({ grain, useMvt }) {
  const map = useChartMap();
  const { claimReveal, clearClaimReveal, triggerFlash } = useSnapshot();
  const genRef = useRef(0);

  useEffect(() => {
    if (!map || !claimReveal) return undefined;

    const id = revealIdForGrain(claimReveal, grain);
    if (!id) {
      clearClaimReveal();
      return undefined;
    }

    const gen = ++genRef.current;
    const isCancelled = () => genRef.current !== gen;

    (async () => {
      const sourceId = useMvt ? MVT_SOURCE : 'territories';
      await waitForSource(map, sourceId, isCancelled);
      if (isCancelled()) return;
      await onceIdle(map);
      if (isCancelled()) return;

      let bounds = resolveRevealBounds({ grain, id, map, sourceId });

      // Off-screen / unloaded tiles: ease out (keep center) so tiles load — never
      // fit ±180 as a destination (that parks the camera at 0,0).
      if (!bounds) {
        try {
          map.easeTo({ zoom: Math.min(map.getZoom(), 2), duration: 350, essential: true });
        } catch {
          // ignore
        }
        await onceIdle(map);
        if (isCancelled()) return;
        bounds = resolveRevealBounds({ grain, id, map, sourceId });
      }

      const fitOpts = {
        padding: 64,
        // Cap only so tiny colos don't slam into max map zoom; large countries
        // choose a lower zoom themselves so the main landmass stays in frame.
        maxZoom:
          grain === 'colo' ? 8 : grain === 'region' || grain === 'atlas' ? 7 : 5,
        duration: 1100,
        essential: true,
      };

      if (bounds) {
        await fitBoundsAsync(map, bounds, fitOpts);
        if (isCancelled()) return;
        await onceIdle(map);
        if (isCancelled()) return;

        // After fly-in, more tile fragments may be loaded — refit if compact extent grew.
        const tighter = resolveRevealBounds({ grain, id, map, sourceId });
        if (
          tighter &&
          (tighter[0][0] < bounds[0][0] - 0.05 ||
            tighter[0][1] < bounds[0][1] - 0.05 ||
            tighter[1][0] > bounds[1][0] + 0.05 ||
            tighter[1][1] > bounds[1][1] + 0.05)
        ) {
          await fitBoundsAsync(map, tighter, { ...fitOpts, duration: 450 });
          if (isCancelled()) return;
          await onceIdle(map);
        }
        if (isCancelled()) return;
        await sleep(80);
      }

      if (isCancelled()) return;
      triggerFlash(claimReveal);
      clearClaimReveal();
    })();

    return () => {
      genRef.current += 1;
    };
  }, [map, claimReveal, grain, useMvt, triggerFlash, clearClaimReveal]);

  return null;
}
