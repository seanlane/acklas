import { describe, it, expect } from 'vitest';
import { matches } from './recentsMatch';

const claim = {
  name: 'alice',
  colo: 'SLC',
  recordedIp: '203.0.113.9',
  time_ms: 1_700_000_000_000,
};

describe('recentsMatch', () => {
  it('hits on name + colo + time window', () => {
    expect(
      matches(
        {
          name: 'alice',
          colo: 'SLC',
          time_ms: claim.time_ms + 1_000,
          ip: '203.x.x.x',
        },
        claim,
      ),
    ).toBe(true);
  });

  it('misses when colo differs even if name matches', () => {
    expect(
      matches(
        {
          name: 'alice',
          colo: 'DEN',
          time_ms: claim.time_ms + 1_000,
          ip: '203.x.x.x',
        },
        claim,
      ),
    ).toBe(false);
  });

  it('does not match on IP alone', () => {
    expect(
      matches(
        {
          name: 'bob',
          colo: 'DEN',
          time_ms: claim.time_ms + 1_000,
          ip: '203.0.113.9',
        },
        claim,
      ),
    ).toBe(false);
  });
});
