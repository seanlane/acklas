/**
 * Public origins for a claim-worker request host. ICS UIDs use `@acklas.com`.
 */

function hostnameOf(origin: string): string {
	try {
		return new URL(origin).hostname.toLowerCase();
	} catch {
		return '';
	}
}

function isLoopbackHost(h: string): boolean {
	return h === 'localhost' || h === '127.0.0.1' || h === '::1';
}

/** Frontend origin for a claim-worker request host. */
export function feOrigin(claimOrigin: string): string {
	const h = hostnameOf(claimOrigin);
	if (isLoopbackHost(h)) return 'http://localhost:5173';
	if (h === 'dev.acklas.com' || h === 'w.dev.acklas.com') return 'https://dev.acklas.com';
	return 'https://acklas.com';
}

/** Public claim URL host: apex / localhost, never the `w.` worker alias. */
export function publicClaimHost(claimOrigin: string): string {
	try {
		const u = new URL(claimOrigin);
		const h = u.hostname.toLowerCase();
		if (isLoopbackHost(h)) return u.host;
		if (h === 'w.dev.acklas.com' || h === 'dev.acklas.com') return 'dev.acklas.com';
		if (h === 'w.acklas.com' || h === 'acklas.com' || h === 'www.acklas.com') {
			return 'acklas.com';
		}
		return h.replace(/^w\./, '');
	} catch {
		return 'acklas.com';
	}
}

/** Static OG image on the matching frontend host. */
export function ogImageUrl(
	env: { ENVIRONMENT?: string },
	claimOrigin?: string,
): string {
	if (claimOrigin) {
		const h = hostnameOf(claimOrigin);
		if (h) return `${feOrigin(claimOrigin)}/og-v2.jpg`;
	}
	const isDev = String(env.ENVIRONMENT || '').toLowerCase() === 'dev';
	return isDev ? 'https://dev.acklas.com/og-v2.jpg' : 'https://acklas.com/og-v2.jpg';
}

/** Provider URL for oEmbed (`https://<fe>/`). */
export function providerUrl(
	env: { ENVIRONMENT?: string },
	claimOrigin?: string,
): string {
	if (claimOrigin && hostnameOf(claimOrigin)) return `${feOrigin(claimOrigin)}/`;
	const isDev = String(env.ENVIRONMENT || '').toLowerCase() === 'dev';
	return isDev ? 'https://dev.acklas.com/' : 'https://acklas.com/';
}

/** Public origin used in RSS/Atom channel links. */
export function publicClaimOrigin(claimOrigin?: string): string {
	if (!claimOrigin) return 'https://acklas.com';
	const host = publicClaimHost(claimOrigin);
	if (host.includes(':') || hostnameOf(claimOrigin) === 'localhost') {
		try {
			return new URL(claimOrigin).origin;
		} catch {
			return 'https://acklas.com';
		}
	}
	return `https://${host}`;
}
