import { readMigratedItem } from './storageMigrate';

/** Chart/entity view-state: geo + time, sessionStorage-backed. */

export const DEFAULT_GEO = 'atlas';
export const DEFAULT_TIME = 'monthly';

export const GEOS = ['colo', 'region', 'country', 'atlas'];
export const UI_TIMES = ['hourly', 'daily', 'weekly', 'monthly', 'all-time'];

/** v3: drop stored colo default so hard-refresh lands on atlas. */
export const VIEW_STATE_KEY = 'acklas_view_state_v3';
export const LEGACY_VIEW_STATE_KEY = 'mapcast_view_state_v3';

/** In-memory fallback when sessionStorage is missing/corrupt/unavailable. */
let memoryFallback = { geo: DEFAULT_GEO, time: DEFAULT_TIME };

function readStorage() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = readMigratedItem(sessionStorage, VIEW_STATE_KEY, LEGACY_VIEW_STATE_KEY);
    if (raw == null || raw === '') return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const geo = GEOS.includes(parsed.geo) ? parsed.geo : null;
    const time = UI_TIMES.includes(parsed.time) ? parsed.time : null;
    if (!geo && !time) return null;
    return { geo, time };
  } catch {
    return null;
  }
}

function writeStorage(geo, time) {
  memoryFallback = { geo, time };
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify({ geo, time }));
    sessionStorage.removeItem(LEGACY_VIEW_STATE_KEY);
  } catch {
    // private mode / quota — keep memoryFallback only
  }
}

export function normalizeGeo(raw) {
  return GEOS.includes(raw) ? raw : DEFAULT_GEO;
}

/** Aliases for common shorthand before the UI_TIMES allowlist. */
const TIME_ALIASES = {
  all: 'all-time',
  alltime: 'all-time',
  'all_time': 'all-time',
};

export function normalizeTime(raw) {
  const key = TIME_ALIASES[raw] || raw;
  return UI_TIMES.includes(key) ? key : DEFAULT_TIME;
}

/** Coerce URL/filter values to known geo/time keys (bogus → defaults). */
export function normalizeFilters(geo, time) {
  return {
    geo: normalizeGeo(geo),
    time: normalizeTime(time),
  };
}

/** Entity-page helper (same default as normalizeTime). */
export function normalizeTimeFilter(raw) {
  return normalizeTime(raw);
}

/**
 * Pure resolve: no history / setSearchParams / replaceState.
 * @param {{ searchParams: URLSearchParams | { has(k:string): boolean, get(k:string): string|null }, path?: string }} args
 * @returns {{ geo: string, time: string, writeUrl: boolean }}
 */
export function resolveViewState({ searchParams, path = '/' }) {
  const stored = readStorage() || {};
  const hasGeo = searchParams.has('geo');
  const hasTime = searchParams.has('time');

  const geo = hasGeo
    ? normalizeGeo(searchParams.get('geo'))
    : stored.geo || memoryFallback.geo || DEFAULT_GEO;
  const time = hasTime
    ? normalizeTime(searchParams.get('time'))
    : stored.time || memoryFallback.time || DEFAULT_TIME;

  writeStorage(geo, time);

  const chartPath = path === '/' || path === '';
  const writeUrl = chartPath && !hasGeo && !hasTime;

  return { geo, time, writeUrl };
}

/** Test helper: reset memory + clear session key. */
export function resetViewStateForTests() {
  memoryFallback = { geo: DEFAULT_GEO, time: DEFAULT_TIME };
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(VIEW_STATE_KEY);
      sessionStorage.removeItem(LEGACY_VIEW_STATE_KEY);
    }
  } catch {
    // ignore
  }
}
