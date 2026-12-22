import { describe, it, expect } from 'vitest';
import { winnerMap, diffWinners, diffScoreRows } from './flipDiff';

describe('winnerMap', () => {
  it('maps each territory code to its holder', () => {
    const m = winnerMap([
      { name: 'alice', territories: 'US,CA' },
      { name: 'bob', territories: 'MX' },
    ]);
    expect(m.get('US')).toBe('alice');
    expect(m.get('CA')).toBe('alice');
    expect(m.get('MX')).toBe('bob');
  });
});

describe('diffWinners', () => {
  it('emits steal when holder changes and take when newly claimed', () => {
    const prev = new Map([
      ['FR', 'bob'],
      ['DE', 'cara'],
    ]);
    const next = new Map([
      ['FR', 'alice'],
      ['DE', 'cara'],
      ['ES', 'alice'],
    ]);
    const events = diffWinners(prev, next, { time_ms: 100, grain: 'country' });
    expect(events).toEqual([
      { kind: 'steal', id: 'FR', from: 'bob', to: 'alice', time_ms: 100, grain: 'country' },
      { kind: 'take', id: 'ES', from: null, to: 'alice', time_ms: 100, grain: 'country' },
    ]);
  });

  it('returns empty when meta is incomplete', () => {
    expect(diffWinners(new Map(), new Map([['US', 'a']]), {})).toEqual([]);
  });
});

describe('diffScoreRows', () => {
  it('diffs scoreboard CSV territories', () => {
    const prev = [{ name: 'bob', territories: 'FR' }];
    const next = [{ name: 'alice', territories: 'FR' }];
    expect(diffScoreRows(prev, next, { time_ms: 9, grain: 'country' })).toEqual([
      { kind: 'steal', id: 'FR', from: 'bob', to: 'alice', time_ms: 9, grain: 'country' },
    ]);
  });
});
