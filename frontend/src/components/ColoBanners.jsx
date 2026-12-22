import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import { bannerTextColor, factionKit } from '../faction';
import { resolveColor } from '../factionColors';
import { escapeHtml } from '../escapeHtml';
import {
  buildColoIndex,
  clustersForMap,
  isClusterFeature,
  CLUSTER_MAX_ZOOM,
} from '../coloBannerCluster';
import { useChartMap } from './ChartMap';

/**
 * Pin hierarchy: any holder → full faction kit; unclaimed → fog/muted.
 * Clusters stay quiet chrome, not black.
 * @returns {{ fillHex: string, strokeHex: string, ink: string, styleKey: string, kind: 'fog'|'featured' }}
 */
export function bannerPaint(claimant) {
  if (!claimant) {
    return {
      fillHex: resolveColor('--fog'),
      strokeHex: resolveColor('--hair'),
      ink: resolveColor('--muted'),
      styleKey: 'fog',
      kind: 'fog',
    };
  }
  const kit = factionKit(claimant);
  return {
    fillHex: resolveColor(kit.fillVar),
    strokeHex: resolveColor(kit.strokeVar),
    ink: bannerTextColor(kit.fillVar),
    styleKey: `${kit.fillVar}:${kit.strokeVar}:feat`,
    kind: 'featured',
  };
}

function featureTitle(props) {
  return props.primary_name || props.name || props.colo;
}

function makeBannerEl(code, paint) {
  const wrap = document.createElement('div');
  wrap.className = `colo-ic colo-ic--${paint.kind}`;
  wrap.setAttribute('data-testid', 'colo-banner');
  wrap.setAttribute('data-colo', code || '');
  wrap.setAttribute('data-style', paint.styleKey);
  wrap.setAttribute('data-kind', paint.kind);
  const dark = paint.ink === '#000' ? ' dk' : '';
  wrap.innerHTML = `<div class="${dark.trim()}" style="background:${paint.fillHex};color:${paint.ink};border-color:${paint.strokeHex};--banner-stroke:${paint.strokeHex}">${escapeHtml(code)}</div>`;
  return wrap;
}

function makeClusterEl(count) {
  const wrap = document.createElement('div');
  wrap.className = 'colo-cluster';
  wrap.setAttribute('data-testid', 'colo-cluster');
  wrap.setAttribute('data-count', String(count));
  wrap.innerHTML = `<div>${escapeHtml(String(count))}</div>`;
  wrap.title = `${count} colos — click to expand`;
  return wrap;
}

function markerKey(feature) {
  const p = feature.properties || {};
  if (isClusterFeature(feature)) return `c:${p.cluster_id}`;
  const paint = bannerPaint(p.claimant);
  return `p:${p.colo}:${paint.styleKey}`;
}

/**
 * HTML MapLibre markers for colo capitals.
 * Supercluster merges nearby pins when zoomed out; click a cluster to expand.
 * Claimants live on `features` (via getGeoJSON); parent should keep that list
 * referentially stable when colo→claimant is unchanged so polls don't rebuild.
 */
export default function ColoBanners({ features, onSelectPlace }) {
  const map = useChartMap();
  const onSelectRef = useRef(onSelectPlace);
  onSelectRef.current = onSelectPlace;
  const indexRef = useRef(null);
  const markersRef = useRef(new Map()); // key → { marker, el }
  const syncRef = useRef(() => {});

  // Listeners once per map; sync reads indexRef / markersRef.
  useEffect(() => {
    if (!map) return undefined;

    const clearMarkers = () => {
      for (const { marker } of markersRef.current.values()) marker.remove();
      markersRef.current.clear();
    };

    const sync = () => {
      const index = indexRef.current;
      if (!index) return;
      const clusters = clustersForMap(index, map);
      const nextKeys = new Set(clusters.map((f) => markerKey(f)));

      for (const [key, entry] of markersRef.current) {
        if (!nextKeys.has(key)) {
          entry.marker.remove();
          markersRef.current.delete(key);
        }
      }

      for (const feature of clusters) {
        const key = markerKey(feature);
        const [lon, lat] = feature.geometry.coordinates;
        const existing = markersRef.current.get(key);
        if (existing) {
          existing.marker.setLngLat([lon, lat]);
          continue;
        }

        const props = feature.properties || {};
        let el;
        if (isClusterFeature(feature)) {
          el = makeClusterEl(props.point_count);
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const z = index.getClusterExpansionZoom(props.cluster_id);
            map.easeTo({
              center: [lon, lat],
              zoom: Math.min(z, CLUSTER_MAX_ZOOM + 1),
              duration: 350,
            });
          });
        } else {
          const code = props.colo;
          const claimant = props.claimant;
          const paint = bannerPaint(claimant);
          el = makeBannerEl(code, paint);
          el.title = `${featureTitle(props)} · ${claimant || 'unclaimed'}`;
          el.addEventListener('click', (ev) => {
            ev.stopPropagation();
            onSelectRef.current?.(feature);
          });
        }

        const marker = new maplibregl.Marker({
          element: el,
          anchor: isClusterFeature(feature) ? 'center' : 'bottom',
        })
          .setLngLat([lon, lat])
          .addTo(map);
        markersRef.current.set(key, { marker, el });
      }
    };

    syncRef.current = sync;
    map.on('moveend', sync);
    map.on('zoomend', sync);

    return () => {
      map.off('moveend', sync);
      map.off('zoomend', sync);
      clearMarkers();
      indexRef.current = null;
      syncRef.current = () => {};
    };
  }, [map]);

  // Rebuild Supercluster only when feature list identity changes (stable parent).
  useEffect(() => {
    if (!map) return;
    indexRef.current = buildColoIndex(features);
    syncRef.current();
  }, [map, features]);

  return null;
}
