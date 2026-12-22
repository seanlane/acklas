import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import {
	FORMAT_REGISTRY,
	PNG_1X1,
	SVG_MIN,
	createGifBinaryData,
	formatExtFromAccept,
	formatExtForBarePath,
	publicClaimJson,
} from '../src/formats';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

const mockLimiters = {
	APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: true }) },
	APP_WORKER_IP_LIMITER: { limit: async () => ({ success: true }) },
};

describe('Phase-1 claim formats', () => {
	beforeEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
		__test.setWorkerMeta('worker-test', 12345);
		__test.setBatchIntervalMs(0);
	});

	afterEach(() => {
		__test.resetTimers();
		__test.resetBatchState();
	});

	it('registry covers shipped extensions', () => {
		expect(Object.keys(FORMAT_REGISTRY).sort()).toEqual(
			[
				'atom', 'avif', 'bat', 'bmp', 'css', 'csv', 'doc', 'docx', 'geojson', 'gif',
				'gpx', 'heic', 'html', 'ico', 'ics', 'jpeg', 'jpg', 'js', 'json', 'jsonl',
				'kml', 'md', 'mp3', 'mp4', 'ndjson', 'opml', 'pdf', 'png', 'ppt', 'pptx',
				'ps1', 'rss', 'rtf', 'sh', 'srt', 'svg', 'tif', 'tiff', 'toml', 'tsv',
				'txt', 'vcf', 'vtt', 'wasm', 'wav', 'webmanifest', 'webp', 'woff2', 'xls',
				'xlsx', 'xml', 'yaml', 'yml',
			].sort(),
		);
	});

	it.each([
		{ accept: null, ext: null },
		{ accept: 'application/json', ext: 'json' },
		{ accept: 'image/gif', ext: 'gif' },
		{ accept: 'image/*', ext: 'gif' },
		{ accept: 'image/png', ext: 'png' },
		{ accept: 'image/svg+xml', ext: 'svg' },
		{ accept: 'text/plain', ext: 'txt' },
		{ accept: 'text/html', ext: 'html' },
	])('Accept $accept → $ext', ({ accept, ext }) => {
		expect(formatExtFromAccept(accept)).toBe(ext);
	});

	it.each([
		{ accept: null, ext: 'txt' },
		{ accept: '*/*', ext: 'txt' },
		{ accept: 'text/plain', ext: 'txt' },
		{ accept: 'text/html,application/xhtml+xml', ext: 'html' },
		{ accept: 'application/json', ext: 'txt' },
	])('bare path Accept $accept → $ext', ({ accept, ext }) => {
		expect(formatExtForBarePath(accept)).toBe(ext);
	});

	it('publicClaimJson strips visitor PII', () => {
		expect(
			publicClaimJson({
				name: 'alice',
				colo: 'SLC',
				country: 'US',
				region: 'US-UT',
				time_ms: 1,
				recordedIp: '192.0.2.1',
				originalIp: '192.0.2.1',
				city: 'Salt Lake City',
				postalCode: '84101',
				asn: 13335,
				asOrg: 'Cloudflare',
			}),
		).toEqual({
			name: 'alice',
			colo: 'SLC',
			country: 'US',
			region: 'US-UT',
			time_ms: 1,
			recordedIp: '192.0.2.1',
		});
	});

	const fetchClaim = async (
		path: string,
		opts: {
			accept?: string | null;
			ip?: string;
			rateLimit?: boolean;
			method?: string;
			environment?: string;
			origin?: string;
		} = {},
	) => {
		const {
			accept = null,
			ip = '192.0.2.1',
			rateLimit = true,
			method = 'GET',
			environment,
			origin = 'http://example.com',
		} = opts;
		const sends: Array<{ batch: ClaimSubmission[] }> = [];
		const mockEnv = {
			...env,
			...(environment != null ? { ENVIRONMENT: environment } : {}),
			APP_WORKER_NAME_LIMITER: { limit: async () => ({ success: rateLimit }) },
			APP_WORKER_IP_LIMITER: { limit: async () => ({ success: rateLimit }) },
			QUEUE: {
				send: async (body: { batch: ClaimSubmission[] }) => {
					sends.push(body);
				},
			},
		};
		const headers: Record<string, string> = {};
		if (accept !== null) headers.Accept = accept;
		if (ip) headers['CF-Connecting-IP'] = ip;
		const ctx = createExecutionContext();
		const response = await worker.fetch(
			new IncomingRequest(`${origin}${path}`, { method, headers }),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return { response, sends };
	};

	it('gif bytes decode as GIF87a/89a signature', async () => {
		const { response } = await fetchClaim('/claim/ok.gif');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('image/gif');
		expect(response.headers.get('X-Acklas-Claim')).toBe('ok');
		expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
		expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(String.fromCharCode(bytes[0], bytes[1], bytes[2])).toBe('GIF');
		expect(bytes).toEqual(new Uint8Array(createGifBinaryData()));
	});

	it('png bytes have PNG signature', async () => {
		const { response } = await fetchClaim('/claim/ok.png');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('image/png');
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(bytes).toEqual(PNG_1X1);
		expect(bytes[0]).toBe(0x89);
		expect(String.fromCharCode(bytes[1], bytes[2], bytes[3])).toBe('PNG');
	});

	it('svg body parses as XML with svg root', async () => {
		const { response } = await fetchClaim('/claim/ok.svg');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toContain('image/svg+xml');
		const text = await response.text();
		expect(text).toBe(SVG_MIN);
		expect(text).toMatch(/<svg\b/);
	});

	it('txt body is plain claimed:name', async () => {
		const { response } = await fetchClaim('/claim/alice.txt');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toContain('text/plain');
		expect(await response.text()).toBe('claimed:alice');
	});

	it('html body includes claimed marker', async () => {
		const { response } = await fetchClaim('/claim/bob.html');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toContain('text/html');
		const text = await response.text();
		expect(text).toContain('has now been claimed');
		expect(text).toMatch(/<html/i);
	});

	it('json path returns parseable JSON with real status', async () => {
		const { response } = await fetchClaim('/claim/carol.json');
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('application/json');
		const json = JSON.parse(await response.text()) as Record<string, unknown>;
		expect(json.name).toBe('carol');
		expect(json).not.toHaveProperty('originalIp');
		expect(json).not.toHaveProperty('asn');
	});

	it('FE JSON Accept keeps real 400 on invalid name', async () => {
		const { response } = await fetchClaim('/claim?name=', { accept: 'application/json' });
		expect(response.status).toBe(400);
		expect(response.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		const json = JSON.parse(await response.text()) as { error: string };
		expect(json.error).toMatch(/invalid name/i);
	});

	it('FE JSON Accept keeps real 429 on rate limit', async () => {
		const { response } = await fetchClaim('/claim?name=ok', {
			accept: 'application/json',
			rateLimit: false,
		});
		expect(response.status).toBe(429);
		expect(response.headers.get('X-Acklas-Claim')).toBe('limited');
		const json = JSON.parse(await response.text()) as { error: string };
		expect(json.error).toMatch(/rate limit/i);
	});

	it('fetcher gif returns 200 + X-Acklas-Claim=limited (not 429)', async () => {
		const { response } = await fetchClaim('/claim/ok.gif', { rateLimit: false });
		expect(response.status).toBe(200);
		expect(response.headers.get('X-Acklas-Claim')).toBe('limited');
		expect(response.headers.get('Content-Type')).toBe('image/gif');
	});

	it('local dry preview skips rate limit + Queue and stamps X-Acklas-Preview', async () => {
		const { response, sends } = await fetchClaim('/claim/preview-kit.txt?dry=1', {
			origin: 'http://localhost:8787',
			rateLimit: false,
			environment: 'dev',
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('X-Acklas-Claim')).toBe('ok');
		expect(response.headers.get('X-Acklas-Preview')).toBe('dry');
		expect(await response.text()).toMatch(/^claimed:/);
		expect(sends).toHaveLength(0);
	});

	it('dry preview serves ics as text/plain so browsers do not download', async () => {
		const { response, sends } = await fetchClaim('/claim/preview-kit.ics?dry=1', {
			origin: 'http://localhost:8787',
			rateLimit: false,
			environment: 'dev',
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('X-Acklas-Preview')).toBe('dry');
		expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
		expect(await response.text()).toContain('BEGIN:VCALENDAR');
		expect(sends).toHaveLength(0);
	});

	it('deployed dev ignores dry=1 (rate limit still applies)', async () => {
		const { response, sends } = await fetchClaim('/claim/preview-kit.txt?dry=1', {
			origin: 'https://dev.acklas.com',
			ip: '203.0.113.10',
			rateLimit: false,
			environment: 'dev',
		});
		expect(response.headers.get('X-Acklas-Preview')).toBeNull();
		expect(response.headers.get('X-Acklas-Claim')).toBe('limited');
		expect(sends).toHaveLength(0);
	});

	it('fetcher txt returns 200 + invalid-name for bad path name', async () => {
		const { response } = await fetchClaim('/claim/%20.txt'); // space → invalid
		expect(response.status).toBe(200);
		expect(response.headers.get('X-Acklas-Claim')).toBe('invalid-name');
		expect(await response.text()).toBe('invalid-name');
	});

	it('Accept image/png negotiates png on query form', async () => {
		const { response } = await fetchClaim('/claim?name=png-q', { accept: 'image/png' });
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe('image/png');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_1X1);
	});
});
