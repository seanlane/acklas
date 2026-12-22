/**
 * Retired territory codes the claim producers still emit, mapped to the code our geometry uses.
 *
 * Three vocabularies drift apart here: what Cloudflare reports, what ISO 3166-2 currently defines,
 * and what the Overture-derived asset draws. A claim under a retired code has no polygon and renders
 * as "Unknown or unavailable territory", so the code is aliased at two points — snapshot ingest
 * (`adaptSnapshot`) and the territory page — rather than the claims being rewritten.
 *
 * Every mapping below is justified by subdivision name and dated source, so it can be checked
 * without a gazetteer. Verify with `make audit-coverage`, which counts codes that cannot be drawn.
 */

/**
 * Region codes only; no country or colo aliases are known. Values must exist in
 * `frontend/public/simplified-regions-extended.geojson`.
 */
export const RETIRED_REGION_CODES = {
  /*
   * ISO reissued all 22 Guatemalan departments from alpha to numeric codes on 2021-11-25, per the
   * ISO Online Browsing Platform (`GT-AV to GT-16, … GT-GU to GT-01, GT-IZ to GT-18, GT-JA to
   * GT-21, GT-QZ to GT-09`). Cloudflare still emits the retired alpha codes; the asset holds the
   * current numeric ones, and its own primary_name for each target confirms the department.
   */
  'GT-AV': 'GT-16', // Alta Verapaz
  'GT-GU': 'GT-01', // Guatemala (asset: "Departamento de Guatemala")
  'GT-IZ': 'GT-18', // Izabal
  'GT-JA': 'GT-21', // Jalapa
  'GT-QZ': 'GT-09', // Quetzaltenango

  /*
   * Akershus. ISO deleted NO-02 on 2020-11-24, folding it into the new NO-30 Viken. Norway reversed
   * that merger in 2024 and the asset carries the result — NO-31 Østfold, NO-32 Akershus, NO-33
   * Buskerud, and no NO-30 at all — so the geometry covering the retired NO-02 is NO-32.
   *
   * Worth knowing: ISO has not adopted the reversal. Its current list still ends at NO-30 Viken and
   * defines no Akershus, so this maps to Norway's administrative reality (which is what Overture
   * follows) rather than to ISO. The 2024 county is not a pixel-exact restoration of the pre-2020
   * one either; municipality-level margins differ, which is acceptable for drawing a claim.
   */
  'NO-02': 'NO-32',
};

// Atlas units reuse region aliases for codes containing '-' (US-CA, GT-01, …).
const BY_DIMENSION = {
  region: RETIRED_REGION_CODES,
  country: {},
  colo: {},
  atlas: RETIRED_REGION_CODES,
};

/** canonical code -> the retired codes that resolve to it. */
const REVERSE_BY_DIMENSION = Object.fromEntries(
  Object.entries(BY_DIMENSION).map(([dimension, table]) => {
    const reverse = {};
    for (const [retired, canonical] of Object.entries(table)) {
      (reverse[canonical] ??= []).push(retired);
    }
    return [dimension, reverse];
  }),
);

/** The code the asset draws, given any code a producer might emit. */
export function canonicalTerritory(dimension, code) {
  return BY_DIMENSION[dimension]?.[code] ?? code;
}

/**
 * The code the scoring engine holds claims under, given a code from a URL or a rendered feature.
 * Inverse of `canonicalTerritory`, for score lookups keyed by the producers' vocabulary.
 *
 * Safe as a 1:1 inverse only while no canonical target is independently claimed — verified against
 * the live snapshot: of the six targets, none appears in the scored region codes. If a producer ever
 * emits both spellings, scores for the two codes have to be summed instead of one replacing
 * the other.
 */
export function engineTerritory(dimension, code) {
  const retired = REVERSE_BY_DIMENSION[dimension]?.[code];
  return retired?.length === 1 ? retired[0] : code;
}

/** Canonicalize a snapshot row's comma-joined territory list, preserving order and duplicates. */
export function canonicalTerritoryList(dimension, territories) {
  const table = BY_DIMENSION[dimension];
  const raw = String(territories ?? '');
  if (!table || raw === '') return raw;
  /* Rewrite only when a retired code is actually present, so untouched rows keep identity. */
  if (!Object.keys(table).some((retired) => raw.includes(retired))) return raw;
  return raw
    .split(',')
    .map((code) => table[code] ?? code)
    .join(',');
}

/** Retired codes that resolve to `code`, for consumers that index geometry by every known spelling. */
export function retiredCodesFor(dimension, code) {
  return REVERSE_BY_DIMENSION[dimension]?.[code] ?? [];
}
