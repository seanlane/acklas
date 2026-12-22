import {
	PNG_1X1,
	SVG_MIN,
	createGifBinaryData,
	claimResultFromStatus,
	type ClaimHeaderResult,
} from './assets';
import {
	AVIF_1X1,
	BMP_1X1,
	DOC_BLANK,
	HEIC_1X1,
	ICO_1X1,
	JPG_1X1,
	MP3_SILENCE,
	MP4_SILENCE,
	PPT_BLANK,
	TIFF_1X1,
	WAV_SILENCE,
	WASM_EMPTY,
	WEBP_1X1,
	WOFF2_MIN,
	XLS_BLANK,
} from './beacons';
import { htmlReceipt } from './htmlReceipt';
import { docxBody, pdfBody, pptxBody, xlsxBody } from './officeBodies';
import {
	batBody,
	cssBody,
	csvBody,
	geojsonBody,
	gpxBody,
	jsBody,
	jsonlBody,
	kmlBody,
	mdBody,
	ps1Body,
	rtfBody,
	shBody,
	srtBody,
	tomlBody,
	vcfBody,
	vttBody,
	webmanifestBody,
	yamlBody,
} from './textBodies';

export type { FormatBodyContext } from './claimText';
import type { FormatBodyContext } from './claimText';
import { claimToken, publicClaimJson } from './claimText';

export type ClaimFormat = {
	contentType: string;
	/**
	 * When true, HTTP status stays 200 for embed/monitor friendliness; outcome is
	 * conveyed via `X-Acklas-Claim` (and body text for txt/html).
	 * JSON keeps real 400/429/5xx for the FE (`submitClaim`).
	 */
	fetcherFriendly: boolean;
	body: (ctx: FormatBodyContext) => BodyInit | null;
};

const htmlFromPayload = (ctx: FormatBodyContext): string =>
	htmlReceipt(ctx.payload, ctx.claimResult, { claimOrigin: ctx.claimOrigin });

/**
 * Registered claim response formats keyed by lowercase extension.
 * Path `/claim/name.ext` peels only when `ext` is present here.
 */
export const FORMAT_REGISTRY: Readonly<Record<string, ClaimFormat>> = {
	gif: {
		contentType: 'image/gif',
		fetcherFriendly: true,
		body: () => createGifBinaryData(),
	},
	png: {
		contentType: 'image/png',
		fetcherFriendly: true,
		body: () => PNG_1X1,
	},
	svg: {
		contentType: 'image/svg+xml; charset=utf-8',
		fetcherFriendly: true,
		body: () => SVG_MIN,
	},
	txt: {
		contentType: 'text/plain; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => claimToken(ctx),
	},
	html: {
		contentType: 'text/html; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => htmlFromPayload(ctx),
	},
	json: {
		contentType: 'application/json',
		fetcherFriendly: false,
		/** Public subset only — never originalIp / city / postal / ASN (see publicClaimJson). */
		body: (ctx) => JSON.stringify(publicClaimJson(ctx.payload), null, 2),
	},
	/** Bodies filled async from CDN snapshot in index (see formats/scheduled.ts). */
	ics: {
		contentType: 'text/calendar; charset=utf-8',
		fetcherFriendly: true,
		body: () => 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n',
	},
	rss: {
		contentType: 'application/rss+xml; charset=utf-8',
		fetcherFriendly: true,
		body: () =>
			'<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>',
	},
	xml: {
		contentType: 'application/rss+xml; charset=utf-8',
		fetcherFriendly: true,
		body: () =>
			'<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>',
	},
	atom: {
		contentType: 'application/atom+xml; charset=utf-8',
		fetcherFriendly: true,
		body: () =>
			'<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>',
	},
	opml: {
		contentType: 'text/x-opml; charset=utf-8',
		fetcherFriendly: true,
		body: () =>
			'<?xml version="1.0"?><opml version="2.0"><head></head><body></body></opml>',
	},
	jpg: { contentType: 'image/jpeg', fetcherFriendly: true, body: () => JPG_1X1 },
	jpeg: { contentType: 'image/jpeg', fetcherFriendly: true, body: () => JPG_1X1 },
	webp: { contentType: 'image/webp', fetcherFriendly: true, body: () => WEBP_1X1 },
	avif: { contentType: 'image/avif', fetcherFriendly: true, body: () => AVIF_1X1 },
	heic: { contentType: 'image/heic', fetcherFriendly: true, body: () => HEIC_1X1 },
	ico: { contentType: 'image/x-icon', fetcherFriendly: true, body: () => ICO_1X1 },
	bmp: { contentType: 'image/bmp', fetcherFriendly: true, body: () => BMP_1X1 },
	tif: { contentType: 'image/tiff', fetcherFriendly: true, body: () => TIFF_1X1 },
	tiff: { contentType: 'image/tiff', fetcherFriendly: true, body: () => TIFF_1X1 },
	wav: { contentType: 'audio/wav', fetcherFriendly: true, body: () => WAV_SILENCE },
	mp3: { contentType: 'audio/mpeg', fetcherFriendly: true, body: () => MP3_SILENCE },
	mp4: { contentType: 'video/mp4', fetcherFriendly: true, body: () => MP4_SILENCE },
	woff2: { contentType: 'font/woff2', fetcherFriendly: true, body: () => WOFF2_MIN },
	wasm: { contentType: 'application/wasm', fetcherFriendly: true, body: () => WASM_EMPTY },
	doc: { contentType: 'application/msword', fetcherFriendly: true, body: () => DOC_BLANK },
	xls: { contentType: 'application/vnd.ms-excel', fetcherFriendly: true, body: () => XLS_BLANK },
	ppt: { contentType: 'application/vnd.ms-powerpoint', fetcherFriendly: true, body: () => PPT_BLANK },
	md: {
		contentType: 'text/markdown; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => mdBody(ctx),
	},
	csv: {
		contentType: 'text/csv; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => csvBody(ctx, ','),
	},
	tsv: {
		contentType: 'text/tab-separated-values; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => csvBody(ctx, '\t'),
	},
	yaml: {
		contentType: 'application/yaml; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => yamlBody(ctx),
	},
	yml: {
		contentType: 'application/yaml; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => yamlBody(ctx),
	},
	toml: {
		contentType: 'application/toml; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => tomlBody(ctx),
	},
	jsonl: {
		contentType: 'application/x-ndjson; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => jsonlBody(ctx),
	},
	ndjson: {
		contentType: 'application/x-ndjson; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => jsonlBody(ctx),
	},
	rtf: {
		contentType: 'application/rtf; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => rtfBody(ctx),
	},
	vcf: {
		contentType: 'text/vcard; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => vcfBody(ctx),
	},
	css: {
		contentType: 'text/css; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => cssBody(ctx),
	},
	js: {
		contentType: 'text/javascript; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => jsBody(ctx),
	},
	sh: {
		contentType: 'text/x-shellscript; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => shBody(ctx),
	},
	bat: {
		contentType: 'application/x-bat; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => batBody(ctx),
	},
	ps1: {
		contentType: 'text/plain; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => ps1Body(ctx),
	},
	srt: {
		contentType: 'application/x-subrip; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => srtBody(ctx),
	},
	vtt: {
		contentType: 'text/vtt; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => vttBody(ctx),
	},
	webmanifest: {
		contentType: 'application/manifest+json; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => webmanifestBody(ctx),
	},
	kml: {
		contentType: 'application/vnd.google-earth.kml+xml; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => kmlBody(ctx),
	},
	geojson: {
		contentType: 'application/geo+json; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => geojsonBody(ctx),
	},
	gpx: {
		contentType: 'application/gpx+xml; charset=utf-8',
		fetcherFriendly: true,
		body: (ctx) => gpxBody(ctx),
	},
	pdf: {
		contentType: 'application/pdf',
		fetcherFriendly: true,
		body: (ctx) => pdfBody(ctx),
	},
	docx: {
		contentType:
			'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		fetcherFriendly: true,
		body: (ctx) => docxBody(ctx),
	},
	xlsx: {
		contentType:
			'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
		fetcherFriendly: true,
		body: (ctx) => xlsxBody(ctx),
	},
	pptx: {
		contentType:
			'application/vnd.openxmlformats-officedocument.presentationml.presentation',
		fetcherFriendly: true,
		body: (ctx) => pptxBody(ctx),
	},
};

export const isRegisteredFormat = (ext: string): boolean =>
	Object.prototype.hasOwnProperty.call(FORMAT_REGISTRY, ext.toLowerCase());

export const getFormat = (ext: string): ClaimFormat | undefined =>
	FORMAT_REGISTRY[ext.toLowerCase()];

export type ClaimCorsMode = 'embed' | 'credentialed';

/**
 * Shared headers for claim representations.
 * - `embed` (default): `Access-Control-Allow-Origin: *` for `<img>`/monitors.
 * - `credentialed`: omit ACAO here; itty `corsify` allowlist reflects FE origins only
 *   so third-party pages cannot read JSON (IP/geo) via browser fetch.
 */
export const buildClaimHeaders = (
	claimResult: ClaimHeaderResult,
	extra: HeadersInit = {},
	cors: ClaimCorsMode = 'embed',
): Headers => {
	const headers = new Headers(extra);
	headers.set('Cache-Control', 'no-store');
	headers.set('X-Content-Type-Options', 'nosniff');
	if (cors === 'embed') {
		headers.set('Access-Control-Allow-Origin', '*');
	}
	headers.set('X-Acklas-Claim', claimResult);
	return headers;
};

export { publicClaimJson };
export { claimResultFromStatus, createGifBinaryData, PNG_1X1, SVG_MIN };
export type { ClaimHeaderResult };

/**
 * Map Accept header to a registered format ext, or null for empty 204.
 * FE `submitClaim` sends `application/json` → `json`.
 */
export function formatExtFromAccept(acceptHeader: string | null): string | null {
	if (acceptHeader === null) return null;
	const a = acceptHeader.toLowerCase();
	if (a.includes('application/json')) return 'json';
	if (a.includes('image/png')) return 'png';
	if (a.includes('image/svg+xml')) return 'svg';
	if (a.includes('image/jpeg')) return 'jpg';
	if (a.includes('image/webp')) return 'webp';
	if (a.includes('image/avif')) return 'avif';
	if (a.includes('image/heic') || a.includes('image/heif')) return 'heic';
	if (a.includes('image/gif') || a.includes('image/*')) return 'gif';
	if (a.includes('text/html')) return 'html';
	if (a.includes('text/plain')) return 'txt';
	// Non-image Accept (e.g. */* from browsers) → JSON for structured clients.
	if (a.includes('*/*')) return 'json';
	return 'json';
}

/**
 * Bare `/claim/<name>` (no registered ext): browsers get HTML, everyone else plain text.
 * Does not use the query-form Accept→JSON default — pasting the About URL must not 204.
 */
export function formatExtForBarePath(acceptHeader: string | null): 'html' | 'txt' {
	const a = (acceptHeader || '').toLowerCase();
	if (a.includes('text/html')) return 'html';
	return 'txt';
}
