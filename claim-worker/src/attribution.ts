/** Claim attribution helpers (history/analytics extras — not scored). */

const SRC_MAX = 32;
const SRC_PATTERN = /^[a-zA-Z0-9._+:-]{1,32}$/;

/**
 * Optional player/source tag from `?src=`. Null when missing/invalid.
 * Max 32 chars; conservative charset.
 */
export function parseSrcParam(raw: string | null): string | null {
	if (raw == null || raw === '') return null;
	if (raw.length > SRC_MAX) return null;
	if (!SRC_PATTERN.test(raw)) return null;
	return raw;
}

/**
 * Origin-only parse of Referer (scheme://host[:port]). Null if missing/unparseable.
 * Path/query/fragment are dropped — no high-precision referrer leakage into queue extras.
 */
export function parseRefererOrigin(referer: string | null | undefined): string | null {
	if (referer == null || referer.trim() === '') return null;
	try {
		const u = new URL(referer);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
		return u.origin;
	} catch {
		return null;
	}
}
