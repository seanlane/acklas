/**
 * Empire kit fill/stroke hex for Worker SVG (mirrors frontend/src/faction.js + tokens.css).
 * Web-safe: no external fonts or remote assets.
 */

/** Matches frontend/src/tokens.css */
export const PAPER = '#fbf9f2';
export const INK = '#000000';
export const MUTED = '#5d5a4c';
export const HAIR = '#c9c5b6';
export const HOT = '#b8621b';

export const HATCH_PATTERNS = [
	'solid',
	'slash',
	'backslash',
	'cross',
	'dots',
] as const;

export type HatchPattern = (typeof HATCH_PATTERNS)[number];

export const FACTION_HEX = [
	'#c0392b',
	'#2e64c8',
	'#2e8b45',
	'#d9a520',
	'#7b3fa0',
	'#0f766e',
	'#e0731d',
	'#d6479a',
	'#4a6741',
	'#3949ab',
	'#8fae1b',
	'#6d4c41',
] as const;

/** Unsigned djb2-ish over raw claim names (never lower-cased). */
export function nameHash(name: string): number {
	const s = String(name);
	let x = 0;
	for (let i = 0; i < s.length; i++) {
		x = (x * 31 + s.charCodeAt(i)) >>> 0;
	}
	return x;
}

export function namePaletteIndex(name: string): number {
	return nameHash(name) % 12;
}

export function strokePaletteIndex(name: string): number {
	const fi = namePaletteIndex(name);
	const h = nameHash(name);
	let si = (Math.imul(h, 0xc2b2ae35) >>> 0) % 12;
	if (si === fi) si = (si + 1 + ((Math.imul(h, 0x27d4eb2d) >>> 0) % 11)) % 12;
	return si;
}

export function kitColors(name: string): { fill: string; stroke: string } {
	return {
		fill: FACTION_HEX[namePaletteIndex(name)],
		stroke: FACTION_HEX[strokePaletteIndex(name)],
	};
}

/** Hatch index 0..4 — constant matches frontend faction.js. */
export function hatchPattern(name: string): HatchPattern {
	const idx =
		(Math.imul(nameHash(name), 0x9e3779b1) >>> 0) % HATCH_PATTERNS.length;
	return HATCH_PATTERNS[idx];
}

/** Banner ink on faction fill (gold + lime are light). */
export function inkOnFill(fillHex: string): '#000000' | '#ffffff' {
	return fillHex === '#d9a520' || fillHex === '#8fae1b' ? '#000000' : '#ffffff';
}

/** Two-letter monogram for swatch chrome (CFB-style scan). */
export function factionMonogram(name: string): string {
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
		return (alnum[0] + alnum.match(/\d/)![0]).toUpperCase();
	}
	return (alnum.slice(0, 2) || '??').toUpperCase();
}
