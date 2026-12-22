/**
 * Normalize flashIds[grain] to a string[].
 * @param {string | string[] | null | undefined} value
 * @returns {string[]}
 */
export function flashIdList(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  return [String(value)];
}

/**
 * Apply flash feature-state for a set of ids (clear prev, set next).
 * Claim uses `flash`; flip uses `flipFlash` so paint can pick amber vs muted red.
 * @param {object} opts
 * @param {import('maplibre-gl').Map} opts.map
 * @param {string} opts.sourceId
 * @param {string} [opts.sourceLayer]
 * @param {string[]} opts.prev
 * @param {string[]} opts.next
 * @param {'claim'|'flip'} [opts.kind]
 */
export function syncFlashFeatureState({
  map,
  sourceId,
  sourceLayer,
  prev,
  next,
  kind = 'claim',
}) {
  const prevSet = new Set((prev || []).map(String));
  const nextSet = new Set((next || []).map(String));
  const flip = kind === 'flip';
  const target = (id) =>
    sourceLayer
      ? { source: sourceId, sourceLayer, id }
      : { source: sourceId, id };

  for (const id of prevSet) {
    if (nextSet.has(id)) continue;
    try {
      map.setFeatureState(target(id), { flash: false, flipFlash: false });
    } catch {
      // ignore
    }
  }
  for (const id of nextSet) {
    try {
      map.setFeatureState(target(id), {
        flash: !flip,
        flipFlash: flip,
      });
    } catch {
      // tile not loaded
    }
  }
}
