import { describe, expect, it, beforeEach } from 'vitest';
import {
	TIME_TO_WINDOW,
	factionBoardStats,
	fetchUnifiedState,
	resetSnapshotMemo,
	snapshotBaseUrl,
	snapshotUrl,
} from './snapshot';

describe('snapshot helpers', () => {
	beforeEach(() => {
		resetSnapshotMemo();
	});

	it('resolves base URL from env', () => {
		expect(snapshotBaseUrl({ SNAPSHOT_BASE_URL: 'https://s.example/' })).toBe(
			'https://s.example',
		);
		expect(snapshotBaseUrl({ ENVIRONMENT: 'dev' })).toBe(
			'https://s.dev.acklas.com',
		);
		expect(snapshotBaseUrl({ ENVIRONMENT: 'prod' })).toBe(
			'https://s.acklas.com',
		);
	});

	it('builds snapshot URL', () => {
		expect(snapshotUrl('https://s.example', 'unified-state.json')).toBe(
			'https://s.example/unified-state.json',
		);
	});

	it('maps time labels to windows', () => {
		expect(TIME_TO_WINDOW.monthly).toBe('month');
		expect(TIME_TO_WINDOW['all-time']).toBe('all_time');
	});

	it('computes faction board stats from snapshot scores', () => {
		const state = {
			generated_at_ms: 1,
			scores: {
				month: {
					colo: [
						{ name: 'bob', territories: 'A,B', ip_count: 3, score: 2 },
						{ name: 'alice', territories: 'X,Y,Z', ip_count: 9, score: 3 },
					],
				},
			},
		};
		expect(factionBoardStats(state, 'alice', { time: 'monthly', grain: 'colo' })).toEqual({
			territories: 3,
			rank: 1,
			ip_count: 9,
		});
		expect(factionBoardStats(state, 'bob', { time: 'monthly', grain: 'colo' }).rank).toBe(
			2,
		);
		expect(factionBoardStats(state, 'nobody').rank).toBeNull();
	});

	it('memos fetchUnifiedState and degrades on HTTP error', async () => {
		let calls = 0;
		const fetchImpl = async () => {
			calls += 1;
			return new Response(JSON.stringify({ generated_at_ms: 42, scores: {} }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		};
		const a = await fetchUnifiedState(
			{ SNAPSHOT_BASE_URL: 'https://s.test' },
			{ fetchImpl: fetchImpl as unknown as typeof fetch, nowMs: 1000 },
		);
		const b = await fetchUnifiedState(
			{ SNAPSHOT_BASE_URL: 'https://s.test' },
			{ fetchImpl: fetchImpl as unknown as typeof fetch, nowMs: 2000 },
		);
		expect(a?.generated_at_ms).toBe(42);
		expect(b?.generated_at_ms).toBe(42);
		expect(calls).toBe(1);

		resetSnapshotMemo();
		const bad = await fetchUnifiedState(
			{ SNAPSHOT_BASE_URL: 'https://s.test' },
			{
				fetchImpl: (async () =>
					new Response('nope', { status: 500 })) as unknown as typeof fetch,
				nowMs: 3000,
			},
		);
		expect(bad).toBeNull();
	});
});
