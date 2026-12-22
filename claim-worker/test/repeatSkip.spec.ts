import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

/** Minimal Cache stub for repeat-skip tests (avoids shared caches.default pollution). */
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

describe('repeat-skip Cache API', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.setRepeatSkipDeps({ cache: memoryCache(), ttlSeconds: 300 });
	});

	afterEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.resetRepeatSkipDeps();
	});

	const claimOnce = async (name: string, sends: Array<{ batch: ClaimSubmission[] }>) => {
		const mockEnv = {
			...env,
			APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: true }) },
			APP_WORKER_IP_LIMITER: { limit: async () => ({ success: true }) },
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => {
					sends.push(body);
				},
			},
		};
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest(`http://example.com/claim/${name}.txt`, {
				headers: { 'CF-Connecting-IP': '192.0.2.50' },
			}),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return response;
	};

	it('first claim enqueues; repeat within TTL skips enqueue but returns success body', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const first = await claimOnce('monitor', sends);
		expect(first.status).toBe(200);
		expect(first.headers.get('X-Acklas-Claim')).toBe('ok');
		expect(await first.text()).toBe('claimed:monitor');
		expect(sends.length).toBe(1);
		expect(sends[0].batch[0].name).toBe('monitor');

		const second = await claimOnce('monitor', sends);
		expect(second.status).toBe(200);
		expect(second.headers.get('X-Acklas-Claim')).toBe('ok');
		expect(await second.text()).toBe('claimed:monitor');
		expect(sends.length).toBe(1);
	});

	it('different name still enqueues', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		await claimOnce('one', sends);
		await claimOnce('two', sends);
		expect(sends.map((s) => s.batch[0].name)).toEqual(['one', 'two']);
	});

	it('steal-back to the previous name enqueues', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		await claimOnce('sean', sends);
		await claimOnce('sean2', sends);
		await claimOnce('sean', sends);
		expect(sends.map((s) => s.batch[0].name)).toEqual(['sean', 'sean2', 'sean']);
	});

	it('after cache miss again (fresh deps), enqueue resumes', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		await claimOnce('again', sends);
		expect(sends).toHaveLength(1);
		// Simulate TTL expiry by swapping in an empty cache.
		__test.setRepeatSkipDeps({ cache: memoryCache(), ttlSeconds: 300 });
		await claimOnce('again', sends);
		expect(sends).toHaveLength(2);
	});
});
