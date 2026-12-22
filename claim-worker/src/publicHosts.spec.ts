import { describe, expect, it } from 'vitest';
import {
	feOrigin,
	ogImageUrl,
	publicClaimHost,
	publicClaimOrigin,
	providerUrl,
} from './publicHosts';

describe('publicHosts', () => {
	it('maps claim hosts onto matching frontend origins', () => {
		expect(feOrigin('https://acklas.com')).toBe('https://acklas.com');
		expect(feOrigin('https://www.acklas.com')).toBe('https://acklas.com');
		expect(feOrigin('https://w.acklas.com')).toBe('https://acklas.com');
		expect(feOrigin('https://dev.acklas.com')).toBe('https://dev.acklas.com');
		expect(feOrigin('https://w.dev.acklas.com')).toBe('https://dev.acklas.com');
		expect(feOrigin('http://localhost:8787')).toBe('http://localhost:5173');
	});

	it('exposes apex claim hosts, never w.*', () => {
		expect(publicClaimHost('https://w.acklas.com')).toBe('acklas.com');
		expect(publicClaimHost('https://www.acklas.com')).toBe('acklas.com');
		expect(publicClaimHost('https://w.dev.acklas.com')).toBe('dev.acklas.com');
	});

	it('picks OG and provider URLs from the request host', () => {
		expect(ogImageUrl({ ENVIRONMENT: 'prod' }, 'https://acklas.com')).toBe(
			'https://acklas.com/og-v2.jpg',
		);
		expect(ogImageUrl({ ENVIRONMENT: 'dev' })).toBe('https://dev.acklas.com/og-v2.jpg');
		expect(ogImageUrl({ ENVIRONMENT: 'prod' })).toBe('https://acklas.com/og-v2.jpg');
		expect(providerUrl({ ENVIRONMENT: 'prod' }, 'https://w.acklas.com')).toBe(
			'https://acklas.com/',
		);
		expect(publicClaimOrigin('https://w.dev.acklas.com')).toBe('https://dev.acklas.com');
	});
});
