import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import worker, { __test } from '../src/index';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('retired card.png + oembed', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.resetRepeatSkipDeps();
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		__test.resetTimers();
		__test.resetBatchState();
		__test.resetRepeatSkipDeps();
	});

	const mockEnv = () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		return {
			env: {
				...env,
				SNAPSHOT_BASE_URL: 'https://s.test',
				APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: true }) },
				APP_WORKER_IP_LIMITER: { limit: async () => ({ success: true }) },
				QUEUE: {
					send: async (body: { batch: ClaimSubmission[] }) => {
						sends.push(body);
					},
				},
			},
			sends,
		};
	};

	it('redirects card.png to the static OG image and does not claim', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest('http://example.com/claim/alice/card.png', {
			method: 'GET',
			headers: { 'CF-Connecting-IP': '203.0.113.19' },
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(302);
		expect(res.headers.get('Location')).toMatch(/og-v2\.jpg$/);
		expect(sends.length).toBe(0);
	});

	it('oembed returns photo JSON without enqueue', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest('http://example.com/claim/alice/oembed', {
			method: 'GET',
			headers: { 'CF-Connecting-IP': '203.0.113.20' },
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(200);
		const body = (await res.json()) as { type: string; url: string; width: number };
		expect(body.type).toBe('photo');
		expect(body.url).toMatch(/og-v2\.jpg$/);
		expect(body.width).toBe(1200);
		expect(sends.length).toBe(0);
	});
});
