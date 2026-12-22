/**
 * Shared faction swatch + hatch for Worker raster/SVG (mirrors frontend hatchSprites).
 */

import {
	HAIR,
	type HatchPattern,
	HOT,
	INK,
	MUTED,
	PAPER,
	inkOnFill,
} from '../kitColor';
import { svgWordmarkPaths } from './svgType';

export function hexToRgb(hex: string): [number, number, number] {
	const h = hex.replace('#', '');
	return [
		parseInt(h.slice(0, 2), 16),
		parseInt(h.slice(2, 4), 16),
		parseInt(h.slice(4, 6), 16),
	];
}

function rgbToHex(r: number, g: number, b: number): string {
	const to2 = (v: number) =>
		Math.max(0, Math.min(255, Math.round(v)))
			.toString(16)
			.padStart(2, '0');
	return `#${to2(r)}${to2(g)}${to2(b)}`;
}

/** Blend a faction fill over paper (matches the map 28% fill wash). */
export function tintOverPaperRgb(
	hex: string,
	alpha = 0.28,
): [number, number, number] {
	const [fr, fg, fb] = hexToRgb(hex);
	const [pr, pg, pb] = hexToRgb(PAPER);
	return [
		Math.round(pr + (fr - pr) * alpha),
		Math.round(pg + (fg - pg) * alpha),
		Math.round(pb + (fb - pb) * alpha),
	];
}

export function tintOverPaperHex(hex: string, alpha = 0.28): string {
	const [r, g, b] = tintOverPaperRgb(hex, alpha);
	return rgbToHex(r, g, b);
}

function blendPixel(
	pixels: Uint8Array,
	w: number,
	h: number,
	x: number,
	y: number,
	rgb: [number, number, number],
	a: number,
) {
	if (x < 0 || y < 0 || x >= w || y >= h || a <= 0) return;
	const i = (y * w + x) * 3;
	if (a >= 1) {
		pixels[i] = rgb[0];
		pixels[i + 1] = rgb[1];
		pixels[i + 2] = rgb[2];
		return;
	}
	const inv = 1 - a;
	pixels[i] = Math.round(pixels[i] * inv + rgb[0] * a);
	pixels[i + 1] = Math.round(pixels[i + 1] * inv + rgb[1] * a);
	pixels[i + 2] = Math.round(pixels[i + 2] * inv + rgb[2] * a);
}

function fillRect(
	pixels: Uint8Array,
	w: number,
	h: number,
	x0: number,
	y0: number,
	rw: number,
	rh: number,
	rgb: [number, number, number],
) {
	for (let y = y0; y < y0 + rh; y++) {
		for (let x = x0; x < x0 + rw; x++) {
			blendPixel(pixels, w, h, x, y, rgb, 1);
		}
	}
}

function strokeRect(
	pixels: Uint8Array,
	w: number,
	h: number,
	x0: number,
	y0: number,
	rw: number,
	rh: number,
	rgb: [number, number, number],
	t = 2,
) {
	fillRect(pixels, w, h, x0, y0, rw, t, rgb);
	fillRect(pixels, w, h, x0, y0 + rh - t, rw, t, rgb);
	fillRect(pixels, w, h, x0, y0, t, rh, rgb);
	fillRect(pixels, w, h, x0 + rw - t, y0, t, rh, rgb);
}

/** Anti-aliased hatch tile in faction fill color over paper wash. */
function drawHatchTile(
	pixels: Uint8Array,
	w: number,
	h: number,
	x0: number,
	y0: number,
	rw: number,
	rh: number,
	pattern: HatchPattern,
	ink: [number, number, number],
	step = 16,
	halfWidth = 1.6,
) {
	if (pattern === 'solid') return;
	const invSqrt2 = Math.SQRT1_2;
	for (let y = y0; y < y0 + rh; y++) {
		for (let x = x0; x < x0 + rw; x++) {
			const lx = x - x0;
			const ly = y - y0;
			let alpha = 0;
			if (pattern === 'slash' || pattern === 'backslash') {
				// 45° diagonal bands (slash: / , backslash: \ )
				const u = (pattern === 'slash' ? lx + ly : lx - ly) * invSqrt2;
				const m = ((u % step) + step) % step;
				const d = Math.min(m, step - m);
				alpha = Math.max(0, Math.min(1, halfWidth + 0.6 - d));
			} else if (pattern === 'cross') {
				const u1 = (lx + ly) * invSqrt2;
				const u2 = (lx - ly) * invSqrt2;
				const m1 = ((u1 % step) + step) % step;
				const m2 = ((u2 % step) + step) % step;
				const d = Math.min(Math.min(m1, step - m1), Math.min(m2, step - m2));
				alpha = Math.max(0, Math.min(1, halfWidth * 0.8 + 0.6 - d));
			} else if (pattern === 'dots') {
				const ds = Math.max(10, Math.round(step * 0.75));
				const dx = (((lx % ds) + ds) % ds) - ds * 0.5;
				const dy = (((ly % ds) + ds) % ds) - ds * 0.5;
				const d = Math.hypot(dx, dy);
				alpha = Math.max(0, Math.min(1, 2.4 - d));
			}
			if (alpha > 0) blendPixel(pixels, w, h, x, y, ink, alpha * 0.75);
		}
	}
}

/** Rectangular faction kit swatch: paper-tinted fill wash + fill hatch + stroke border. */
export function drawKitSwatchRect(
	pixels: Uint8Array,
	canvasW: number,
	canvasH: number,
	x: number,
	y: number,
	rw: number,
	rh: number,
	fill: string,
	stroke: string,
	pattern: HatchPattern,
	borderPx = 6,
) {
	const wash = tintOverPaperRgb(fill, 0.28);
	const hatchInk = hexToRgb(fill);
	const sr = hexToRgb(stroke);
	fillRect(pixels, canvasW, canvasH, x, y, rw, rh, wash);
	drawHatchTile(
		pixels,
		canvasW,
		canvasH,
		x + borderPx,
		y + borderPx,
		rw - borderPx * 2,
		rh - borderPx * 2,
		pattern,
		hatchInk,
		15,
		1.55,
	);
	strokeRect(pixels, canvasW, canvasH, x, y, rw, rh, sr, borderPx);
}

/** Square wrapper for faction kit swatch. */
export function drawKitSwatch(
	pixels: Uint8Array,
	canvasW: number,
	x: number,
	y: number,
	size: number,
	fill: string,
	stroke: string,
	pattern: HatchPattern,
) {
	drawKitSwatchRect(pixels, canvasW, 630, x, y, size, size, fill, stroke, pattern, 4);
}

export function paperRgb(): [number, number, number] {
	return hexToRgb(PAPER);
}

export function inkRgb(): [number, number, number] {
	return hexToRgb(INK);
}

export function mutedRgb(): [number, number, number] {
	return hexToRgb(MUTED);
}

export function hairRgb(): [number, number, number] {
	return hexToRgb(HAIR);
}

export function hotRgb(): [number, number, number] {
	return hexToRgb(HOT);
}

/**
 * SVG hatch defs matching frontend FactionMark / hatchSprites.
 * Site `slash` is `\` in y-down SVG; keep that mapping so marks agree.
 */
export function svgHatchDefs(
	patternId: string,
	pattern: HatchPattern,
	fillHex: string,
	_step = 6,
	_strokeWidth = 1.4,
	originX = 0,
	originY = 0,
): string {
	if (pattern === 'solid') return '';
	const origin =
		originX || originY ? ` x="${originX}" y="${originY}"` : '';
	if (pattern === 'dots') {
		return (
			`<pattern id="${patternId}"${origin} width="6" height="6" patternUnits="userSpaceOnUse">` +
			`<circle cx="3" cy="3" r="1.1" fill="${fillHex}" fill-opacity="0.75"/>` +
			`</pattern>`
		);
	}
	const slash = `M-2,-2 L10,10 M-2,6 L2,10 M6,-2 L10,2`;
	const backslash = `M10,-2 L-2,10 M2,-2 L-2,2 M10,6 L6,10`;
	const d =
		pattern === 'slash'
			? slash
			: pattern === 'backslash'
				? backslash
				: `${slash} ${backslash}`;
	return (
		`<pattern id="${patternId}"${origin} width="8" height="8" patternUnits="userSpaceOnUse">` +
		`<path d="${d}" stroke="${fillHex}" stroke-width="1.5" stroke-opacity="0.75"/>` +
		`</pattern>`
	);
}

/** Rectangular SVG swatch: paper + 32% fill wash + site hatch + stroke border. */
export function svgSwatchMarkup(
	opts: {
		fill: string;
		stroke: string;
		pattern: HatchPattern;
		patternId: string;
		borderWidth?: number;
	},
	x: number,
	y: number,
	w: number,
	h: number,
): string {
	const { fill, stroke, pattern, patternId } = opts;
	const bw = opts.borderWidth ?? 1.5;
	const hatch =
		pattern !== 'solid'
			? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${patternId})"/>`
			: '';
	const border =
		bw > 0
			? `<rect x="${x + bw / 2}" y="${y + bw / 2}" width="${w - bw}" height="${h - bw}" fill="none" stroke="${stroke}" stroke-width="${bw}"/>`
			: '';
	return (
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${PAPER}"/>` +
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" fill-opacity="0.32"/>` +
		hatch +
		border
	);
}

/** Inline SVG wordmark `ACKL▲S` outlined in Jost Bold. */
export function svgWordmarkMarkup(
	x: number,
	baselineY: number,
	fontSize = 10,
): string {
	return svgWordmarkPaths(x, baselineY, fontSize).markup;
}

export { HAIR, HOT, INK, MUTED, PAPER, inkOnFill };
