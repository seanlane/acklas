import { publicClaimOrigin } from '../publicHosts';
import type { SnapshotFlipEvent } from '../snapshot';
import { xmlEscape } from './claimText';

/** Stable GUID: flip-{territory}-{time_ms} */
export function flipGuid(flip: SnapshotFlipEvent): string {
	return `flip-${flip.id || 'unknown'}-${flip.time_ms}`;
}

const rfc822 = (ms: number): string => {
	try {
		return new Date(ms > 0 ? ms : 0).toUTCString();
	} catch {
		return new Date(0).toUTCString();
	}
};

/**
 * RSS 2.0 feed of flips involving `name` (≤50 items).
 */
export function buildRssFeed(
	name: string,
	flips: SnapshotFlipEvent[],
	claimOrigin = 'https://acklas.com',
): string {
	const title = xmlEscape(`acklas flips — ${name}`);
	const origin = publicClaimOrigin(claimOrigin);
	const link = xmlEscape(`${origin}/claim/${encodeURIComponent(name)}.rss`);
	const items = flips
		.map((flip) => {
			const itemTitle = xmlEscape(
				`${flip.id} ${flip.window}: ${flip.from || '—'} → ${flip.to || '—'}`,
			);
			const desc = xmlEscape(
				`Territory ${flip.id} (${flip.ttype}/${flip.window}) flipped from ${flip.from || '(none)'} to ${flip.to || '(none)'}`,
			);
			const guid = xmlEscape(flipGuid(flip));
			return (
				`<item>` +
				`<title>${itemTitle}</title>` +
				`<description>${desc}</description>` +
				`<guid isPermaLink="false">${guid}</guid>` +
				`<pubDate>${rfc822(flip.time_ms)}</pubDate>` +
				`</item>`
			);
		})
		.join('');

	return (
		`<?xml version="1.0" encoding="UTF-8"?>` +
		`<rss version="2.0"><channel>` +
		`<title>${title}</title>` +
		`<link>${link}</link>` +
		`<description>${title}</description>` +
		`<language>en-us</language>` +
		items +
		`</channel></rss>`
	);
}
