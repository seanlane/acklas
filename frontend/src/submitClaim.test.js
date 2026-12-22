import { describe, it, expect, vi } from 'vitest';
import { submitClaim } from './submitClaim';

describe('submitClaim', () => {
  it('rejects empty names without fetching', async () => {
    const fetchFn = vi.fn();
    const result = await submitClaim('  ', {
      claimWorkerBaseUrl: 'https://claim.example',
      fetch: fetchFn,
    });
    expect(result).toEqual({
      ok: false,
      kind: 'empty',
      message: 'Enter a name first.',
    });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('returns parsed success payload', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        recordedIp: '203.x.x.x',
        colo: 'SLC',
        country: 'US',
        region: 'US-UT',
        time_ms: 1_700_000_000_000,
      }),
    });
    const result = await submitClaim('alice', {
      claimWorkerBaseUrl: 'https://claim.example',
      fetch: fetchFn,
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://claim.example/claim?name=alice',
      { method: 'GET', headers: { Accept: 'application/json' } },
    );
    expect(result).toMatchObject({
      ok: true,
      name: 'alice',
      colo: 'SLC',
      time_ms: 1_700_000_000_000,
    });
  });

  it('maps 429 and 400', async () => {
    const rate = await submitClaim('a', {
      claimWorkerBaseUrl: 'https://c',
      fetch: vi.fn().mockResolvedValue({ ok: false, status: 429 }),
    });
    expect(rate.kind).toBe('rate');
    const bad = await submitClaim('a', {
      claimWorkerBaseUrl: 'https://c',
      fetch: vi.fn().mockResolvedValue({ ok: false, status: 400 }),
    });
    expect(bad.kind).toBe('bad_name');
  });
});
