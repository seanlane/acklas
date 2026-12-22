import { describe, expect, it } from 'vitest';
import { feedItemMatchesFlash, flashingTerritoryIds } from './feedFlashSync';

describe('flashingTerritoryIds', () => {
  it('returns empty for null/missing grain', () => {
    expect(flashingTerritoryIds(null, 'region').size).toBe(0);
    expect(flashingTerritoryIds({ region: 'US-CA' }, '').size).toBe(0);
  });

  it('normalizes string or array values for the grain', () => {
    expect([...flashingTerritoryIds({ region: 'US-CA' }, 'region')]).toEqual([
      'US-CA',
    ]);
    expect([
      ...flashingTerritoryIds({ region: ['US-CA', 'US-NY'] }, 'region'),
    ]).toEqual(['US-CA', 'US-NY']);
  });
});

describe('feedItemMatchesFlash', () => {
  const ids = new Set(['US-CA', 'US-NY']);

  it('matches steal/take rows whose places intersect flashing ids', () => {
    expect(
      feedItemMatchesFlash(
        { kind: 'steal', id: 'US-CA', from: 'a', to: 'b' },
        ids,
        'flip',
      ),
    ).toBe(true);
    expect(
      feedItemMatchesFlash(
        { kind: 'take', ids: ['US-OR', 'US-NY'], from: 'a', to: 'b' },
        ids,
        'flip',
      ),
    ).toBe(true);
  });

  it('ignores claim/reroute and non-flip flash kinds', () => {
    expect(
      feedItemMatchesFlash({ kind: 'claim', id: 'US-CA', name: 'x' }, ids, 'flip'),
    ).toBe(false);
    expect(
      feedItemMatchesFlash(
        { kind: 'steal', id: 'US-CA', from: 'a', to: 'b' },
        ids,
        'claim',
      ),
    ).toBe(false);
  });

  it('returns false when nothing is flashing', () => {
    expect(
      feedItemMatchesFlash(
        { kind: 'steal', id: 'US-CA', from: 'a', to: 'b' },
        new Set(),
        'flip',
      ),
    ).toBe(false);
  });
});
