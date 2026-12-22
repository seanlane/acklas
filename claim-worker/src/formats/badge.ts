import { hatchPattern, inkOnFill, kitColors } from '../kitColor';
import {
	INK,
	PAPER,
	svgHatchDefs,
	svgSwatchMarkup,
} from './kitVisual';
import {
	measureBadgeText,
	svgTextPath,
	svgWordmarkPaths,
} from './svgType';
import { ogImageUrl, providerUrl } from '../publicHosts';
import { xmlEscape } from './claimText';
import { buildClaimHeaders, type ClaimHeaderResult } from './registry';

const BADGE_MEMO_TTL_MS = 15_000;

type BadgeMemo = {
	key: string;
	at: number;
	svg: string;
};

let badgeMemo: BadgeMemo | null = null;

/** Test hook. */
export function resetBadgeMemo(): void {
	badgeMemo = null;
}

const FRAME = 0.5;
const INNER_H = 28;
const MARK_W = 36;
const MARK_STROKE = 2;

/**
 * Identity badge: full-bleed faction mark, name on stroke fill, wordmark.
 * Text is outlined so GitHub camo does not need webfonts.
 */
export function renderBadgeSvg(opts: {
	name: string;
	fill: string;
	stroke: string;
	pattern?: ReturnType<typeof hatchPattern>;
}): string {
	const pattern = opts.pattern ?? hatchPattern(opts.name);
	const patternId = `h-${opts.name.replace(/[^a-zA-Z0-9]/g, '_') || 'x'}`;
	const name = xmlEscape(opts.name);
	const nameW = measureBadgeText(opts.name, 13, 'plexBold');
	const nameSecW = Math.max(56, Math.ceil(nameW) + 20);
	const word = svgWordmarkPaths(0, 0, 11);
	const wordSecW = Math.ceil(word.width) + 18;
	const innerW = MARK_W + nameSecW + wordSecW;
	const width = innerW + FRAME * 2;
	const height = INNER_H + FRAME * 2;
	const markX = FRAME;
	const nameX = FRAME + MARK_W;
	const wordX = nameX + nameSecW;
	const baseline = FRAME + 18.5;
	const nameInk = inkOnFill(opts.stroke);
	const hatchX = markX + MARK_STROKE;
	const hatchY = FRAME + MARK_STROKE;
	const defs = svgHatchDefs(
		patternId,
		pattern,
		opts.fill,
		6,
		1.4,
		hatchX,
		hatchY,
	);
	const swatch = svgSwatchMarkup(
		{
			fill: opts.fill,
			stroke: opts.stroke,
			pattern,
			patternId,
			borderWidth: 0,
		},
		hatchX,
		hatchY,
		MARK_W - MARK_STROKE * 2,
		INNER_H - MARK_STROKE * 2,
	);
	const markBorder =
		`<rect x="${markX + MARK_STROKE / 2}" y="${FRAME + MARK_STROKE / 2}" ` +
		`width="${MARK_W - MARK_STROKE}" height="${INNER_H - MARK_STROKE}" ` +
		`fill="none" stroke="${opts.stroke}" stroke-width="${MARK_STROKE}"/>`;
	const wm = svgWordmarkPaths(
		wordX + (wordSecW - word.width) / 2,
		baseline,
		11,
	);
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" role="img" ` +
		`aria-label="${name} · ACKLas">` +
		`<title>${name} · ACKLas</title>` +
		(defs ? `<defs>${defs}</defs>` : '') +
		`<rect x="0" y="0" width="${width}" height="${height}" fill="${INK}"/>` +
		swatch +
		markBorder +
		`<rect x="${nameX}" y="${FRAME}" width="${nameSecW}" height="${INNER_H}" fill="${opts.stroke}"/>` +
		`<rect x="${wordX}" y="${FRAME}" width="${wordSecW}" height="${INNER_H}" fill="${PAPER}"/>` +
		svgTextPath(
			opts.name,
			nameX + (nameSecW - nameW) / 2,
			baseline,
			13,
			nameInk,
			'plexBold',
		) +
		wm.markup +
		`</svg>`
	);
}

export function badgeSvgForFaction(name: string): string {
	const { fill, stroke } = kitColors(name);
	return renderBadgeSvg({
		name,
		fill,
		stroke,
		pattern: hatchPattern(name),
	});
}

export async function getBadgeSvg(
	name: string,
	opts: { nowMs?: number } = {},
): Promise<{ svg: string; generatedAtMs: number }> {
	const now = opts.nowMs ?? Date.now();
	const key = name;
	if (
		badgeMemo &&
		badgeMemo.key === key &&
		now - badgeMemo.at < BADGE_MEMO_TTL_MS
	) {
		return { svg: badgeMemo.svg, generatedAtMs: 0 };
	}
	const svg = badgeSvgForFaction(name);
	badgeMemo = { key, at: now, svg };
	return { svg, generatedAtMs: 0 };
}

export function badgeSvgResponse(
	svg: string,
	claimResult: ClaimHeaderResult,
	method: string,
): Response {
	return new Response(method === 'HEAD' ? null : svg, {
		status: 200,
		headers: buildClaimHeaders(claimResult, {
			'Content-Type': 'image/svg+xml; charset=utf-8',
		}),
	});
}

export function staticOgImageUrl(
	env: { ENVIRONMENT?: string },
	claimOrigin?: string,
): string {
	return ogImageUrl(env, claimOrigin);
}

/** oEmbed photo card. Points at the static site OG after live card.png was retired. */
export function oembedResponse(opts: {
	name: string;
	cardUrl: string;
	env: { ENVIRONMENT?: string };
	claimOrigin?: string;
}): Response {
	const title = `${opts.name} · ACKLas`;
	const body = {
		version: '1.0',
		type: 'photo',
		title,
		author_name: opts.name,
		provider_name: 'acklas',
		provider_url: providerUrl(opts.env, opts.claimOrigin),
		url: opts.cardUrl,
		width: 1200,
		height: 630,
	};
	return new Response(JSON.stringify(body), {
		status: 200,
		headers: buildClaimHeaders('ok', {
			'Content-Type': 'application/json; charset=utf-8',
		}),
	});
}
