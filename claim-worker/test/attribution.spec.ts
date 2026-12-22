import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('claim attribution on queue payload', () => {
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
		__test.resetRepeatSkipDeps();
	});

	it('attaches via/ua_class/src/referer_origin as scoring-ignored extras', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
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
			new IncomingRequest('http://example.com/claim/attr.gif?src=teamA', {
				headers: {
					'CF-Connecting-IP': '192.0.2.77',
					'User-Agent': 'curl/8.5.0',
					Referer: 'https://news.example/article/1',
				},
			}),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		expect(response.status).toBe(200);
		expect(sends).toHaveLength(1);
		const claim = sends[0].batch[0];
		expect(claim.name).toBe('attr');
		expect(claim.via).toBe('gif');
		expect(claim.ua_class).toBe('curl');
		expect(claim.src).toBe('teamA');
		expect(claim.referer_origin).toBe('https://news.example');
		// Core scoring fields still present
		expect(claim.ip).toBe('192.0.2.77');
		expect(claim.time_ms).toBeTypeOf('number');
	});

	it('FE JSON path sets via=json', async () => {
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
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
		await worker.fetch(
			new IncomingRequest('http://example.com/claim?name=fe', {
				headers: {
					'CF-Connecting-IP': '192.0.2.78',
					Accept: 'application/json',
					'User-Agent':
						'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/120.0.0.0 Safari/537.36',
				},
			}),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		expect(sends[0].batch[0].via).toBe('json');
		expect(sends[0].batch[0].ua_class).toBe('browser');
		expect(sends[0].batch[0].src).toBeNull();
		expect(sends[0].batch[0].referer_origin).toBeNull();
	});
});
