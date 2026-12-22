export type CFArgs = [Env, ExecutionContext];

export interface Claim {
	asn: number;
	asOrg?: string;
	colo: string;
	country: string | null;
	city: string | null;
	metro: string | null;
	regionName?: string | null;
	region: string | null;
	postalCode?: string;
	continent?: string;
	originalIp: string;
	recordedIp: string;
	headerCountry?: string | null;
	/** Cloudflare IP-geo; response-only. Not copied onto the scoring queue. */
	latitude?: string | null;
	longitude?: string | null;
	name: string;
	time_ms: number;
	/** Attribution (queue extras; not scored). */
	via?: string | null;
	ua_class?: string | null;
	src?: string | null;
	referer_origin?: string | null;
}

export interface ClaimSubmission {
	ip: string,
	name: string, 
	asn: number,
	colo: string,
	country: string | null,
	region: string | null,
	metro: string | null,
	city: string | null,
	time_ms: number,
	/**
	 * Attribution extras for history dual-send / analytics.
	 * Go `claims.Claim` ignores unknown JSON fields today — safe on the scoring queue.
	 * Nullable when unset; never required for scoring.
	 */
	via?: string | null,
	ua_class?: string | null,
	src?: string | null,
	referer_origin?: string | null,
}
