import { useEffect, useMemo, useState } from 'react';
import { useSnapshot } from '../SnapshotContext';
import {
  FLIGHT_PATH_FADE_MS,
  buildFlightPathFeatures,
  coloPointsIndex,
  greatCircleLine,
} from '../flightPaths';
import {
  buildPreviewFlightPathFeatures,
  getFlightPathPreview,
  subscribeFlightPathPreview,
} from '../flightPathsPreview';
import { prefersReducedMotion } from '../flipFlash';
import { useColoPoints } from '../hooks/useColoPoints';
import { useTerritoryCenters } from '../hooks/useTerritoryCenters';
import { useChartMap } from './ChartMap';

const SOURCE_ID = 'flight_paths';
const LINE_LAYER = 'flight_paths_line';
const DOT_LAYER = 'flight_paths_dot';
const DOT_SOURCE = 'flight_paths_dot';

/**
 * Region/country → colo great-circle arcs for recent claims (+ DEV preview).
 * Live arcs only when `enabled`; preview specs always draw when present.
 * @param {{ enabled: boolean }} props
 */
export default function FlightPathsController({ enabled }) {
  const map = useChartMap();
  const { recents } = useSnapshot();
  const [previewSpecs, setPreviewSpecs] = useState(getFlightPathPreview);
  const previewActive = previewSpecs.length > 0;
  const loadGeo = enabled || previewActive;

  const { data: centers, ready: centersReady } = useTerritoryCenters({
    enabled: loadGeo,
  });
  const { data: coloFc, ready: coloReady } = useColoPoints({ enabled: loadGeo });
  const [fadeTick, setFadeTick] = useState(0);
  const coloLngLat = useMemo(
    () => (coloReady ? coloPointsIndex(coloFc) : {}),
    [coloReady, coloFc],
  );

  useEffect(() => subscribeFlightPathPreview(() => setPreviewSpecs(getFlightPathPreview())), []);

  useEffect(() => {
    if (!enabled && !previewActive) return undefined;
    const id = window.setInterval(() => setFadeTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [enabled, previewActive]);

  const fc = useMemo(() => {
    if (!centersReady || !coloReady) {
      return { type: 'FeatureCollection', features: [] };
    }
    const live =
      enabled
        ? buildFlightPathFeatures({
            recents,
            centers,
            coloLngLat,
            nowMs: Date.now(),
            fadeMs: FLIGHT_PATH_FADE_MS,
          }).features
        : [];
    const preview = buildPreviewFlightPathFeatures({
      specs: previewSpecs,
      centers,
      coloLngLat,
      greatCircleLine,
    }).features;
    return { type: 'FeatureCollection', features: [...live, ...preview] };
    // fadeTick refreshes opacity each second for live arcs
  }, [
    enabled,
    centersReady,
    coloReady,
    recents,
    centers,
    coloLngLat,
    fadeTick,
    previewSpecs,
  ]);

  const show = enabled || previewActive;

  useEffect(() => {
    if (!map) return undefined;

    const ensure = () => {
      if (!map.getSource(SOURCE_ID)) {
        map.addSource(SOURCE_ID, {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }
      if (!map.getLayer(LINE_LAYER)) {
        map.addLayer({
          id: LINE_LAYER,
          type: 'line',
          source: SOURCE_ID,
          layout: { 'line-cap': 'round', 'line-join': 'round' },
          paint: {
            'line-color': '#b8621b',
            'line-width': 1.75,
            'line-opacity': ['coalesce', ['get', 'opacity'], 0.85],
          },
        });
      }
      if (!map.getSource(DOT_SOURCE)) {
        map.addSource(DOT_SOURCE, {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
        });
      }
      if (!map.getLayer(DOT_LAYER)) {
        map.addLayer({
          id: DOT_LAYER,
          type: 'circle',
          source: DOT_SOURCE,
          paint: {
            'circle-radius': 3,
            'circle-color': '#b8621b',
            'circle-opacity': ['coalesce', ['get', 'opacity'], 0.9],
          },
        });
      }
    };

    try {
      ensure();
      return undefined;
    } catch {
      const onLoad = () => {
        try {
          ensure();
        } catch {
          /* style still cold */
        }
      };
      map.once('load', onLoad);
      return () => {
        map.off('load', onLoad);
      };
    }
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const src = map.getSource(SOURCE_ID);
    if (!src || typeof src.setData !== 'function') return;

    if (!show) {
      src.setData({ type: 'FeatureCollection', features: [] });
      const dot = map.getSource(DOT_SOURCE);
      if (dot && typeof dot.setData === 'function') {
        dot.setData({ type: 'FeatureCollection', features: [] });
      }
      return;
    }

    src.setData(fc);

    const reduced = prefersReducedMotion();
    const dot = map.getSource(DOT_SOURCE);
    if (!dot || typeof dot.setData !== 'function') return;
    if (reduced || !fc.features.length) {
      dot.setData({ type: 'FeatureCollection', features: [] });
      return;
    }
    const dots = {
      type: 'FeatureCollection',
      features: fc.features.map((f) => {
        const coords = f.geometry?.coordinates || [];
        const mid = coords[Math.floor(coords.length / 2)] || coords[0];
        return {
          type: 'Feature',
          properties: { opacity: f.properties?.opacity ?? 0.9 },
          geometry: { type: 'Point', coordinates: mid },
        };
      }),
    };
    dot.setData(dots);
  }, [map, show, fc]);

  return null;
}
