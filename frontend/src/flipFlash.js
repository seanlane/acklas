import { isAtlasFlip } from './atlasCountries';
import { feedWindowForTime } from './chartFeed';

/** Max simultaneous flip flashes per snapshot. */
export const FLIP_FLASH_MAX = 5;

/**
 * Stable key for a flip event so we only flash each once.
 * @param {{ time_ms?: number, id?: string, ttype?: string, window?: string, to?: string }} ev
 */
export function flipEventKey(ev) {
  return [
    ev?.time_ms ?? '',
    ev?.ttype ?? '',
    ev?.window ?? '',
    ev?.id ?? '',
    ev?.to ?? '',
  ].join('|');
}

/**
 * New flip territory ids for the active board, excluding already-seen keys.
 * @param {object} opts
 * @param {Array} opts.events snapshot/live events
 * @param {string} opts.geo grain
 * @param {string} opts.time window filter (hourly/daily/…)
 * @param {Set<string>} opts.seenKeys
 * @returns {{ keys: string[], ids: string[] }}
 */
export function collectNewBoardFlips({ events, geo, time, seenKeys }) {
  const window = feedWindowForTime(time);
  const keys = [];
  const ids = [];
  const idSeen = new Set();
  for (const ev of events || []) {
    if (ev?.kind !== 'flip') continue;
    if (String(ev.window || '') !== window) continue;
    const ttype = String(ev.ttype || '');
    const id = String(ev.id || '').trim();
    if (geo === 'atlas') {
      if (!isAtlasFlip(ttype, id)) continue;
    } else if (ttype !== String(geo || '')) {
      continue;
    }
    if (!id) continue;
    const key = flipEventKey(ev);
    if (seenKeys?.has(key)) continue;
    keys.push(key);
    if (!idSeen.has(id)) {
      idSeen.add(id);
      ids.push(id);
    }
  }
  return { keys, ids };
}

/**
 * Prefer ids currently in the viewport; fall back to head of list. Cap at max.
 * @param {string[]} ids
 * @param {Set<string>|null|undefined} viewportIds
 * @param {number} [max]
 */
export function pickFlipFlashIds(ids, viewportIds, max = FLIP_FLASH_MAX) {
  const list = Array.isArray(ids) ? ids.filter(Boolean) : [];
  if (!list.length) return [];
  const inView = [];
  const rest = [];
  for (const id of list) {
    if (viewportIds && viewportIds.has(String(id))) inView.push(id);
    else rest.push(id);
  }
  return [...inView, ...rest].slice(0, Math.max(0, max));
}

/**
 * @returns {boolean}
 */
export function shouldSkipFlipFlash({ hidden, isFirstSnapshot }) {
  if (isFirstSnapshot) return true;
  if (hidden) return true;
  return false;
}

/**
 * @returns {boolean}
 */
export function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}
