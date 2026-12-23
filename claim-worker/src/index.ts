import { AutoRouter, RequestHandler, IRequest, cors } from 'itty-router';
import { IPv6, Validator, collapseIPv6Number} from "ip-num";
import { ulidFactory } from "ulid-workers";
import { Mutex } from 'async-mutex';
import parseUrl from "parse-url";
import type { Claim, ClaimSubmission, CFArgs } from './types';
import { validName as validNameCheck } from './validName';
import { isBlockedClaimName } from './nameBlocklist';
import {
	FORMAT_REGISTRY,
	buildClaimHeaders,
	claimResultFromStatus,
	formatExtFromAccept,
	formatExtForBarePath,
	getFormat,
	parseClaimPathSegment,
	type ClaimHeaderResult,
	type FormatBodyContext,
} from './formats';
import {
	badgeSvgResponse,
	getBadgeSvg,
	oembedResponse,
	staticOgImageUrl,
} from './formats/badge';
import {
	isRepeatSkipHit,
	markRepeatSkip,
	resetRepeatSkipDeps,
	setRepeatSkipDeps,
} from './repeatSkip';
import {
	buildScheduledBody,
	healthResponse,
	isScheduledExt,
	scheduledFormatResponse,
	type ScheduledKind,
} from './formats/scheduled';
import { classifyUa } from './uaClass';
import { parseRefererOrigin, parseSrcParam } from './attribution';
import { isDryPreviewRequest } from './previewAccess';
import { maskIp } from './maskIp';

function workerLimiter(env: Env, kind: 'name' | 'ip'): RateLimit {
	const rec = env as unknown as Record<string, RateLimit | undefined>;
	const limiter = kind === 'name' ? rec.APP_WORKER_NAME_LIMITER : rec.APP_WORKER_IP_LIMITER;
	if (!limiter) {
		throw new Error(`missing ${kind} rate limiter binding`);
	}
	return limiter;
}

/**
 * Best-effort per-isolate claim batching (Option 2).
 *
 * Scope: coalesces accepted ClaimSubmission values within one warm Worker isolate
 * into Queue messages via QUEUE.send (never QUEUE.sendBatch — sendBatch writes
 * independent messages; it is not a coalesce primitive).
 *
 * Not guaranteed: global batching across isolates, durable pre-Queue storage, or
 * <=2s delivery. Isolate eviction or terminal Queue-send failure can lose
 * already-accepted volatile claims. Durable acceptance needs a Durable Object or
 * synchronous QUEUE.send on the request path.
 *
 * Context ownership: only the invocation that creates the shared scheduler
 * promise may pass it to its own ctx.waitUntil. Later invocations append plain
 * data (and may emit a pure wake signal) but must not waitUntil a foreign
 * promise or retain Request/Response/ExecutionContext/streams in module state.
 */

const DEFAULT_BATCH_INTERVAL_MS = 2000;
const MAX_CLAIMS_PER_BATCH = 100;
/** Cloudflare Queue single-message payload limit (serialized UTF-8 bytes). */
const MAX_ENVELOPE_BYTES = 128 * 1024;
/** Retry/drain budget safely below waitUntil's ~30s ceiling. */
const WAIT_UNTIL_BUDGET_MS = 25_000;
/** Reserve inside the budget for a final deadline flush of leftovers. */
const FINAL_FLUSH_RESERVE_MS = 2_500;
const RETRY_BASE_DELAY_MS = 50;

/** Coalesce window; overridable in tests via `__test.setBatchIntervalMs`. */
let batchIntervalMs = DEFAULT_BATCH_INTERVAL_MS;

/**
 * Cloudflare's two non-ISO values for `cf.country`: XX when it has no country data for the client,
 * T1 for a Tor exit node. Neither names a place, so neither can be drawn on the map or meaningfully
 * held, and scoring them would mint permanently unmappable territories.
 */
const PSEUDO_COUNTRIES = new Set(['XX', 'T1']);

/**
 * The ISO 3166-1 alpha-2 country for a request, or null if Cloudflare reported a pseudo-code.
 *
 * Dropped here at ingest rather than excluded at scoring time, so the engine keeps its rule that
 * every non-NULL country is a territory and no downstream consumer needs a deny list. The claim is
 * still accepted and still scores its colo, which is the honest answer for an exit node; what
 * Cloudflare actually said survives verbatim in the claim's `headerCountry`.
 */
const isoCountry = (cf: IRequest['cf']): string | null => {
	const country = cf?.country as string | undefined;
	if (!country || PSEUDO_COUNTRIES.has(country)) return null;
	return country;
};

const getClaimSubmission = (claim: Claim): ClaimSubmission => ({
	ip: claim.recordedIp,
	name: claim.name,
	asn: claim.asn,
	colo: claim.colo,
	country: claim.country,
	region: claim.region,
	metro: claim.metro,
	city: claim.city,
	time_ms: claim.time_ms,
	via: claim.via ?? null,
	ua_class: claim.ua_class ?? null,
	src: claim.src ?? null,
	referer_origin: claim.referer_origin ?? null,
});

/** Recents-shaped row for FeedHub.appendClaim. `ip` is masked (`maskIp.ts`), never originalIp. */
type FeedHubClaimRow = {
	name: string;
	country: string | null;
	region: string | null;
	colo: string | null;
	time_ms: number;
	ip: string;
};

type FeedHubBinding = {
	getByName(name: string): {
		appendClaim(row: FeedHubClaimRow): Promise<{ ok?: boolean; error?: string } | unknown>;
	};
};

/**
 * Best-effort live-dock notify after HTTP accept. Missing FEED_HUB, empty mask
 * input, or RPC failure must not change the claim response.
 */
const notifyFeedHub = async (env: Env, claimRow: Claim): Promise<void> => {
	const hub = (env as Env & { FEED_HUB?: FeedHubBinding }).FEED_HUB;
	if (!hub || typeof hub.getByName !== 'function') return;
	const recorded = claimRow.recordedIp;
	if (!recorded) return;
	const ip = maskIp(recorded);
	if (!ip) return;
	const row: FeedHubClaimRow = {
		name: claimRow.name,
		country: claimRow.country ?? null,
		region: claimRow.region ?? null,
		colo: typeof claimRow.colo === 'string' ? claimRow.colo : null,
		time_ms: claimRow.time_ms,
		ip,
	};
	try {
		const result = await hub.getByName('global').appendClaim(row);
		if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
			console.error('FeedHub appendClaim rejected', (result as { error?: string }).error);
		}
	} catch (err) {
		console.error('FeedHub appendClaim failed', err);
	}
};


const ulid = ulidFactory();
const validName = (name: string, env: Env): boolean =>
	validNameCheck(name, env.NAME_MAX_LEN) && !isBlockedClaimName(name);

const getIPv6StartAddress = (ipStr: string, prefix: number): string => {
	let ip = IPv6.fromString(ipStr);
	let networkBinary = ip.toBinaryString().slice(0, prefix).padEnd(128, '0');
	// Convert the binary string back to 8 groups of 16-bit hexadecimal numbers
    let newGroups = [];
	for (let i = 0; i < 8; i++) {
        let binSegment = networkBinary.slice(i * 16, (i + 1) * 16);
        newGroups.push(parseInt(binSegment, 2).toString(16).padStart(4, '0'));
    }

    // Join the groups with ':' to form the final IPv6 address
    return collapseIPv6Number(newGroups.join(':'));
}

/** Isolate identity (ULID); set once per warm isolate. */
let workerId : string | undefined = undefined;

/** Plain ClaimSubmission values only — never Request/Response/ctx/streams. */
let claimBatch: Array<ClaimSubmission> = [];
let claimBatchMutex = new Mutex();

/**
 * Scheduler bookkeeping (plain). `scheduledFlush` is the owning promise; only its
 * creating invocation may ctx.waitUntil it. `flushWake` is a pure resolve signal.
 */
let scheduledFlush: Promise<void> | null = null;
let flushWake: (() => void) | null = null;

/** Injected for tests; production uses real timers. */
let sleepFn: (ms: number) => Promise<void> = (ms) =>
	new Promise((resolve) => setTimeout(resolve, ms));
let nowFn: () => number = () => Date.now();

type BatchEnvelope = {
	batch: Array<ClaimSubmission>;
	/** Wall time when this detached envelope was created (not isolate birth). */
	workerTimestamp: number;
	workerId: string | undefined;
};

/** Stamp batch-creation time; retries reuse the same envelope timestamp. */
const makeEnvelope = (batch: Array<ClaimSubmission>): BatchEnvelope =>
	({ batch, workerTimestamp: nowFn(), workerId });

const utf8ByteLength = (value: unknown): number =>
	new TextEncoder().encode(JSON.stringify(value)).byteLength;

const envelopeBytes = (batch: Array<ClaimSubmission>): number =>
	utf8ByteLength(makeEnvelope(batch));

/** Split preserving stable order; cut before >100 claims or >128 KiB UTF-8. */
const splitClaimsForQueue = (claims: Array<ClaimSubmission>): Array<Array<ClaimSubmission>> => {
	const chunks: Array<Array<ClaimSubmission>> = [];
	let current: Array<ClaimSubmission> = [];

	for (const claim of claims) {
		const candidate = current.length === 0 ? [claim] : current.concat(claim);
		const overCount = candidate.length > MAX_CLAIMS_PER_BATCH;
		// api/AGENTS.md "Worker batching": serialized envelope must stay <128 KiB UTF-8.
		const overBytes =
			current.length > 0 && envelopeBytes(candidate) >= MAX_ENVELOPE_BYTES;
		if (overCount || overBytes) {
			chunks.push(current);
			current = [claim];
		} else {
			current = candidate;
		}
	}
	if (current.length > 0) {
		chunks.push(current);
	}
	return chunks;
};

const exceedsFlushThreshold = (batch: Array<ClaimSubmission>): boolean => {
	if (batch.length >= MAX_CLAIMS_PER_BATCH) return true;
	if (batch.length === 0) return false;
	return envelopeBytes(batch) >= MAX_ENVELOPE_BYTES;
};

const clearSchedulerState = () => {
	scheduledFlush = null;
	flushWake = null;
};

const signalFlushWake = () => {
	const wake = flushWake;
	flushWake = null;
	wake?.();
};

const armFlushWake = (): Promise<void> => {
	let resolve!: () => void;
	const promise = new Promise<void>((r) => {
		resolve = r;
	});
	flushWake = resolve;
	return promise;
};

const waitForCoalesceOrWake = async (wakePromise: Promise<void>): Promise<void> => {
	// Race is observed by the owning scheduler (no fire-and-forget). The losing
	// branch is a pure resolve (timer or wake) and does not reject.
	await Promise.race([sleepFn(batchIntervalMs), wakePromise]);
};

/** Coalesce for at most `ms`, or until a pure wake signal. Never rejects. */
const waitForCoalesceOrWakeFor = async (wakePromise: Promise<void>, ms: number): Promise<void> => {
	if (ms <= 0) return;
	await Promise.race([sleepFn(ms), wakePromise]);
};

type TerminalFailureLog = {
	event: 'queue_send_terminal_failure';
	attempts: number;
	byteSize: number;
	envelope: BatchEnvelope;
};

/**
 * Send one envelope via QUEUE.send with reclaim-to-front retries under budget.
 * Never uses QUEUE.sendBatch. On terminal failure emits structured telemetry
 * (full envelope + attempts + byte size) and drops the volatile batch.
 * `envelope` is created at detach; retries keep its workerTimestamp.
 */
const sendEnvelopeWithRetry = async (
	env: Env,
	batchIn: Array<ClaimSubmission>,
	deadlineMs: number,
): Promise<boolean> => {
	let envelope = makeEnvelope(batchIn);
	let attempts = 0;

	while (true) {
		attempts++;
		try {
			// sendBatch is intentionally never called — it does not coalesce claims.
			await env.QUEUE.send(envelope);
			return true;
		} catch (err) {
			console.error(err);
		}

		const remaining = deadlineMs - nowFn();
		if (remaining <= 0) {
			// Terminal: do not reclaim (would duplicate into claimBatch). Emit + drop.
			const terminal: TerminalFailureLog = {
				event: 'queue_send_terminal_failure',
				attempts,
				byteSize: utf8ByteLength(envelope),
				envelope,
			};
			console.error(JSON.stringify(terminal));
			return false;
		}

		// Reclaim failed batch at the front (newer claims stay after). Count conserved.
		{
			const release = await claimBatchMutex.acquire();
			try {
				claimBatch = envelope.batch.concat(claimBatch);
			} finally {
				release();
			}
		}

		await sleepFn(Math.min(RETRY_BASE_DELAY_MS * 2 ** Math.min(attempts - 1, 6), remaining));

		// Take exclusive ownership for the retry — never send while still in claimBatch.
		let inFlight: Array<ClaimSubmission>;
		{
			const release = await claimBatchMutex.acquire();
			try {
				inFlight = claimBatch.slice(0, envelope.batch.length);
				claimBatch = claimBatch.slice(envelope.batch.length);
			} finally {
				release();
			}
		}

		if (inFlight.length === 0) {
			// Another drain already took the reclaimed claims.
			return false;
		}
		// Preserve original batch-creation timestamp across retries.
		envelope = { ...envelope, batch: inFlight };
	}
};

type DeadlineFlushLog = {
	event: 'scheduler_deadline_flush' | 'scheduler_deadline_drop';
	claims: number;
	elapsedMs: number;
	/** Present on 'scheduler_deadline_drop' only — claims accepted but never queued. */
	dropped?: Array<ClaimSubmission>;
};

/**
 * Last-ditch send of claims still pending when the drain loop hits its soft
 * deadline. Scheduler state is already cleared by the caller, so a concurrent
 * request may start a fresh scheduler while this runs; sendEnvelopeWithRetry's
 * reclaim path is mutex-guarded and tolerates that (it detects a competing
 * drain and returns false rather than double-sending).
 *
 * Anything still unsent when the hard deadline passes is emitted in full so the
 * loss is auditable — silence here is what made the previous version unfalsifiable.
 */
const flushLeftoversOnDeadline = async (
	env: Env,
	leftovers: Array<ClaimSubmission>,
	deadlineMs: number,
	startedAt: number,
): Promise<void> => {
	console.log(JSON.stringify({
		event: 'scheduler_deadline_flush',
		claims: leftovers.length,
		elapsedMs: nowFn() - startedAt,
	} satisfies DeadlineFlushLog));

	const dropped: Array<ClaimSubmission> = [];
	for (const chunk of splitClaimsForQueue(leftovers)) {
		const ok = await sendEnvelopeWithRetry(env, chunk, deadlineMs);
		if (!ok) dropped.push(...chunk);
	}
	if (dropped.length > 0) {
		console.error(JSON.stringify({
			event: 'scheduler_deadline_drop',
			claims: dropped.length,
			elapsedMs: nowFn() - startedAt,
			dropped,
		} satisfies DeadlineFlushLog));
	}
};

/**
 * Owning scheduler: coalesce window, then drain loop. After each send/retry cycle,
 * atomically recheck pending data before settling. Soft deadline hands leftovers
 * to flushLeftoversOnDeadline (still on this owning promise) and clears the
 * scheduler slot so a later request can create+anchor a successor. Rejection
 * paths clear state without starting unanchored work.
 */
const runBatchScheduler = async (env: Env): Promise<void> => {
	const startedAt = nowFn();
	// Hard deadline for Queue sends/retries; soft deadline stops the drain loop
	// early so the reserve is still available for the final flush below.
	const deadlineMs = startedAt + WAIT_UNTIL_BUDGET_MS;
	const softDeadlineMs = deadlineMs - FINAL_FLUSH_RESERVE_MS;

	try {
		// Initial coalesce: wait <=2s or threshold wake (pure data signal).
		const firstWake = armFlushWake();
		await waitForCoalesceOrWake(firstWake);

		// Drain loop — arrivals during I/O stay in claimBatch for the next iteration.
		for (;;) {
			let detached: Array<ClaimSubmission>;
			{
				const release = await claimBatchMutex.acquire();
				try {
					if (claimBatch.length === 0) {
						clearSchedulerState();
						return;
					}
					detached = claimBatch;
					claimBatch = [];
				} finally {
					release();
				}
			}

			for (const chunk of splitClaimsForQueue(detached)) {
				await sendEnvelopeWithRetry(env, chunk, deadlineMs);
			}

			// Settle check + soft-deadline handoff, both under the mutex so no
			// arrival can slip between the emptiness test and the state change.
			let leftovers: Array<ClaimSubmission> | null = null;
			let nextWake: Promise<void> | null = null;
			{
				const release = await claimBatchMutex.acquire();
				try {
					if (claimBatch.length === 0) {
						clearSchedulerState();
						return;
					}
					if (nowFn() >= softDeadlineMs) {
						// Take the leftovers with us and release the scheduler slot in the
						// same critical section: a later request anchors a fresh scheduler
						// for *new* claims while we flush these on the reserve budget.
						leftovers = claimBatch;
						claimBatch = [];
						clearSchedulerState();
					} else {
						// Re-arm the coalesce window for the next iteration so sustained
						// load keeps producing full batches instead of 1-3 claim messages.
						nextWake = armFlushWake();
					}
				} finally {
					release();
				}
			}

			if (leftovers) {
				await flushLeftoversOnDeadline(env, leftovers, deadlineMs, startedAt);
				return;
			}

			await waitForCoalesceOrWakeFor(
				nextWake!,
				Math.min(batchIntervalMs, softDeadlineMs - nowFn()),
			);
		}
	} catch (err) {
		const release = await claimBatchMutex.acquire();
		try {
			clearSchedulerState();
		} finally {
			release();
		}
		console.error(err);
		throw err;
	}
};

/** Non-thenable box so async callers can receive a scheduler Promise handle. */
type OwnedScheduler = { promise: Promise<void> };

/**
 * Append a plain ClaimSubmission and ensure a scheduler is anchored.
 * Returns a boxed scheduler promise only for the owning invocation
 * (caller must ctx.waitUntil it). Returns null when a scheduler already runs.
 * Boxed to avoid async-function thenable flattening of the scheduler Promise.
 */
const enqueueClaimSubmission = async (
	env: Env,
	submission: ClaimSubmission,
): Promise<OwnedScheduler | null> => {
	let created: OwnedScheduler | null = null;
	let launch: (() => void) | null = null;
	const release = await claimBatchMutex.acquire();
	try {
		// Clone into plain data — never retain the Claim / Request objects.
		claimBatch.push({ ...submission });
		if (!scheduledFlush) {
			// Reserve the scheduler slot under the mutex, but start runBatchScheduler
			// only after release — never hold the mutex across the scheduler body.
			let resolveLaunch!: (fn: () => void) => void;
			const launched = new Promise<() => void>((r) => {
				resolveLaunch = r;
			});
			const promise = launched.then((start) => start());
			scheduledFlush = promise;
			created = { promise };
			launch = () => {
				resolveLaunch(() => runBatchScheduler(env));
			};
		} else if (exceedsFlushThreshold(claimBatch)) {
			signalFlushWake();
		}
	} finally {
		release();
	}
	launch?.();
	return created;
};

/** @deprecated test helper — prefer enqueue + scheduler; kept for retry unit tests */
const postBatch = async (env: Env, batchInFlight: Array<ClaimSubmission>) => {
	return sendEnvelopeWithRetry(env, batchInFlight, nowFn() + WAIT_UNTIL_BUDGET_MS);
};

/** Exported for tests — every claim response still uses no-store. */
const CLAIM_CACHE_CONTROL = 'no-store';

/**
 * How to render the claim HTTP response after (or instead of) enqueue.
 * - `accept`: legacy `/claim?name=` Accept → format (JSON keeps real 400/429)
 * - `format`: registered path/legacy extension body
 * - `empty`: path form without registered format → HTML (browser) or txt (claim still attempted)
 * - `badge`: live `/claim/<name>/badge.svg` (identity SVG; still claims)
 * - `health`: `/claim/<name>/health` → text/plain ok (still claims)
 */
type ClaimResponseMode =
	| { kind: 'accept' }
	| { kind: 'format'; ext: string }
	| { kind: 'empty' }
	| { kind: 'badge' }
	| { kind: 'health' };

const renderFormatResponse = (
	request: Request,
	msg: unknown,
	logicalStatus: number,
	ext: string,
): Response => {
	const format = getFormat(ext);
	const claimResult: ClaimHeaderResult = claimResultFromStatus(logicalStatus);
	if (!format) {
		return new Response(null, {
			status: 204,
			headers: buildClaimHeaders(claimResult),
		});
	}
	const httpStatus = format.fetcherFriendly
		? 200
		: logicalStatus === 204
			? 200
			: logicalStatus;
	const formatCtx: FormatBodyContext = {
		status: logicalStatus,
		payload: msg,
		claimResult,
		claimOrigin: new URL(request.url).origin,
	};
	const body = request.method === 'HEAD' ? null : format.body(formatCtx);
	const cors = ext === 'json' ? 'credentialed' : 'embed';
	return new Response(body, {
		status: httpStatus,
		headers: buildClaimHeaders(
			claimResult,
			{ 'Content-Type': format.contentType },
			cors,
		),
	});
};

/** Stamp dry-preview marker without rewriting bodies. */
function stampDryPreview(res: Response, dryPreview: boolean): Response {
	if (!dryPreview) return res;
	const headers = new Headers(res.headers);
	headers.set('X-Acklas-Preview', 'dry');
	return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const renderClaimResponse = async (
	request: Request,
	msg: unknown,
	status: number,
	mode: ClaimResponseMode,
	env: Env,
	factionName?: string | null,
	opts: { dryPreview?: boolean } = {},
): Promise<Response> => {
	const claimResult = claimResultFromStatus(status);
	const dryPreview = Boolean(opts.dryPreview);

	if (mode.kind === 'badge') {
		const name =
			(typeof factionName === 'string' && factionName.trim()) ||
			(typeof (msg as { name?: string })?.name === 'string'
				? String((msg as { name: string }).name)
				: 'acklas');
		const { svg } = await getBadgeSvg(name);
		return stampDryPreview(badgeSvgResponse(svg, claimResult, request.method), dryPreview);
	}

	if (mode.kind === 'health') {
		return stampDryPreview(
			healthResponse(claimResult, request.method, status === 200),
			dryPreview,
		);
	}

	if (mode.kind === 'format' && isScheduledExt(mode.ext)) {
		const name =
			(typeof factionName === 'string' && factionName.trim()) ||
			(typeof (msg as { name?: string })?.name === 'string'
				? String((msg as { name: string }).name)
				: 'acklas');
		const kind = mode.ext.toLowerCase() as ScheduledKind;
		const body = await buildScheduledBody(env, name, kind, {
			claimOrigin: new URL(request.url).origin,
		});
		return scheduledFormatResponse(
			body,
			kind,
			claimResult,
			request.method,
			{ dryPreview },
		);
	}

	if (mode.kind === 'format') {
		return stampDryPreview(
			renderFormatResponse(request, msg, status, mode.ext),
			dryPreview,
		);
	}

	if (mode.kind === 'empty') {
		// Browsers pasting `/claim/<name>` get HTML; curl/`*/*` get plain text (not JSON).
		const bareExt = formatExtForBarePath(request.headers.get('Accept'));
		// Keep real 400/429/5xx on bare path (txt/html are normally fetcherFriendly).
		if (status !== 200) {
			const format = getFormat(bareExt);
			const result = claimResultFromStatus(status);
			if (!format) {
				return stampDryPreview(
					new Response(null, {
						status,
						headers: buildClaimHeaders(result),
					}),
					dryPreview,
				);
			}
			const body =
				request.method === 'HEAD'
					? null
					: format.body({
						status,
						payload: msg,
						claimResult: result,
						claimOrigin: new URL(request.url).origin,
					});
			return stampDryPreview(
				new Response(body, {
					status,
					headers: buildClaimHeaders(result, { 'Content-Type': format.contentType }),
				}),
				dryPreview,
			);
		}
		return stampDryPreview(
			renderFormatResponse(request, msg, status, bareExt),
			dryPreview,
		);
	}

	// Legacy Accept negotiation for `/claim?name=`.
	const acceptHeader = request.headers.get('Accept');
	const ext = formatExtFromAccept(acceptHeader);
	if (ext === null) {
		return stampDryPreview(
			new Response(null, {
				status: status === 200 ? 204 : status,
				headers: buildClaimHeaders(claimResult),
			}),
			dryPreview,
		);
	}
	return stampDryPreview(
		renderFormatResponse(request, msg, status, ext),
		dryPreview,
	);
};

type ClaimTarget = {
	name: string | null;
	mode: ClaimResponseMode;
	/** Format key for attribution (`gif`, `json`, `path`, `none`, …). */
	via: string;
};

/** Resolve name + response mode from legacy query, `/claim.gif`, or `/claim/:segment`. */
const resolveClaimTarget = (request: IRequest): ClaimTarget => {
	const pathName = parseUrl(request.url).pathname;
	const url = new URL(request.url);

	const badgeMatch = pathName.match(/^\/claim\/([^/]+)\/badge\.svg$/i);
	if (badgeMatch) {
		let name = badgeMatch[1];
		try {
			name = decodeURIComponent(name);
		} catch {
			/* keep raw */
		}
		return {
			name,
			mode: { kind: 'badge' },
			via: 'badge',
		};
	}

	const healthMatch = pathName.match(/^\/claim\/([^/]+)\/health$/i);
	if (healthMatch) {
		let name = healthMatch[1];
		try {
			name = decodeURIComponent(name);
		} catch {
			/* keep raw */
		}
		return {
			name,
			mode: { kind: 'health' },
			via: 'health',
		};
	}

	if (pathName === '/claim.gif') {
		return {
			name: url.searchParams.get('name'),
			mode: { kind: 'format', ext: 'gif' },
			via: 'gif',
		};
	}

	if (pathName === '/claim') {
		const acceptExt = formatExtFromAccept(request.headers.get('Accept'));
		return {
			name: url.searchParams.get('name'),
			mode: { kind: 'accept' },
			via: acceptExt ?? 'none',
		};
	}

	// `/claim/:segment` — segment may include a registered `.ext` suffix.
	const segment = typeof request.params?.segment === 'string' ? request.params.segment : '';
	const decoded = (() => {
		try {
			return decodeURIComponent(segment);
		} catch {
			return segment;
		}
	})();
	const parsed = parseClaimPathSegment(decoded);
	return {
		name: parsed.name || null,
		mode: parsed.ext ? { kind: 'format', ext: parsed.ext } : { kind: 'empty' },
		via: parsed.ext ?? 'path',
	};
};

const claim: RequestHandler<IRequest, CFArgs> = async (request, env, ctx): Promise<Response> => {
	if (!workerId) {
		workerId = ulid();
	}

	const target = resolveClaimTarget(request);
	const name = target.name;
	if (name === null || !validName(name, env)) {
		return renderClaimResponse(
			request,
			{ error: 'invalid name provided', name: name ?? undefined },
			400,
			target.mode,
			env,
			name,
		);
	}

	// Null for Cloudflare's XX/T1 pseudo-codes, which must not become countries or region prefixes.
	const country = isoCountry(request.cf);

	const url = new URL(request.url);
	const claimRow: Claim = {
		asn: request.cf?.asn as number,
		asOrg: request.cf?.asOrganization as string,
		colo: request.cf?.colo as string,
		country,
		city: request.cf?.city as string || null,
		metro: request.cf?.metroCode as string || null,
		regionName: request.cf?.region as string || null,
		region: (country && request.cf?.regionCode) ? `${country}-${request.cf?.regionCode}` : null,
		postalCode: request.cf?.postalCode as string,
		continent: request.cf?.continent as string,
		originalIp: request.headers.get('CF-Connecting-IP') || '',
		recordedIp: '',
		headerCountry: request.headers.get('CF-IPCountry'),
		latitude: typeof request.cf?.latitude === 'string' ? request.cf.latitude : null,
		longitude: typeof request.cf?.longitude === 'string' ? request.cf.longitude : null,
		name,
		time_ms: new Date().getTime(),
		via: target.via,
		ua_class: classifyUa(request.headers.get('User-Agent')),
		src: parseSrcParam(url.searchParams.get('src')),
		referer_origin: parseRefererOrigin(request.headers.get('Referer')),
	};

	if (claimRow.originalIp === '') {
		return renderClaimResponse(
			request,
			{ error: 'could not get IP address' },
			500,
			target.mode,
			env,
			name,
		);
	}

	if (Validator.isValidIPv4String(claimRow.originalIp)[0]) {
		claimRow.recordedIp = claimRow.originalIp;
	} else if (Validator.isValidIPv6String(claimRow.originalIp)[0]) {
		claimRow.recordedIp = getIPv6StartAddress(claimRow.originalIp, 48);
	} else {
		return renderClaimResponse(
			request,
			Object.assign(claimRow, { error: 'could not get IP address' }),
			500,
			target.mode,
			env,
			name,
		);
	}

	// Local dry preview: wrangler loopback + ?dry=1 → full bodies, no limiters/Queue.
	const connectingIp = claimRow.originalIp;
	const dryPreview = isDryPreviewRequest(request, env, connectingIp);
	if (dryPreview) {
		console.log(`Dry-preview claim name=${name} ip=${connectingIp}`);
		return renderClaimResponse(
			request,
			claimRow,
			200,
			target.mode,
			env,
			name,
			{ dryPreview: true },
		);
	}

	// Restrict requests by IP and name
	const { success } = await workerLimiter(env, 'name').limit({ key: `${claimRow.recordedIp}-${name}` });
	if (!success) {
		return renderClaimResponse(
			request,
			Object.assign(claimRow, { error: 'name rate limit exceeded' }),
			429,
			target.mode,
			env,
			name,
		);
	}

	// Restrict requests by IP
	const { success: successByIp } = await workerLimiter(env, 'ip').limit({ key: claimRow.recordedIp });
	if (!successByIp) {
		return renderClaimResponse(
			request,
			Object.assign(claimRow, { error: 'IP rate limit exceeded' }),
			429,
			target.mode,
			env,
			name,
		);
	}

	// Repeat-skip: same IP + last accepted name within ~5m still gets a success body but skips Queue.
	if (await isRepeatSkipHit(claimRow.recordedIp, name)) {
		console.log(`Repeat-skip claim name=${name}`);
		return renderClaimResponse(request, claimRow, 200, target.mode, env, name);
	}

	const submission = getClaimSubmission(claimRow);
	// Module state holds only the plain submission — never `request`, `claim`, or `ctx`.
	const ownedScheduler = await enqueueClaimSubmission(env, submission);
	if (ownedScheduler) {
		// Only the creating invocation anchors the shared scheduler.
		ctx.waitUntil(ownedScheduler.promise);
	}

	// Mark after accept so a failed limiter/validation path never poisons the TTL window.
	ctx.waitUntil(markRepeatSkip(claimRow.recordedIp, name));
	// Live dock: notify after enqueue, not inside the scoring batcher.
	ctx.waitUntil(notifyFeedHub(env, claimRow));

	console.log(`Accepted claim name=${name}`);

	return renderClaimResponse(request, claimRow, 200, target.mode, env, name);
};

/** Retired live card.png — send old OG URLs to the static site image. */
const retiredCardPng: RequestHandler<IRequest, CFArgs> = async (request, env): Promise<Response> => {
	return Response.redirect(staticOgImageUrl(env, new URL(request.url).origin), 302);
};

/**
 * Lightweight oEmbed discovery (does not enqueue a claim). Points at the static OG image.
 * Path: GET|HEAD `/claim/:name/oembed`
 */
const oembed: RequestHandler<IRequest, CFArgs> = async (request, env): Promise<Response> => {
	const pathName = parseUrl(request.url).pathname;
	const m = pathName.match(/^\/claim\/([^/]+)\/oembed$/i);
	let name = m?.[1] ?? '';
	try {
		name = decodeURIComponent(name);
	} catch {
		/* keep raw */
	}
	if (!name || !validName(name, env)) {
		return new Response(JSON.stringify({ error: 'invalid name' }), {
			status: 400,
			headers: buildClaimHeaders('invalid-name', {
				'Content-Type': 'application/json; charset=utf-8',
			}),
		});
	}
	const claimOrigin = new URL(request.url).origin;
	const cardUrl = staticOgImageUrl(env, claimOrigin);
	if (request.method === 'HEAD') {
		return new Response(null, {
			status: 200,
			headers: buildClaimHeaders('ok', {
				'Content-Type': 'application/json; charset=utf-8',
			}),
		});
	}
	return oembedResponse({ name, cardUrl, env, claimOrigin });
};

const index = () => {
	return new Response(
		`<!DOCTYPE html>
		<html lang="en">
		<head>
			<meta charset="UTF-8">
			<meta name="viewport" content="width=device-width, initial-scale=1.0">
			<title>API Documentation</title>
			<style>
				body {
					font-family: Arial, sans-serif;
					margin: 20px;
				}
				h1 {
					color: #333;
				}
				h2 {
					color: #555;
				}
				p {
					color: #666;
				}
				code {
					background-color: #f4f4f4;
					padding: 2px 4px;
					border-radius: 4px;
				}
				.endpoint {
					margin-bottom: 20px;
				}
			</style>
		</head>
		<body>
			<h1>API Documentation</h1>
			
			<div class="endpoint">
				<h2>Endpoint: <code>/</code></h2>
				<p><strong>Method:</strong> GET</p>
				<p>Returns this basic HTML page.</p>
			</div>
		
			<div class="endpoint">
				<h2>Endpoint: <code>/claim?name=example</code></h2>
				<p><strong>Method:</strong> GET, HEAD, POST</p>
				<p>Claims the IP address on behalf of the provided name (legacy query form).</p>
				<p><strong>Query Parameters:</strong></p>
				<ul>
					<li><code>name</code> (string): The name to claim. Charset: alnum + <code>@: .+-_</code> (max 40).</li>
				</ul>
				<p>Also: <code>/claim/&lt;name&gt;[.&lt;ext&gt;]</code> (path form; registered <code>ext</code> only), <code>/claim/&lt;name&gt;/health</code>, <code>/claim/&lt;name&gt;/badge.svg</code>, <code>/claim/&lt;name&gt;/oembed</code>, and legacy <code>/claim.gif?name=</code>.</p>
			</div>
		</body>
		</html>`,
		{headers: {'Content-Type': 'text/html; charset=utf-8'}}
	);
}

const notFound = () => {
	return new Response(
		`<!DOCTYPE html>
		<html lang="en">
		<head>
			<meta charset="UTF-8">
			<meta name="viewport" content="width=device-width, initial-scale=1.0">
			<title>404 Not Found</title>
			<style>
				body {
					font-family: Arial, sans-serif;
					text-align: center;
					margin: 50px;
					color: #333;
				}
				h1 {
					font-size: 3em;
					margin-bottom: 10px;
				}
				p {
					font-size: 1.2em;
					color: #666;
				}
				a {
					color: #007BFF;
					text-decoration: none;
				}
				a:hover {
					text-decoration: underline;
				}
			</style>
		</head>
		<body>
			<h1>404 Not Found</h1>
			<p>The page you are looking for does not exist.</p>
			<p>Go back to the <a href="/">home page</a>.</p>
		</body>
		</html>`,
		{status: 404, headers: {'Content-Type': 'text/html; charset=utf-8'}}
	)
}

// get preflight and corsify pair
export const CORS_ORIGINS = [
	'https://acklas.com',
	'https://www.acklas.com',
	'https://dev.acklas.com',
	'https://staging.acklas.pages.dev',
	'http://localhost:3000',
	'http://localhost:5173',
] as const;

/** Allow listed origins plus any http://localhost:<port> (scratch preview servers). */
export function corsAllowOrigin(origin: string): string | undefined {
	if (!origin) return undefined;
	if ((CORS_ORIGINS as readonly string[]).includes(origin)) return origin;
	if (/^http:\/\/localhost:\d+$/.test(origin)) return origin;
	if (/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return origin;
	return undefined;
}

const { preflight, corsify } = cors({ origin: corsAllowOrigin });

const router = AutoRouter({
	before: [preflight],  // add preflight upstream
	finally: [corsify],   // and corsify downstream
  });

router
	.get('/', index)
	.get('/claim', claim)
	.head('/claim', claim)
	.post('/claim', claim)
	.get('/claim.gif', claim)
	.head('/claim.gif', claim)
	.post('/claim.gif', claim)
	.get('/claim/:segment', claim)
	.head('/claim/:segment', claim)
	.post('/claim/:segment', claim)
	.get('/claim/:name/badge.svg', claim)
	.head('/claim/:name/badge.svg', claim)
	.post('/claim/:name/badge.svg', claim)
	.get('/claim/:name/card.png', retiredCardPng)
	.head('/claim/:name/card.png', retiredCardPng)
	.get('/claim/:name/oembed', oembed)
	.head('/claim/:name/oembed', oembed)
	.get('/claim/:name/health', claim)
	.head('/claim/:name/health', claim)
	.post('/claim/:name/health', claim)
	.all('*', notFound);

// https://github.com/cloudflare/workers-sdk/issues/5420
// https://github.com/cloudflare/workers-sdk/pull/5906
export default { ...router };

/** Test-only hooks — not part of the Worker fetch surface. */
export const __test = {
	postBatch,
	makeEnvelope,
	splitClaimsForQueue,
	envelopeBytes,
	enqueueClaimSubmission,
	sendEnvelopeWithRetry,
	getClaimBatch: () => claimBatch,
	setClaimBatch: (batch: Array<ClaimSubmission>) => { claimBatch = batch; },
	setWorkerMeta: (id: string, _ts?: number) => { workerId = id; },
	getScheduledFlush: () => scheduledFlush,
	isSchedulerRunning: () => scheduledFlush !== null,
	signalFlushWake,
	setSleep: (fn: (ms: number) => Promise<void>) => { sleepFn = fn; },
	setNow: (fn: () => number) => { nowFn = fn; },
	resetTimers: () => {
		sleepFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
		nowFn = () => Date.now();
	},
	constants: {
		get BATCH_INTERVAL_MS() { return batchIntervalMs; },
		DEFAULT_BATCH_INTERVAL_MS,
		MAX_CLAIMS_PER_BATCH,
		MAX_ENVELOPE_BYTES,
		WAIT_UNTIL_BUDGET_MS,
		FINAL_FLUSH_RESERVE_MS,
		CLAIM_CACHE_CONTROL,
	},
	setBatchIntervalMs: (ms: number) => { batchIntervalMs = ms; },
	resetBatchState: () => {
		claimBatch = [];
		workerId = undefined;
		batchIntervalMs = DEFAULT_BATCH_INTERVAL_MS;
		clearSchedulerState();
	},
	parseClaimPathSegment,
	FORMAT_REGISTRY,
	formatExtFromAccept,
	buildClaimHeaders,
	setRepeatSkipDeps,
	resetRepeatSkipDeps,
};
