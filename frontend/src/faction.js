/**
 * Stable per-name faction kit.
 * Unsigned djb2-ish over raw claim names (never lower-cased).
 *
 * Kit: fill × stroke (stroke ≠ fill) × hatch (even across 5 patterns) + monogram.
 * Fill index 0..11 → --f1..--f12. Do not change the fill hash without a palette version bump.
 */

export const HATCH_PATTERNS = ['solid', 'slash', 'backslash', 'cross', 'dots'];

/** Featured choropleth stroke weight: thicker than fog so stroke carries identity. */
export const FEATURED_STROKE_WEIGHT = 1.8;

/** @returns {number} unsigned 32-bit name hash */
export function nameHash(name) {
  const s = String(name);
  let x = 0;
  for (let i = 0; i < s.length; i++) {
    x = (x * 31 + s.charCodeAt(i)) >>> 0;
  }
  return x;
}

/** Fill palette index 0..11. Frozen vectors — tests lock alice/bob/quartzlobe/Alice. */
export function namePaletteIndex(name) {
  return nameHash(name) % 12;
}

/**
 * Stroke palette index 0..11, always ≠ fill.
 * Multiplicative mix (≠ hatch constant) so sequential names don't share one border color.
 * Fill stays `nameHash % 12` — locked identity vectors.
 */
export function strokePaletteIndex(name) {
  const fi = namePaletteIndex(name);
  const h = nameHash(name);
  let si = (Math.imul(h, 0xc2b2ae35) >>> 0) % 12;
  if (si === fi) si = (si + 1 + ((Math.imul(h, 0x27d4eb2d) >>> 0) % 11)) % 12;
  return si;
}

/**
 * Hatch index 0..4 from well-mixed bits (Knuth multiplicative).
 * Constant differs from stroke so hatch/stroke stay independent axes.
 */
function hatchIndex(name) {
  return (Math.imul(nameHash(name), 0x9e3779b1) >>> 0) % HATCH_PATTERNS.length;
}

/** Hatch pattern — even across solid / slash / backslash / cross / dots. */
export function hatchPattern(name) {
  return HATCH_PATTERNS[hatchIndex(name)];
}

/** 2-letter monogram for chrome marks (CFB-style scan). */
export function factionMonogram(name) {
  const s = String(name).trim();
  const parts = s
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  const alnum = s.replace(/[^a-zA-Z0-9]/g, '');
  if (alnum.length >= 3 && /\d/.test(alnum)) {
    return (alnum[0] + alnum.match(/\d/)[0]).toUpperCase();
  }
  return (alnum.slice(0, 2) || '??').toUpperCase();
}

/** CSS custom-property name for a claim name's fill slot, e.g. '--f1'. */
export function factionVar(name) {
  return '--f' + (namePaletteIndex(name) + 1);
}

/** CSS custom-property name for stroke slot (≠ fill). */
export function strokeVar(name) {
  return '--f' + (strokePaletteIndex(name) + 1);
}

/**
 * Full faction kit for a name.
 * @returns {{ fillVar: string, strokeVar: string, pattern: string, monogram: string }}
 */
export function factionKit(name) {
  return {
    fillVar: factionVar(name),
    strokeVar: strokeVar(name),
    pattern: hatchPattern(name),
    monogram: factionMonogram(name),
  };
}

/**
 * Top-N holder names for the current view (featured get saturated map color; others --fo).
 * `rows` is already rank-ordered; we take the first n names as-is.
 * Chrome (dock / feed / receipt / faction page) always uses the full kit — not --fo.
 */
export function featuredSet(rows, n = 8) {
  return new Set((rows ?? []).slice(0, n).map((row) => row.name));
}

/** Banner/label ink on a faction fill. Gold (--f4), lime (--f11), and --fo are light. */
export function bannerTextColor(cssVar) {
  return cssVar === '--f4' || cssVar === '--f11' || cssVar === '--fo' ? '#000' : '#fff';
}
