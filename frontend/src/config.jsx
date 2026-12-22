function normalizeBaseUrl(url) {
  return String(url).trim().replace(/\/+$/, '');
}

function requiredEnv(name) {
  const raw = import.meta.env[name];
  if (raw == null || String(raw).trim() === '') {
    throw new Error(
      `Missing required Vite env ${name}. See frontend/.env.example (claim-worker + snapshot base URLs).`,
    );
  }
  return normalizeBaseUrl(raw);
}

function optionalEnv(name) {
  const raw = import.meta.env[name];
  if (raw == null || String(raw).trim() === '') {
    return '';
  }
  return normalizeBaseUrl(raw);
}

/** Resolve relative sprite paths against page origin (MapLibre requires absolute URLs). */
function resolveSpriteUrl(url) {
  const s = normalizeBaseUrl(url);
  if (/^https?:\/\//i.test(s)) return s;
  const origin = typeof globalThis !== 'undefined' && globalThis.location?.origin;
  if (origin && origin !== 'null') {
    return `${origin}${s.startsWith('/') ? s : `/${s}`}`;
  }
  return s;
}

const DEFAULT_TILES_URL = 'https://t.acklas.com/basemap-v1.json';
const DEFAULT_GLYPHS_URL = 'https://t.acklas.com/fonts/{fontstack}/{range}.pbf';
/** Same-origin MapLibre sprite (townspot); MapLibre appends .json / .png. */
const DEFAULT_SPRITE_URL = '/sprites/white';

const config = {
  /** Optional API (port 8123 locally). */
  apiBaseUrl: optionalEnv('VITE_API_BASE_URL'),
  /** Required: CDN/R2 base hosting unified-state.json. */
  claimsStateBaseUrl: requiredEnv('VITE_CLAIMS_STATE_BASE_URL'),
  /** Required: claim-worker origin for GET /claim?name=… */
  claimWorkerBaseUrl: requiredEnv('VITE_CLAIM_WORKER_BASE_URL'),
  /** Chart basemap TileJSON (PMTiles Worker). */
  tilesUrl: optionalEnv('VITE_TILES_URL') || DEFAULT_TILES_URL,
  /** SDF glyphs for chart flavor (IBM Plex Condensed on tiles Worker). */
  glyphsUrl: optionalEnv('VITE_GLYPHS_URL') || DEFAULT_GLYPHS_URL,
  /** Basemap sprite sheet (townspot / capital). */
  spriteUrl: resolveSpriteUrl(optionalEnv('VITE_SPRITE_URL') || DEFAULT_SPRITE_URL),
  /**
   * Optional territory MVT TileJSON (country/region/colo layers). When set, the chart
   * paints ownership via feature-state instead of setData'ing multi-MB GeoJSON.
   */
  territoryTilesUrl: optionalEnv('VITE_TERRITORY_TILES_URL'),
  /**
   * Optional territory *edge* MVT TileJSON (shared borders with left_id/right_id).
   * When set with territory tiles, same-holder neighbors merge visually.
   */
  territoryEdgesTilesUrl: optionalEnv('VITE_TERRITORY_EDGES_TILES_URL'),
  /**
   * Optional live feed WebSocket (feed-worker /ws). When unset, Recent changes
   * uses CDN snapshot events/recents only.
   */
  feedWsUrl: optionalEnv('VITE_FEED_WS_URL'),
  /**
   * Optional static country facts JSON (from data/build_territory_facts.py --publish-fe).
   * Relative paths resolve against the Pages origin. When missing or 404, Territory hides facts.
   */
  territoryFactsCountriesUrl:
    optionalEnv('VITE_TERRITORY_FACTS_COUNTRIES_URL') || '/territory-facts-countries.json',
};

export default config;
