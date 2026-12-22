import { describe, expect, it } from 'vitest';
import { webmanifestBody } from './textBodies';
import type { FormatBodyContext } from './claimText';

function ctx(claimOrigin?: string, name = 'alice'): FormatBodyContext {
	return {
		status: 200,
		payload: { name },
		claimResult: 'ok',
		claimOrigin,
	};
}

describe('webmanifestBody', () => {
	it('maps acklas claim hosts onto the acklas frontend', () => {
		const body = JSON.parse(webmanifestBody(ctx('https://w.acklas.com')));
		expect(body.start_url.startsWith('https://acklas.com/faction?name=')).toBe(true);
		expect(body.start_url).toBe('https://acklas.com/faction?name=alice');
	});

	it('maps localhost claim origin onto the Vite frontend', () => {
		const body = JSON.parse(webmanifestBody(ctx('http://localhost:8787')));
		expect(body.start_url).toBe('http://localhost:5173/faction?name=alice');
	});

	it('falls back through feOrigin when claimOrigin is missing', () => {
		const body = JSON.parse(webmanifestBody(ctx(undefined)));
		expect(body.start_url).toBe('https://acklas.com/faction?name=alice');
	});

	it('encodes the claim name in start_url', () => {
		const body = JSON.parse(webmanifestBody(ctx('https://w.acklas.com', 'a b')));
		expect(body.start_url).toBe('https://acklas.com/faction?name=a%20b');
	});
});
