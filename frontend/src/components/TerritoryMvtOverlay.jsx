import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import { paintPropsFromStyle } from '../factionColors';
import {
  FLASH_FILL_OPACITY_CLAIM,
  FLASH_FILL_OPACITY_FLIP,
  FLASH_KIND_CLAIM,
  FLASH_LINE_WIDTH_CLAIM,
  FLASH_LINE_WIDTH_FLIP,
  flashActiveExpr,
  flashColorExpr,
  flashMetricCase,
} from '../flashTerritory';
import { flashIdList, syncFlashFeatureState } from '../flashIdsUtil';
import { HATCH_NONE_ID } from '../hatchSprites';
import { hatchPaintSignature, paintEntryEqual } from '../paintStable';
import { territoryHoverPrimary } from '../territoryHoverLabel';
import { useChartMap } from './ChartMap';

const BEFORE_CANDIDATES = ['water_waterway_label', 'places_country', 'places_region'];
const FOG = { fill: '#efece2', fill_opacity: 0.28, stroke: '#b7b19c', stroke_width: 0.6 };

function pickBeforeId(map) {
  for (const id of BEFORE_CANDIDATES) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

/**
 * fill-pattern does not reliably follow feature-state; match on tile id property instead.
 * @param {Record<string, { has_hatch?: boolean, hatch_image?: string }>} paintById
 * @param {string} grain country|region|colo
 * @returns {{ pattern: unknown, opacity: unknown }}
 */
export function hatchPaintFromIds(paintById, grain) {
  const entries = Object.entries(paintById || {}).filter(([, p]) => p?.has_hatch && p.hatch_image);
  if (entries.length === 0) {
    return { pattern: HATCH_NONE_ID, opacity: 0 };
  }
  const pattern = ['match', ['to-string', ['get', grain]]];
  const opacity = ['match', ['to-string', ['get', grain]]];
  for (const [id, paint] of entries) {
    pattern.push(String(id), paint.hatch_image);
    opacity.push(String(id), 1);
  }
  pattern.push(HATCH_NONE_ID);
  opacity.push(0);
  return { pattern, opacity };
}

function escapeTip(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** Build feature-state paint map: id → { fill, fill_opacity, stroke, stroke_width, claimant }. */
export function buildPaintById(scores, grain, styleFeature) {
  const territoryMap = new Map();
  (scores || []).forEach((row) => {
    String(row.territories || '')
      .split(',')
      .forEach((code) => {
        if (code) territoryMap.set(code, row.name);
      });
  });
  const paintById = {};
  for (const [id, claimant] of territoryMap) {
    const style = styleFeature?.({ properties: { [grain]: id, claimant } }) || {};
    paintById[id] = { ...paintPropsFromStyle(style), claimant };
  }
  return paintById;
}

/**
 * Territory choropleth from tippecanoe PMTiles (source-layers country|region|colo).
 * Geometry stays on the CDN; ownership paint is feature-state updated from scores.
 */
export default function TerritoryMvtOverlay({
  tilesUrl,
  grain,
  paintById = {},
  flashId = null,
  flashKind = FLASH_KIND_CLAIM,
  interactive = true,
  onFeatureClick,
  sourceId = 'territories_mvt',
  fillLayerId = 'territory_mvt_fill',
  hatchLayerId = 'territory_mvt_hatch',
  lineLayerId = 'territory_mvt_line',
  /** When false, skip polygon outlines (faction edge overlay owns borders). */
  drawLines = true,
}) {
  const map = useChartMap();
  const popupRef = useRef(null);
  const hoveredRef = useRef(null);
  const prevIdsRef = useRef(new Set());
  /** @type {React.MutableRefObject<string[]>} */
  const flashIdRef = useRef([]);
  const claimantByIdRef = useRef({});
  const paintByIdRef = useRef(paintById);
  paintByIdRef.current = paintById;
  const appliedPaintRef = useRef({});
  const hatchSigRef = useRef('');
  const onClickRef = useRef(onFeatureClick);
  onClickRef.current = onFeatureClick;

  function applyHatchPaint(m, g) {
    if (!m?.getLayer(hatchLayerId)) return;
    const { pattern, opacity } = hatchPaintFromIds(paintByIdRef.current, g);
    try {
      m.setPaintProperty(hatchLayerId, 'fill-pattern', pattern);
      // Hide hatch on flash so fill color reads cleanly.
      m.setPaintProperty(hatchLayerId, 'fill-opacity', [
        'case',
        flashActiveExpr(),
        0,
        opacity,
      ]);
    } catch {
      // images / layer not ready
    }
  }

  useEffect(() => {
    claimantByIdRef.current = Object.fromEntries(
      Object.entries(paintById).map(([id, p]) => [id, p.claimant || '']),
    );
  }, [paintById]);

  useEffect(() => {
    if (!map || !tilesUrl || !grain) return undefined;

    const addLayers = () => {
      if (!map.getSource(sourceId)) {
        map.addSource(sourceId, {
          type: 'vector',
          url: tilesUrl,
          promoteId: {
            country: 'country',
            region: 'region',
            colo: 'colo',
            atlas: 'atlas',
          },
          // Boundary credit lives on ChartMap customAttribution (BASEMAP_ATTRIBUTION);
          // don't re-add it here or the control shows Overture twice.
        });
      }
      if (map.getLayer(fillLayerId)) map.removeLayer(fillLayerId);
      if (map.getLayer(hatchLayerId)) map.removeLayer(hatchLayerId);
      if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId);
      const beforeId = pickBeforeId(map);
      map.addLayer(
        {
          id: fillLayerId,
          type: 'fill',
          source: sourceId,
          'source-layer': grain,
          paint: {
            'fill-color': [
              'case',
              flashActiveExpr(),
              flashColorExpr(),
              [
                'case',
                ['boolean', ['feature-state', 'claimed'], false],
                ['to-string', ['feature-state', 'fill']],
                FOG.fill,
              ],
            ],
            'fill-opacity': flashMetricCase(
              FLASH_FILL_OPACITY_CLAIM,
              FLASH_FILL_OPACITY_FLIP,
              [
                'case',
                ['boolean', ['feature-state', 'claimed'], false],
                ['feature-state', 'fill_opacity'],
                FOG.fill_opacity,
              ],
            ),
          },
        },
        beforeId,
      );
      map.addLayer(
        {
          id: hatchLayerId,
          type: 'fill',
          source: sourceId,
          'source-layer': grain,
          paint: {
            'fill-pattern': HATCH_NONE_ID,
            'fill-opacity': 0,
          },
        },
        beforeId,
      );
      // Full outlines when edges are off. With faction edges, keep a hover-only
      // stroke so pointer feedback still reads (drawLines=false).
      const lineColor = [
        'case',
        flashActiveExpr(),
        flashColorExpr(),
        [
          'case',
          ['boolean', ['feature-state', 'claimed'], false],
          ['to-string', ['feature-state', 'stroke']],
          FOG.stroke,
        ],
      ];
      const baseWidth = [
        'case',
        ['boolean', ['feature-state', 'claimed'], false],
        ['feature-state', 'stroke_width'],
        FOG.stroke_width,
      ];
      map.addLayer(
        {
          id: lineLayerId,
          type: 'line',
          source: sourceId,
          'source-layer': grain,
          paint: {
            'line-color': lineColor,
            'line-width': flashMetricCase(
              FLASH_LINE_WIDTH_CLAIM,
              FLASH_LINE_WIDTH_FLIP,
              drawLines
                ? [
                    'case',
                    ['boolean', ['feature-state', 'hover'], false],
                    ['+', baseWidth, 1.6],
                    baseWidth,
                  ]
                : [
                    'case',
                    ['boolean', ['feature-state', 'hover'], false],
                    ['+', baseWidth, 1.6],
                    0,
                  ],
            ),
            ...(drawLines
              ? {}
              : {
                  'line-opacity': [
                    'case',
                    flashActiveExpr(),
                    1,
                    ['boolean', ['feature-state', 'hover'], false],
                    1,
                    0,
                  ],
                }),
          },
        },
        beforeId,
      );
      applyHatchPaint(map, grain);
    };

    // ChartMap only exposes `map` after its own `load`, so `once('load')` here
    // never fires. `isStyleLoaded()` can still be false while tiles are in flight —
    // don't block choropleth registration on that or the fill layer never mounts.
    addLayers();

    return () => {
      if (!map.getStyle()) return;
      try {
        if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId);
        if (map.getLayer(hatchLayerId)) map.removeLayer(hatchLayerId);
        if (map.getLayer(fillLayerId)) map.removeLayer(fillLayerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // ignore
      }
      prevIdsRef.current = new Set();
      appliedPaintRef.current = {};
      hatchSigRef.current = '';
    };
  }, [map, tilesUrl, grain, sourceId, fillLayerId, hatchLayerId, lineLayerId, drawLines]);

  useEffect(() => {
    if (!map?.getSource(sourceId)) return;
    const next = new Set(Object.keys(paintById));
    const applied = appliedPaintRef.current;
    for (const id of prevIdsRef.current) {
      if (!next.has(id)) {
        try {
          map.removeFeatureState({ source: sourceId, sourceLayer: grain, id });
        } catch {
          // ignore
        }
        delete applied[id];
      }
    }
    for (const [id, paint] of Object.entries(paintById)) {
      if (paintEntryEqual(applied[id], paint)) continue;
      try {
        map.setFeatureState(
          { source: sourceId, sourceLayer: grain, id },
          {
            claimed: true,
            fill: paint.fill,
            fill_opacity: paint.fill_opacity,
            stroke: paint.stroke,
            stroke_width: paint.stroke_width,
          },
        );
        applied[id] = paint;
      } catch {
        // not in viewport tiles yet
      }
    }
    prevIdsRef.current = next;

    const hatchSig = hatchPaintSignature(paintById);
    if (hatchSig !== hatchSigRef.current) {
      hatchSigRef.current = hatchSig;
      applyHatchPaint(map, grain);
    }
  }, [map, sourceId, grain, paintById, hatchLayerId]);

  useEffect(() => {
    if (!map?.getSource(sourceId)) return undefined;
    const next = flashIdList(flashId);
    syncFlashFeatureState({
      map,
      sourceId,
      sourceLayer: grain,
      prev: flashIdRef.current,
      next,
      kind: flashKind,
    });
    flashIdRef.current = next;
    return undefined;
  }, [map, sourceId, grain, flashId, flashKind]);

  useEffect(() => {
    if (!map || !interactive) return undefined;
    if (!map.getLayer(fillLayerId)) return undefined;

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'chart-tip',
      offset: 12,
    });
    popupRef.current = popup;

    const clearHover = () => {
      if (hoveredRef.current != null) {
        try {
          map.setFeatureState(
            { source: sourceId, sourceLayer: grain, id: hoveredRef.current },
            { hover: false },
          );
        } catch {
          // ignore
        }
      }
      hoveredRef.current = null;
    };

    const onMove = (e) => {
      const f = e.features?.[0];
      if (!f) return;
      map.getCanvas().style.cursor = 'pointer';
      const id = f.id ?? f.properties?.[grain];
      if (id != null && id !== hoveredRef.current) {
        clearHover();
        hoveredRef.current = id;
        try {
          map.setFeatureState(
            { source: sourceId, sourceLayer: grain, id },
            { hover: true },
          );
        } catch {
          // ignore
        }
      }
      const primary = territoryHoverPrimary(f.properties, grain);
      const holder = claimantByIdRef.current[id] || 'unclaimed';
      popup
        .setLngLat(e.lngLat)
        .setHTML(`<b>${escapeTip(primary)}</b> · ${escapeTip(holder)}`)
        .addTo(map);
    };

    const onLeave = () => {
      map.getCanvas().style.cursor = '';
      clearHover();
      popup.remove();
    };

    const onClick = (e) => {
      const f = e.features?.[0];
      if (!f) return;
      const id = f.id ?? f.properties?.[grain];
      const claimant = claimantByIdRef.current[id];
      onClickRef.current?.({
        ...f,
        properties: {
          ...f.properties,
          ...(claimant ? { claimant } : {}),
        },
      });
    };

    map.on('mousemove', fillLayerId, onMove);
    map.on('mouseleave', fillLayerId, onLeave);
    map.on('click', fillLayerId, onClick);

    return () => {
      map.off('mousemove', fillLayerId, onMove);
      map.off('mouseleave', fillLayerId, onLeave);
      map.off('click', fillLayerId, onClick);
      clearHover();
      popup.remove();
      popupRef.current = null;
      if (map.getCanvas()) map.getCanvas().style.cursor = '';
    };
  }, [map, interactive, fillLayerId, sourceId, grain]);

  return null;
}
