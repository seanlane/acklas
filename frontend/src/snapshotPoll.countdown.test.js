import { describe, it, expect } from 'vitest';
import {
  SNAPSHOT_POLL_MS,
  SNAPSHOT_COUNTDOWN_MAX_SEC,
  secondsUntilNextPoll,
} from './snapshotPoll';

describe('secondsUntilNextPoll', () => {
  const t0 = 1_000_000;

  it('steps T−05…T−00 in equal 1s buckets over the poll period', () => {
    expect(SNAPSHOT_COUNTDOWN_MAX_SEC).toBe(5);
    expect(SNAPSHOT_POLL_MS).toBe(6_000);

    expect(secondsUntilNextPoll(t0, t0)).toBe(5);
    expect(secondsUntilNextPoll(t0, t0 + 999)).toBe(5);
    expect(secondsUntilNextPoll(t0, t0 + 1000)).toBe(4);
    expect(secondsUntilNextPoll(t0, t0 + 2000)).toBe(3);
    expect(secondsUntilNextPoll(t0, t0 + 3000)).toBe(2);
    expect(secondsUntilNextPoll(t0, t0 + 4000)).toBe(1);
    expect(secondsUntilNextPoll(t0, t0 + 5000)).toBe(0);
    expect(secondsUntilNextPoll(t0, t0 + 5999)).toBe(0);
  });

  it('never shows T−06 from a slightly stale now after success', () => {
    // now lagging lastSuccessAt by up to a UI tick used to ceil into 6.
    expect(secondsUntilNextPoll(t0, t0 - 200)).toBe(5);
  });

  it('holds 0 while overdue until the next success resets the anchor', () => {
    expect(secondsUntilNextPoll(t0, t0 + SNAPSHOT_POLL_MS)).toBe(0);
    expect(secondsUntilNextPoll(t0, t0 + SNAPSHOT_POLL_MS + 1500)).toBe(0);
  });
});
