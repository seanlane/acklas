import { publicClaimOrigin } from '../publicHosts';
import type { SnapshotFlipEvent } from '../snapshot';
import { xmlEscape } from './claimText';
import { flipGuid } from './rss';

const iso = (ms: number): string => {
	try {
		return new Date(ms > 0 ? ms : 0).toISOString();
	} catch {
		return new Date(0).toISOString();
	}
};

/** Atom 1.0 feed of flips involving `name` (same events as RSS). */
export function buildAtomFeed(
	name: string,
	flips: SnapshotFlipEvent[],
	claimOrigin = 'https://acklas.com',
): string {
	const title = xmlEscape(`acklas flips — ${name}`);
	const origin = publicClaimOrigin(claimOrigin);
	const id = xmlEscape(`${origin}/claim/${encodeURIComponent(name)}.atom`);
	const updated = iso(flips[0]?.time_ms ?? 0);
	const entries = flips
		.map((flip) => {
			const itemTitle = xmlEscape(
				`${flip.id} ${flip.window}: ${flip.from || '—'} → ${flip.to || '—'}`,
			);
			return (
				`<entry>` +
				`<title>${itemTitle}</title>` +
				`<id>${xmlEscape(flipGuid(flip))}</id>` +
				`<updated>${iso(flip.time_ms)}</updated>` +
				`</entry>`
			);
		})
		.join('');
	return (
		`<?xml version="1.0" encoding="UTF-8"?>` +
		`<feed xmlns="http://www.w3.org/2005/Atom">` +
		`<title>${title}</title>` +
		`<id>${id}</id>` +
		`<updated>${updated}</updated>` +
		entries +
		`</feed>`
	);
}

/** OPML 2.0 outline of the same flips as RSS/Atom. */
export function buildOpml(name: string, flips: SnapshotFlipEvent[]): string {
	const title = xmlEscape(`acklas flips — ${name}`);
	const items = flips
		.map((flip) => {
			const text = xmlEscape(
				`${flip.id} ${flip.window}: ${flip.from || '—'} → ${flip.to || '—'}`,
			);
			return `<outline text="${text}"/>`;
		})
		.join('');
	return (
		`<?xml version="1.0" encoding="UTF-8"?>` +
		`<opml version="2.0"><head><title>${title}</title></head>` +
		`<body>${items}</body></opml>`
	);
}
