import { atlasPlaceForClaim, isAtlasFlip } from './atlasCountries';
import { diffScoreRows, winnerMap } from './flipDiff';

const FEED_CAP = 40;
/** Recents membership cap; live WS overlay must not grow past this. */
const OVERLAY_CAP = 100;

/** Country → region → colo, then alpha (for coalesced flip place lists). */
const GRAIN_RANK = { country: 0, region: 1, colo: 2, atlas: 0 };

/**
 * @param {string[]} ids
 * @param {Map<string, string>} grainById
 */
export function sortFlipPlaceIds(ids, grainById = new Map()) {
  return [...ids].sort((a, b) => {
    const ra = GRAIN_RANK[grainById.get(a)] ?? 9;
    const rb = GRAIN_RANK[grainById.get(b)] ?? 9;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

/**
 * Merge same from→to at the same time_ms into one flip with unique place ids.
 * Drops window spam from a single claim that flips every grain×window.
 *
 * @param {Array} items
 */
export function coalesceFlipItems(items) {
  /** @type {Map<string, { kind: string, from: string|null, to: string, time_ms: number, ids: Set<string>, grainById: Map<string, string> }>} */
  const groups = new Map();
  const rest = [];

  for (const item of items || []) {
    if (item?.kind !== 'steal' && item?.kind !== 'take') {
      rest.push(item);
      continue;
    }
    const to = String(item.to || '').trim();
    if (!to || !Number.isFinite(item.time_ms)) {
      rest.push(item);
      continue;
    }
    const from = String(item.from || '').trim() || null;
    const key = `${from || ''}\0${to}\0${item.time_ms}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        kind: 'steal',
        from,
        to,
        time_ms: item.time_ms,
        ids: new Set(),
        grainById: new Map(),
      };
      groups.set(key, g);
    }
    const id = String(item.id || '').trim();
    if (id) {
      g.ids.add(id);
      if (item.grain && !g.grainById.has(id)) g.grainById.set(id, item.grain);
    }
  }

  const flips = [];
  for (const g of groups.values()) {
    const ids = sortFlipPlaceIds([...g.ids], g.grainById);
    flips.push({
      kind: 'steal',
      id: ids[0] || '',
      ids,
      from: g.from,
      to: g.to,
      time_ms: g.time_ms,
      key: `flip:${g.from || ''}:${g.to}:${g.time_ms}:${ids.join(',')}`,
    });
  }

  return [...rest, ...flips];
}

/** Flips within this of a reroute claim time are treated as the same move. */
export const REROUTE_FLIP_SLACK_MS = 60_000;

/**
 * Places a nearby reroute makes flip noise for.
 * Only the leave colo (from_colo): whoever ends up holding it after the IP
 * moves is not a takeover story — REROUTE covers that. Keep flips on to_colo /
 * country / region (including when the reroute name becomes top-1 there).
 */
function placesCoveredByReroute(rr) {
  const covered = new Set();
  const fromColo = String(rr.from_colo || '').trim();
  if (fromColo) covered.add(fromColo);
  return covered;
}

/**
 * Strip flip places already told by a nearby REROUTE. Drop the flip if none remain.
 *
 * @param {Array} items
 */
export function suppressFlipsExplainedByReroute(items) {
  const list = items || [];
  const rrs = list.filter((i) => i?.kind === 'reroute');
  if (!rrs.length) return list;

  const out = [];
  for (const item of list) {
    if (item?.kind !== 'steal' && item?.kind !== 'take') {
      out.push(item);
      continue;
    }
    let places = (item.ids?.length ? item.ids : [item.id]).filter(Boolean);
    for (const rr of rrs) {
      if (!Number.isFinite(item.time_ms) || !Number.isFinite(rr.time_ms)) continue;
      if (Math.abs(item.time_ms - rr.time_ms) > REROUTE_FLIP_SLACK_MS) continue;
      const covered = placesCoveredByReroute(rr);
      places = places.filter((p) => !covered.has(p));
    }
    if (!places.length) continue;
    out.push({
      ...item,
      id: places[0],
      ids: places,
      key: `flip:${item.from || ''}:${item.to}:${item.time_ms}:${places.join(',')}`,
    });
  }
  return out;
}

function boardKey(geo, time) {
  return `${geo}:${time}`;
}

/**
 * Place code for a recents row under the active grain (fallback colo → region → country).
 * @param {{ country?: string, region?: string, colo?: string }} row
 * @param {'country'|'region'|'colo'} geo
 */
export function placeForGrain(row, geo) {
  if (!row) return '';
  if (geo === 'atlas') return atlasPlaceForClaim(row);
  const preferred = row[geo];
  if (preferred) return preferred;
  return row.colo || row.region || row.country || '';
}

/**
 * Snapshot recents are global — always keep them in the feed across grain switches.
 * Display place follows the active grain; React key stays stable.
 *
 * @param {Array<{ name?: string, country?: string, region?: string, colo?: string, time_ms?: number }>} recents
 * @param {'country'|'region'|'colo'} geo
 */
export function claimOverlayKey(row) {
  return `claim:${row?.name}:${row?.time_ms}`;
}

/**
 * Drop overlay rows that current recents already contain.
 * Keep unscored live claims across a Dallas tick that has not ingested them yet.
 */
export function retainUnscoredOverlay(overlay, recents) {
  const seen = new Set((recents || []).map((row) => claimOverlayKey(row)));
  return (overlay || []).filter((row) => !seen.has(claimOverlayKey(row)));
}

/** Overlay rows win; recents fill in without duplicating `claim:${name}:${time_ms}`. */
export function mergeClaimOverlay(overlay, recents) {
  const seen = new Set();
  const out = [];
  for (const row of [...(overlay || []), ...(recents || [])]) {
    if (!row?.name || !Number.isFinite(Number(row.time_ms))) continue;
    const key = claimOverlayKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
  }
  return out;
}

export function prependClaimOverlay(overlay, row) {
  const key = claimOverlayKey(row);
  return [row, ...(overlay || []).filter((existing) => claimOverlayKey(existing) !== key)].slice(
    0,
    OVERLAY_CAP,
  );
}

export function claimFeedItems(recents, geo) {
  const items = [];
  for (const row of recents || []) {
    const id = placeForGrain(row, geo);
    const time_ms = Number(row?.time_ms);
    if (!id || !row?.name || !Number.isFinite(time_ms)) continue;
    items.push({
      kind: 'claim',
      id,
      name: row.name,
      country: row.country || '',
      region: row.region || '',
      colo: row.colo || '',
      ip: String(row.ip || '').trim(),
      time_ms,
      // Stable across grain: place label may change, but the claim row must not remount away.
      key: `claim:${row.name}:${time_ms}`,
    });
  }
  return items;
}

/**
 * Compact display IP for the dock feed. IPv4 masked forms stay as-is;
 * IPv6 keeps the first two hextets + `::` (full value via tooltip).
 * @param {string} ip
 */
export function formatFeedIp(ip) {
  const s = String(ip || '').trim();
  if (!s) return '';
  if (!s.includes(':')) return s;
  const head = s.replace(/::.*$/, '').split(':').filter(Boolean);
  if (head.length >= 2) return `${head[0]}:${head[1]}::`;
  if (head.length === 1) return `${head[0]}::`;
  return s;
}

/** Compact UTC clock: HHMMZ (fixed width; seconds add little in the dock). */
export function formatFeedClock(timeMs) {
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) return '————Z';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}${mm}Z`;
}

/** Full UTC stamp for feed clock hover (`title`): `YYYY-MM-DD HH:MM:SSZ`. */
export function formatFeedTimestamp(timeMs) {
  const d = new Date(timeMs);
  if (Number.isNaN(d.getTime())) return '';
  const yyyy = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mo}-${dd} ${hh}:${mm}:${ss}Z`;
}

/**
 * Place tokens for a claim line. Skip country when region already encodes it
 * (`US` + `US-UT` → `US-UT`), then colo.
 * @param {{ country?: string, region?: string, colo?: string, id?: string }} item
 * @returns {string[]}
 */
export function claimPlaceTokens(item) {
  const country = String(item?.country || '').trim();
  const region = String(item?.region || '').trim();
  const colo = String(item?.colo || '').trim();
  const out = [];
  const regionCoversCountry =
    region &&
    country &&
    (region === country || region.startsWith(`${country}-`));
  if (country && !regionCoversCountry) out.push(country);
  if (region) out.push(region);
  if (colo && !out.includes(colo)) out.push(colo);
  if (!out.length && item?.id) out.push(String(item.id));
  return out;
}

/** Right-pointing triangle (matches Acklas mark); spaced in callsigns. */
export const FLIP_ARROW = '▶';

/**
 * Middle-truncate an uppercase display name so a distinguishing suffix stays visible
 * (e.g. LOADTEST-48 → LOADTES…48). Used when end-ellipsis would hide the useful part.
 * @param {string} name
 * @param {number} [maxChars=12]
 */
export function middleTruncateName(name, maxChars = 12) {
  const s = String(name || '')
    .trim()
    .toUpperCase();
  if (!s || s.length <= maxChars) return s;
  if (maxChars <= 4) return `${s.slice(0, Math.max(1, maxChars - 1))}…`;
  // Keep a trailing run of digits (loadtest-48 → …48), not the hyphen.
  const numbered = s.match(/^(.*?)(\d+)$/);
  if (numbered && numbered[2].length < maxChars - 2) {
    const suffix = numbered[2];
    const headBudget = maxChars - 1 - suffix.length;
    if (headBudget >= 1) {
      return `${numbered[1].slice(0, headBudget)}…${suffix}`;
    }
  }
  const budget = maxChars - 1;
  const tail = Math.min(4, Math.max(2, Math.floor(budget / 3)));
  const head = budget - tail;
  return `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/**
 * Flip callsign body: `KYLE ▶ SEAN` (old → new) or `SEAN` (take / first hold).
 * @param {{ to?: string, from?: string|null }} item
 */
export function formatFlipCallsign(item) {
  const to = String(item?.to || '').trim().toUpperCase();
  const from = String(item?.from || '').trim().toUpperCase();
  if (!to) return '';
  if (from) return `${from} ${FLIP_ARROW} ${to}`;
  return to;
}

/**
 * Accumulate flip events per grain×window. Switching grain/window does not wipe
 * other boards' flip history — returns the list for the active board only.
 *
 * @param {{
 *   prevRef: { current: null | { geo: string, time: string, rows: Array } },
 *   flipsRef: { current: Record<string, Array> },
 *   rows: Array,
 *   geo: string,
 *   time: string,
 *   time_ms: number,
 * }} args
 */
export function accumulateFlips({ prevRef, flipsRef, rows, geo, time, time_ms }) {
  if (!flipsRef.current || Array.isArray(flipsRef.current)) {
    flipsRef.current = {};
  }
  const key = boardKey(geo, time);
  const prev = prevRef.current;
  let boardFlips = flipsRef.current[key] || [];

  if (prev && prev.geo === geo && prev.time === time && Number.isFinite(time_ms)) {
    // Skip empty→populated baseline (first real snapshot) so the feed isn't
    // flooded with synthetic "take" events for the whole choropleth.
    const hadWinners = winnerMap(prev.rows).size > 0;
    if (hadWinners) {
      const fresh = diffScoreRows(prev.rows, rows, { time_ms, grain: geo });
      if (fresh.length) {
        boardFlips = [...fresh, ...boardFlips].slice(0, FEED_CAP);
        flipsRef.current[key] = boardFlips;
      }
    }
  }

  prevRef.current = { geo, time, rows };
  return boardFlips;
}

/** FE view `time` → snapshot flip `window`. */
export const TIME_TO_FEED_WINDOW = {
  hourly: 'hour',
  daily: 'day',
  weekly: 'week',
  monthly: 'month',
  'all-time': 'all_time',
};

/**
 * @param {string} time
 * @returns {string}
 */
export function feedWindowForTime(time) {
  return TIME_TO_FEED_WINDOW[time] || TIME_TO_FEED_WINDOW.monthly;
}

/**
 * Map CDN snapshot events[] into feed rows.
 * Flips are coalesced by from→to×time_ms (unique places, no window spam).
 *
 * When `board` is set (chart dock), keep only flips for that grain×window and
 * reroutes on colo grain — so Recent matches Holders / the visible map.
 * Entity feeds omit `board` and keep the unfiltered stream.
 *
 * @param {Array} events
 * @param {{ geo?: string, time?: string } | null} [board]
 */
export function eventFeedItems(events, board = null) {
  const geo = board?.geo ? String(board.geo) : '';
  const window = board?.time ? feedWindowForTime(board.time) : '';
  const filterBoard = Boolean(geo && window);

  const raw = [];
  for (const ev of events || []) {
    const time_ms = Number(ev?.time_ms);
    if (!Number.isFinite(time_ms)) continue;
    if (ev.kind === 'flip') {
      if (filterBoard) {
        if (String(ev.window || '') !== window) continue;
        const ttype = String(ev.ttype || '');
        if (geo === 'atlas') {
          if (!isAtlasFlip(ttype, ev.id)) continue;
        } else if (ttype !== geo) {
          continue;
        }
      }
      const id = String(ev.id || '').trim();
      const to = String(ev.to || '').trim();
      if (!id || !to) continue;
      const from = String(ev.from || '').trim() || null;
      raw.push({
        kind: 'steal',
        id,
        from,
        to,
        time_ms,
        grain: ev.ttype || '',
      });
      continue;
    }
    if (ev.kind === 'reroute') {
      // Reroutes are colo moves; hide on country/region/atlas boards.
      if (filterBoard && geo !== 'colo') continue;
      const name = String(ev.name || '').trim();
      const fromColo = String(ev.from_colo || '').trim();
      const toColo = String(ev.to_colo || '').trim();
      if (!name || !fromColo || !toColo) continue;
      raw.push({
        kind: 'reroute',
        id: toColo,
        name,
        from_colo: fromColo,
        to_colo: toColo,
        country: ev.country || '',
        region: ev.region || '',
        colo: ev.colo || toColo,
        ip: String(ev.ip || '').trim(),
        time_ms,
        key: `reroute:${name}:${fromColo}:${toColo}:${time_ms}`,
      });
    }
  }
  return suppressFlipsExplainedByReroute(coalesceFlipItems(raw));
}

/**
 * Merge claim + flip/reroute items, newest first, capped.
 * Coalesces flip rows so local (v1) diffs match CDN collapse behavior.
 * @param {Array} claimItems
 * @param {Array} eventItems
 */
export function mergeFeed(claimItems, eventItems) {
  const extras = coalesceFlipItems(eventItems || []).map((e) => ({
    ...e,
    key:
      e.key ||
      (e.kind === 'reroute'
        ? `reroute:${e.name}:${e.from_colo}:${e.to_colo}:${e.time_ms}`
        : `flip:${e.from || ''}:${e.to}:${e.time_ms}`),
  }));
  return [...(claimItems || []), ...extras]
    .sort((a, b) => b.time_ms - a.time_ms)
    .slice(0, FEED_CAP);
}

/**
 * Whether a merged feed item involves this claim name (entity user page).
 * @param {{ kind?: string, name?: string, from?: string|null, to?: string }} item
 * @param {string} name
 */
export function feedItemInvolvesName(item, name) {
  const n = String(name || '').trim();
  if (!n || !item) return false;
  if (item.kind === 'claim' || item.kind === 'reroute') {
    return String(item.name || '').trim() === n;
  }
  if (item.kind === 'steal' || item.kind === 'take') {
    return String(item.from || '').trim() === n || String(item.to || '').trim() === n;
  }
  return false;
}

/**
 * Whether a merged feed item touches this territory id (entity territory page).
 * @param {{
 *   kind?: string,
 *   id?: string,
 *   ids?: string[],
 *   country?: string,
 *   region?: string,
 *   colo?: string,
 *   from_colo?: string,
 *   to_colo?: string,
 * }} item
 * @param {string} territoryId
 */
export function feedItemInvolvesTerritory(item, territoryId) {
  const id = String(territoryId || '').trim();
  if (!id || !item) return false;
  if (item.kind === 'steal' || item.kind === 'take') {
    const places = (item.ids?.length ? item.ids : [item.id]).filter(Boolean);
    return places.some((p) => String(p) === id);
  }
  if (item.kind === 'reroute') {
    return (
      String(item.from_colo || '') === id ||
      String(item.to_colo || '') === id ||
      String(item.country || '') === id ||
      String(item.region || '') === id ||
      String(item.colo || '') === id
    );
  }
  return (
    String(item.country || '') === id ||
    String(item.region || '') === id ||
    String(item.colo || '') === id ||
    String(item.id || '') === id
  );
}

/** Holder margin under this fraction of their IP count → contested. */
export const CONTESTED_MARGIN_RATIO = 0.05;

/**
 * Contested when #1 and margin vs #2 is under 5% of the holder's count.
 * @param {{ rank?: number, count?: number, margin?: number|null }} row
 */
export function isContestedHold(row) {
  if (!row || Number(row.rank) !== 1) return false;
  const count = Number(row.count);
  const margin = Number(row.margin);
  if (!Number.isFinite(count) || count <= 0 || !Number.isFinite(margin)) return false;
  return margin < count * CONTESTED_MARGIN_RATIO;
}

/**
 * Sort holdings thinnest |margin| first when margin exists.
 * @param {Array<{ margin?: number|null, rank?: number, territory?: string }>} rows
 */
export function sortHoldingsByMargin(rows) {
  return [...(rows || [])].sort((a, b) => {
    const aHas = typeof a?.margin === 'number' && Number.isFinite(a.margin);
    const bHas = typeof b?.margin === 'number' && Number.isFinite(b.margin);
    if (aHas && bHas) {
      const d = Math.abs(a.margin) - Math.abs(b.margin);
      if (d !== 0) return d;
    } else if (aHas !== bHas) {
      return aHas ? -1 : 1;
    }
    const ra = Number(a?.rank) || 0;
    const rb = Number(b?.rank) || 0;
    if (ra !== rb) return ra - rb;
    return String(a?.territory || '').localeCompare(String(b?.territory || ''));
  });
}

export { FEED_CAP, OVERLAY_CAP, boardKey };
