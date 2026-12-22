import { describe, expect, it } from 'vitest';
import {
  historyManifestUrl,
  historyObjectUrl,
  pickParquetPaths,
  SAMPLE_QUERIES,
} from './historyDuckdb';

describe('historyDuckdb helpers', () => {
  it('builds manifest and object URLs without double slashes', () => {
    expect(historyManifestUrl('https://h.dev.acklas.com/')).toBe(
      'https://h.dev.acklas.com/history/manifest.json',
    );
    expect(historyObjectUrl('https://h.dev.acklas.com', 'history/claims/dt=2026-12-12/day.parquet')).toBe(
      'https://h.dev.acklas.com/history/claims/dt=2026-12-12/day.parquet',
    );
  });

  it('prefers day parquet over hour parts', () => {
    expect(
      pickParquetPaths([
        { path: 'history/claims/dt=2026-12-13/hour=18/part-000.parquet', kind: 'hour' },
        { path: 'history/claims/dt=2026-12-12/day.parquet', kind: 'day' },
      ]),
    ).toEqual(['history/claims/dt=2026-12-12/day.parquet']);
  });

  it('falls back to hour parts when no day files', () => {
    expect(
      pickParquetPaths([{ path: 'history/flips/dt=2026-12-13/hour=01/part-1.parquet', kind: 'hour' }]),
    ).toEqual(['history/flips/dt=2026-12-13/hour=01/part-1.parquet']);
  });

  it('exposes sample SQL for colo activity and flips', () => {
    expect(SAMPLE_QUERIES.claimsByColo).toMatch(/FROM claims/i);
    expect(SAMPLE_QUERIES.flipsByFaction).toMatch(/FROM flips/i);
  });
});
