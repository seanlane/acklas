import { countryPrefix } from './atlasCountries';

/**
 * Primary hover label for a territory feature. On region + atlas grains, append
 * the ISO country code so admin-1 names are unambiguous (e.g. "California (US)").
 *
 * @param {Record<string, unknown>|null|undefined} props feature properties
 * @param {string} grain colo|region|country|atlas
 */
export function territoryHoverPrimary(props, grain) {
  const p = props || {};
  const primary = String(p.primary_name || p.name || p[grain] || '');
  if (grain !== 'region' && grain !== 'atlas') return primary;

  let cc = String(p.country || '').trim();
  if (!cc) {
    const id = String(p[grain] || p.region || p.atlas || '').trim();
    cc = countryPrefix(id);
  }
  if (!cc || !primary) return primary;
  if (primary.includes(`(${cc})`)) return primary;
  return `${primary} (${cc})`;
}
