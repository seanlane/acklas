import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import worker, { __test } from '../src/index';
import {
	AVIF_1X1,
	BMP_1X1,
	DOC_BLANK,
	HEIC_1X1,
	ICO_1X1,
	JPG_1X1,
	MP3_SILENCE,
	MP4_SILENCE,
	PPT_BLANK,
	TIFF_1X1,
	WAV_SILENCE,
	WASM_EMPTY,
	WEBP_1X1,
	WOFF2_MIN,
	XLS_BLANK,
} from '../src/formats/beacons';
import { zipStore } from '../src/formats/zipStore';
import type { ClaimSubmission } from '../src/types';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

describe('long-tail claim formats', () => {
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

	const fetchClaim = async (
		path: string,
		opts: { ip?: string; cf?: Record<string, unknown> } = {},
	) => {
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
			new IncomingRequest(`http://example.com${path}`, {
				headers: { 'CF-Connecting-IP': opts.ip ?? '192.0.2.1' },
				cf: (opts.cf ?? {
					colo: 'SLC',
					asn: 13335,
					country: 'US',
					regionCode: 'UT',
					latitude: '40.7608',
					longitude: '-111.8910',
				}) as IncomingRequestCfProperties,
			}),
			mockEnv,
			ctx,
		);
		await waitOnExecutionContext(ctx);
		return { response, sends };
	};

	it.each([
		['jpg', 'image/jpeg', JPG_1X1, [0xff, 0xd8]],
		['jpeg', 'image/jpeg', JPG_1X1, [0xff, 0xd8]],
		['webp', 'image/webp', WEBP_1X1, null],
		['avif', 'image/avif', AVIF_1X1, null],
		['heic', 'image/heic', HEIC_1X1, null],
		['ico', 'image/x-icon', ICO_1X1, [0x00, 0x00, 0x01, 0x00]],
		['bmp', 'image/bmp', BMP_1X1, [0x42, 0x4d]],
		['tif', 'image/tiff', TIFF_1X1, [0x49, 0x49]],
		['tiff', 'image/tiff', TIFF_1X1, [0x49, 0x49]],
		['wav', 'audio/wav', WAV_SILENCE, null],
		['mp3', 'audio/mpeg', MP3_SILENCE, null],
		['mp4', 'video/mp4', MP4_SILENCE, null],
		['woff2', 'font/woff2', WOFF2_MIN, null],
		['wasm', 'application/wasm', WASM_EMPTY, [0x00, 0x61, 0x73, 0x6d]],
		['doc', 'application/msword', DOC_BLANK, [0xd0, 0xcf, 0x11, 0xe0]],
		['xls', 'application/vnd.ms-excel', XLS_BLANK, [0xd0, 0xcf, 0x11, 0xe0]],
		['ppt', 'application/vnd.ms-powerpoint', PPT_BLANK, [0xd0, 0xcf, 0x11, 0xe0]],
	] as const)('%s beacon bytes and content-type', async (ext, type, expected, magic) => {
		const { response, sends } = await fetchClaim(`/claim/alice.${ext}`, {
			ip: `192.0.2.${ext.length + 10}`,
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toBe(type);
		expect(response.headers.get('X-Acklas-Claim')).toBe('ok');
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(bytes).toEqual(expected);
		if (magic) expect([...bytes.slice(0, magic.length)]).toEqual([...magic]);
		if (ext === 'webp') {
			expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('RIFF');
			expect(String.fromCharCode(...bytes.slice(8, 12))).toBe('WEBP');
		}
		expect(sends[0]?.batch[0]?.via).toBe(ext);
		expect(sends[0]?.batch[0]).not.toHaveProperty('latitude');
	});

	it.each([
		['md', 'text/markdown', '# claimed:alice'],
		['csv', 'text/csv', 'status,name'],
		['tsv', 'text/tab-separated-values', 'status\tname'],
		['yaml', 'application/yaml', 'status: "claimed:alice"'],
		['yml', 'application/yaml', 'status: "claimed:alice"'],
		['toml', 'application/toml', 'status = "claimed:alice"'],
		['jsonl', 'application/x-ndjson', '"status":"claimed:alice"'],
		['ndjson', 'application/x-ndjson', '"status":"claimed:alice"'],
		['rtf', 'application/rtf', '{\\rtf1'],
		['vcf', 'text/vcard', 'BEGIN:VCARD'],
		['css', 'text/css', '/* claimed:alice */'],
		['js', 'text/javascript', '/* claimed:alice */'],
		['sh', 'text/x-shellscript', "echo 'claimed:alice'"],
		['bat', 'application/x-bat', 'echo claimed:alice'],
		['ps1', 'text/plain', "Write-Output 'claimed:alice'"],
		['srt', 'application/x-subrip', 'claimed:alice'],
		['vtt', 'text/vtt', 'WEBVTT'],
		['webmanifest', 'application/manifest+json', '"short_name": "alice"'],
		['pdf', 'application/pdf', '%PDF-1.1'],
	] as const)('%s generated body', async (ext, type, needle) => {
		const { response } = await fetchClaim(`/claim/alice.${ext}`, {
			ip: `198.51.100.${ext.length + 10}`,
		});
		expect(response.status).toBe(200);
		expect(response.headers.get('Content-Type')).toContain(type);
		const buf = new Uint8Array(await response.arrayBuffer());
		const text = new TextDecoder().decode(buf);
		expect(text).toContain(needle);
		if (ext === 'pdf') expect(text).toContain('%%EOF');
		if (ext === 'webmanifest') {
			expect(JSON.parse(text).start_url).toBe('https://acklas.com/faction?name=alice');
		}
	});

	it.each(['docx', 'xlsx', 'pptx'] as const)('%s is a ZIP containing the claim token', async (ext) => {
		const { response } = await fetchClaim(`/claim/alice.${ext}`, {
			ip: `203.0.113.${ext.length + 20}`,
		});
		expect(response.status).toBe(200);
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect(bytes[0]).toBe(0x50);
		expect(bytes[1]).toBe(0x4b);
		expect(new TextDecoder().decode(bytes)).toContain('claimed:alice');
	});

	it('kml/geojson/gpx include Cloudflare coordinates', async () => {
		const kml = await fetchClaim('/claim/alice.kml', { ip: '192.0.2.80' });
		expect(await kml.response.text()).toContain('-111.891,40.7608');

		const geo = await fetchClaim('/claim/alice.geojson', { ip: '192.0.2.81' });
		const gj = JSON.parse(await geo.response.text()) as {
			features: Array<{ geometry: { coordinates: number[] } | null }>;
		};
		expect(gj.features[0]?.geometry?.coordinates).toEqual([-111.891, 40.7608]);
		expect(geo.response.headers.get('Access-Control-Allow-Origin')).toBe('*');

		const gpx = await fetchClaim('/claim/alice.gpx', { ip: '192.0.2.82' });
		const gpxText = await gpx.response.text();
		expect(gpxText).toContain('lat="40.7608"');
		expect(gpxText).toContain('lon="-111.891"');
	});

	it('geo formats omit geometry when coordinates are missing', async () => {
		const { response } = await fetchClaim('/claim/alice.geojson', {
			ip: '192.0.2.83',
			cf: { colo: 'SLC', country: 'US' },
		});
		const gj = JSON.parse(await response.text()) as {
			features: Array<{ geometry: unknown }>;
		};
		expect(gj.features[0]?.geometry).toBeNull();
	});

	it('zipStore writes a PK archive', () => {
		const bytes = zipStore([{ name: 'hello.txt', data: 'hi' }]);
		expect(bytes[0]).toBe(0x50);
		expect(new TextDecoder().decode(bytes)).toContain('hello.txt');
	});

	it('unknown suffix still 400s', async () => {
		const { response, sends } = await fetchClaim('/claim/sean.foo');
		expect(response.status).toBe(400);
		expect(sends).toHaveLength(0);
	});
});
