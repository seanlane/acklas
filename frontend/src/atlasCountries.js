/**
 * Atlas chart grain (geo=atlas): countries whose admin-1 regions appear on the board.
 * Must stay identical to api/claims/atlas_countries.json (parity-tested).
 */

export const ATLAS_REGION_COUNTRY_LIST = [
  'AR',
  'AU',
  'BR',
  'CA',
  'CN',
  'ID',
  'IN',
  'MX',
  'PK',
  'RU',
  'US',
  'ZA',
];

export const ATLAS_REGION_COUNTRIES = new Set(ATLAS_REGION_COUNTRY_LIST);

/** Country code for a region id (`US-CA` → `US`) or bare country (`GT` → `GT`). */
export function countryPrefix(id) {
  const s = String(id || '').trim();
  if (!s) return '';
  const i = s.indexOf('-');
  return i === -1 ? s : s.slice(0, i);
}

/**
 * Whether a physical (ttype, territory) winner belongs on the Atlas board.
 * Mirrors claims.AtlasIncludes / isAtlasFlip.
 * @param {string} ttype colo|region|country
 * @param {string} id territory code
 */
export function atlasIncludes(ttype, id) {
  const t = String(ttype || '');
  const code = String(id || '').trim();
  if (!code) return false;
  if (t === 'region') return ATLAS_REGION_COUNTRIES.has(countryPrefix(code));
  if (t === 'country') return !ATLAS_REGION_COUNTRIES.has(code);
  return false;
}

/** Flip-event helper; same predicate as atlasIncludes. */
export function isAtlasFlip(ttype, id) {
  return atlasIncludes(ttype, id);
}

/**
 * Client-side Atlas dock rows when the CDN/API snapshot omits scores.*.atlas
 * (API not yet deployed with rollup). Mirrors api/scores.rollupWinners atlas branch
 * as closely as rolled region/country rows allow: held counts are exact; ip_count
 * splits each physical row's total evenly across its territories.
 *
 * @param {Array<{ name?: string, territories?: string, ip_count?: number, latest?: number }>|null|undefined} regionRows
 * @param {Array<{ name?: string, territories?: string, ip_count?: number, latest?: number }>|null|undefined} countryRows
 * @returns {Array<{ name: string, territories: string, ip_count: number, latest: number, score: number }>}
 */
export function synthesizeAtlasScores(regionRows, countryRows) {
  /** @type {Map<string, { territories: string[], ipCount: number, latest: number, score: number }>} */
  const byName = new Map();

  const accumulate = (name, territory, ipShare, latest) => {
    let a = byName.get(name);
    if (!a) {
      a = { territories: [], ipCount: 0, latest: 0, score: 0 };
      byName.set(name, a);
    }
    a.territories.push(territory);
    a.ipCount += ipShare;
    if (latest > a.latest) a.latest = latest;
    a.score += 1;
  };

  const ingest = (ttype, rows) => {
    for (const row of rows || []) {
      const name = row?.name;
      if (!name) continue;
      const codes = String(row.territories || '')
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      if (!codes.length) continue;
      const ip = Number(row.ip_count) || 0;
      const latest = Number(row.latest) || 0;
      const share = ip / codes.length;
      for (const code of codes) {
        if (!atlasIncludes(ttype, code)) continue;
        accumulate(name, code, share, latest);
      }
    }
  };

  ingest('region', regionRows);
  ingest('country', countryRows);

  const out = [];
  for (const [name, a] of byName) {
    a.territories.sort();
    out.push({
      name,
      territories: a.territories.join(','),
      ip_count: Math.round(a.ipCount),
      latest: a.latest,
      score: a.score,
    });
  }
  out.sort((a, b) => {
    if (a.score !== b.score) return b.score - a.score;
    if (a.ip_count !== b.ip_count) return b.ip_count - a.ip_count;
    if (a.latest !== b.latest) return b.latest - a.latest;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return out;
}

/**
 * Faction /user ranks rows that belong on the Atlas board.
 * Atlas is not a SQLite ttype — filter physical country+region placements.
 * @param {Array<{ ttype?: string, territory?: string }>|null|undefined} rows
 * @returns {Array<{ ttype: string, territory: string }>}
 */
export function synthesizeAtlasRankRows(rows) {
  const out = [];
  for (const row of rows || []) {
    const ttype = String(row?.ttype || '');
    const territory = String(row?.territory || '').trim();
    if (!atlasIncludes(ttype, territory)) continue;
    out.push({ ...row, ttype: 'atlas', territory });
  }
  return out;
}

/**
 * Place id for a claim/recents row under Atlas grain.
 * @param {{ country?: string, region?: string, colo?: string }} row
 */
export function atlasPlaceForClaim(row) {
  if (!row) return '';
  const cc = String(row.country || '').trim();
  if (cc && ATLAS_REGION_COUNTRIES.has(cc)) {
    return String(row.region || '').trim() || cc;
  }
  return cc || String(row.region || '').trim() || String(row.colo || '').trim() || '';
}
