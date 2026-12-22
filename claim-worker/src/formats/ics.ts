import type { SnapshotFlipEvent } from '../snapshot';

/** Fold long ICS lines at 75 octets (CRLF continuation with leading space). */
export function foldIcsLine(line: string): string {
	const max = 75;
	if (line.length <= max) return line;
	const parts: string[] = [];
	let rest = line;
	parts.push(rest.slice(0, max));
	rest = rest.slice(max);
	while (rest.length > 0) {
		parts.push(' ' + rest.slice(0, max - 1));
		rest = rest.slice(max - 1);
	}
	return parts.join('\r\n');
}

const icsEscape = (s: string): string =>
	String(s)
		.replace(/\\/g, '\\\\')
		.replace(/;/g, '\\;')
		.replace(/,/g, '\\,')
		.replace(/\n/g, '\\n');

/** UTC timestamp YYYYMMDDTHHMMSSZ from epoch ms. */
export function icsUtcStamp(ms: number): string {
	const d = new Date(ms > 0 ? ms : 0);
	const p = (n: number) => String(n).padStart(2, '0');
	return (
		`${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
		`T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
	);
}

/**
 * Stable UID for a flip: flip-{territory}-{time_ms}@acklas.com
 */
export function flipUid(flip: SnapshotFlipEvent): string {
	const id = flip.id || 'unknown';
	return `flip-${id}-${flip.time_ms}@acklas.com`;
}

/**
 * Build a VCALENDAR of flips involving `name`. REFRESH-INTERVAL PT1H.
 */
export function buildIcsCalendar(name: string, flips: SnapshotFlipEvent[]): string {
	const now = icsUtcStamp(Date.now());
	const lines: string[] = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//acklas//claim-ics//EN',
		'CALSCALE:GREGORIAN',
		'METHOD:PUBLISH',
		`X-WR-CALNAME:acklas ${name}`,
		'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
		'X-PUBLISHED-TTL:PT1H',
	];

	for (const flip of flips) {
		const start = icsUtcStamp(flip.time_ms);
		const summary = icsEscape(
			`${flip.id} ${flip.window}: ${flip.from || '—'} → ${flip.to || '—'}`,
		);
		const desc = icsEscape(
			`Territory ${flip.id} (${flip.ttype}/${flip.window}) flipped from ${flip.from || '(none)'} to ${flip.to || '(none)'}`,
		);
		lines.push('BEGIN:VEVENT');
		lines.push(`UID:${flipUid(flip)}`);
		lines.push(`DTSTAMP:${now}`);
		lines.push(`DTSTART:${start}`);
		lines.push(`SUMMARY:${summary}`);
		lines.push(`DESCRIPTION:${desc}`);
		lines.push('END:VEVENT');
	}

	lines.push('END:VCALENDAR');
	return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}
