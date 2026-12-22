/**
 * Faction / fog tokens as hex for MapLibre paint (no CSS vars in GL).
 * Keep in lockstep with tokens.css.
 */
import { hatchImageId, HATCH_NONE_ID } from './hatchSprites';

export const FACTION_HEX = {
  '--f1': '#c0392b',
  '--f2': '#2e64c8',
  '--f3': '#2e8b45',
  '--f4': '#d9a520',
  '--f5': '#7b3fa0',
  '--f6': '#0f766e',
  '--f7': '#e0731d',
  '--f8': '#d6479a',
  '--f9': '#4a6741',
  '--f10': '#3949ab',
  '--f11': '#8fae1b',
  '--f12': '#6d4c41',
  '--fo': '#a9a493',
  '--me': '#2e64c8',
  '--fog': '#efece2',
  '--hair': '#c9c5b6',
  '--muted': '#5d5a4c',
  '--paper': '#fbf9f2',
};

const FOG = FACTION_HEX['--fog'];

/** Resolve `var(--f1)`, `--f1`, or a raw hex to a paint color. */
export function resolveColor(value, fallback = FOG) {
  if (value == null || value === '') return fallback;
  const s = String(value).trim();
  if (s.startsWith('var(') && s.endsWith(')')) {
    const name = s.slice(4, -1).trim();
    return FACTION_HEX[name] || fallback;
  }
  if (s.startsWith('--')) return FACTION_HEX[s] || fallback;
  return s;
}

/** Leaflet-ish path style → GeoJSON / feature-state paint props for MapLibre. */
export function paintPropsFromStyle(style = {}) {
  const fillRaw = style.fillColor ?? style.fill;
  const strokeRaw = style.color;
  const fill = resolveColor(fillRaw);
  const pattern = style.pattern || 'solid';
  const hasHatch = pattern !== 'solid';
  return {
    fill,
    fill_opacity: style.fillOpacity ?? 0.85,
    stroke: resolveColor(strokeRaw, '#b7b19c'),
    stroke_width: style.weight ?? 0.6,
    pattern,
    has_hatch: hasHatch,
    hatch_image: hasHatch ? hatchImageId(pattern, fill) : HATCH_NONE_ID,
  };
}
