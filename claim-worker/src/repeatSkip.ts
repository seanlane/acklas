/** Cache API repeat-skip: same IP reclaiming the last accepted name within TTL skips Queue enqueue. */

export const DEFAULT_REPEAT_SKIP_TTL_SECONDS = 300;

/** Synthetic absolute URL — Cache API keys are Request URLs. Keyed by IP only. */
export const repeatSkipRequest = (ip: string): Request =>
	new Request(`https://claim-repeat.acklas.internal/v1/${encodeURIComponent(ip)}`);

type RepeatSkipDeps = {
	cache: Cache;
	ttlSeconds: number;
};

let deps: RepeatSkipDeps = {
	cache: caches.default,
	ttlSeconds: DEFAULT_REPEAT_SKIP_TTL_SECONDS,
};

/** Test seam — restore with `resetRepeatSkipDeps()`. */
export const setRepeatSkipDeps = (next: Partial<RepeatSkipDeps>): void => {
	deps = { ...deps, ...next };
};

export const resetRepeatSkipDeps = (): void => {
	deps = {
		cache: caches.default,
		ttlSeconds: DEFAULT_REPEAT_SKIP_TTL_SECONDS,
	};
};

/** True when this IP's last accepted name equals `name` — skip enqueue, still return success. */
export async function isRepeatSkipHit(ip: string, name: string): Promise<boolean> {
	const hit = await deps.cache.match(repeatSkipRequest(ip));
	if (hit === undefined) return false;
	return (await hit.text()) === name;
}

/** Record the last accepted name for this IP so a same-name repeat within TTL skips. */
export async function markRepeatSkip(ip: string, name: string): Promise<void> {
	const response = new Response(name, {
		headers: {
			'Cache-Control': `max-age=${deps.ttlSeconds}`,
		},
	});
	await deps.cache.put(repeatSkipRequest(ip), response);
}
