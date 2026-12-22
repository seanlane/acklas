// test/index.spec.ts
import { env, createExecutionContext, waitOnExecutionContext, SELF } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker, { CORS_ORIGINS, corsAllowOrigin, __test } from '../src/index';
import type { ClaimSubmission } from '../src/types';
import { resetRepeatSkipDeps, setRepeatSkipDeps } from '../src/repeatSkip';
// Vite ?raw — readable inside vitest-pool-workers (node:fs is not).
// Assert against wrangler.example.toml only — wrangler.toml is gitignored and
// make test-worker may cp the example onto it, so example===real is a tautology in CI.
// Local drift of a secrets-bearing wrangler.toml vs example is an operator concern.
import exampleToml from '../wrangler.example.toml?raw';
import indexSrc from '../src/index.ts?raw';

/** Keep in sync with wrangler.example.toml compatibility_date. */
const EXPECTED_COMPATIBILITY_DATE = '2025-09-06';

// For now, you'll need to do something like this to get a correctly-typed
// `Request` to pass to `worker.fetch()`.
const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const sampleClaim = (name: string, overrides: Partial<ClaimSubmission> = {}): ClaimSubmission => ({
	ip: '192.0.2.1',
	name,
	asn: 1,
	colo: 'SJC',
	country: 'US',
	region: 'US-CA',
	metro: null,
	city: 'San Jose',
	time_ms: 1,
	...overrides,
});

type FakeClock = {
	now: () => number;
	tick: (ms: number) => Promise<void>;
	awaitSettled: <T>(p: Promise<T>, stepMs?: number, maxSteps?: number) => Promise<T>;
};

/** Controllable clock for retry backoff (postBatch) tests. */
function installFakeClock(): FakeClock {
	let now = 1_000_000;
	const waits: Array<{ until: number; resolve: () => void }> = [];

	__test.setNow(() => now);
	__test.setSleep((ms: number) =>
		new Promise<void>((resolve) => {
			waits.push({ until: now + ms, resolve });
		}),
	);

	const tick = async (ms: number) => {
		now += ms;
		const ready: Array<() => void> = [];
		const remaining: typeof waits = [];
		for (const w of waits) {
			if (w.until <= now) ready.push(w.resolve);
			else remaining.push(w);
		}
		waits.length = 0;
		waits.push(...remaining);
		for (const r of ready) r();
		await Promise.resolve();
		await Promise.resolve();
	};

	return {
		now: () => now,
		tick,
		awaitSettled: async <T>(p: Promise<T>, stepMs = 50, maxSteps = 2000): Promise<T> => {
			let settled = false;
			let value!: T;
			let err: unknown;
			void p.then(
				(v) => {
					settled = true;
					value = v;
				},
				(e) => {
					settled = true;
					err = e;
				},
			);
			for (let i = 0; i < maxSteps && !settled; i++) {
				const nextUntil = waits.reduce(
					(min, w) => Math.min(min, w.until),
					Number.POSITIVE_INFINITY,
				);
				const step =
					waits.length > 0
						? Math.max(1, Math.min(stepMs, nextUntil - now))
						: stepMs;
				await tick(step);
			}
			if (!settled) throw new Error('promise did not settle under fake clock');
			if (err !== undefined) throw err;
			return value;
		},
	};
}

const mockLimiters = {
	APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: true }) },
	APP_WORKER_IP_LIMITER: { limit: async () => ({ success: true }) },
};

describe('wrangler.example.toml binding parity', () => {
	it('limiter bindings and compatibility_date match example + indexSrc', () => {
		// Required ratelimit binding names must appear in both example config and worker code.
		// Renaming/deleting either side fails CI without needing a committed wrangler.toml.
		expect(exampleToml).toContain('name = "APP_WORKER_NAME_LIMITER"');
		expect(exampleToml).toContain('name = "APP_WORKER_IP_LIMITER"');
		expect(exampleToml).toContain('name = "FEED_HUB"');
		expect(exampleToml).toContain('script_name = "feed-staging"');
		expect(exampleToml).toContain('script_name = "feed-prod"');
		expect(exampleToml).not.toContain('MY_WORKER_');
		expect(indexSrc).toContain('APP_WORKER_NAME_LIMITER');
		expect(indexSrc).toContain('APP_WORKER_IP_LIMITER');
		expect(indexSrc).toContain('FEED_HUB');
		expect(indexSrc).not.toContain('MY_WORKER_');

		const exampleDate = exampleToml.match(/^compatibility_date\s*=\s*"([^"]+)"/m)?.[1];
		expect(exampleDate).toBe(EXPECTED_COMPATIBILITY_DATE);
	});
});

describe('Claim worker', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		// Most scheduler tests use a zero coalesce window; delayed-claim overrides.
		__test.setBatchIntervalMs(0);
	});

	afterEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
	});

	it('responds with API documentation HTML (unit style)', async () => {
		const request = new IncomingRequest('http://example.com/');
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);
		await waitOnExecutionContext(ctx);
		const text = await response.text();
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(text).toContain('API Documentation');
		expect(text).toContain('Endpoint: <code>/</code>');
		expect(text).toContain('Endpoint: <code>/claim?name=example</code>');
	});

	it('responds with API documentation HTML (integration style)', async () => {
		const response = await SELF.fetch('https://example.com/');
		const text = await response.text();
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
		expect(text).toContain('API Documentation');
		expect(text).toContain('Endpoint: <code>/</code>');
		expect(text).toContain('Endpoint: <code>/claim?name=example</code>');
	});

	it('includes Vite CORS origin http://localhost:5173', () => {
		expect(CORS_ORIGINS).toContain('http://localhost:5173');
		expect(CORS_ORIGINS).toContain('https://acklas.com');
		expect(CORS_ORIGINS).toContain('https://www.acklas.com');
		expect(CORS_ORIGINS).toContain('https://dev.acklas.com');
		expect(CORS_ORIGINS).toContain('https://staging.acklas.pages.dev');
		expect(CORS_ORIGINS).toContain('http://localhost:3000');
	});

	it('corsAllowOrigin accepts any localhost port for scratch preview', () => {
		expect(corsAllowOrigin('http://localhost:8765')).toBe('http://localhost:8765');
		expect(corsAllowOrigin('http://localhost:8767')).toBe('http://localhost:8767');
		expect(corsAllowOrigin('http://127.0.0.1:9000')).toBe('http://127.0.0.1:9000');
		expect(corsAllowOrigin('https://evil.example')).toBeUndefined();
	});

	it('CORS preflight allows Origin http://localhost:5173', async () => {
		const request = new IncomingRequest('http://example.com/claim?name=x', {
			method: 'OPTIONS',
			headers: {
				Origin: 'http://localhost:5173',
				'Access-Control-Request-Method': 'GET',
			},
		});
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);
		await waitOnExecutionContext(ctx);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:5173');
	});

	it('CORS preflight allows scratch Origin http://localhost:8767', async () => {
		const request = new IncomingRequest('http://example.com/claim?name=x', {
			method: 'OPTIONS',
			headers: {
				Origin: 'http://localhost:8767',
				'Access-Control-Request-Method': 'GET',
			},
		});
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, env, ctx);
		await waitOnExecutionContext(ctx);
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('http://localhost:8767');
	});

	it('responds with GIF binary data for /claim.gif route', async () => {
		const mockEnv = {
			...env,
			...mockLimiters,
			QUEUE: { send: async () => {} },
		};
		
		const request = new IncomingRequest('http://example.com/claim.gif?name=test', {
			headers: {
				'CF-Connecting-IP': '192.0.2.1'
			}
		});
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, mockEnv, ctx);
		await waitOnExecutionContext(ctx);
		
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('image/gif');
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		
		const arrayBuffer = await response.arrayBuffer();
		const expectedGifData = new Uint8Array([
			0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00,
			0x00, 0x00, 0x00, 0x00, 0xFF, 0xFF, 0xFF, 0x21, 0xF9, 0x04, 0x01, 0x00,
			0x00, 0x00, 0x00, 0x2C, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
			0x00, 0x02, 0x02, 0x4C, 0x01, 0x00, 0x3B
		]);
		const receivedGifData = new Uint8Array(arrayBuffer);
		expect(receivedGifData).toEqual(expectedGifData);
	});

	it('responds with JSON for /claim route', async () => {
		const mockEnv = {
			...env,
			...mockLimiters,
			QUEUE: { send: async () => {} },
		};
		
		const request = new IncomingRequest('http://example.com/claim?name=test', {
			headers: {
				'CF-Connecting-IP': '192.0.2.1',
				'Accept': 'application/json'
			}
		});
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, mockEnv, ctx);
		await waitOnExecutionContext(ctx);
		
		expect(response.status).toBe(200);
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		
		const json = await response.json();
		expect(json).toHaveProperty('name', 'test');
		expect(json).toHaveProperty('recordedIp', '192.0.2.1');
		expect(json).toHaveProperty('time_ms');
		expect(typeof json.time_ms).toBe('number');
		expect(json).toMatchObject({
			name: 'test',
			recordedIp: '192.0.2.1',
		});
		// Public JSON must not leak visitor IP/geo beyond the FE receipt subset.
		expect(json).not.toHaveProperty('originalIp');
		expect(json).not.toHaveProperty('postalCode');
		expect(json).not.toHaveProperty('city');
		expect(json).not.toHaveProperty('asn');
		// No wildcard CORS on JSON — third-party pages must not read the body.
		expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
	});

	/**
	 * Cloudflare reports XX when it has no country data for the client and T1 for a Tor exit node.
	 * Neither is a place, so neither may reach the engine as a country or as a region prefix — it
	 * would score a territory the map can never draw. Asserted on the queued submission, which is
	 * what the engine actually sees, not just on the response body.
	 */
	const claimWithCf = async (cf: Record<string, unknown>) => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			...mockLimiters,
			QUEUE: { send: async (body: { batch: ClaimSubmission[] }) => { sends.push(body); } },
		};
		const request = new IncomingRequest('http://example.com/claim?name=test', {
			headers: {
				'CF-Connecting-IP': '192.0.2.1',
				Accept: 'application/json',
				'CF-IPCountry': cf.country as string,
			},
			cf: cf as unknown as IncomingRequestCfProperties,
		});
		const ctx = createExecutionContext();
		const response = await worker.fetch(request, mockEnv as Env, ctx);
		await waitOnExecutionContext(ctx);
		return { response, body: (await response.json()) as Record<string, unknown>, sends };
	};

	it.each(['XX', 'T1'])('nulls country and region for pseudo-country %s, keeping the colo', async (pseudo) => {
		const { response, body, sends } = await claimWithCf({
			colo: 'SJC',
			country: pseudo,
			regionCode: 'CA',
		});

		// Still an accepted claim: a Tor request should score its colo, just not a fake country.
		expect(response.status).toBe(200);
		expect(sends).toHaveLength(1);
		const [submitted] = sends[0].batch;
		expect(submitted.country).toBeNull();
		expect(submitted.region).toBeNull();
		expect(submitted.colo).toBe('SJC');
		expect(body.country).toBeNull();
		expect(body.region).toBeNull();
		// Public JSON omits headerCountry; audit trail stays on the queued submission only.
		expect(body).not.toHaveProperty('headerCountry');
		expect(submitted.colo).toBe('SJC');
		void pseudo;
	});

	it('leaves a real ISO country and its composed region alone', async () => {
		const { sends } = await claimWithCf({ colo: 'SJC', country: 'US', regionCode: 'CA' });
		const [submitted] = sends[0].batch;
		expect(submitted.country).toBe('US');
		expect(submitted.region).toBe('US-CA');
		expect(submitted.colo).toBe('SJC');
	});

	it('delayed single claim: no QUEUE.send until coalesce window elapses', async () => {
		__test.setBatchIntervalMs(30);
		const sends: unknown[] = [];
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: unknown) => { sends.push(body); },
				sendBatch: async () => { throw new Error('sendBatch must not be used'); },
			},
		};

		const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('solo'));
		expect(owned).toBeTruthy();
		expect(sends).toHaveLength(0);
		expect(__test.getClaimBatch()).toHaveLength(1);

		await new Promise((r) => setTimeout(r, 5));
		expect(sends).toHaveLength(0);

		await owned!.promise;
		expect(sends).toHaveLength(1);
		expect((sends[0] as { batch: ClaimSubmission[] }).batch.map((c) => c.name)).toEqual(['solo']);
		expect(__test.isSchedulerRunning()).toBe(false);
	});

	it('concurrent same-isolate claims coalesce into one QUEUE.send', async () => {
		__test.setBatchIntervalMs(20);
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => { sends.push(body); },
				sendBatch: async () => { throw new Error('sendBatch must not be used'); },
			},
		};

		const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('a'));
		const second = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('b'));
		const third = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('c'));
		expect(owned).toBeTruthy();
		expect(second).toBeNull();
		expect(third).toBeNull();
		expect(__test.getClaimBatch()).toHaveLength(3);

		await owned!.promise;
		expect(sends).toHaveLength(1);
		expect(sends[0].batch.map((c) => c.name)).toEqual(['a', 'b', 'c']);
	});

	it('101 claims split 100+1 across two QUEUE.send calls', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => { sends.push(body); },
			},
		};

		const schedulers: Array<Promise<void>> = [];
		for (let i = 0; i < 101; i++) {
			const created = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`n${i}`));
			if (created) schedulers.push(created.promise);
		}
		await Promise.all(schedulers);
		const late = __test.getScheduledFlush();
		if (late) await late;

		expect(sends.length).toBeGreaterThanOrEqual(2);
		const sizes = sends.map((s) => s.batch.length);
		expect(sizes.reduce((a, b) => a + b, 0)).toBe(101);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(100);
		const names = sends.flatMap((s) => s.batch.map((c) => c.name));
		expect(names).toEqual(Array.from({ length: 101 }, (_, i) => `n${i}`));
	});

	it('UTF-8 byte-boundary splitting stays at or below 128 KiB per envelope', () => {
		const big = 'x'.repeat(3000);
		const claims = Array.from({ length: 50 }, (_, i) => sampleClaim(`${big}-${i}`));
		const chunks = __test.splitClaimsForQueue(claims);
		expect(chunks.length).toBeGreaterThan(1);
		for (const chunk of chunks) {
			expect(chunk.length).toBeGreaterThan(0);
			expect(chunk.length).toBeLessThanOrEqual(100);
			expect(__test.envelopeBytes(chunk)).toBeLessThan(__test.constants.MAX_ENVELOPE_BYTES);
		}
		expect(chunks.flat().map((c) => c.name)).toEqual(claims.map((c) => c.name));

		const unit = sampleClaim('y'.repeat(4000));
		let batch: ClaimSubmission[] = [];
		while (
			batch.length < 99 &&
			__test.envelopeBytes(batch.concat(unit)) <= __test.constants.MAX_ENVELOPE_BYTES
		) {
			batch = batch.concat(unit);
		}
		const over = batch.concat(unit);
		expect(__test.envelopeBytes(over)).toBeGreaterThanOrEqual(__test.constants.MAX_ENVELOPE_BYTES);
		const split = __test.splitClaimsForQueue(over);
		expect(split.length).toBe(2);
		expect(__test.envelopeBytes(split[0])).toBeLessThan(__test.constants.MAX_ENVELOPE_BYTES);
		expect(__test.envelopeBytes(split[1])).toBeLessThan(__test.constants.MAX_ENVELOPE_BYTES);
		expect(split[0].length + split[1].length).toBe(over.length);
	});

	it('threshold/timer races deliver each claim exactly once', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => { sends.push(body); },
			},
		};

		const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('t0'));
		for (let i = 1; i < 100; i++) {
			await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`t${i}`));
		}
		await owned!.promise;

		const names = sends.flatMap((s) => s.batch.map((c) => c.name));
		expect(names.sort()).toEqual(
			Array.from({ length: 100 }, (_, i) => `t${i}`).sort(),
		);
		expect(new Set(names).size).toBe(100);
	});

	it('arrivals during send are drained by owning scheduler', async () => {
		let releaseSend!: () => void;
		let firstSendStarted!: () => void;
		const sendGate = new Promise<void>((r) => { releaseSend = r; });
		const started = new Promise<void>((r) => { firstSendStarted = r; });
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		let sendCount = 0;
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => {
					sendCount++;
					sends.push(body);
					if (sendCount === 1) {
						firstSendStarted();
						await sendGate;
					}
				},
			},
		};

		const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('first'));
		await started;
		expect(sendCount).toBe(1);
		const late = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('during'));
		expect(late).toBeNull();
		releaseSend();
		await owned!.promise;

		const names = sends.flatMap((s) => s.batch.map((c) => c.name));
		expect(names).toContain('first');
		expect(names).toContain('during');
		expect(names.filter((n) => n === 'first' || n === 'during')).toHaveLength(2);
		expect(__test.getClaimBatch()).toEqual([]);
	});

	it('QUEUE.send first-fail then success delivers once with reclaim order', async () => {
		const clock = installFakeClock();
		const sends: Array<{ batch: ClaimSubmission[]; workerId?: string; workerTimestamp?: number }> = [];
		let attempts = 0;
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[]; workerId?: string; workerTimestamp?: number }) => {
					attempts++;
					sends.push(body);
					if (attempts === 1) throw new Error('transient');
				},
			},
		};
		const batch = [sampleClaim('a')];
		const ok = await clock.awaitSettled(__test.postBatch(mockEnv as Env, batch));
		expect(ok).toBe(true);
		expect(sends).toHaveLength(2);
		expect(sends[1].batch).toEqual(batch);
		expect(sends[1].workerId).toBe('worker-test');
		// Retries keep the original detach timestamp.
		expect(sends[1].workerTimestamp).toBe(sends[0].workerTimestamp);
		expect(__test.getClaimBatch()).toEqual([]);
	});

	it('terminal failure emits full-payload structured telemetry; no silent drop', async () => {
		const clock = installFakeClock();
		const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
		const mockEnv = {
			...env,
			QUEUE: {
				send: async () => {
					throw new Error('down');
				},
			},
		};
		const batch = [sampleClaim('drop-me')];
		const ok = await clock.awaitSettled(__test.postBatch(mockEnv as Env, batch), 1_000);
		expect(ok).toBe(false);
		expect(__test.getClaimBatch()).toEqual([]);
		const logged = errorSpy.mock.calls
			.map((c) => c[0])
			.find((arg) => typeof arg === 'string' && arg.includes('queue_send_terminal_failure'));
		expect(logged).toBeTruthy();
		const parsed = JSON.parse(String(logged));
		expect(parsed.event).toBe('queue_send_terminal_failure');
		expect(parsed.attempts).toBeGreaterThanOrEqual(1);
		expect(parsed.byteSize).toBeGreaterThan(0);
		expect(parsed.envelope.batch[0].name).toBe('drop-me');
		errorSpy.mockRestore();
	});

	it('retry budget stays below waitUntil 30s ceiling', () => {
		expect(__test.constants.WAIT_UNTIL_BUDGET_MS).toBeLessThan(30_000);
		expect(__test.constants.DEFAULT_BATCH_INTERVAL_MS).toBeLessThanOrEqual(2000);
	});

	it('concurrent claims queued during failed send survive (reclaim count/order)', async () => {
		const clock = installFakeClock();
		let resolveFirst!: () => void;
		const firstSendGate = new Promise<void>((r) => { resolveFirst = r; });
		let sendCount = 0;
		const mockEnv = {
			...env,
			QUEUE: {
				send: async () => {
					sendCount++;
					if (sendCount === 1) {
						await firstSendGate;
						throw new Error('fail-once');
					}
				},
			},
		};

		const failedBatch = [sampleClaim('failed')];
		const postPromise = __test.postBatch(mockEnv as Env, failedBatch);
		for (let i = 0; i < 50 && sendCount === 0; i++) await Promise.resolve();

		__test.setClaimBatch([sampleClaim('survivor')]);
		resolveFirst();
		await clock.awaitSettled(postPromise);

		const remaining = __test.getClaimBatch();
		expect(remaining.map((c) => c.name)).toContain('survivor');
		expect(remaining.filter((c) => c.name === 'failed')).toHaveLength(0);
	});

	it('scheduler recovers: later request creates a new anchored scheduler', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => { sends.push(body); },
			},
		};

		const first = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('wave1'));
		await first!.promise;
		expect(__test.isSchedulerRunning()).toBe(false);

		const second = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('wave2'));
		expect(second).toBeTruthy();
		expect(second!.promise).not.toBe(first!.promise);
		await second!.promise;
		expect(sends.map((s) => s.batch[0].name)).toEqual(['wave1', 'wave2']);
	});

	it('never calls QUEUE.sendBatch (coalesce uses QUEUE.send + batchEnvelope)', async () => {
		const sendBatch = vi.fn(async () => {});
		const send = vi.fn(async () => {});
		const mockEnv = {
			...env,
			QUEUE: { send, sendBatch },
		};
		const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('x'));
		await owned!.promise;
		expect(send).toHaveBeenCalled();
		expect(sendBatch).not.toHaveBeenCalled();
	});

	it.each([
		{ name: 'json-200', path: '/claim?name=ok', accept: 'application/json', ip: '192.0.2.1', status: 200 },
		{ name: 'gif-route', path: '/claim.gif?name=ok', accept: null, ip: '192.0.2.1', status: 200 },
		{ name: 'gif-accept', path: '/claim?name=ok', accept: 'image/gif', ip: '192.0.2.1', status: 200 },
		{ name: 'no-accept-204', path: '/claim?name=ok', accept: null, ip: '192.0.2.1', status: 204 },
		{ name: 'invalid-name-400', path: '/claim?name=', accept: 'application/json', ip: '192.0.2.1', status: 400 },
		{ name: 'rate-limit-429', path: '/claim?name=ok', accept: 'application/json', ip: '192.0.2.1', status: 429, rateLimit: false },
		{ name: 'missing-ip-500', path: '/claim?name=ok', accept: 'application/json', ip: null, status: 500 },
	])('Cache-Control no-store on $name', async ({ path, accept, ip, status, rateLimit }) => {
		const mockEnv = {
			...env,
			APP_WORKER_NAME_LIMITER: {
				limit: async () => ({ success: rateLimit !== false }),
			},
			APP_WORKER_IP_LIMITER: {
				limit: async () => ({ success: rateLimit !== false }),
			},
			QUEUE: { send: async () => {} },
		};
		const headers: Record<string, string> = {};
		if (accept !== null) headers['Accept'] = accept;
		if (ip !== null) headers['CF-Connecting-IP'] = ip;
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest(`http://example.com${path}`, { headers }),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		expect(response.status).toBe(status);
		expect(response.headers.get('Cache-Control')).toBe('no-store');
	});

	describe('path router + format registry', () => {
		const claimEnv = (sends: Array<{ batch: ClaimSubmission[] }> = []) => ({
			...env,
			...mockLimiters,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => {
					sends.push(body);
				},
			},
		});

		it.each([
			{
				label: 'path name only → txt + claim (no Accept)',
				path: '/claim/sean',
				method: 'GET' as const,
				queuedName: 'sean',
				status: 200,
				contentType: 'text/plain; charset=utf-8',
			},
			{
				label: 'registered gif ext → gif + claim sean',
				path: '/claim/sean.gif',
				method: 'GET' as const,
				queuedName: 'sean',
				status: 200,
				contentType: 'image/gif',
			},
			{
				label: 'POST path claims → txt',
				path: '/claim/poster',
				method: 'POST' as const,
				queuedName: 'poster',
				status: 200,
				contentType: 'text/plain; charset=utf-8',
			},
			{
				label: 'HEAD path claims without body',
				path: '/claim/header.gif',
				method: 'HEAD' as const,
				queuedName: 'header',
				status: 200,
				contentType: 'image/gif',
			},
		])('$label', async ({ path, method, queuedName, status, contentType }) => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const mockEnv = claimEnv(sends);
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest(`http://example.com${path}`, {
					method,
					headers: { 'CF-Connecting-IP': '192.0.2.1' },
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(status);
			expect(response.headers.get('Cache-Control')).toBe('no-store');
			expect(response.headers.get('Content-Type')).toBe(contentType);
			if (method === 'HEAD') {
				expect(await response.arrayBuffer()).toHaveProperty('byteLength', 0);
			}
			await new Promise((r) => setTimeout(r, 0));
			expect(
				__test.getClaimBatch().some((c) => c.name === queuedName) ||
					sends.some((s) => s.batch.some((c) => c.name === queuedName)),
			).toBe(true);
		});

		it('bare path with browser Accept returns HTML confirmation', async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const mockEnv = claimEnv(sends);
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/sean', {
					headers: {
						'CF-Connecting-IP': '192.0.2.1',
						Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
					},
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toContain('text/html');
			expect(await response.text()).toMatch(/has now been claimed/);
			await new Promise((r) => setTimeout(r, 0));
			expect(sends[0]?.batch[0]?.name).toBe('sean');
		});

		it('path .json omits PII and does not set wildcard CORS', async () => {
			const mockEnv = claimEnv();
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/carol.json', {
					headers: {
						'CF-Connecting-IP': '192.0.2.1',
						Origin: 'https://evil.example',
					},
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(200);
			const json = JSON.parse(await response.text()) as Record<string, unknown>;
			expect(json.name).toBe('carol');
			expect(json).not.toHaveProperty('originalIp');
			expect(json).not.toHaveProperty('postalCode');
			expect(response.headers.get('Access-Control-Allow-Origin')).not.toBe('*');
			await new Promise((r) => setTimeout(r, 0));
		});

		it('unknown path suffix (dots in name) → 400, no claim', async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const mockEnv = claimEnv(sends);
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/sean.foo', {
					headers: { 'CF-Connecting-IP': '192.0.2.1' },
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(400);
			await new Promise((r) => setTimeout(r, 0));
			expect(sends).toHaveLength(0);
			expect(__test.getClaimBatch().some((c) => c.name.includes('.'))).toBe(false);
		});

		it('legacy query Accept JSON unchanged for FE', async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const mockEnv = claimEnv(sends);
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim?name=fe-user', {
					headers: {
						'CF-Connecting-IP': '192.0.2.1',
						Accept: 'application/json',
					},
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toBe('application/json');
			const json = (await response.json()) as { name: string };
			expect(json.name).toBe('fe-user');
		});

		it('OPTIONS path does not enqueue a claim', async () => {
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const mockEnv = claimEnv(sends);
			__test.resetBatchState();
			const ctx = createExecutionContext();
			const response = await worker.fetch(
				new IncomingRequest('http://example.com/claim/opts', {
					method: 'OPTIONS',
					headers: {
						Origin: 'http://localhost:5173',
						'Access-Control-Request-Method': 'GET',
						'CF-Connecting-IP': '192.0.2.1',
					},
				}),
				mockEnv,
				ctx,
			);
			await waitOnExecutionContext(ctx);
			expect(response.status).toBeLessThan(500);
			expect(__test.getClaimBatch()).toHaveLength(0);
			expect(sends).toHaveLength(0);
		});
	});

	it('envelope workerTimestamp is set at detach, stable across retry, new per batch', async () => {
		const clock = installFakeClock();
		const sends: Array<{ batch: ClaimSubmission[]; workerTimestamp: number }> = [];
		let attempts = 0;
		const mockEnv = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[]; workerTimestamp: number }) => {
					attempts++;
					sends.push(body);
					if (attempts === 1) throw new Error('transient');
				},
			},
		};

		const tDetach = clock.now();
		const ok = await clock.awaitSettled(
			__test.postBatch(mockEnv as Env, [sampleClaim('ts1')]),
		);
		expect(ok).toBe(true);
		expect(sends[0].workerTimestamp).toBe(tDetach);
		expect(sends[1].workerTimestamp).toBe(tDetach);

		await clock.tick(500);
		attempts = 0;
		const tLater = clock.now();
		const mockEnv2 = {
			...env,
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[]; workerTimestamp: number }) => {
					sends.push(body);
				},
			},
		};
		await clock.awaitSettled(__test.postBatch(mockEnv2 as Env, [sampleClaim('ts2')]));
		const last = sends[sends.length - 1];
		expect(last.workerTimestamp).toBe(tLater);
		expect(last.workerTimestamp).not.toBe(tDetach);
	});

	it('owning invocation waitUntil anchors scheduler; later ctx does not', async () => {
		// Non-zero window so the second request appends before the owner flushes.
		__test.setBatchIntervalMs(20);
		const sends: unknown[] = [];
		const mockEnv = {
			...env,
			...mockLimiters,
			QUEUE: {
				send: async (body: unknown) => { sends.push(body); },
			},
		};

		const ctx1 = createExecutionContext();
		const ctx2 = createExecutionContext();
		const r1 = await worker.fetch(
			new IncomingRequest('http://example.com/claim?name=one', {
				headers: { 'CF-Connecting-IP': '192.0.2.1', Accept: 'application/json' },
			}),
			mockEnv,
			ctx1,
		);
		const r2 = await worker.fetch(
			new IncomingRequest('http://example.com/claim?name=two', {
				headers: { 'CF-Connecting-IP': '192.0.2.1', Accept: 'application/json' },
			}),
			mockEnv,
			ctx2,
		);
		expect(r1.status).toBe(200);
		expect(r2.status).toBe(200);
		expect(sends).toHaveLength(0);

		await waitOnExecutionContext(ctx1);
		await waitOnExecutionContext(ctx2);
		expect(sends).toHaveLength(1);
		expect((sends[0] as { batch: ClaimSubmission[] }).batch.map((c) => c.name).sort()).toEqual([
			'one',
			'two',
		]);
	});

	describe('soft-deadline flush (B4)', () => {
		const softBudgetMs = () =>
			__test.constants.WAIT_UNTIL_BUDGET_MS - __test.constants.FINAL_FLUSH_RESERVE_MS;

		it('no stranding: soft-deadline leftovers all reach QUEUE.send', async () => {
			const clock = installFakeClock();
			expect(__test.constants.FINAL_FLUSH_RESERVE_MS).toBe(2_500);

			let releaseSend!: () => void;
			let firstSendStarted!: () => void;
			const sendGate = new Promise<void>((r) => { releaseSend = r; });
			const started = new Promise<void>((r) => { firstSendStarted = r; });
			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			let sendCount = 0;
			const mockEnv = {
				...env,
				QUEUE: {
					send: async (body: { batch: ClaimSubmission[] }) => {
						sendCount++;
						sends.push(body);
						if (sendCount === 1) {
							firstSendStarted();
							await sendGate;
						}
					},
					sendBatch: async () => { throw new Error('sendBatch must not be used'); },
				},
			};

			const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('anchor'));
			await clock.tick(1);
			await started;

			const leftoverCount = __test.constants.MAX_CLAIMS_PER_BATCH + 1;
			for (let i = 0; i < leftoverCount; i++) {
				await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`L${i}`));
			}
			expect(leftoverCount).toBeGreaterThan(__test.constants.MAX_CLAIMS_PER_BATCH);

			await clock.tick(softBudgetMs());
			releaseSend();
			await clock.awaitSettled(owned!.promise);

			const names = sends.flatMap((s) => s.batch.map((c) => c.name));
			expect(names).toContain('anchor');
			for (let i = 0; i < leftoverCount; i++) {
				expect(names).toContain(`L${i}`);
			}
			expect(names).toHaveLength(1 + leftoverCount);
			expect(sends.length).toBeGreaterThanOrEqual(3); // anchor + 100 + 1
			expect(__test.getClaimBatch()).toEqual([]);
			expect(__test.isSchedulerRunning()).toBe(false);
		});

		it('drop telemetered: scheduler_deadline_drop lists all undelivered', async () => {
			const clock = installFakeClock();
			const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
			const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

			let releaseSend!: () => void;
			let firstSendStarted!: () => void;
			const sendGate = new Promise<void>((r) => { releaseSend = r; });
			const started = new Promise<void>((r) => { firstSendStarted = r; });
			let sendCount = 0;
			const mockEnv = {
				...env,
				QUEUE: {
					send: async () => {
						sendCount++;
						if (sendCount === 1) {
							firstSendStarted();
							await sendGate;
							return;
						}
						throw new Error('queue down');
					},
				},
			};

			const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('ok'));
			await clock.tick(1);
			await started;

			const dropNames = ['d0', 'd1', 'd2'];
			for (const name of dropNames) {
				await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(name));
			}

			// Past hard deadline so leftover flush terminals on first attempt.
			await clock.tick(__test.constants.WAIT_UNTIL_BUDGET_MS + 1);
			releaseSend();
			await clock.awaitSettled(owned!.promise);

			const flushLog = logSpy.mock.calls
				.map((c) => c[0])
				.find((arg) => typeof arg === 'string' && arg.includes('scheduler_deadline_flush'));
			expect(flushLog).toBeTruthy();

			const dropLogs = errorSpy.mock.calls
				.map((c) => c[0])
				.filter((arg) => typeof arg === 'string' && arg.includes('scheduler_deadline_drop'));
			expect(dropLogs).toHaveLength(1);
			const parsed = JSON.parse(String(dropLogs[0]));
			expect(parsed.event).toBe('scheduler_deadline_drop');
			expect(parsed.dropped.map((c: ClaimSubmission) => c.name).sort()).toEqual([...dropNames].sort());
			expect(parsed.claims).toBe(dropNames.length);
			expect(__test.getClaimBatch()).toEqual([]);

			logSpy.mockRestore();
			errorSpy.mockRestore();
		});

		it('successor anchoring: slot free before flush resolves', async () => {
			const clock = installFakeClock();

			let releaseFirst!: () => void;
			let firstStarted!: () => void;
			const firstGate = new Promise<void>((r) => { releaseFirst = r; });
			const firstStartedP = new Promise<void>((r) => { firstStarted = r; });

			let releaseFlush!: () => void;
			let flushStarted!: () => void;
			const flushGate = new Promise<void>((r) => { releaseFlush = r; });
			const flushStartedP = new Promise<void>((r) => { flushStarted = r; });

			let sendCount = 0;
			const mockEnv = {
				...env,
				QUEUE: {
					send: async () => {
						sendCount++;
						if (sendCount === 1) {
							firstStarted();
							await firstGate;
							return;
						}
						flushStarted();
						await flushGate;
					},
				},
			};

			const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('wave0'));
			await clock.tick(1);
			await firstStartedP;

			await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('leftover'));
			await clock.tick(softBudgetMs());
			releaseFirst();
			await flushStartedP;

			expect(__test.isSchedulerRunning()).toBe(false);
			const successor = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('wave1'));
			expect(successor).toBeTruthy();
			expect(successor!.promise).not.toBe(owned!.promise);

			releaseFlush();
			await clock.awaitSettled(owned!.promise);
			await clock.tick(1);
			await clock.awaitSettled(successor!.promise);
		});

		it('coalesce does not degenerate across drain iterations', async () => {
			const clock = installFakeClock();
			__test.setBatchIntervalMs(100);

			const sends: Array<{ batch: ClaimSubmission[] }> = [];
			const sendGates: Array<{ started: Promise<void>; release: () => void }> = [];
			let sendCount = 0;
			const mockEnv = {
				...env,
				QUEUE: {
					send: async (body: { batch: ClaimSubmission[] }) => {
						sendCount++;
						sends.push(body);
						if (sendCount <= 3) {
							let release!: () => void;
							let resolveStarted!: () => void;
							const started = new Promise<void>((r) => { resolveStarted = r; });
							const gate = new Promise<void>((r) => { release = r; });
							sendGates.push({ started, release });
							resolveStarted();
							await gate;
						}
					},
				},
			};

			const pumpUntilSend = async (n: number) => {
				for (let j = 0; j < 200 && sendGates.length < n; j++) {
					await clock.tick(1);
					await Promise.resolve();
					await Promise.resolve();
				}
				expect(sendGates.length).toBe(n);
				await sendGates[n - 1].started;
			};

			// Seed first coalesce window with multiple claims.
			const owned = await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('i0-a'));
			await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim('i0-b'));
			await clock.tick(100);
			await pumpUntilSend(1);

			for (let iter = 0; iter < 3; iter++) {
				// Arrivals during send land in the next coalesce window.
				await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`i${iter + 1}-a`));
				await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`i${iter + 1}-b`));
				await __test.enqueueClaimSubmission(mockEnv as Env, sampleClaim(`i${iter + 1}-c`));
				sendGates[iter].release();
				// Let the owning scheduler reach the inter-iteration coalesce wait.
				await Promise.resolve();
				await Promise.resolve();

				if (iter < 2) {
					await clock.tick(100);
					await pumpUntilSend(iter + 2);
				}
			}

			await clock.awaitSettled(owned!.promise);
			expect(sends.length).toBeGreaterThanOrEqual(3);
			for (let i = 1; i < Math.min(3, sends.length); i++) {
				expect(sends[i].batch.length).toBeGreaterThan(1);
			}
		});
	});
});

type NotifyRow = {
	name: string;
	country: string | null;
	region: string | null;
	colo: string | null;
	time_ms: number;
	ip: string;
};

function memoryCache(): Cache {
	const store = new Map<string, Response>();
	return {
		async match(request: RequestInfo | URL) {
			const url = new Request(request as RequestInfo).url;
			const hit = store.get(url);
			return hit ? hit.clone() : undefined;
		},
		async put(request: RequestInfo | URL, response: Response) {
			const url = new Request(request as RequestInfo).url;
			store.set(url, response.clone());
		},
		async delete(request: RequestInfo | URL) {
			const url = new Request(request as RequestInfo).url;
			return store.delete(url);
		},
		async matchAll() {
			return [];
		},
		async keys() {
			return [];
		},
	} as unknown as Cache;
}

describe('FeedHub notify on accept', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.resetRepeatSkipDeps();
	});

	afterEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		resetRepeatSkipDeps();
	});

	const notifyEnv = (opts: {
		sends?: Array<{ batch: ClaimSubmission[] }>;
		rows?: NotifyRow[];
		appendClaim?: (row: NotifyRow) => Promise<unknown>;
		rateLimit?: boolean;
		bindHub?: boolean;
		environment?: string;
	} = {}) => {
		const rows = opts.rows ?? [];
		const sends = opts.sends ?? [];
		const appendClaim =
			opts.appendClaim ??
			(async (row: NotifyRow) => {
				rows.push(row);
				return { ok: true, clients: 0 };
			});
		return {
			env: {
				...env,
				...(opts.environment != null ? { ENVIRONMENT: opts.environment } : {}),
				APP_WORKER_NAME_LIMITER: {
					limit: async () => ({ success: opts.rateLimit !== false }),
				},
				APP_WORKER_IP_LIMITER: {
					limit: async () => ({ success: opts.rateLimit !== false }),
				},
				QUEUE: {
					send: async (body: { batch: ClaimSubmission[] }) => {
						sends.push(body);
					},
				},
				...(opts.bindHub === false
					? {}
					: {
							FEED_HUB: {
								getByName: (name: string) => {
									expect(name).toBe('global');
									return { appendClaim };
								},
							},
						}),
			},
			rows,
			sends,
		};
	};

	const claimFetch = async (
		path: string,
		mock: ReturnType<typeof notifyEnv>['env'],
		headers: Record<string, string> = {},
		origin = 'http://example.com',
	) => {
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest(`${origin}${path}`, {
				headers: { 'CF-Connecting-IP': '192.0.2.1', Accept: 'application/json', ...headers },
			}),
			mock as Env,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return response;
	};

	it('accept notifies once with a masked ip and still queues', async () => {
		const { env: mock, rows, sends } = notifyEnv();
		const response = await claimFetch('/claim?name=notify-ok', mock, {}, 'http://example.com');
		expect(response.status).toBe(200);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			name: 'notify-ok',
			ip: '192.x.x.x',
		});
		expect(rows[0].ip).not.toBe('192.0.2.1');
		expect(JSON.stringify(rows[0])).not.toMatch(/originalIp/);
		expect(sends.length).toBeGreaterThanOrEqual(1);
		expect(sends[0].batch[0].ip).toBe('192.0.2.1');
	});

	it('IPv6 notify remasks the /48 to first two hextets', async () => {
		const { env: mock, rows, sends } = notifyEnv();
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest('http://example.com/claim?name=v6-user', {
				headers: {
					'CF-Connecting-IP': '2001:db8:abcd::1',
					Accept: 'application/json',
				},
			}),
			mock as Env,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		expect(response.status).toBe(200);
		expect(rows).toHaveLength(1);
		expect(rows[0].ip).toBe('2001:db8::');
		expect(sends[0].batch[0].ip).toBe('2001:db8:abcd::');
	});

	it('gif accept also notifies', async () => {
		const { env: mock, rows } = notifyEnv();
		const response = await claimFetch(
			'/claim/gif-user.gif',
			mock,
			{ Accept: 'image/gif' },
		);
		expect(response.status).toBe(200);
		expect(rows).toHaveLength(1);
		expect(rows[0].name).toBe('gif-user');
		expect(rows[0].ip).toBe('192.x.x.x');
	});

	it('repeat-skip does not notify a second time', async () => {
		setRepeatSkipDeps({ cache: memoryCache(), ttlSeconds: 300 });
		const { env: mock, rows, sends } = notifyEnv();
		const first = await claimFetch('/claim/repeat-user.txt', mock, { Accept: 'text/plain' });
		expect(first.status).toBe(200);
		expect(rows).toHaveLength(1);
		expect(sends).toHaveLength(1);
		const second = await claimFetch('/claim/repeat-user.txt', mock, { Accept: 'text/plain' });
		expect(second.status).toBe(200);
		expect(rows).toHaveLength(1);
		expect(sends).toHaveLength(1);
	});

	it('steal-back notifies after a name change', async () => {
		setRepeatSkipDeps({ cache: memoryCache(), ttlSeconds: 300 });
		const { env: mock, rows, sends } = notifyEnv();
		await claimFetch('/claim/sean.txt', mock, { Accept: 'text/plain' });
		await claimFetch('/claim/sean2.txt', mock, { Accept: 'text/plain' });
		await claimFetch('/claim/sean.txt', mock, { Accept: 'text/plain' });
		expect(sends.map((s) => s.batch[0].name)).toEqual(['sean', 'sean2', 'sean']);
		expect(rows.map((r) => r.name)).toEqual(['sean', 'sean2', 'sean']);
	});

	it('429 / limited / invalid / dry-preview do not notify', async () => {
		const limited = notifyEnv({ rateLimit: false });
		const limitedRes = await claimFetch('/claim?name=ok', limited.env);
		expect(limitedRes.status).toBe(429);
		expect(limited.rows).toHaveLength(0);

		const fetcherLimited = notifyEnv({ rateLimit: false });
		const fetcherRes = await claimFetch('/claim/ok.gif', fetcherLimited.env, {
			Accept: 'image/gif',
		});
		expect(fetcherRes.status).toBe(200);
		expect(fetcherRes.headers.get('X-Acklas-Claim')).toBe('limited');
		expect(fetcherLimited.rows).toHaveLength(0);

		const invalid = notifyEnv();
		const invalidRes = await claimFetch('/claim?name=', invalid.env);
		expect(invalidRes.status).toBe(400);
		expect(invalid.rows).toHaveLength(0);

		const dry = notifyEnv({ environment: 'dev' });
		const dryRes = await claimFetch(
			'/claim/preview-kit.txt?dry=1',
			dry.env,
			{ Accept: 'text/plain' },
			'http://localhost:8787',
		);
		expect(dryRes.status).toBe(200);
		expect(dryRes.headers.get('X-Acklas-Preview')).toBe('dry');
		expect(dry.rows).toHaveLength(0);
		expect(dry.sends).toHaveLength(0);
	});

	it('notify rejection does not change claim status', async () => {
		const { env: mock, sends } = notifyEnv({
			appendClaim: async () => {
				throw new Error('hub down');
			},
		});
		const response = await claimFetch('/claim?name=still-ok', mock);
		expect(response.status).toBe(200);
		const json = (await response.json()) as { name: string };
		expect(json.name).toBe('still-ok');
		expect(sends.length).toBeGreaterThanOrEqual(1);
	});

	it('missing FEED_HUB skips notify and still accepts', async () => {
		const { env: mock, rows, sends } = notifyEnv({ bindHub: false });
		const response = await claimFetch('/claim?name=no-hub', mock);
		expect(response.status).toBe(200);
		expect(rows).toHaveLength(0);
		expect(sends.length).toBeGreaterThanOrEqual(1);
	});
});

