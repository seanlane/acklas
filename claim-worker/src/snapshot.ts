/**
 * CDN unified-state.json client for live claim formats (ics / rss).
 * Never talks to the Dallas scorer — snapshot only.
 */

export type SnapshotScoreRow = {
	name?: string;
	territories?: string | number;
	ip_count?: number;
	latest?: number;
	score?: number;
};

/** Snapshot wire shape: scores[window][grain] = rows */
export type UnifiedState = {
	schema_version?: number;
	generated_at_ms?: number;
	scores?: Record<string, Record<string, SnapshotScoreRow[]>>;
	recents?: unknown[];
	events?: unknown[];
};

const DEFAULT_TTL_MS = 15_000;

type MemoEntry = {
	fetchedAt: number;
	url: string;
	state: UnifiedState | null;
	error?: string;
};

let memo: MemoEntry | null = null;

/** Test hook — clear isolate memo. */
export function resetSnapshotMemo(): void {
	memo = null;
}

/**
 * Resolve snapshot CDN base from Worker env.
 * Prefer `SNAPSHOT_BASE_URL`; fall back by ENVIRONMENT (dev → s.dev, else s.).
 */
export function snapshotBaseUrl(env: {
	SNAPSHOT_BASE_URL?: string;
	ENVIRONMENT?: string;
}): string {
	const explicit = String(env.SNAPSHOT_BASE_URL || '')
		.trim()
		.replace(/\/+$/, '');
	if (explicit) return explicit;
	const isDev = String(env.ENVIRONMENT || '').toLowerCase() === 'dev';
	return isDev ? 'https://s.dev.acklas.com' : 'https://s.acklas.com';
}

export function snapshotUrl(base: string, key = 'unified-state.json'): string {
	const b = String(base || '').replace(/\/+$/, '');
	const k = String(key || 'unified-state.json').replace(/^\/+/, '');
	return `${b}/${k}`;
}

/**
 * Fetch + short-memo the public snapshot. Failures return null (callers degrade).
 * @param opts.ttlMs memo TTL (default 15s)
 * @param opts.fetchImpl injectable fetch for tests
 */
export async function fetchUnifiedState(
	env: { SNAPSHOT_BASE_URL?: string; ENVIRONMENT?: string },
	opts: {
		ttlMs?: number;
		fetchImpl?: typeof fetch;
		nowMs?: number;
		stateKey?: string;
	} = {},
): Promise<UnifiedState | null> {
	const ttl = opts.ttlMs ?? DEFAULT_TTL_MS;
	const now = opts.nowMs ?? Date.now();
	const url = snapshotUrl(snapshotBaseUrl(env), opts.stateKey);
	if (memo && memo.url === url && now - memo.fetchedAt < ttl) {
		return memo.state;
	}

	const doFetch = opts.fetchImpl ?? fetch;
	try {
		const res = await doFetch(url, {
			method: 'GET',
			headers: { Accept: 'application/json' },
			cf: { cacheTtl: Math.ceil(ttl / 1000), cacheEverything: true },
		} as RequestInit);
		if (!res.ok) {
			memo = { fetchedAt: now, url, state: null, error: `http ${res.status}` };
			return null;
		}
		const state = (await res.json()) as UnifiedState;
		memo = { fetchedAt: now, url, state };
		return state;
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		memo = { fetchedAt: now, url, state: null, error: msg };
		return null;
	}
}

/** Map FE time labels ↔ snapshot window keys. */
export const TIME_TO_WINDOW: Record<string, string> = {
	hourly: 'hour',
	daily: 'day',
	weekly: 'week',
	monthly: 'month',
	'all-time': 'all_time',
	hour: 'hour',
	day: 'day',
	week: 'week',
	month: 'month',
	all_time: 'all_time',
};

/**
 * Sum territory counts for a name across a grain×window board (row.score or territories list length).
 */
export function factionBoardStats(
	state: UnifiedState | null,
	name: string,
	opts: { time?: string; grain?: string } = {},
): { territories: number; rank: number | null; ip_count: number } {
	const n = String(name || '').trim();
	const window = TIME_TO_WINDOW[String(opts.time || 'monthly')] || 'month';
	const grain = String(opts.grain || 'colo');
	const rows = state?.scores?.[window]?.[grain];
	if (!n || !Array.isArray(rows)) {
		return { territories: 0, rank: null, ip_count: 0 };
	}

	const ranked = [...rows].sort((a, b) => {
		const sa = Number(a.score ?? 0);
		const sb = Number(b.score ?? 0);
		if (sb !== sa) return sb - sa;
		const ia = Number(a.ip_count ?? 0);
		const ib = Number(b.ip_count ?? 0);
		if (ib !== ia) return ib - ia;
		return String(a.name || '').localeCompare(String(b.name || ''));
	});

	let territories = 0;
	let ip_count = 0;
	let rank: number | null = null;
	for (let i = 0; i < ranked.length; i++) {
		const row = ranked[i];
		if (String(row.name || '') !== n) continue;
		rank = i + 1;
		ip_count = Number(row.ip_count ?? 0);
		if (typeof row.territories === 'number') {
			territories = row.territories;
		} else if (typeof row.territories === 'string' && row.territories.trim()) {
			territories = row.territories.split(',').filter(Boolean).length;
		} else {
			territories = Number(row.score ?? 0);
		}
		break;
	}
	return { territories, rank, ip_count };
}

/** Territory ids held by `name` on a grain×window board (comma list or empty). */
export function factionHoldIds(
	state: UnifiedState | null,
	name: string,
	opts: { time?: string; grain?: string } = {},
): string[] {
	const n = String(name || '').trim();
	const window = TIME_TO_WINDOW[String(opts.time || 'monthly')] || 'month';
	const grain = String(opts.grain || 'colo');
	const rows = state?.scores?.[window]?.[grain];
	if (!n || !Array.isArray(rows)) return [];
	const row = rows.find((r) => String(r.name || '') === n);
	if (!row) return [];
	if (typeof row.territories === 'string' && row.territories.trim()) {
		return row.territories
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
	}
	return [];
}

/** Flip event from snapshot `events`. */
export type SnapshotFlipEvent = {
	kind: 'flip';
	time_ms: number;
	window: string;
	ttype: string;
	id: string;
	from: string;
	to: string;
};

/**
 * Flips involving `name` as from or to (newest-first snapshot order, capped).
 * Used by ics/rss scheduled claim formats — never hits Dallas.
 */
export function flipsForName(
	state: UnifiedState | null,
	name: string,
	limit = 50,
): SnapshotFlipEvent[] {
	const n = String(name || '').trim();
	const events = state?.events;
	if (!n || !Array.isArray(events) || events.length === 0) return [];

	const out: SnapshotFlipEvent[] = [];
	for (const raw of events) {
		const ev = raw as Record<string, unknown>;
		if (ev?.kind !== 'flip') continue;
		const from = typeof ev.from === 'string' ? ev.from : '';
		const to = typeof ev.to === 'string' ? ev.to : '';
		if (from !== n && to !== n) continue;
		out.push({
			kind: 'flip',
			time_ms: typeof ev.time_ms === 'number' ? ev.time_ms : 0,
			window: typeof ev.window === 'string' ? ev.window : '',
			ttype: typeof ev.ttype === 'string' ? ev.ttype : '',
			id: typeof ev.id === 'string' ? ev.id : '',
			from,
			to,
		});
		if (out.length >= limit) break;
	}
	return out;
}
