import { describe, it, expect, vi } from 'vitest';
import { startSnapshotPoll } from './snapshotPoll';

describe('startSnapshotPoll', () => {
  it('accepts schema_version 2 with events', async () => {
    vi.useFakeTimers();
    const good = {
      schema_version: 2,
      generated_at_ms: 1,
      scores: {},
      recents: [],
      events: [
        {
          kind: 'flip',
          time_ms: 1,
          window: 'month',
          ttype: 'country',
          id: 'US',
          from: 'a',
          to: 'b',
        },
      ],
    };
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => good }));
    const onSuccess = vi.fn();
    const stop = startSnapshotPoll({
      onSuccess,
      fetchImpl,
      baseUrl: 'http://state.test',
      intervalMs: 6_000,
    });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls[0][0].schemaVersion).toBe(2);
    expect(onSuccess.mock.calls[0][0].events).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledWith('http://state.test/unified-state.json', {
      cache: 'no-store',
    });
    stop();
    vi.useRealTimers();
  });

  it('fetches immediately, retries on interval, keeps last success on failure, cleans up', async () => {
    vi.useFakeTimers();
    const good = {
      schema_version: 1,
      scores: { week: { colo: [{ name: 'alice', territories: 'SJC', ip_count: 1, latest: 1, score: 1 }], region: [], country: [] } },
      recents: [],
    };
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return { ok: true, json: async () => good };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });
    const onSuccess = vi.fn();

    const stop = startSnapshotPoll({
      onSuccess,
      fetchImpl,
      baseUrl: 'http://state.test',
      intervalMs: 6_000,
    });

    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(onSuccess.mock.calls[0][0].colo.weekly[0].name).toBe('alice');

    // Next tick is scheduled from completion, not mount.
    await vi.advanceTimersByTimeAsync(6_000);
    await Promise.resolve();
    expect(calls).toBe(2);
    expect(onSuccess).toHaveBeenCalledTimes(1); // failure retains prior

    stop();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(calls).toBe(2);
    vi.useRealTimers();
  });
});
