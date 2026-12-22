// Builds the MapLibre style for acklas from the chart flavor.
//
//   import { buildStyle } from "./style.js";
//   const map = new maplibregl.Map({ container, style: buildStyle({ tiles: "https://t.acklas.com/basemap-v1.json" }) });
//
// `tiles` is either a TileJSON URL (served by the PMTiles Cloudflare worker) or a
// "pmtiles://https://…/basemap.pmtiles" URL when reading the archive directly with pmtiles.js.

import { layers } from "@protomaps/basemaps";
import { chart } from "./flavor.js";

const HAIR = "#c9c5b6";
const MUTED = "#5d5a4c";

function absoluteSprite(sprite) {
  if (!sprite || /^https?:\/\//i.test(sprite)) return sprite;
  const origin = typeof globalThis !== 'undefined' && globalThis.location?.origin;
  if (origin && origin !== 'null') {
    return `${origin}${sprite.startsWith('/') ? sprite : `/${sprite}`}`;
  }
  return sprite;
}

export function buildStyle({
  tiles,
  glyphs = "https://protomaps.github.io/basemaps-assets/fonts/{fontstack}/{range}.pbf",
  sprite = "/sprites/white",
  lang = "en",
  graticule = false,
  flavor = chart,
} = {}) {
  const resolvedSprite = absoluteSprite(sprite);
  const base = layers("protomaps", flavor, { lang });

  // ---- Overrides on the generated layers ----
  const HIDE = new Set(["roads_shields", "roads_oneway", "address_label"]); // no icons, no arrows
  const out = [];
  for (const l of base) {
    if (HIDE.has(l.id)) continue;
    if (l.id === "boundaries_country") {
      // Keep chart country dashes faint — territory choropleth edges are authoritative,
      // and a strong Green Line under IL/PS reads as a broken double border.
      l.paint = {
        ...l.paint,
        "line-color": "#b7b19c",
        "line-dasharray": [5, 3],
        "line-opacity": 0.35,
        "line-width": ["interpolate", ["linear"], ["zoom"], 2, 0.4, 8, 0.9],
      };
    }
    if (l.id === "boundaries") {
      l.paint = {
        ...l.paint,
        "line-color": "#d8d4c6",
        "line-dasharray": [2, 2],
        "line-opacity": 0.4,
      };
    }
    if (l.id === "places_country") {
      // Chart idiom: country names are small, spaced, uppercase, and never compete with banners.
      l.layout = { ...l.layout, "text-transform": "uppercase", "text-letter-spacing": 0.12 };
      l.paint = { ...l.paint, "text-color": "#8a8677" };
    }
    if (l.id === "places_region") {
      l.layout = { ...l.layout, "text-transform": "uppercase", "text-letter-spacing": 0.08 };
    }
    if (l.id === "water_label_ocean") {
      l.layout = { ...l.layout, "text-transform": "uppercase", "text-letter-spacing": 0.2 };
    }
    out.push(l);
  }

  const sources = {
    protomaps: {
      type: "vector",
      url: tiles,
      attribution: '<a href="https://protomaps.com">Protomaps</a> © <a href="https://openstreetmap.org">OpenStreetMap</a>',
    },
  };

  // ---- Graticule: the one thing we add that a basemap doesn't have ----
  if (graticule) {
    sources.graticule = { type: "geojson", data: graticuleGeoJSON(10) };
    // insert after "earth" so it sits under everything but the background
    const i = out.findIndex((l) => l.id === "earth") + 1;
    out.splice(i, 0, {
      id: "graticule",
      type: "line",
      source: "graticule",
      maxzoom: 7,
      paint: { "line-color": HAIR, "line-width": 0.5, "line-opacity": ["interpolate", ["linear"], ["zoom"], 2, 0.9, 6, 0.4] },
    });
    out.push({
      id: "graticule_label",
      type: "symbol",
      source: "graticule",
      maxzoom: 6,
      layout: {
        "symbol-placement": "line",
        "text-field": ["get", "label"],
        "text-font": [flavor.regular],
        "text-size": 10,
        "text-letter-spacing": 0.05,
        "text-pitch-alignment": "viewport",
        "text-max-angle": 0,
        "symbol-spacing": 800,
      },
      paint: { "text-color": MUTED, "text-halo-color": flavor.background, "text-halo-width": 1.5 },
    });
  }

  return { version: 8, glyphs, sprite: resolvedSprite, sources, layers: out };
}

// 10° grid with degree labels, WGS84. Cheap to generate, tiny to ship.
export function graticuleGeoJSON(step = 10) {
  const f = [];
  for (let lon = -180; lon <= 180; lon += step) {
    const pts = [];
    for (let lat = -85; lat <= 85; lat += 1) pts.push([lon, lat]);
    f.push({ type: "Feature", properties: { label: fmt(lon, "E", "W") }, geometry: { type: "LineString", coordinates: pts } });
  }
  for (let lat = -80; lat <= 80; lat += step) {
    const pts = [];
    for (let lon = -180; lon <= 180; lon += 1) pts.push([lon, lat]);
    f.push({ type: "Feature", properties: { label: fmt(lat, "N", "S") }, geometry: { type: "LineString", coordinates: pts } });
  }
  return { type: "FeatureCollection", features: f };
}
function fmt(v, pos, neg) { return v === 0 ? "0°" : `${Math.abs(v)}°${v > 0 ? pos : neg}`; }
