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
import { territoryHoverPrimary } from '../territoryHoverLabel';
import { useChartMap } from './ChartMap';

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

const BEFORE_CANDIDATES = ['water_waterway_label', 'places_country', 'places_region'];

function pickBeforeId(map) {
  for (const id of BEFORE_CANDIDATES) {
    if (map.getLayer(id)) return id;
  }
  return undefined;
}

function paintedCollection(data, styleFeature) {
  const features = (data?.features ?? []).map((feature) => {
    const style = styleFeature?.(feature) ?? {};
    const paint = paintPropsFromStyle(style);
    return {
      ...feature,
      properties: {
        ...feature.properties,
        ...paint,
      },
    };
  });
  return { type: 'FeatureCollection', features };
}

/**
 * GeoJSON fill + line on the chart map. `styleFeature` returns Leaflet-ish path style
 * (fillColor/fill, fillOpacity, color, weight); colors may be CSS vars.
 */
export default function GeoJsonOverlay({
  data,
  styleFeature,
  flashId = null,
  flashKind = FLASH_KIND_CLAIM,
  interactive = true,
  onFeatureClick,
  sourceId = 'territories',
  fillLayerId = 'territory_fill',
  hatchLayerId = 'territory_hatch',
  lineLayerId = 'territory_line',
  promoteId,
  /** When false, faction edge overlay owns borders — keep hover/flash stroke only. */
  drawLines = true,
}) {
  const map = useChartMap();
  const popupRef = useRef(null);
  const hoveredRef = useRef(null);
  /** @type {React.MutableRefObject<string[]>} */
  const flashIdRef = useRef([]);
  const onClickRef = useRef(onFeatureClick);
  onClickRef.current = onFeatureClick;
  const styleRef = useRef(styleFeature);
  styleRef.current = styleFeature;

  useEffect(() => {
    if (!map) return undefined;

    const ensure = () => {
      if (map.getSource(sourceId)) return;
      const beforeId = pickBeforeId(map);
      map.addSource(sourceId, {
        type: 'geojson',
        data: EMPTY_FC,
        // Shipped assets are already mapshaper-simplified; don't Douglas-Peucker again.
        tolerance: 0,
        ...(promoteId ? { promoteId } : {}),
      });
      map.addLayer(
        {
          id: fillLayerId,
          type: 'fill',
          source: sourceId,
          paint: {
            'fill-color': [
              'case',
              flashActiveExpr(),
              flashColorExpr(),
              ['coalesce', ['get', 'fill'], '#efece2'],
            ],
            'fill-opacity': flashMetricCase(
              FLASH_FILL_OPACITY_CLAIM,
              FLASH_FILL_OPACITY_FLIP,
              ['coalesce', ['get', 'fill_opacity'], 0.85],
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
          paint: {
            'fill-pattern': [
              'case',
              ['==', ['get', 'pattern'], 'solid'],
              HATCH_NONE_ID,
              ['coalesce', ['get', 'hatch_image'], HATCH_NONE_ID],
            ],
            'fill-opacity': [
              'case',
              flashActiveExpr(),
              0,
              [
                'case',
                ['==', ['get', 'pattern'], 'solid'],
                0,
                ['case', ['has', 'pattern'], 1, 0],
              ],
            ],
          },
        },
        beforeId,
      );
      const baseWidth = ['coalesce', ['get', 'stroke_width'], 0.6];
      map.addLayer(
        {
          id: lineLayerId,
          type: 'line',
          source: sourceId,
          paint: {
            'line-color': [
              'case',
              flashActiveExpr(),
              flashColorExpr(),
              ['coalesce', ['get', 'stroke'], '#b7b19c'],
            ],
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
    };

    // ChartMap only exposes `map` after `load`; waiting on `load` again races and
    // drops the overlay when `isStyleLoaded()` is still false (tiles in flight).
    ensure();

    return () => {
      if (!map.getStyle()) return;
      try {
        if (map.getLayer(lineLayerId)) map.removeLayer(lineLayerId);
        if (map.getLayer(hatchLayerId)) map.removeLayer(hatchLayerId);
        if (map.getLayer(fillLayerId)) map.removeLayer(fillLayerId);
        if (map.getSource(sourceId)) map.removeSource(sourceId);
      } catch {
        // map already removed
      }
    };
  }, [map, sourceId, fillLayerId, hatchLayerId, lineLayerId, promoteId, drawLines]);

  useEffect(() => {
    if (!map) return;
    const src = map.getSource(sourceId);
    if (!src || typeof src.setData !== 'function') return;
    src.setData(paintedCollection(data, styleRef.current));
  }, [map, sourceId, data]);

  useEffect(() => {
    if (!map?.getSource(sourceId)) return undefined;
    const next = flashIdList(flashId);
    syncFlashFeatureState({
      map,
      sourceId,
      prev: flashIdRef.current,
      next,
      kind: flashKind,
    });
    flashIdRef.current = next;
    return undefined;
  }, [map, sourceId, flashId, flashKind]);

  useEffect(() => {
    if (!map || !interactive) return undefined;

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      className: 'chart-tip',
      offset: 12,
    });
    popupRef.current = popup;

    const clearHover = () => {
      if (hoveredRef.current != null && map.getSource(sourceId)) {
        try {
          map.setFeatureState(
            { source: sourceId, id: hoveredRef.current },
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
      const id = f.id ?? f.properties?.[promoteId];
      if (id != null && id !== hoveredRef.current) {
        clearHover();
        hoveredRef.current = id;
        try {
          map.setFeatureState({ source: sourceId, id }, { hover: true });
        } catch {
          // promoteId missing
        }
      }
      const primary = territoryHoverPrimary(f.properties, promoteId);
      const holder = f.properties?.claimant || 'unclaimed';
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
      onClickRef.current?.(f);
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
  }, [map, interactive, fillLayerId, sourceId, promoteId]);

  return null;
}

function escapeTip(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
