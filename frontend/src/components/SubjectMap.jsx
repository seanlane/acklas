import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  FEATURED_STROKE_WEIGHT,
  factionVar,
  hatchPattern,
  strokeVar,
} from '../faction';
import { paintPropsFromStyle } from '../factionColors';
import { revealBoundsFromFeatures, sleep } from '../flashTerritory';
import config from '../config';
import { BASEMAP_ATTRIBUTION } from '../mapStyles';
import { normalizeTime } from '../viewState';
import { readMigratedItem } from '../storageMigrate';
import { useGeojson } from '../hooks/useGeojson';
import { useColoPoints } from '../hooks/useColoPoints';
import { useTerritoryCenters } from '../hooks/useTerritoryCenters';
import ChartMap, { useChartMap } from './ChartMap';
import GeoJsonOverlay from './GeoJsonOverlay';
import TerritoryMvtOverlay from './TerritoryMvtOverlay';
import TerritoryEdgesOverlay from './TerritoryEdgesOverlay';
import ColoBanners from './ColoBanners';

const ENTITY_MAP_STATE_KEY = 'acklas_entity_map_state';
const LEGACY_ENTITY_MAP_STATE_KEY = 'mapcast_entity_map_state';
const useTerritoryMvt = Boolean(config.territoryTilesUrl);
const useTerritoryEdges = Boolean(config.territoryEdgesTilesUrl);

/** Kit paint for subject / holdings; falls back to fog if no ownerName. */
function kitStyle(ownerName, { fillOpacity, weight }) {
  if (!ownerName) {
    return {
      fill: 'var(--fog)',
      fillOpacity,
      color: '#b7b19c',
      weight,
      pattern: 'solid',
    };
  }
  return {
    fill: `var(${factionVar(ownerName)})`,
    fillOpacity,
    color: `var(${strokeVar(ownerName)})`,
    weight,
    pattern: hatchPattern(ownerName),
  };
}

/**
 * Paint helper for entity overlay choropleth (country/region/colo/atlas polygons).
 * @param {object} feature
 * @param {{ grain?: string, ownerName?: string, meCountries?: string[], meRegions?: string[], meColos?: string[], meAtlas?: string[], subject?: { ttype: string, id: string } }} overlay
 */
export function overlayStyle(feature, overlay = {}) {
  const props = feature?.properties || {};
  const subject = overlay.subject;
  const ownerName = overlay.ownerName || '';
  const meCountries = new Set(overlay.meCountries || []);
  const meRegions = new Set(overlay.meRegions || []);
  const meColos = new Set(overlay.meColos || []);
  const meAtlas = new Set(overlay.meAtlas || []);

  let isSubject = false;
  let isMe = false;

  if (subject?.ttype === 'country' && props.country === subject.id) {
    isSubject = true;
  } else if (subject?.ttype === 'region' && props.region === subject.id) {
    isSubject = true;
  } else if (subject?.ttype === 'colo' && props.colo === subject.id) {
    isSubject = true;
  } else if (subject?.ttype === 'atlas' && props.atlas === subject.id) {
    isSubject = true;
  }

  /* Match only the feature's own grain id. Region/colo/atlas assets also carry a
     parent `country` (and colo carries `region`), so a held country must not light
     every child polygon on finer layers. Prefer `atlas` when present so hybrid
     atlas polygons don't fall through to country/region me* sets. */
  if (props.atlas != null) {
    isMe = meAtlas.has(props.atlas);
  } else if (props.colo != null) {
    isMe = meColos.has(props.colo);
  } else if (props.region != null) {
    isMe = meRegions.has(props.region);
  } else if (props.country != null) {
    isMe = meCountries.has(props.country);
  }

  if (isSubject) {
    return kitStyle(ownerName, { fillOpacity: 0.4, weight: 3 });
  }
  if (isMe) {
    return kitStyle(ownerName, {
      fillOpacity: 0.28,
      weight: FEATURED_STROKE_WEIGHT,
    });
  }
  return {
    fill: 'var(--fog)',
    fillOpacity: 0.22,
    color: '#b7b19c',
    weight: 0.6,
    pattern: 'solid',
  };
}

/**
 * Lat/lon extent of a GeoJSON feature as [[south, west], [north, east]], or null.
 * Uses revealBoundsFromFeatures so US/RU antimeridian multipolygons don't fit ±180.
 * Colo cells fall back to their lat/lon point.
 * @returns {[[number, number], [number, number]] | null}
 */
export function subjectBounds(feature) {
  if (feature?.geometry) {
    const fit = revealBoundsFromFeatures([feature]);
    if (fit) {
      const [[west, south], [east, north]] = fit;
      return [
        [south, west],
        [north, east],
      ];
    }
  }
  const { lat, lon } = feature?.properties || {};
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return [
      [lat, lon],
      [lat, lon],
    ];
  }
  return null;
}

/** Frame the subject once per subject id; later pans/zooms stay with the user. */
function FitSubject({ subjectKey, feature, point }) {
  const map = useChartMap();
  const fittedRef = useRef(null);

  useEffect(() => {
    if (!map || !subjectKey || fittedRef.current === subjectKey) return;
    if (point && typeof map.jumpTo === 'function') {
      fittedRef.current = subjectKey;
      const [lat, lon] = point;
      map.jumpTo({ center: [lon, lat], zoom: 6 });
      return;
    }
    const bounds = feature ? subjectBounds(feature) : null;
    if (!bounds || typeof map.fitBounds !== 'function') return;
    fittedRef.current = subjectKey;
    const [[south, west], [north, east]] = bounds;
    map.fitBounds(
      [
        [west, south],
        [east, north],
      ],
      { maxZoom: 7, padding: 12 },
    );
  }, [map, subjectKey, feature, point]);

  return null;
}

function isPolygonish(feature) {
  const t = feature?.geometry?.type;
  return t === 'Polygon' || t === 'MultiPolygon';
}

function querySubjectMvtFeatures(map, grain, id) {
  const source = map.getSource?.('entity_mvt');
  if (!source) return null;
  try {
    const opts = {
      filter: ['==', ['to-string', ['get', grain]], String(id)],
    };
    if (source.type === 'vector') opts.sourceLayer = grain;
    return map.querySourceFeatures('entity_mvt', opts);
  } catch {
    return [];
  }
}

function fallbackPoint(subject, coloPoints, centers) {
  if (!subject?.id) return null;
  if (subject.ttype === 'colo') {
    const feat = coloPoints?.features?.find((f) => f.properties?.colo === subject.id);
    const { lat, lon } = feat?.properties || {};
    return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null;
  }
  const pair = centers?.[subject.id];
  if (!Array.isArray(pair) || pair.length < 2) return null;
  const lng = Number(pair[0]);
  const lat = Number(pair[1]);
  return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
}

/**
 * MVT subject fit: wait for entity_mvt, union tile pieces, then fall back to
 * colo-points / territory-centers only after a completed empty query.
 */
function FitSubjectMvt({ subject, coloPoints, coloPointsReady, centers, centersReady }) {
  const map = useChartMap();
  const fittedRef = useRef(null);
  const subjectKey = subject ? `${subject.ttype}:${subject.id}` : null;

  useEffect(() => {
    if (!map || !subjectKey || !subject || fittedRef.current === subjectKey) {
      return undefined;
    }
    let cancelled = false;
    const isCancelled = () => cancelled;

    (async () => {
      let polygons = [];
      for (let i = 0; i < 50; i += 1) {
        if (isCancelled()) return;
        const feats = querySubjectMvtFeatures(map, subject.ttype, subject.id);
        if (feats == null) {
          await sleep(40);
          continue;
        }
        polygons = feats.filter(isPolygonish);
        if (polygons.length) break;
        await sleep(40);
      }
      if (isCancelled() || fittedRef.current === subjectKey) return;

      if (polygons.length) {
        const bounds = revealBoundsFromFeatures(polygons);
        if (bounds && typeof map.fitBounds === 'function') {
          fittedRef.current = subjectKey;
          map.fitBounds(bounds, { maxZoom: 7, padding: 12 });
        }
        return;
      }

      const identityReady =
        subject.ttype === 'colo' ? coloPointsReady : centersReady;
      if (!identityReady) return;
      const point = fallbackPoint(subject, coloPoints, centers);
      if (point && typeof map.jumpTo === 'function') {
        fittedRef.current = subjectKey;
        const [lat, lon] = point;
        map.jumpTo({ center: [lon, lat], zoom: 6 });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    map,
    subjectKey,
    subject,
    coloPoints,
    coloPointsReady,
    centers,
    centersReady,
  ]);

  return null;
}

/**
 * Active polygon grain: explicit overlay.grain, else subject dimension, else country.
 * @param {{ grain?: string, subject?: { ttype?: string } }} overlay
 */
export function overlayGrain(overlay = {}) {
  const g = overlay.grain || overlay.subject?.ttype;
  return g === 'region' || g === 'colo' || g === 'country' || g === 'atlas'
    ? g
    : 'country';
}

/**
 * paintById for TerritoryMvtOverlay from holdings / subject (same kit as overlayStyle).
 * @param {{ grain?: string, ownerName?: string, meCountries?: string[], meRegions?: string[], meColos?: string[], meAtlas?: string[], subject?: { ttype: string, id: string } }} overlay
 * @param {'country'|'region'|'colo'|'atlas'} grain
 */
export function holdingsPaintById(overlay, grain) {
  const ids = new Set();
  if (grain === 'country') {
    for (const id of overlay.meCountries || []) if (id) ids.add(id);
  } else if (grain === 'region') {
    for (const id of overlay.meRegions || []) if (id) ids.add(id);
  } else if (grain === 'colo') {
    for (const id of overlay.meColos || []) if (id) ids.add(id);
  } else if (grain === 'atlas') {
    for (const id of overlay.meAtlas || []) if (id) ids.add(id);
  }
  if (overlay.subject?.ttype === grain && overlay.subject.id) {
    ids.add(overlay.subject.id);
  }
  const paintById = {};
  const ownerName = overlay.ownerName || '';
  for (const id of ids) {
    const style = overlayStyle({ properties: { [grain]: id } }, { ...overlay, grain });
    paintById[id] = {
      ...paintPropsFromStyle(style),
      claimant: ownerName || 'unclaimed',
    };
  }
  return paintById;
}

/**
 * Build `/territory?id=&time=` from a map feature under the active grain.
 * @param {{ id?: string|number, properties?: Record<string, unknown> }|null|undefined} feature
 * @param {string} grain
 * @param {string} [time]
 * @returns {string|null}
 */
export function territoryPathFromFeature(feature, grain, time) {
  if (!feature) return null;
  const id = feature.id ?? feature.properties?.[grain];
  if (id == null || String(id).trim() === '') return null;
  const qs = new URLSearchParams({
    id: String(id),
    time: normalizeTime(time),
  });
  return `/territory?${qs}`;
}

/**
 * Entity holdings / subject map (user + territory).
 * `overlay.ownerName` drives faction kit paint (user name / territory holder).
 * Prefer territory MVT when configured so hatch scale matches the main chart
 * (GeoJSON fill-pattern overzooms differently and reads coarser).
 * Hover + click navigate to `/territory` (preserves `time=`).
 * @param {{ overlay: { grain?: 'country'|'region'|'colo'|'atlas', ownerName?: string, meCountries?: string[], meRegions?: string[], meColos?: string[], meAtlas?: string[], subject?: { ttype: 'country'|'region'|'colo'|'atlas', id: string } }, time?: string }} props
 */
export default function SubjectMap({ overlay = {}, time: timeProp }) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const timeFilter = normalizeTime(
    timeProp ?? searchParams.get('time') ?? undefined,
  );
  const meColos = overlay.meColos || [];
  const subject = overlay.subject;
  const ownerName = overlay.ownerName || '';
  const grain = overlayGrain(overlay);

  const goTerritory = useCallback(
    (feature) => {
      const path = territoryPathFromFeature(feature, grain, timeFilter);
      if (!path) return;
      const id = String(feature.id ?? feature.properties?.[grain] ?? '');
      // Already framed on this place — don't remount the same territory page.
      if (subject?.id && String(subject.id) === id) return;
      navigate(path);
    },
    [grain, timeFilter, subject?.id, navigate],
  );

  /* MVT owns fill + subject fit; GeoJSON is the tiles-off fallback only. */
  const needCountryGeo = grain === 'country' && !useTerritoryMvt;
  const needRegionGeo = grain === 'region' && !useTerritoryMvt;
  const needAtlasGeo = grain === 'atlas' && !useTerritoryMvt;
  const countryGeo = useGeojson('country', { enabled: needCountryGeo });
  const regionGeo = useGeojson('region', { enabled: needRegionGeo });
  const atlasGeo = useGeojson('atlas', { enabled: needAtlasGeo });
  const coloGeo = useGeojson('colo', { enabled: !useTerritoryMvt });
  const coloPoints = useColoPoints({ enabled: useTerritoryMvt });
  const territoryCenters = useTerritoryCenters({ enabled: useTerritoryMvt });

  const showCountry = grain === 'country';
  const showRegion = grain === 'region';
  const showAtlas = grain === 'atlas';
  const showColo = grain === 'colo';
  const paintById = useMemo(
    () => holdingsPaintById(overlay, grain),
    [overlay, grain],
  );
  const countryFc = useMemo(() => {
    if (!showCountry || !countryGeo.ready || !countryGeo.data?.features) {
      return { type: 'FeatureCollection', features: [] };
    }
    return countryGeo.data;
  }, [showCountry, countryGeo.ready, countryGeo.data]);

  const regionFc = useMemo(() => {
    if (!showRegion || !regionGeo.ready || !regionGeo.data?.features) {
      return { type: 'FeatureCollection', features: [] };
    }
    return regionGeo.data;
  }, [showRegion, regionGeo.ready, regionGeo.data]);

  const atlasFc = useMemo(() => {
    if (!showAtlas || !atlasGeo.ready || !atlasGeo.data?.features) {
      return { type: 'FeatureCollection', features: [] };
    }
    return atlasGeo.data;
  }, [showAtlas, atlasGeo.ready, atlasGeo.data]);

  const coloFc = useMemo(() => {
    if (!showColo || !coloGeo.ready || !coloGeo.data?.features) {
      return { type: 'FeatureCollection', features: [] };
    }
    return coloGeo.data;
  }, [showColo, coloGeo.ready, coloGeo.data]);

  const bannersReady = useTerritoryMvt ? coloPoints.ready : coloGeo.ready;
  const bannerFeatures = useMemo(() => {
    const features = useTerritoryMvt
      ? coloPoints.ready
        ? coloPoints.data?.features ?? []
        : []
      : coloGeo.ready
        ? coloGeo.data?.features ?? []
        : [];
    const want = new Set(meColos);
    if (subject?.ttype === 'colo') want.add(subject.id);
    const claimant = ownerName || 'unclaimed';
    return features
      .filter((f) => want.has(f.properties?.colo))
      .map((f) => ({
        ...f,
        properties: {
          ...f.properties,
          claimant,
        },
      }));
  }, [
    coloGeo.ready,
    coloGeo.data,
    coloPoints.ready,
    coloPoints.data,
    meColos,
    subject,
    ownerName,
  ]);

  const subjectFeature = useMemo(() => {
    if (!subject) return null;
    if (subject.ttype === 'region') {
      return (
        regionFc.features.find((f) => f.properties?.region === subject.id) || null
      );
    }
    if (subject.ttype === 'country') {
      return (
        countryFc.features.find((f) => f.properties?.country === subject.id) || null
      );
    }
    if (subject.ttype === 'atlas') {
      return (
        atlasFc.features.find((f) => f.properties?.atlas === subject.id) || null
      );
    }
    if (subject.ttype === 'colo') {
      return (
        coloFc.features.find((f) => f.properties?.colo === subject.id) ||
        bannerFeatures.find((f) => f.properties?.colo === subject.id) ||
        null
      );
    }
    return null;
  }, [subject, regionFc, countryFc, atlasFc, coloFc, bannerFeatures]);

  /** Point jump only when the colo has no drawable catchment (lat/lon fallback). */
  const subjectPoint = useMemo(() => {
    if (subject?.ttype !== 'colo') return null;
    const coords = subjectFeature?.geometry?.coordinates;
    if (Array.isArray(coords) && coords.length > 0) return null;
    const { lat, lon } = subjectFeature?.properties || {};
    return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null;
  }, [subject, subjectFeature]);

  const geoError = useTerritoryMvt
    ? coloPoints.error || territoryCenters.error
      ? 'Could not load territory boundaries'
      : null
    : countryGeo.error || regionGeo.error || atlasGeo.error || coloGeo.error
      ? 'Could not load territory boundaries'
      : null;

  const defaultCenter = [35, 0];
  const defaultZoom = 2;
  /* A subject frames itself, so only the holdings map (no subject) restores and
     stores a view — otherwise the last territory's zoom leaks onto /faction. */
  const [mapState, setMapState] = useState(() => {
    if (subject) return { center: defaultCenter, zoom: defaultZoom };
    try {
      const raw = readMigratedItem(
        localStorage,
        ENTITY_MAP_STATE_KEY,
        LEGACY_ENTITY_MAP_STATE_KEY,
      );
      if (!raw) return { center: defaultCenter, zoom: defaultZoom };
      const parsed = JSON.parse(raw);
      if (
        Array.isArray(parsed?.center) &&
        typeof parsed.zoom === 'number'
      ) {
        return { center: parsed.center, zoom: parsed.zoom };
      }
    } catch {
      // ignore
    }
    return { center: defaultCenter, zoom: defaultZoom };
  });

  const persist = (next) => {
    setMapState(next);
    if (subject) return;
    try {
      localStorage.setItem(ENTITY_MAP_STATE_KEY, JSON.stringify(next));
      localStorage.removeItem(LEGACY_ENTITY_MAP_STATE_KEY);
    } catch {
      // ignore
    }
  };

  const styleFeature = useMemo(
    () => (feature) => overlayStyle(feature, overlay),
    [overlay],
  );

  return (
    <div style={{ height: '100%', width: '100%', position: 'relative' }}>
      {geoError ? (
        <div style={{ position: 'absolute', zIndex: 500, left: 8, top: 8 }}>
          {geoError}
        </div>
      ) : null}
      <ChartMap
        center={mapState.center}
        zoom={mapState.zoom}
        attribution={BASEMAP_ATTRIBUTION}
        onViewChange={persist}
      >
        {useTerritoryMvt ? (
          <FitSubjectMvt
            subject={subject}
            coloPoints={coloPoints.data}
            coloPointsReady={coloPoints.ready}
            centers={territoryCenters.data}
            centersReady={territoryCenters.ready}
          />
        ) : (
          <FitSubject
            subjectKey={subject ? `${subject.ttype}:${subject.id}` : null}
            feature={subjectFeature}
            point={subjectPoint}
          />
        )}
        {useTerritoryMvt ? (
          <TerritoryMvtOverlay
            tilesUrl={config.territoryTilesUrl}
            grain={grain}
            paintById={paintById}
            drawLines={!useTerritoryEdges}
            onFeatureClick={goTerritory}
            sourceId="entity_mvt"
            fillLayerId="entity_mvt_fill"
            hatchLayerId="entity_mvt_hatch"
            lineLayerId="entity_mvt_line"
          />
        ) : (
          <>
            {showCountry && countryGeo.ready ? (
              <GeoJsonOverlay
                sourceId="entity_country"
                fillLayerId="entity_country_fill"
                lineLayerId="entity_country_line"
                promoteId="country"
                data={countryFc}
                styleFeature={styleFeature}
                onFeatureClick={goTerritory}
              />
            ) : null}
            {showRegion && regionGeo.ready ? (
              <GeoJsonOverlay
                sourceId="entity_region"
                fillLayerId="entity_region_fill"
                lineLayerId="entity_region_line"
                promoteId="region"
                data={regionFc}
                styleFeature={styleFeature}
                onFeatureClick={goTerritory}
              />
            ) : null}
            {showAtlas && atlasGeo.ready ? (
              <GeoJsonOverlay
                sourceId="entity_atlas"
                fillLayerId="entity_atlas_fill"
                lineLayerId="entity_atlas_line"
                promoteId="atlas"
                data={atlasFc}
                styleFeature={styleFeature}
                onFeatureClick={goTerritory}
              />
            ) : null}
            {showColo && coloGeo.ready ? (
              <GeoJsonOverlay
                sourceId="entity_colo"
                fillLayerId="entity_colo_fill"
                lineLayerId="entity_colo_line"
                promoteId="colo"
                data={coloFc}
                styleFeature={styleFeature}
                onFeatureClick={goTerritory}
              />
            ) : null}
          </>
        )}
        {useTerritoryMvt && useTerritoryEdges ? (
          <TerritoryEdgesOverlay
            tilesUrl={config.territoryEdgesTilesUrl}
            grain={grain}
            paintById={paintById}
            sourceId="entity_edges_mvt"
            leftLayerId="entity_edges_left"
            rightLayerId="entity_edges_right"
            singleLayerId="entity_edges_single"
          />
        ) : null}
        {showColo && bannersReady && bannerFeatures.length > 0 ? (
          <ColoBanners features={bannerFeatures} onSelectPlace={goTerritory} />
        ) : null}
      </ChartMap>
    </div>
  );
}
