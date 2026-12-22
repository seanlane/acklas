import { useEffect, useRef } from 'react';
import { useSnapshot } from '../SnapshotContext';
import {
  collectNewBoardFlips,
  pickFlipFlashIds,
  prefersReducedMotion,
  shouldSkipFlipFlash,
} from '../flipFlash';
import { useChartMap } from './ChartMap';

/** Match defaults in TerritoryMvtOverlay / GeoJsonOverlay. */
const MVT_FILL = 'territory_mvt_fill';
const GEO_FILL = 'territory_fill';

/**
 * Territory ids currently represented in rendered fill features (viewport tiles).
 * @param {import('maplibre-gl').Map} map
 * @param {string} grain
 * @param {boolean} useMvt
 * @returns {Set<string>}
 */
export function queryViewportTerritoryIds(map, grain, useMvt) {
  const out = new Set();
  if (!map) return out;
  const layerId = useMvt ? MVT_FILL : GEO_FILL;
  try {
    if (!map.getLayer(layerId)) return out;
    const feats = map.queryRenderedFeatures({ layers: [layerId] });
    for (const f of feats || []) {
      const id = f.id ?? f.properties?.[grain];
      if (id != null && String(id) !== '') out.add(String(id));
    }
  } catch {
    // style not ready
  }
  return out;
}

/**
 * Flash territories that flipped in the active grain×window when they are on-screen.
 * Distinct from ClaimRevealController (own claim radar pulse).
 */
export default function FlipFlashController({ grain, time, useMvt }) {
  const map = useChartMap();
  const { events, generatedAtMs, triggerFlash } = useSnapshot();
  const seenRef = useRef(new Set());
  const primedRef = useRef(false);

  useEffect(() => {
    // Grain/window change: re-prime without flashing the backlog.
    seenRef.current = new Set();
    primedRef.current = false;
  }, [grain, time]);

  useEffect(() => {
    if (!generatedAtMs) return;

    const { keys, ids } = collectNewBoardFlips({
      events,
      geo: grain,
      time,
      seenKeys: seenRef.current,
    });
    for (const k of keys) seenRef.current.add(k);

    const skip = shouldSkipFlipFlash({
      hidden: typeof document !== 'undefined' && document.hidden,
      isFirstSnapshot: !primedRef.current,
    });
    primedRef.current = true;
    if (skip || !ids.length) return;

    const viewportIds = queryViewportTerritoryIds(map, grain, useMvt);
    const picked = pickFlipFlashIds(ids, viewportIds.size ? viewportIds : null);
    if (!picked.length) return;

    triggerFlash(
      { [grain]: picked },
      { kind: 'flip', reducedMotion: prefersReducedMotion() },
    );
  }, [events, generatedAtMs, grain, time, map, useMvt, triggerFlash]);

  return null;
}
