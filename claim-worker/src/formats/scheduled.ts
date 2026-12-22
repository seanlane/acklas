import { publicClaimOrigin } from '../publicHosts';
import { fetchUnifiedState, flipsForName } from '../snapshot';
import { buildAtomFeed, buildOpml } from './atom';
import { buildIcsCalendar } from './ics';
import { buildRssFeed } from './rss';
import { buildClaimHeaders, type ClaimHeaderResult } from './registry';

export type ScheduledKind = 'ics' | 'rss' | 'xml' | 'atom' | 'opml';

export const SCHEDULED_EXTS = new Set<string>(['ics', 'rss', 'xml', 'atom', 'opml']);

export function isScheduledExt(ext: string): boolean {
	return SCHEDULED_EXTS.has(ext.toLowerCase());
}

export function scheduledContentType(kind: ScheduledKind): string {
	if (kind === 'ics') return 'text/calendar; charset=utf-8';
	if (kind === 'atom') return 'application/atom+xml; charset=utf-8';
	if (kind === 'opml') return 'text/x-opml; charset=utf-8';
	return 'application/rss+xml; charset=utf-8';
}

/**
 * Build ics/rss/xml body from CDN snapshot flips for `name`.
 * Never calls Dallas — empty calendar/feed when snapshot unavailable.
 */
export async function buildScheduledBody(
	env: { SNAPSHOT_BASE_URL?: string; ENVIRONMENT?: string },
	name: string,
	kind: ScheduledKind,
	opts: { fetchImpl?: typeof fetch; nowMs?: number; claimOrigin?: string } = {},
): Promise<string> {
	const state = await fetchUnifiedState(env, {
		fetchImpl: opts.fetchImpl,
		nowMs: opts.nowMs,
	});
	const flips = flipsForName(state, name, 50);
	const origin = publicClaimOrigin(opts.claimOrigin);
	if (kind === 'ics') return buildIcsCalendar(name, flips);
	if (kind === 'atom') return buildAtomFeed(name, flips, origin);
	if (kind === 'opml') return buildOpml(name, flips);
	return buildRssFeed(name, flips, origin);
}

/** Fetcher-friendly response for scheduled formats (always HTTP 200). */
export function scheduledFormatResponse(
	body: string,
	kind: ScheduledKind,
	claimResult: ClaimHeaderResult,
	method: string,
	opts: { asPlainText?: boolean; dryPreview?: boolean } = {},
): Response {
	// Browsers treat text/calendar as a download; dry preview uses text/plain for iframe/pre.
	const contentType =
		opts.asPlainText || (opts.dryPreview && kind === 'ics')
			? 'text/plain; charset=utf-8'
			: scheduledContentType(kind);
	const extras: Record<string, string> = { 'Content-Type': contentType };
	if (opts.dryPreview) extras['X-Acklas-Preview'] = 'dry';
	return new Response(method === 'HEAD' ? null : body, {
		status: 200,
		headers: buildClaimHeaders(claimResult, extras),
	});
}

/** Health check body — plain `ok` on success paths. */
export function healthResponse(
	claimResult: ClaimHeaderResult,
	method: string,
	logicalOk: boolean,
): Response {
	const text = logicalOk ? 'ok\n' : `${claimResult}\n`;
	return new Response(method === 'HEAD' ? null : text, {
		status: 200,
		headers: buildClaimHeaders(claimResult, {
			'Content-Type': 'text/plain; charset=utf-8',
		}),
	});
}
