import { useEffect, useRef } from 'react';
import { edgeStateEqual } from '../paintStable';
import { useChartMap } from './ChartMap';

const BEFORE_CANDIDATES = ['water_waterway_label', 'places_country', 'places_region'];
const FOG_STROKE = '#b7b19c';

/**
 * Civ-style one-sided inset: opaque hard rim + stepped inward wash bands.
 * MapLibre line-blur is symmetric, so a single blurred line either bleeds past
 * the arc or floats detached from the rim. Stacking bands where every wash obeys
 *   offset - width/2 - blur >= 0
 * keeps the outer edge strictly under the rim (zero bleed into unclaimed/neighbor)
 * while fading smoothly ~9px into the territory.
 */
export const EDGE_INSET = {
  dual: {
    rim: { offset: 1.0, width: 2.0, opacity: 1 },
    washes: [
      { id: 'far', offset: 5.5, width: 3.6, blur: 2.2, opacity: 0.22 },
      { id: 'near', offset: 3.0, width: 2.8, blur: 1.0, opacity: 0.45 },
    ],
  },
  single: {
    rim: { offset: 1.0, width: 2.0, opacity: 0.95 },
    washes: [
      { id: 'far', offset: 5.5, width: 3.6, blur: 2.2, opacity: 0.2 },
      { id: 'near', offset: 3.0, width: 2.8, blur: 1.0, opacity: 0.42 },
    ],
  },
  /** Unclaimed↔unclaimed: thin crisp hairline (no glow/blur). */
  fogWidth: 0.65,
  fogOpacity: 0.55,
};

/**
 * MapLibre line-offset sign for "into left_id". Colo arcs wind opposite the
 * country/region extracts often enough that insets read inverted — flip there.
 * Proper fix is orienting edges in extract_territory_edges.py.
 */
export function insetSignForGrain(grain) {
  return grain === 'colo' ? -1 : 1;
}

function pickBeforeId(map) {
  for (const id of BEFORE_CANDIDATES) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

function washId(layerId, bandId) {
  return `${layerId}_wash_${bandId}`;
}

/**
 * Derive feature-state for one shared border from snapshot holders.
 * @param {string} leftId
 * @param {string} rightId
 * @param {Record<string, { claimant?: string, stroke?: string }>} paintById
 */
export function edgePaintState(leftId, rightId, paintById) {
  const left = paintById?.[leftId];
  const right = paintById?.[rightId];
  const lc = left?.claimant || '';
  const rc = right?.claimant || '';
  const ls = left?.stroke || FOG_STROKE;
  const rs = right?.stroke || FOG_STROKE;
  if (lc && rc && lc === rc) {
    return {
      mode: 'merge',
      left_stroke: ls,
      right_stroke: rs,
      single_stroke: ls,
      left_claimed: true,
      right_claimed: true,
    };
  }
  if (lc && rc) {
    return {
      mode: 'dual',
      left_stroke: ls,
      right_stroke: rs,
      single_stroke: ls,
      left_claimed: true,
      right_claimed: true,
    };
  }
  if (lc || rc) {
    return {
      mode: 'single',
      left_stroke: ls,
      right_stroke: rs,
      single_stroke: lc ? ls : rs,
      left_claimed: Boolean(lc),
      right_claimed: Boolean(rc),
    };
  }
  return {
    mode: 'fog',
    left_stroke: FOG_STROKE,
    right_stroke: FOG_STROKE,
    single_stroke: FOG_STROKE,
    left_claimed: false,
    right_claimed: false,
  };
}

/**
 * @param {Map<string, Record<string, unknown>>} [stateCache] last applied state by edge id
 */
function syncEdgeFeatureStates(map, sourceId, grain, paintById, stateCache) {
  if (!map?.getSource(sourceId)) return;
  let feats = [];
  try {
    feats = map.querySourceFeatures(sourceId, { sourceLayer: grain }) || [];
  } catch {
    return;
  }
  const seen = new Set();
  for (const f of feats) {
    const id = f.id ?? f.properties?.id;
    if (id == null || seen.has(String(id))) continue;
    const key = String(id);
    seen.add(key);
    const left = f.properties?.left_id;
    const right = f.properties?.right_id;
    if (!left || !right) continue;
    const state = edgePaintState(String(left), String(right), paintById);
    if (stateCache && edgeStateEqual(stateCache.get(key), state)) continue;
    try {
      map.setFeatureState({ source: sourceId, sourceLayer: grain, id }, state);
      stateCache?.set(key, state);
    } catch {
      // tile not ready
    }
  }
}

/**
 * Faction border arcs from territory-edges-vN PMTiles.
 * Same-holder edges hide (merge); different holders get dual line-offset strokes;
 * one claimed side gets a single inset stroke. Each side is a hard rim + soft
 * inward wash (Civ-style pad), not a single hairline.
 */
export default function TerritoryEdgesOverlay({
  tilesUrl,
  grain,
  paintById = {},
  sourceId = 'territory_edges_mvt',
  leftLayerId = 'territory_edges_left',
  rightLayerId = 'territory_edges_right',
  singleLayerId = 'territory_edges_single',
}) {
  const map = useChartMap();
  const paintByIdRef = useRef(paintById);
  paintByIdRef.current = paintById;
  /** @type {React.MutableRefObject<Map<string, Record<string, unknown>>>} */
  const edgeStateCacheRef = useRef(new Map());
  const rafRef = useRef(0);

  useEffect(() => {
    if (!map || !tilesUrl || !grain) return undefined;

    edgeStateCacheRef.current = new Map();

    const layerIds = [
      ...EDGE_INSET.dual.washes.map((b) => washId(leftLayerId, b.id)),
      leftLayerId,
      ...EDGE_INSET.dual.washes.map((b) => washId(rightLayerId, b.id)),
      rightLayerId,
      ...EDGE_INSET.single.washes.map((b) => washId(singleLayerId, b.id)),
      singleLayerId,
    ];

    const addLayers = () => {
      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, {
          type: 'vector',
          url: tilesUrl,
          // Edge features use `id` = "left|right" (extract_territory_edges.py).
          promoteId: { country: 'id', region: 'id', colo: 'id', atlas: 'id' },
        });
      }
      for (const lid of layerIds) {
        if (map.getLayer(lid)) map.removeLayer(lid);
      }
      const beforeId = pickBeforeId(map);
      const modeIs = (mode) => ['==', ['feature-state', 'mode'], mode];
      const sign = insetSignForGrain(grain);
      const leftColor = [
        'to-string',
        ['coalesce', ['feature-state', 'left_stroke'], FOG_STROKE],
      ];
      const rightColor = [
        'to-string',
        ['coalesce', ['feature-state', 'right_stroke'], FOG_STROKE],
      ];
      const singleColor = [
        'to-string',
        ['coalesce', ['feature-state', 'single_stroke'], FOG_STROKE],
      ];
      // Negative → into left_id (after grain sign flip).
      const intoLeft = (magnitude) => -sign * magnitude;
      const intoRight = (magnitude) => sign * magnitude;
      const singleOffset = (magnitude) => [
        'case',
        ['boolean', ['feature-state', 'left_claimed'], false],
        intoLeft(magnitude),
        intoRight(magnitude),
      ];

      // Butt caps on all layers stop strokes dead at triple-point vertices
      // (round caps poked dots past T-junctions).
      const washLayout = {
        'line-join': 'round',
        'line-cap': 'butt',
      };
      const coreLayout = {
        'line-join': 'bevel',
        'line-cap': 'butt',
      };

      const addWashes = (baseId, color, mode, offsetFor, bands) => {
        for (const band of bands) {
          map.addLayer(
            {
              id: washId(baseId, band.id),
              type: 'line',
              source: sourceId,
              'source-layer': grain,
              layout: washLayout,
              paint: {
                'line-color': color,
                'line-width': band.width,
                'line-offset': offsetFor(band.offset),
                'line-blur': band.blur,
                'line-opacity': ['case', modeIs(mode), band.opacity, 0],
              },
            },
            beforeId,
          );
        }
      };

      // Washes first (under, far → near), then opaque rim on top.
      // Washes are dual/single only — never fog (keeps unclaimed crisp).
      addWashes(leftLayerId, leftColor, 'dual', intoLeft, EDGE_INSET.dual.washes);
      map.addLayer(
        {
          id: leftLayerId,
          type: 'line',
          source: sourceId,
          'source-layer': grain,
          layout: coreLayout,
          paint: {
            'line-color': leftColor,
            'line-width': EDGE_INSET.dual.rim.width,
            'line-offset': intoLeft(EDGE_INSET.dual.rim.offset),
            'line-opacity': ['case', modeIs('dual'), EDGE_INSET.dual.rim.opacity, 0],
          },
        },
        beforeId,
      );
      addWashes(rightLayerId, rightColor, 'dual', intoRight, EDGE_INSET.dual.washes);
      map.addLayer(
        {
          id: rightLayerId,
          type: 'line',
          source: sourceId,
          'source-layer': grain,
          layout: coreLayout,
          paint: {
            'line-color': rightColor,
            'line-width': EDGE_INSET.dual.rim.width,
            'line-offset': intoRight(EDGE_INSET.dual.rim.offset),
            'line-opacity': ['case', modeIs('dual'), EDGE_INSET.dual.rim.opacity, 0],
          },
        },
        beforeId,
      );
      addWashes(
        singleLayerId,
        singleColor,
        'single',
        singleOffset,
        EDGE_INSET.single.washes,
      );
      map.addLayer(
        {
          id: singleLayerId,
          type: 'line',
          source: sourceId,
          'source-layer': grain,
          layout: coreLayout,
          paint: {
            'line-color': singleColor,
            // Fog: hairline on the arc. Claimed single: opaque faction rim.
            'line-width': [
              'case',
              modeIs('fog'),
              EDGE_INSET.fogWidth,
              EDGE_INSET.single.rim.width,
            ],
            'line-offset': [
              'case',
              modeIs('fog'),
              0,
              singleOffset(EDGE_INSET.single.rim.offset),
            ],
            'line-opacity': [
              'case',
              modeIs('single'),
              EDGE_INSET.single.rim.opacity,
              modeIs('fog'),
              EDGE_INSET.fogOpacity,
              0,
            ],
          },
        },
        beforeId,
      );
      syncEdgeFeatureStates(
        map,
        sourceId,
        grain,
        paintByIdRef.current,
        edgeStateCacheRef.current,
      );
    };

    addLayers();

    // sourcedata fires per tile during pan; coalesce to one sync per frame.
    const onSourceData = (e) => {
      if (e.sourceId !== sourceId || !e.isSourceLoaded) return;
      if (rafRef.current) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        syncEdgeFeatureStates(
          map,
          sourceId,
          grain,
          paintByIdRef.current,
          edgeStateCacheRef.current,
        );
      });
    };
    map.on('sourcedata', onSourceData);

    return () => {
      map.off('sourcedata', onSourceData);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      if (!map.getStyle()) return;
      try {
        for (const lid of layerIds) {
          if (map.getLayer(lid)) map.removeLayer(lid);
        }
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // ignore
      }
    };
    // Include EDGE_INSET so HMR / constant tweaks rebuild MapLibre paint
    // (Fast Refresh otherwise keeps the old layers).
  }, [
    map,
    tilesUrl,
    grain,
    sourceId,
    leftLayerId,
    rightLayerId,
    singleLayerId,
    EDGE_INSET,
  ]);

  useEffect(() => {
    if (!map?.getSource(sourceId)) return;
    // Holder change: drop cache so every visible edge re-evaluates.
    edgeStateCacheRef.current = new Map();
    syncEdgeFeatureStates(
      map,
      sourceId,
      grain,
      paintById,
      edgeStateCacheRef.current,
    );
  }, [map, sourceId, grain, paintById]);

  return null;
}
