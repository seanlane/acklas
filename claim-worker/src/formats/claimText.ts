import type { ClaimHeaderResult } from './assets';

/** Context passed to format body builders (payload may be claim or error object). */
export type FormatBodyContext = {
	status: number;
	payload: unknown;
	claimResult: ClaimHeaderResult;
	claimOrigin?: string;
};

/**
 * FE-safe claim JSON (public fields only).
 * Keeps name, colo, country, region, time_ms, recordedIp (+ error when present).
 * Strips originalIp, city, postalCode, asn, asOrg, metro, continent, attribution, lat/lon.
 */
export function publicClaimJson(payload: unknown): Record<string, unknown> {
	if (!payload || typeof payload !== 'object') {
		return { error: 'error' };
	}
	const p = payload as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	if (typeof p.name === 'string') out.name = p.name;
	if (typeof p.colo === 'string') out.colo = p.colo;
	if ('country' in p) out.country = p.country ?? null;
	if ('region' in p) out.region = p.region ?? null;
	if (typeof p.time_ms === 'number') out.time_ms = p.time_ms;
	if (typeof p.recordedIp === 'string') out.recordedIp = p.recordedIp;
	if (typeof p.error === 'string') out.error = p.error;
	if (Object.keys(out).length === 0) {
		return { error: 'error' };
	}
	return out;
}

/** Same outcome token as `.txt` (`claimed:name`, `limited:name`, …). */
export function claimToken(ctx: FormatBodyContext): string {
	const p = ctx.payload as Record<string, unknown> | null;
	const name = typeof p?.name === 'string' ? p.name : '';
	switch (ctx.claimResult) {
		case 'ok':
			return name ? `claimed:${name}` : 'claimed';
		case 'limited':
			return name ? `limited:${name}` : 'limited';
		case 'invalid-name':
			return 'invalid-name';
		default:
			return typeof p?.error === 'string' ? `error:${p.error}` : 'error';
	}
}

export function claimName(ctx: FormatBodyContext): string {
	const p = ctx.payload as Record<string, unknown> | null;
	return typeof p?.name === 'string' ? p.name : '';
}

export function xmlEscape(s: string): string {
	return String(s)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

export function csvEscape(s: string): string {
	if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
	return s;
}

/** Cloudflare IP-geo strings → finite WGS84 pair, or null. */
export function claimCoords(payload: unknown): { lat: number; lon: number } | null {
	if (!payload || typeof payload !== 'object') return null;
	const p = payload as Record<string, unknown>;
	if (p.latitude == null || p.longitude == null || p.latitude === '' || p.longitude === '') {
		return null;
	}
	const lat = Number(p.latitude);
	const lon = Number(p.longitude);
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
	if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
	return { lat, lon };
}

export function publicFields(payload: unknown): Record<string, unknown> {
	return publicClaimJson(payload);
}
