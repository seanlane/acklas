/** Map API ScoreData time keys → UI filter query labels. */
const TIME_KEY_TO_UI = {
  hour: 'hourly',
  day: 'daily',
  week: 'weekly',
  month: 'monthly',
  all_time: 'all-time',
};

/** Stable default when wrapper omits generated_at_ms (empty/legacy fixtures). */
export const DEFAULT_DATA_VERSION = 0;

export {
  DEFAULT_GEO,
  DEFAULT_TIME,
  GEOS,
  UI_TIMES,
  normalizeFilters,
} from './viewState';

import { synthesizeAtlasScores } from './atlasCountries';
import { GEOS, UI_TIMES } from './viewState';
import { canonicalTerritory, canonicalTerritoryList } from './territoryAliases';

/**
 * Rewrite retired territory codes to the ones the asset draws. Done here because every claim code
 * the UI shows — choropleth, holdings, standings — arrives through this one boundary.
 */
function canonicalizeRows(geo, rows) {
  return rows.map((row) => {
    const territories = canonicalTerritoryList(geo, row?.territories);
    return territories === row?.territories ? row : { ...row, territories };
  });
}

/** Same rewrite for the recent-claims feed, so it names a place the same way the map does. */
function canonicalizeRecents(recents) {
  return recents.map((row) => {
    const region = canonicalTerritory('region', row?.region);
    return region === row?.region ? row : { ...row, region };
  });
}

/** Alias rewrite for CDN chart events (flip id / reroute region). */
function canonicalizeEvents(events) {
  return events.map((ev) => {
    if (!ev || typeof ev !== 'object') return ev;
    if (ev.kind === 'flip') {
      const grain = ev.ttype === 'colo' || ev.ttype === 'region' || ev.ttype === 'country' ? ev.ttype : 'country';
      const id = canonicalTerritory(grain, ev.id);
      return id === ev.id ? ev : { ...ev, id };
    }
    if (ev.kind === 'reroute') {
      const region = canonicalTerritory('region', ev.region);
      return region === ev.region ? ev : { ...ev, region };
    }
    return ev;
  });
}

/**
 * Adapt the published snapshot (time→geo scores) into the UI's geo→time shape.
 * Preserves URL query labels hourly/daily/weekly/monthly/all-time.
 * Exposes scalar dataVersion from wrapper.generated_at_ms for GeoJSON remount keys.
 * Accepts schema_version 1 (no events) and 2 (events[]).
 */
export function adaptSnapshot(wrapper) {
  const dataVersion =
    typeof wrapper?.generated_at_ms === 'number' && Number.isFinite(wrapper.generated_at_ms)
      ? wrapper.generated_at_ms
      : DEFAULT_DATA_VERSION;

  const schemaVersion =
    typeof wrapper?.schema_version === 'number' && Number.isFinite(wrapper.schema_version)
      ? wrapper.schema_version
      : 1;

  const out = {
    colo: emptyTimeMap(),
    region: emptyTimeMap(),
    country: emptyTimeMap(),
    atlas: emptyTimeMap(),
    recents: Array.isArray(wrapper?.recents) ? canonicalizeRecents(wrapper.recents) : [],
    events: Array.isArray(wrapper?.events) ? canonicalizeEvents(wrapper.events) : [],
    schemaVersion,
    dataVersion,
  };

  const scores = wrapper?.scores;
  if (!scores || typeof scores !== 'object') {
    return out;
  }

  for (const [apiTime, uiTime] of Object.entries(TIME_KEY_TO_UI)) {
    const byGeo = scores[apiTime];
    if (!byGeo || typeof byGeo !== 'object') continue;
    for (const geo of GEOS) {
      const rows = byGeo[geo];
      out[geo][uiTime] = Array.isArray(rows) ? canonicalizeRows(geo, rows) : [];
    }
  }

  // Staging/prod snapshots may omit scores.*.atlas until the API rollup ships.
  // Derive dock + paint rows from physical region/country so Atlas is usable.
  for (const uiTime of UI_TIMES) {
    if (out.atlas[uiTime].length > 0) continue;
    const synth = synthesizeAtlasScores(out.region[uiTime], out.country[uiTime]);
    if (synth.length) out.atlas[uiTime] = synth;
  }

  return out;
}

function emptyTimeMap() {
  const m = {};
  for (const t of UI_TIMES) m[t] = [];
  return m;
}

export { TIME_KEY_TO_UI };
