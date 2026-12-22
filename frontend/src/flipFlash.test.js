import { describe, it, expect } from 'vitest';
import {
  FLIP_FLASH_MAX,
  collectNewBoardFlips,
  flipEventKey,
  pickFlipFlashIds,
  shouldSkipFlipFlash,
} from './flipFlash';

describe('flipEventKey', () => {
  it('joins identifying fields', () => {
    expect(
      flipEventKey({
        time_ms: 1,
        ttype: 'colo',
        window: 'month',
        id: 'DEN',
        to: 'sean',
      }),
    ).toBe('1|colo|month|DEN|sean');
  });
});

describe('collectNewBoardFlips', () => {
  const events = [
    { kind: 'flip', time_ms: 1, ttype: 'colo', window: 'month', id: 'DEN', to: 'a' },
    { kind: 'flip', time_ms: 2, ttype: 'colo', window: 'month', id: 'SJC', to: 'b' },
    { kind: 'flip', time_ms: 3, ttype: 'region', window: 'month', id: 'US-CA', to: 'c' },
    { kind: 'flip', time_ms: 4, ttype: 'colo', window: 'week', id: 'ORD', to: 'd' },
    { kind: 'reroute', time_ms: 5, name: 'x', from_colo: 'A', to_colo: 'B' },
  ];

  it('filters to grain×window and skips seen', () => {
    const seen = new Set([flipEventKey(events[0])]);
    const { ids, keys } = collectNewBoardFlips({
      events,
      geo: 'colo',
      time: 'monthly',
      seenKeys: seen,
    });
    expect(ids).toEqual(['SJC']);
    expect(keys).toHaveLength(1);
  });

  it('collects atlas-board flips from physical region/country events', () => {
    const mixed = [
      { kind: 'flip', time_ms: 1, ttype: 'region', window: 'month', id: 'US-CA', to: 'a' },
      { kind: 'flip', time_ms: 2, ttype: 'country', window: 'month', id: 'GT', to: 'b' },
      { kind: 'flip', time_ms: 3, ttype: 'country', window: 'month', id: 'US', to: 'c' },
      { kind: 'flip', time_ms: 4, ttype: 'colo', window: 'month', id: 'SJC', to: 'd' },
      { kind: 'flip', time_ms: 5, ttype: 'region', window: 'month', id: 'GT-01', to: 'e' },
    ];
    const { ids } = collectNewBoardFlips({
      events: mixed,
      geo: 'atlas',
      time: 'monthly',
      seenKeys: new Set(),
    });
    expect(ids).toEqual(['US-CA', 'GT']);
  });
});

describe('pickFlipFlashIds', () => {
  it('prefers viewport ids then caps', () => {
    const picked = pickFlipFlashIds(
      ['A', 'B', 'C', 'D', 'E', 'F'],
      new Set(['C', 'E']),
      3,
    );
    expect(picked).toEqual(['C', 'E', 'A']);
  });

  it('defaults max to FLIP_FLASH_MAX', () => {
    const ids = Array.from({ length: 20 }, (_, i) => `T${i}`);
    expect(pickFlipFlashIds(ids, null)).toHaveLength(FLIP_FLASH_MAX);
  });
});

describe('shouldSkipFlipFlash', () => {
  it('skips first snapshot and hidden tab', () => {
    expect(shouldSkipFlipFlash({ hidden: false, isFirstSnapshot: true })).toBe(true);
    expect(shouldSkipFlipFlash({ hidden: true, isFirstSnapshot: false })).toBe(true);
    expect(shouldSkipFlipFlash({ hidden: false, isFirstSnapshot: false })).toBe(false);
  });
});
