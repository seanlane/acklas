import { describe, it, expect } from 'vitest';
import { classifyUa } from '../src/uaClass';
import { parseRefererOrigin, parseSrcParam } from '../src/attribution';

describe('classifyUa', () => {
	it.each([
		{ ua: null, cls: 'unknown' },
		{ ua: '', cls: 'unknown' },
		{ ua: 'curl/8.0.1', cls: 'curl' },
		{ ua: 'Wget/1.21', cls: 'wget' },
		{ ua: 'python-requests/2.31.0', cls: 'python' },
		{ ua: 'Mozilla/5.0 (compatible; Discordbot/2.0)', cls: 'unfurler:discord' },
		{ ua: 'Slackbot-LinkExpanding 1.0', cls: 'unfurler:slack' },
		{ ua: 'Twitterbot/1.0', cls: 'unfurler:twitter' },
		{ ua: 'facebookexternalhit/1.1', cls: 'unfurler:facebook' },
		{ ua: 'Mozilla/5.0 (compatible; Googlebot/2.1)', cls: 'bot' },
		{
			ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
			cls: 'browser',
		},
		{ ua: 'CustomClient/1.0', cls: 'other' },
	])('$ua → $cls', ({ ua, cls }) => {
		expect(classifyUa(ua)).toBe(cls);
	});
});

describe('parseSrcParam', () => {
	it.each([
		{ raw: null, out: null },
		{ raw: '', out: null },
		{ raw: 'player1', out: 'player1' },
		{ raw: 'a'.repeat(33), out: null },
		{ raw: 'bad name', out: null },
		{ raw: 'ok_tag-1', out: 'ok_tag-1' },
	])('$raw → $out', ({ raw, out }) => {
		expect(parseSrcParam(raw)).toBe(out);
	});
});

describe('parseRefererOrigin', () => {
	it.each([
		{ raw: null, out: null },
		{ raw: 'https://acklas.com/foo?x=1', out: 'https://acklas.com' },
		{ raw: 'http://localhost:5173/path', out: 'http://localhost:5173' },
		{ raw: 'not a url', out: null },
		{ raw: 'ftp://example.com/x', out: null },
	])('$raw → $out', ({ raw, out }) => {
		expect(parseRefererOrigin(raw)).toBe(out);
	});
});
