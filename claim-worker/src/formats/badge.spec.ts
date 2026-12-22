import { describe, expect, it, beforeEach } from 'vitest';
import {
	badgeSvgForFaction,
	badgeSvgResponse,
	getBadgeSvg,
	renderBadgeSvg,
	resetBadgeMemo,
	staticOgImageUrl,
} from './badge';

describe('badge.svg', () => {
	beforeEach(() => {
		resetBadgeMemo();
	});

	it('renders well-formed SVG without external fonts', () => {
		const svg = renderBadgeSvg({
			name: 'alice',
			fill: '#c0392b',
			stroke: '#2e64c8',
		});
		expect(svg.startsWith('<svg')).toBe(true);
		expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
		expect(svg).not.toMatch(/font-family=/i);
		expect(svg).not.toMatch(/https?:\/\/.*\.(woff2?|ttf|otf)/i);
		expect(svg).toContain('aria-label="alice · ACKLas"');
		expect(svg).toContain('<path d="');
		expect(svg).toContain('#2e64c8');
	});

	it('builds an identity badge from the faction kit', () => {
		const svg = badgeSvgForFaction('alice');
		expect(svg).toContain('aria-label="alice · ACKLas"');
		expect(svg).toContain('#fbf9f2');
		expect(svg).toContain('#000000');
		expect(svg).toContain('stroke="#7b3fa0"');
		expect(svg).toContain('<path d="');
		expect(svg).not.toMatch(/font-family=/i);
		expect(svg).not.toContain('regions');
	});

	it('memos getBadgeSvg per name', async () => {
		const a = await getBadgeSvg('alice', { nowMs: 1 });
		const b = await getBadgeSvg('alice', { nowMs: 2 });
		expect(a.svg).toBe(b.svg);
		expect(a.svg).toContain('aria-label="alice · ACKLas"');
	});

	it('badge response is 200 image/svg+xml with no-store', () => {
		const res = badgeSvgResponse('<svg/>', 'ok', 'GET');
		expect(res.status).toBe(200);
		expect(res.headers.get('Content-Type')).toMatch(/image\/svg\+xml/);
		expect(res.headers.get('Cache-Control')).toBe('no-store');
		expect(res.headers.get('X-Acklas-Claim')).toBe('ok');
	});

	it('picks the static OG host', () => {
		expect(staticOgImageUrl({ ENVIRONMENT: 'dev' })).toContain('dev.acklas.com');
		expect(staticOgImageUrl({ ENVIRONMENT: 'prod' })).toBe('https://acklas.com/og-v2.jpg');
		expect(staticOgImageUrl({ ENVIRONMENT: 'prod' }, 'https://acklas.com')).toBe(
			'https://acklas.com/og-v2.jpg',
		);
	});
});
