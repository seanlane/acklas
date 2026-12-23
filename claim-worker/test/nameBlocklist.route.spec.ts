import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import { resetSlurTermsForTest, setSlurTermsForTest } from '../src/nameBlocklist';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;
const FIXTURE = 'blockedterm';

describe('slur name gate', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.resetRepeatSkipDeps();
		setSlurTermsForTest([FIXTURE]);
	});

	afterEach(() => {
		resetSlurTermsForTest();
		__test.resetTimers();
		__test.resetBatchState();
		__test.resetRepeatSkipDeps();
	});

	const mockEnv = () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		return {
			env: {
				...env,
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

	it('rejects a blocked JSON claim with invalid-name and does not enqueue', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest(`http://example.com/claim?name=${FIXTURE}`, {
			method: 'GET',
			headers: {
				Accept: 'application/json',
				'CF-Connecting-IP': '203.0.113.40',
			},
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(400);
		expect(res.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		const json = (await res.json()) as { error: string };
		expect(json.error).toMatch(/invalid name/i);
		expect(sends.length).toBe(0);
	});

	it('rejects a blocked badge name without enqueue', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest(`http://example.com/claim/${FIXTURE}/badge.svg`, {
			method: 'GET',
			headers: { 'CF-Connecting-IP': '203.0.113.41' },
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		expect(sends.length).toBe(0);
	});

	it('rejects a blocked oembed name', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest(`http://example.com/claim/${FIXTURE}/oembed`, {
			method: 'GET',
			headers: { 'CF-Connecting-IP': '203.0.113.42' },
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(400);
		expect(res.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		expect(sends.length).toBe(0);
	});

	it('rejects a blocked dry preview name', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest(
			`http://localhost:8787/claim/${FIXTURE}.txt?dry=1`,
			{
				method: 'GET',
				headers: { 'CF-Connecting-IP': '127.0.0.1' },
				cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
			},
		);
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		expect(sends.length).toBe(0);
	});

	it('still accepts a clean name', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest('http://example.com/claim?name=alice', {
			method: 'GET',
			headers: {
				Accept: 'application/json',
				'CF-Connecting-IP': '203.0.113.43',
			},
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);
		expect(res.status).toBe(200);
		expect(res.headers.get('X-Acklas-Claim')).toBe('ok');
		expect(sends.some((s) => s.batch.some((c) => c.name === 'alice'))).toBe(true);
	});
});
