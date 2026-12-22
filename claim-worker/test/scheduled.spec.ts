import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import { buildIcsCalendar, flipUid, icsUtcStamp, foldIcsLine } from '../src/formats/ics';
import { buildAtomFeed } from '../src/formats/atom';
import { buildRssFeed, flipGuid } from '../src/formats/rss';
import { flipsForName, resetSnapshotMemo, type SnapshotFlipEvent } from '../src/snapshot';
import { FORMAT_REGISTRY } from '../src/formats';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const sampleFlips: SnapshotFlipEvent[] = [
	{
		kind: 'flip',
		time_ms: 1_700_000_000_000,
		window: 'month',
		ttype: 'country',
		id: 'US',
		from: 'alice',
		to: 'bob',
	},
	{
		kind: 'flip',
		time_ms: 1_700_000_100_000,
		window: 'week',
		ttype: 'colo',
		id: 'SJC',
		from: 'bob',
		to: 'carol',
	},
];

describe('ics / rss builders', () => {
	it('builds valid VCALENDAR with stable UIDs and REFRESH-INTERVAL', () => {
		const ics = buildIcsCalendar('bob', sampleFlips.filter((f) => f.from === 'bob' || f.to === 'bob'));
		expect(ics).toContain('BEGIN:VCALENDAR');
		expect(ics).toContain('END:VCALENDAR');
		expect(ics).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT1H');
		expect(ics).toContain(`UID:${flipUid(sampleFlips[0])}`);
		expect(ics).toMatch(/\r\n/);
		expect(icsUtcStamp(0)).toMatch(/^\d{8}T\d{6}Z$/);
	});

	it('folds long ICS lines', () => {
		const long = 'X-' + 'A'.repeat(100);
		const folded = foldIcsLine(long);
		for (const line of folded.split('\r\n')) {
			expect(line.length).toBeLessThanOrEqual(75);
		}
	});

	it('builds RSS with stable GUIDs flip-{territory}-{time_ms}', () => {
		const rss = buildRssFeed('bob', [sampleFlips[0]]);
		expect(rss).toContain('<?xml version="1.0"');
		expect(rss).toContain('<rss version="2.0">');
		expect(rss).toContain(`<guid isPermaLink="false">${flipGuid(sampleFlips[0])}</guid>`);
		expect(flipGuid(sampleFlips[0])).toBe('flip-US-1700000000000');
		// Well-formed enough for a naive XML parse of the channel wrapper
		expect(rss).toContain('</channel></rss>');
	});

	it('normalizes w.acklas.com claim origin onto acklas.com RSS/Atom links', () => {
		const rss = buildRssFeed('bob', [sampleFlips[0]], 'https://w.acklas.com');
		const atom = buildAtomFeed('bob', [sampleFlips[0]], 'https://w.acklas.com');
		expect(rss).toContain('<link>https://acklas.com/claim/bob.rss</link>');
		expect(atom).toContain('<id>https://acklas.com/claim/bob.atom</id>');
	});

	it('flipsForName filters and caps', () => {
		const state = {
			events: [
				...sampleFlips,
				{ kind: 'reroute', time_ms: 1, name: 'bob' },
				{ kind: 'flip', time_ms: 9, window: 'hour', ttype: 'colo', id: 'DFW', from: 'x', to: 'y' },
			],
		};
		const bob = flipsForName(state, 'bob', 50);
		expect(bob.map((f) => f.id)).toEqual(['US', 'SJC']);
		expect(flipsForName(state, 'nobody')).toEqual([]);
	});

	it('registry registers ics/rss/xml/atom/opml', () => {
		expect(FORMAT_REGISTRY.ics).toBeTruthy();
		expect(FORMAT_REGISTRY.rss).toBeTruthy();
		expect(FORMAT_REGISTRY.xml).toBeTruthy();
		expect(FORMAT_REGISTRY.atom).toBeTruthy();
		expect(FORMAT_REGISTRY.opml).toBeTruthy();
	});
});

describe('scheduled claim routes', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.resetRepeatSkipDeps();
		resetSnapshotMemo();
	});

	afterEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.resetRepeatSkipDeps();
		resetSnapshotMemo();
	});

	const mockEnv = (sends: Array<{ batch: ClaimSubmission[] }> = []) => {
		const snapshot = {
			schema_version: 2,
			generated_at_ms: 42,
			events: sampleFlips,
		};
		return {
			...env,
			SNAPSHOT_BASE_URL: 'https://s.test',
			APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: true }) },
			APP_WORKER_IP_LIMITER: { limit: async () => ({ success: true }) },
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => {
					sends.push(body);
				},
			},
			// Inject via global fetch override in getBadge style — scheduled uses fetchUnifiedState
			// which calls fetch(); stub with undici-less mock:
			__snapshot: snapshot,
		};
	};

	/** Patch global fetch for snapshot CDN. */
	const withSnapshotFetch = async (fn: () => Promise<void>) => {
		const original = globalThis.fetch;
		globalThis.fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('unified-state.json')) {
				return new Response(JSON.stringify({
					schema_version: 2,
					generated_at_ms: 42,
					events: sampleFlips,
				}), { status: 200, headers: { 'Content-Type': 'application/json' } });
			}
			return original(input as RequestInfo);
		}) as typeof fetch;
		try {
			await fn();
		} finally {
			globalThis.fetch = original;
		}
	};

	it('GET /claim/:name/health claims and returns ok', async () => {
		await withSnapshotFetch(async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/uptime/health', {
					headers: { 'CF-Connecting-IP': '192.0.2.9' },
				}),
				mockEnv(sends) as Env,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toContain('text/plain');
			expect(response.headers.get('X-Acklas-Claim')).toBe('ok');
			expect(await response.text()).toBe('ok\n');
			expect(sends[0]?.batch[0]?.name).toBe('uptime');
			expect(sends[0]?.batch[0]?.via).toBe('health');
		});
	});

	it('GET /claim/:name.ics returns VCALENDAR of flips', async () => {
		await withSnapshotFetch(async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/bob.ics', {
					headers: { 'CF-Connecting-IP': '192.0.2.10' },
				}),
				mockEnv(sends) as Env,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toContain('text/calendar');
			const body = await response.text();
			expect(body).toContain('BEGIN:VCALENDAR');
			expect(body).toContain('REFRESH-INTERVAL;VALUE=DURATION:PT1H');
			expect(body).toContain('UID:flip-US-1700000000000@acklas.com');
			expect(sends[0]?.batch[0]?.via).toBe('ics');
		});
	});

	it('GET /claim/:name.rss and .xml return RSS with flip GUIDs', async () => {
		await withSnapshotFetch(async () => {
			for (const ext of ['rss', 'xml'] as const) {
				__test.resetBatchState();
				const sends: Array<{ batch: ClaimSubmission[] }> = [];
				const ctx = createExecutionContext();
				const response = await worker.fetch(
					new IncomingRequest(`http://example.com/claim/bob.${ext}`, {
						headers: { 'CF-Connecting-IP': `192.0.2.${ext === 'rss' ? 11 : 12}` },
					}),
					mockEnv(sends) as Env,
					ctx,
				);
				await waitOnExecutionContext(ctx);
				expect(response.status).toBe(200);
				expect(response.headers.get('Content-Type')).toContain('rss+xml');
				const body = await response.text();
				expect(body).toContain('<rss version="2.0">');
				expect(body).toContain('flip-US-1700000000000');
				expect(sends[0]?.batch[0]?.via).toBe(ext);
			}
		});
	});

	it('GET /claim/:name.atom and .opml return snapshot flips', async () => {
		await withSnapshotFetch(async () => {
			for (const ext of ['atom', 'opml'] as const) {
				__test.resetBatchState();
				const sends: Array<{ batch: ClaimSubmission[] }> = [];
				const ctx = createExecutionContext();
				const response = await worker.fetch(
					new IncomingRequest(`http://example.com/claim/bob.${ext}`, {
						headers: { 'CF-Connecting-IP': `192.0.2.${ext === 'atom' ? 13 : 14}` },
					}),
					mockEnv(sends) as Env,
					ctx,
				);
				await waitOnExecutionContext(ctx);
				expect(response.status).toBe(200);
				const body = await response.text();
				if (ext === 'atom') {
					expect(response.headers.get('Content-Type')).toContain('atom+xml');
					expect(body).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
					expect(body).toContain('flip-US-1700000000000');
				} else {
					expect(response.headers.get('Content-Type')).toContain('opml');
					expect(body).toContain('<opml version="2.0">');
					expect(body).toContain('US month');
				}
				expect(sends[0]?.batch[0]?.via).toBe(ext);
			}
		});
	});
});
