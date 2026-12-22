/**
 * Stable paint / banner helpers so snapshot polls that don't change holders
 * don't rebuild MapLibre feature-state or HTML markers.
 */

/** Fields that drive choropleth + edge stroke feature-state. */
const PAINT_KEYS = [
  'claimant',
  'fill',
  'fill_opacity',
  'stroke',
  'stroke_width',
  'has_hatch',
  'hatch_image',
];

/**
 * @param {Record<string, unknown>|null|undefined} a
 * @param {Record<string, unknown>|null|undefined} b
 */
export function paintEntryEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  for (const k of PAINT_KEYS) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/**
 * @param {Record<string, Record<string, unknown>>} prev
 * @param {Record<string, Record<string, unknown>>} next
 */
export function paintByIdEqual(prev, next) {
  if (prev === next) return true;
  if (!prev || !next) return false;
  const prevKeys = Object.keys(prev);
  const nextKeys = Object.keys(next);
  if (prevKeys.length !== nextKeys.length) return false;
  for (const id of nextKeys) {
    if (!paintEntryEqual(prev[id], next[id])) return false;
  }
  return true;
}

/**
 * Reuse `prev` reference when paint content is unchanged.
 * @template {Record<string, Record<string, unknown>>} T
 * @param {T} prev
 * @param {T} next
 * @returns {T}
 */
export function reusePaintById(prev, next) {
  return paintByIdEqual(prev, next) ? prev : next;
}

/**
 * Compact signature for hatch match expressions.
 * @param {Record<string, { has_hatch?: boolean, hatch_image?: string }>} paintById
 */
export function hatchPaintSignature(paintById) {
  const parts = [];
  for (const [id, p] of Object.entries(paintById || {})) {
    if (p?.has_hatch && p.hatch_image) parts.push(`${id}:${p.hatch_image}`);
  }
  parts.sort();
  return parts.join('|');
}

/**
 * Colo pin content: code → claimant (empty string if unclaimed).
 * @param {Array<{ properties?: { colo?: string, claimant?: string } }>} features
 */
export function coloBannerSignature(features) {
  const parts = [];
  for (const f of features || []) {
    const p = f?.properties || {};
    const code = p.colo;
    if (!code) continue;
    parts.push(`${code}:${p.claimant || ''}`);
  }
  parts.sort();
  return parts.join('|');
}

/**
 * @param {Record<string, unknown>} a
 * @param {Record<string, unknown>} b
 */
export function edgeStateEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.mode === b.mode &&
    a.left_stroke === b.left_stroke &&
    a.right_stroke === b.right_stroke &&
    a.single_stroke === b.single_stroke &&
    a.left_claimed === b.left_claimed &&
    a.right_claimed === b.right_claimed
  );
}
