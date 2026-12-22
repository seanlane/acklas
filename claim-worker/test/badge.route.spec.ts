import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import { resetBadgeMemo } from '../src/formats/badge';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('GET /claim/:name/badge.svg', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
		__test.resetRepeatSkipDeps();
		resetBadgeMemo();
	});

	afterEach(() => {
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

	it('returns SVG with kit fonts and X-Acklas-Claim, still claims', async () => {
		const { env: e, sends } = mockEnv();
		const request = new IncomingRequest('http://example.com/claim/alice/badge.svg?stat=rank&time=weekly&style=plate', {
			method: 'GET',
			headers: { 'CF-Connecting-IP': '203.0.113.9' },
			cf: { colo: 'SJC', asn: 1, country: 'US', regionCode: 'CA' },
		});
		const ctx = createExecutionContext();
		const res = await worker.fetch(request, e, ctx);
		await waitOnExecutionContext(ctx);

		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toMatch(/image\/svg\+xml/);
		expect(res.headers.get('Cache-Control')).toBe('no-store');
		expect(res.headers.get('X-Acklas-Claim')).toBe('ok');
		const body = await res.text();
		expect(body).toContain('<svg');
		expect(body).toContain('aria-label="alice · ACKLas"');
		expect(body).toContain('<path d="');
		expect(body).not.toMatch(/font-family=/i);
		expect(body).not.toContain('2 regions');
		expect(sends.some((s) => s.batch.some((c) => c.name === 'alice' && c.via === 'badge'))).toBe(
			true,
		);
	});
});
