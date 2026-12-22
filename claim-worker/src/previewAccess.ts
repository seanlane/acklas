/**
 * Local dry preview: `wrangler dev` can load claim format bodies without
 * rate limits or Queue enqueue (`?dry=1` or `?preview=1`).
 * Requires ENVIRONMENT=dev and a loopback request host or CF-Connecting-IP.
 * Never active on deployed workers or when ENVIRONMENT !== "dev".
 */

export type PreviewEnv = {
	ENVIRONMENT?: string;
};

/** True for localhost / 127.0.0.1 / ::1 (wrangler local + loopback clients). */
export function isLocalPreviewTarget(request: Request, connectingIp: string): boolean {
	try {
		const host = new URL(request.url).hostname.toLowerCase();
		if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') {
			return true;
		}
	} catch {
		/* ignore bad URL */
	}
	const ip = String(connectingIp || '').trim();
	return ip === '127.0.0.1' || ip === '::1' || ip === '[::1]';
}

/**
 * True when this request may dry-run (skip limiters + enqueue).
 * Local wrangler only: ENVIRONMENT=dev, dry/preview query, loopback target.
 */
export function isDryPreviewRequest(
	request: Request,
	env: PreviewEnv,
	connectingIp: string,
): boolean {
	if (String(env.ENVIRONMENT || '').toLowerCase() !== 'dev') return false;
	const url = new URL(request.url);
	const flag = url.searchParams.get('dry') ?? url.searchParams.get('preview');
	if (flag !== '1' && flag !== 'true') return false;
	return isLocalPreviewTarget(request, connectingIp);
}
