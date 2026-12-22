import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { BASEMAP_ATTRIBUTION } from '../mapStyles';
import config from '../config';
import { useGeojson } from '../hooks/useGeojson';
import {
  FEATURED_STROKE_WEIGHT,
  factionVar,
  hatchPattern,
  strokeVar,
} from '../faction';
import { escapeHtml } from '../escapeHtml';
import { territoryHoverPrimary } from '../territoryHoverLabel';
import { useColoPoints } from '../hooks/useColoPoints';
import { coloBannerSignature, reusePaintById } from '../paintStable';
import ChartMap from './ChartMap';
import ClaimRevealController from './ClaimRevealController';
import FlipFlashController from './FlipFlashController';
import FlightPathsController from './FlightPathsController';
import ColoBanners from './ColoBanners';
import GeoJsonOverlay from './GeoJsonOverlay';
import TerritoryMvtOverlay, { buildPaintById } from './TerritoryMvtOverlay';
import TerritoryEdgesOverlay from './TerritoryEdgesOverlay';
import PlacePlate from './PlacePlate';
import { usePlate } from './PlateHost';
import { useSnapshot } from '../SnapshotContext';
import { readMigratedItem } from '../storageMigrate';

/** Composite remount key: scores + geometry, never JSON.stringify(FeatureCollection). */
export function mapGeoJsonKey(geo, time, dataVersion, geometryVersion) {
  return `${geo}:${time}:${dataVersion}:${geometryVersion}`;
}

const EMPTY_FC = { type: 'FeatureCollection', features: [] };

const useTerritoryMvt = Boolean(config.territoryTilesUrl);
const useTerritoryEdges = Boolean(config.territoryEdgesTilesUrl);

/** Join scores onto the full FeatureCollection. Never drop unclaimed features. */
const getGeoJSON = (selectedGeoJSON, geoParam, scores) => {
  if (!selectedGeoJSON?.features) {
    return { type: 'FeatureCollection', features: [] };
  }

  const territoryMap = new Map();
  scores.forEach((x) => {
    String(x.territories || '')
      .split(',')
      .forEach((y) => {
        if (y) territoryMap.set(y, x.name);
      });
  });

  return {
    type: 'FeatureCollection',
    features: selectedGeoJSON.features.map((feature) => {
      const id = feature.properties?.[geoParam];
      const claimant = id != null ? territoryMap.get(id) : undefined;
      return {
        ...feature,
        id: id ?? feature.id,
        properties: {
          ...feature.properties,
          ...(claimant ? { claimant } : {}),
        },
      };
    }),
  };
};

export function featureTooltipHtml(feature, geoParam) {
  const props = feature.properties || {};
  const primary = territoryHoverPrimary(props, geoParam);
  const holder = props.claimant || 'unclaimed';
  return `<b>${escapeHtml(primary)}</b> · ${escapeHtml(holder)}`;
}

/** Unclaimed fill: light fog so chart basemap land still reads. */
const FOG_STYLE = {
  fillColor: 'var(--fog)',
  fillOpacity: 0.28,
  color: '#b7b19c',
  weight: 0.6,
};

/** Every holder paints with their faction kit (no top-N → --fo gate). */
function pathStyle(feature) {
  const claimant = feature.properties?.claimant;
  if (!claimant) {
    return { ...FOG_STYLE };
  }
  return {
    fillColor: `var(${factionVar(claimant)})`,
    fillOpacity: 0.28,
    color: `var(${strokeVar(claimant)})`,
    weight: FEATURED_STROKE_WEIGHT,
    pattern: hatchPattern(claimant),
  };
}

const MapComponent = ({
  unifiedScores,
  filters,
  onSelectPlace,
  flightPathsEnabled = false,
}) => {
  const { openPlace } = usePlate();
  const { flashIds, flashKind } = useSnapshot();
  const scores = unifiedScores?.[filters['geo']]?.[filters['time']] ?? [];
  const coloGrain = filters.geo === 'colo';
  const flashId = flashIds?.[filters.geo] || null;
  const {
    data: selectedGeoJSON,
    loading: geoLoading,
    error: geoError,
    ready: geoReady,
  } = useGeojson(filters['geo'], { enabled: !useTerritoryMvt });

  const { data: coloPoints, ready: coloPointsReady } = useColoPoints({
    enabled: coloGrain,
  });

  const filteredGeoJSON = useMemo(
    () =>
      useTerritoryMvt || !geoReady
        ? EMPTY_FC
        : getGeoJSON(selectedGeoJSON, filters['geo'], scores),
    [geoReady, selectedGeoJSON, filters.geo, scores],
  );

  /** Banner pins: points file under MVT path; polygon FC props when loading GeoJSON. */
  const bannerStableRef = useRef({ sig: '', features: [] });
  const bannerFeatures = useMemo(() => {
    if (!coloGrain) {
      bannerStableRef.current = { sig: '', features: [] };
      return [];
    }
    const source = useTerritoryMvt
      ? coloPointsReady
        ? coloPoints
        : null
      : geoReady
        ? filteredGeoJSON
        : null;
    if (!source?.features?.length) {
      bannerStableRef.current = { sig: '', features: [] };
      return [];
    }
    const next = getGeoJSON(source, 'colo', scores).features;
    const sig = coloBannerSignature(next);
    if (sig === bannerStableRef.current.sig) return bannerStableRef.current.features;
    bannerStableRef.current = { sig, features: next };
    return next;
  }, [
    coloGrain,
    coloPointsReady,
    coloPoints,
    geoReady,
    filteredGeoJSON,
    scores,
  ]);

  const styleFeature = useCallback((feature) => pathStyle(feature), []);

  /** Keep paintById referentially stable across polls with identical holders. */
  const paintByIdRef = useRef({});
  const paintById = useMemo(() => {
    const next = useTerritoryMvt
      ? buildPaintById(scores, filters.geo, styleFeature)
      : {};
    const stable = reusePaintById(paintByIdRef.current, next);
    paintByIdRef.current = stable;
    return stable;
  }, [scores, filters.geo, styleFeature]);

  const selectPlace = useCallback(
    (feature) => {
      openPlace(feature, filters.geo);
      onSelectPlace?.(feature);
    },
    [openPlace, filters.geo, onSelectPlace],
  );

  /** Wider world framing than the old east-coast-biased saved cameras. */
  const defaultCenter = [20, 0];
  const defaultZoom = 1.5;
  // v2: bump when default framing changes so hard-refresh isn't stuck on old pans.
  const MAP_STATE_KEY = 'acklas_map_state_v2';
  const LEGACY_MAP_STATE_KEY = 'mapcast_map_state_v2';

  const [mapState, setMapState] = useState(() => {
    try {
      const saved = readMigratedItem(localStorage, MAP_STATE_KEY, LEGACY_MAP_STATE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        return {
          center: parsed.center || defaultCenter,
          zoom: parsed.zoom || defaultZoom,
        };
      }
    } catch (e) {
      console.error('Error loading saved map state:', e);
    }
    return {
      center: defaultCenter,
      zoom: defaultZoom,
    };
  });

  useEffect(() => {
    try {
      localStorage.setItem(MAP_STATE_KEY, JSON.stringify(mapState));
      localStorage.removeItem(LEGACY_MAP_STATE_KEY);
    } catch (e) {
      console.error('Error saving map state:', e);
    }
  }, [mapState]);

  return (
    <div style={{ position: 'relative', minHeight: 240, height: '100%', width: '100%' }}>
      <ChartMap
        center={mapState.center}
        zoom={mapState.zoom}
        attribution={BASEMAP_ATTRIBUTION}
        onViewChange={setMapState}
      >
        <ClaimRevealController grain={filters.geo} useMvt={useTerritoryMvt} />
        <FlipFlashController
          grain={filters.geo}
          time={filters.time}
          useMvt={useTerritoryMvt}
        />
        <FlightPathsController enabled={Boolean(flightPathsEnabled)} />
        {useTerritoryMvt ? (
          <TerritoryMvtOverlay
            tilesUrl={config.territoryTilesUrl}
            grain={filters.geo}
            paintById={paintById}
            flashId={flashId}
            flashKind={flashKind}
            onFeatureClick={selectPlace}
            drawLines={!useTerritoryEdges}
          />
        ) : (
          geoReady &&
          filteredGeoJSON.features.length > 0 && (
            <GeoJsonOverlay
              data={filteredGeoJSON}
              styleFeature={styleFeature}
              promoteId={filters.geo}
              flashId={flashId}
              flashKind={flashKind}
              onFeatureClick={selectPlace}
            />
          )
        )}
        {useTerritoryMvt && useTerritoryEdges ? (
          <TerritoryEdgesOverlay
            tilesUrl={config.territoryEdgesTilesUrl}
            grain={filters.geo}
            paintById={paintById}
          />
        ) : null}
        {coloGrain && bannerFeatures.length > 0 ? (
          <ColoBanners features={bannerFeatures} onSelectPlace={selectPlace} />
        ) : null}
      </ChartMap>
      <PlacePlate />
      {!useTerritoryMvt && geoLoading && (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            left: 0,
            right: 0,
            top: 8,
            zIndex: 1000,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <span>Loading territories…</span>
        </div>
      )}
      {!useTerritoryMvt && geoError && !geoLoading && (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            left: 0,
            right: 0,
            top: 8,
            zIndex: 1000,
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <span>Could not load territory boundaries. Retrying on the next refresh.</span>
        </div>
      )}
    </div>
  );
};

export default MapComponent;
