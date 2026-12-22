/**
 * Browser claim receipt HTML (flight-strip plate). Sync from the claim row —
 * never the scorer. Public fields only; IP is masked for display.
 */

import { hatchPattern, kitColors } from '../kitColor';
import { feOrigin, ogImageUrl, publicClaimHost } from '../publicHosts';
import { HAIR, HOT, INK, MUTED, PAPER, svgHatchDefs } from './kitVisual';
import type { ClaimHeaderResult } from './registry';

const OK = '#1a7a33';

function esc(s: string): string {
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

/** Mask recorded IP for the HTML receipt (first hextet / first IPv4 octet). */
export function maskRecordedIp(ip: string): { display: string; family: string } {
	const s = String(ip || '').trim();
	if (!s) return { display: '—', family: '' };
	if (s.includes(':')) {
		const head = s.replace(/^::/, '0:').split(':')[0] || '0';
		return { display: `${head}:…`, family: 'IPv6' };
	}
	const parts = s.split('.');
	if (parts.length === 4) return { display: `${parts[0]}.x.x.x`, family: 'IPv4' };
	return { display: '—', family: '' };
}

function pad2(n: number): string {
	return String(n).padStart(2, '0');
}

function utcZulu(ms: number): string {
	const d = new Date(Number.isFinite(ms) ? ms : Date.now());
	return `${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}Z`;
}

const COUNTRY_NAME: Record<string, string> = {
	US: 'United States',
	CA: 'Canada',
	GB: 'United Kingdom',
	AU: 'Australia',
	DE: 'Germany',
	FR: 'France',
	JP: 'Japan',
	NL: 'Netherlands',
	IE: 'Ireland',
	NZ: 'New Zealand',
	BR: 'Brazil',
	IN: 'India',
	MX: 'Mexico',
};

function swatchSvg(name: string): string {
	const { fill, stroke } = kitColors(name);
	const pattern = hatchPattern(name);
	const id = 'h';
	const defs = svgHatchDefs(id, pattern, fill);
	const hatch =
		pattern !== 'solid'
			? `<rect width="100%" height="100%" fill="url(#${id})"/>`
			: '';
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" aria-hidden="true">` +
		(defs ? `<defs>${defs}</defs>` : '') +
		`<rect width="100%" height="100%" fill="${PAPER}"/>` +
		`<rect width="100%" height="100%" fill="${fill}" fill-opacity="0.32"/>` +
		hatch +
		`<rect x="1.5" y="1.5" width="100%" height="100%" fill="none" stroke="${stroke}" stroke-width="3" style="width:calc(100% - 3px);height:calc(100% - 3px)"/>` +
		`</svg>`
	);
}

type ReceiptPayload = {
	name?: string;
	colo?: string;
	country?: string | null;
	region?: string | null;
	regionName?: string | null;
	city?: string | null;
	time_ms?: number;
	recordedIp?: string;
	error?: string;
};

const TRI_ICON =
	`<svg class="tri" width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">` +
	`<polygon points="6,1 11.2,11 0.8,11" fill="${HOT}"/>` +
	`</svg>`;
const WORDMARK = `ACKL${TRI_ICON}S`;

/**
 * HTML claim receipt. Success uses the flight-strip layout; other outcomes
 * keep a compact paper plate with the same chrome.
 */
export function htmlReceipt(
	payload: unknown,
	claimResult: ClaimHeaderResult,
	opts: { claimOrigin?: string } = {},
): string {
	const p = (payload && typeof payload === 'object' ? payload : {}) as ReceiptPayload;
	const name = typeof p.name === 'string' ? p.name : '';
	const origin = opts.claimOrigin || 'https://acklas.com';
	const fe = feOrigin(origin);
	const host = publicClaimHost(origin);
	const zulu = utcZulu(typeof p.time_ms === 'number' ? p.time_ms : Date.now());
	const ip = maskRecordedIp(typeof p.recordedIp === 'string' ? p.recordedIp : '');
	const region = p.region || '—';
	const colo = p.colo || '—';
	const country = p.country || '';
	const fromSub = [p.regionName, country ? COUNTRY_NAME[country] || country : '']
		.filter(Boolean)
		.join(', ');
	const coloSub = p.city ? `${p.city} colo` : 'colo';

	const ok = claimResult === 'ok' && Boolean(name);
	const status = ok
		? `CLAIM RECORDED · ${zulu}`
		: claimResult === 'limited'
			? 'RATE LIMITED'
			: claimResult === 'invalid-name'
				? 'INVALID NAME'
				: 'CLAIM ERROR';
	const title = ok
		? 'Your IP has now been claimed'
		: claimResult === 'limited'
			? `Wait to claim ${name || 'this name'}`
			: claimResult === 'invalid-name'
				? 'That name cannot be claimed'
				: typeof p.error === 'string'
					? p.error
					: 'Claim failed';

	const strip = ok
		? `<div class="strip" role="group" aria-label="Claim facts">` +
			`<div class="cell sw">${swatchSvg(name)}</div>` +
			`<div class="cell"><div class="k">Faction</div><div class="v">${esc(name)}</div></div>` +
			`<div class="cell"><div class="k">From</div><div class="v">${esc(String(region))}</div>` +
			(fromSub ? `<div class="s">${esc(fromSub)}</div>` : '') +
			`</div>` +
			`<div class="cell"><div class="k">Landed at</div><div class="v">${esc(String(colo))}</div>` +
			`<div class="s">${esc(coloSub)}</div></div>` +
			`<div class="cell ip"><div class="k">IP</div><div class="v">${esc(ip.display)}</div>` +
			(ip.family ? `<div class="s">${esc(ip.family)}</div>` : '') +
			`</div></div>`
		: '';

	const note = ok
		? `<p class="note"><span class="wm">` +
			WORDMARK +
			`</span><span class="sep" aria-hidden="true">·</span>` +
			`<span class="tag">A territory game played with internet routing</span></p>`
		: '';

	const actions = ok
		? `<div class="acts">` +
			`<a class="btn hot" href="${esc(fe)}/">See the chart</a>` +
			`<a class="what" href="${esc(fe)}/about">What is this?</a>` +
			`</div>`
		: '';

	return (
		`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">` +
		`<meta name="viewport" content="width=device-width,initial-scale=1">` +
		`<meta property="og:image" content="${esc(ogImageUrl({}, origin))}">` +
		`<title>${name ? `${esc(name)} · ACKLas` : 'Claim · ACKLas'}</title>` +
		`<link rel="preconnect" href="https://fonts.googleapis.com">` +
		`<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>` +
		`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500;600&family=IBM+Plex+Sans+Condensed:wght@400;600;700&family=Jost:wght@500;600;700&display=swap">` +
		`<style>` +
		`html,body{margin:0;background:${PAPER};color:${INK};font:16px/1.4 "IBM Plex Sans Condensed","Helvetica Neue Condensed","Arial Narrow",Arial,sans-serif;-webkit-font-smoothing:antialiased}` +
		`a{color:inherit}` +
		`header{display:flex;align-items:center;gap:18px;height:40px;padding:0 18px;border-bottom:1.5px solid ${INK}}` +
		`.wm{display:inline-flex;align-items:center;font:700 17px/1 Jost,Futura,"Century Gothic",sans-serif;letter-spacing:.08em;text-decoration:none}` +
		`.wm .tri{margin:0 .04em 0 -.02em;transform:translateY(-1px)}` +
		`nav{display:flex;gap:12px;font:600 11px/1 Jost,Futura,sans-serif;letter-spacing:.1em;text-transform:uppercase}` +
		`nav a{text-decoration:none}` +
		`nav a:hover{text-decoration:underline}` +
		`.echo{margin-left:auto;font:500 11px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;color:${MUTED}}` +
		`main{max-width:920px;margin:0 auto;padding:168px 24px 48px;text-align:center}` +
		`.st{margin:0 0 16px;font:600 11px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;color:${ok ? OK : MUTED}}` +
		`.st:before{content:"● ";font-size:10px;vertical-align:1px}` +
		`h1{margin:0 0 32px;font-size:41px;font-weight:700;letter-spacing:-.02em;line-height:1.1}` +
		`.strip{display:grid;grid-template-columns:84px repeat(4,minmax(0,1fr));border:1px solid ${INK};background:${PAPER};text-align:left}` +
		`.cell{padding:12px 14px;border-left:1px solid ${HAIR};min-width:0}` +
		`.cell.sw{border-left:0;padding:0;position:relative;overflow:hidden}` +
		`.cell.sw svg{display:block;position:absolute;inset:0;width:100%;height:100%}` +
		`.cell.sw + .cell{border-left:1px solid ${INK}}` +
		`.k{font:500 10px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;color:${MUTED}}` +
		`.v{margin-top:6px;font-size:21px;font-weight:700;line-height:1.15}` +
		`.s{margin-top:3px;font-size:11.5px;color:${MUTED}}` +
		`.note{margin:18px 0 0;font-size:14px;color:${INK};display:flex;justify-content:center;align-items:center;gap:.55em}` +
		`.note .wm{font-size:14px}` +
		`.note .tri{width:9px;height:9px}` +
		`.note .sep{color:${MUTED};font-weight:500}` +
		`.acts{display:flex;flex-wrap:wrap;gap:14px;justify-content:center;align-items:center;margin:22px 0 40px}` +
		`.btn{display:inline-flex;align-items:center;gap:6px;padding:10px 14px;border:1px solid ${INK};background:${PAPER};color:${INK};font:500 12px/1 "IBM Plex Mono",ui-monospace,SFMono-Regular,Menlo,monospace;text-decoration:none;cursor:pointer}` +
		`.btn.hot{background:${HOT};border-color:${HOT};color:#fff;font:700 12px/1 Jost,Futura,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:11px 16px}` +
		`.what{font:500 13px/1 "IBM Plex Sans Condensed","Helvetica Neue Condensed","Arial Narrow",sans-serif;color:${MUTED};text-decoration:underline;text-underline-offset:2px}` +
		`@media(max-width:720px){header{gap:10px;padding:0 12px}.echo{display:none}main{padding-top:56px}h1{font-size:30px}.strip{grid-template-columns:76px minmax(0,1fr)}.cell.sw{grid-row:1/span 4}.cell:not(.sw){border-left:1px solid ${INK}}.cell:not(.sw)~.cell:not(.sw){border-top:1px solid ${HAIR}}.note{flex-direction:column;gap:4px}.note .sep{display:none}}` +
		`</style></head><body>` +
		`<header><a class="wm" href="${esc(fe)}/">${WORDMARK}</a>` +
		`<nav><a href="${esc(fe)}/">chart</a><a href="${esc(fe)}/about">about</a></nav>` +
		`<div class="echo">${esc(host)}/claim/${esc(name || '…')}</div></header>` +
		`<main><p class="st">${esc(status)}</p><h1>${esc(title)}</h1>` +
		strip +
		note +
		actions +
		`</main>` +
		`</body></html>`
	);
}
