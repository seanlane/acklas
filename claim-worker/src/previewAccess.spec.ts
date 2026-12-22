import { describe, expect, it } from 'vitest';
import { isDryPreviewRequest, isLocalPreviewTarget } from './previewAccess';

describe('isLocalPreviewTarget', () => {
	it('matches localhost request hosts and loopback IPs', () => {
		expect(
			isLocalPreviewTarget(new Request('http://localhost:8787/claim/sean.txt'), ''),
		).toBe(true);
		expect(
			isLocalPreviewTarget(new Request('http://127.0.0.1:8787/claim/sean.txt'), '8.8.8.8'),
		).toBe(true);
		expect(
			isLocalPreviewTarget(new Request('https://dev.acklas.com/claim/sean.txt'), '127.0.0.1'),
		).toBe(true);
		expect(
			isLocalPreviewTarget(new Request('https://dev.acklas.com/claim/sean.txt'), '8.8.8.8'),
		).toBe(false);
	});
});

describe('isDryPreviewRequest', () => {
	const env = { ENVIRONMENT: 'dev' };

	it('allows dry=1 on local wrangler', () => {
		const req = new Request('http://localhost:8787/claim/sean.txt?dry=1');
		expect(isDryPreviewRequest(req, env, '')).toBe(true);
	});

	it('allows preview=1 alias on loopback IP', () => {
		const req = new Request('https://dev.acklas.com/claim/sean.ics?preview=1');
		expect(isDryPreviewRequest(req, env, '127.0.0.1')).toBe(true);
	});

	it('rejects deployed dev, missing flag, or prod', () => {
		expect(
			isDryPreviewRequest(
				new Request('https://dev.acklas.com/claim/sean.txt?dry=1'),
				env,
				'203.0.113.10',
			),
		).toBe(false);
		expect(
			isDryPreviewRequest(new Request('http://localhost:8787/claim/sean.txt'), env, '127.0.0.1'),
		).toBe(false);
		expect(
			isDryPreviewRequest(
				new Request('http://localhost:8787/claim/sean.txt?dry=1'),
				{ ENVIRONMENT: 'prod' },
				'127.0.0.1',
			),
		).toBe(false);
	});
});
