import { flashIdList } from './flashIdsUtil';

/**
 * Territory ids currently flashing for a board grain.
 * @param {null | Record<string, string | string[]>} flashIds
 * @param {string} grain
 * @returns {Set<string>}
 */
export function flashingTerritoryIds(flashIds, grain) {
  if (!flashIds || !grain) return new Set();
  return new Set(flashIdList(flashIds[grain]));
}

/**
 * Whether a Recent feed row should light up with the map flip flash.
 * Only flip/steal/take rows; claim/reroute stay quiet.
 * @param {{ kind?: string, id?: string, ids?: string[] }} item
 * @param {Set<string>} flashingIds
 * @param {'claim'|'flip'|string} [flashKind]
 */
export function feedItemMatchesFlash(item, flashingIds, flashKind = 'flip') {
  if (flashKind !== 'flip') return false;
  if (!item || !flashingIds || flashingIds.size === 0) return false;
  if (item.kind !== 'steal' && item.kind !== 'take') return false;
  const places = item.ids?.length ? item.ids : item.id != null ? [item.id] : [];
  for (const p of places) {
    if (p != null && flashingIds.has(String(p))) return true;
  }
  return false;
}
