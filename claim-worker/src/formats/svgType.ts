/**
 * Outline Jost / IBM Plex Sans Condensed to SVG paths.
 * GitHub camo cannot load webfonts; paths keep badge.svg self-contained.
 */

import { parse, type Font } from 'opentype.js';
import { HOT, INK } from '../kitColor';
import {
	JOST_BOLD_B64,
	PLEX_COND_BOLD_B64,
	PLEX_COND_SEMIBOLD_B64,
} from './fontBytes';

export type BadgeFace = 'jost' | 'plex' | 'plexBold';

let jost: Font | null = null;
let plex: Font | null = null;
let plexBold: Font | null = null;

function decodeB64(b64: string): ArrayBuffer {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out.buffer;
}

function face(kind: BadgeFace): Font {
	if (kind === 'jost') {
		jost ??= parse(decodeB64(JOST_BOLD_B64));
		return jost;
	}
	if (kind === 'plexBold') {
		plexBold ??= parse(decodeB64(PLEX_COND_BOLD_B64));
		return plexBold;
	}
	plex ??= parse(decodeB64(PLEX_COND_SEMIBOLD_B64));
	return plex;
}

function safeText(font: Font, text: string): string {
	let out = '';
	for (const ch of String(text)) {
		out += font.hasChar(ch) ? ch : '?';
	}
	return out;
}

/** Advance width in px, including optional em tracking. */
export function measureBadgeText(
	text: string,
	size: number,
	kind: BadgeFace,
	tracking = 0,
): number {
	const font = face(kind);
	return font.getAdvanceWidth(safeText(font, text), size, {
		kerning: true,
		letterSpacing: tracking,
	});
}

/** Filled path for a text run. `y` is the baseline. */
export function svgTextPath(
	text: string,
	x: number,
	baselineY: number,
	size: number,
	fill: string,
	kind: BadgeFace,
	tracking = 0,
): string {
	const font = face(kind);
	const path = font.getPath(safeText(font, text), x, baselineY, size, {
		kerning: true,
		letterSpacing: tracking,
	});
	const d = path.toPathData(2);
	if (!d) return '';
	return `<path d="${d}" fill="${fill}"/>`;
}

/**
 * `ACKL▲S` wordmark in Jost Bold.
 * Returns markup plus the painted width so badges can size the left panel.
 */
export function svgWordmarkPaths(
	x: number,
	baselineY: number,
	fontSize = 10,
): { markup: string; width: number } {
	const tracking = 0.08;
	const acklW = measureBadgeText('ACKL', fontSize, 'jost', tracking);
	const sW = measureBadgeText('S', fontSize, 'jost', tracking);
	const triW = fontSize * 0.78;
	const triH = fontSize * 0.7;
	const gap = fontSize * 0.08;
	const tx = x + acklW + gap;
	const sX = tx + triW + gap;
	const pts = `${(tx + triW / 2).toFixed(2)},${(baselineY - triH).toFixed(2)} ${(tx + triW).toFixed(2)},${baselineY.toFixed(2)} ${tx.toFixed(2)},${baselineY.toFixed(2)}`;
	const markup =
		svgTextPath('ACKL', x, baselineY, fontSize, INK, 'jost', tracking) +
		`<polygon points="${pts}" fill="${HOT}"/>` +
		svgTextPath('S', sX, baselineY, fontSize, INK, 'jost', tracking);
	return { markup, width: sX + sW - x };
}
