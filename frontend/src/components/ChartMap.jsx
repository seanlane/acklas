import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import maplibregl from 'maplibre-gl';
import { buildStyle } from '../basemap/style';
import config from '../config';
import { FACTION_HEX } from '../factionColors';
import { registerHatchImages } from '../hatchSprites';
import { BASEMAP_ATTRIBUTION } from '../mapStyles';

function factionFillHexes() {
  return Object.entries(FACTION_HEX)
    .filter(([k]) => /^--f\d+$/.test(k))
    .map(([, hex]) => hex);
}

const ChartMapContext = createContext(null);

/** Same breakpoint as layout.css mobile reflow. */
export const MOBILE_LAYOUT_MQ = '(max-width: 820px)';

/** MapLibre map instance, or null until `load` (null also when map failed). */
export function useChartMap() {
  return useContext(ChartMapContext);
}

/** Two-finger pan/zoom on narrow layouts so one-finger page scroll works. */
export function syncCooperativeGestures(map, matchesMobile) {
  if (!map?.cooperativeGestures) return;
  if (matchesMobile) map.cooperativeGestures.enable();
  else map.cooperativeGestures.disable();
}

/**
 * Chart-flavor MapLibre shell. Children render outside the GL canvas (React overlays /
 * imperative layer hooks via useChartMap). Center is [lat, lng] to match saved view state.
 * On WebGL / init failure, shows a fallback so the surrounding page (dock, tables) stays up.
 */
export default function ChartMap({
  center = [20, 0],
  zoom = 1.5,
  minZoom = 1,
  maxZoom = 10,
  attribution = BASEMAP_ATTRIBUTION,
  onViewChange,
  children,
}) {
  const containerRef = useRef(null);
  const mapRef = useRef(null);
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;
  const [map, setMap] = useState(null);
  const [failReason, setFailReason] = useState(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return undefined;

    let m;
    try {
      const [lat, lng] = center;
      const style = buildStyle({
        tiles: config.tilesUrl,
        glyphs: config.glyphsUrl,
        sprite: config.spriteUrl,
      });

      const mobile =
        typeof window !== 'undefined' && window.matchMedia(MOBILE_LAYOUT_MQ).matches;
      m = new maplibregl.Map({
        container: el,
        style,
        center: [lng, lat],
        zoom,
        minZoom,
        maxZoom,
        renderWorldCopies: true,
        attributionControl: false,
        failIfMajorPerformanceCaveat: false,
        // Desktop keeps one-finger / trackpad zoom; mobile needs page scroll.
        cooperativeGestures: mobile,
      });
      mapRef.current = m;
    } catch (err) {
      console.error('MapLibre init failed', err);
      setFailReason(err?.message || 'WebGL unavailable');
      return undefined;
    }

    const mq =
      typeof window !== 'undefined' ? window.matchMedia(MOBILE_LAYOUT_MQ) : null;
    const onMqChange = () => syncCooperativeGestures(m, mq.matches);
    mq?.addEventListener('change', onMqChange);

    const onError = (e) => {
      const msg = e?.error?.message || e?.message || 'Map failed to load';
      // Ignore transient tile 404s; only surface hard failures before first load.
      if (!mapRef.current || mapRef.current.loaded()) return;
      console.error('MapLibre error', e);
      setFailReason(msg);
    };
    m.on('error', onError);

    m.addControl(
      new maplibregl.AttributionControl({
        compact: false,
        customAttribution: attribution,
      }),
      'bottom-right',
    );
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-left');

    const emitView = () => {
      const c = m.getCenter();
      onViewChangeRef.current?.({
        center: [c.lat, c.lng],
        zoom: m.getZoom(),
      });
    };
    m.on('moveend', emitView);
    m.on('zoomend', emitView);

    const onLoad = () => {
      try {
        registerHatchImages(m, factionFillHexes());
      } catch (err) {
        console.error('Hatch sprites failed', err);
      }
      setMap(m);
    };
    if (m.loaded()) onLoad();
    else m.on('load', onLoad);

    return () => {
      mq?.removeEventListener('change', onMqChange);
      m.off('moveend', emitView);
      m.off('zoomend', emitView);
      m.off('load', onLoad);
      m.off('error', onError);
      m.remove();
      mapRef.current = null;
      setMap(null);
    };
    // Intentionally mount-once; view restores via FitSubject / parent remount keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="chart-map-root"
      data-testid="map-container"
      style={{ position: 'relative', height: '100%', width: '100%', minHeight: 240 }}
    >
      {failReason ? (
        <div className="chart-map-fallback" data-testid="map-fallback" role="status">
          <p>
            <b>Map unavailable.</b>
          </p>
          <p className="muted">Holders and tables still work — try another browser if you need the chart.</p>
        </div>
      ) : (
        <div ref={containerRef} className="chart-map" style={{ position: 'absolute', inset: 0 }} />
      )}
      <ChartMapContext.Provider value={map}>{map ? children : null}</ChartMapContext.Provider>
    </div>
  );
}
