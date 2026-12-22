import { describe, it, expect } from 'vitest';
import {
  placeForGrain,
  claimFeedItems,
  retainUnscoredOverlay,
  prependClaimOverlay,
  OVERLAY_CAP,
  FEED_CAP,
  claimPlaceTokens,
  coalesceFlipItems,
  eventFeedItems,
  feedWindowForTime,
  formatFeedClock,
  formatFeedTimestamp,
  formatFeedIp,
  middleTruncateName,
  formatFlipCallsign,
  accumulateFlips,
  mergeFeed,
  sortFlipPlaceIds,
  suppressFlipsExplainedByReroute,
  feedItemInvolvesName,
  feedItemInvolvesTerritory,
  isContestedHold,
  sortHoldingsByMargin,
} from './chartFeed';

describe('placeForGrain', () => {
  const row = { country: 'US', region: 'US-CO', colo: 'DEN' };
  it('prefers the active grain', () => {
    expect(placeForGrain(row, 'region')).toBe('US-CO');
    expect(placeForGrain(row, 'colo')).toBe('DEN');
  });
  it('falls back colo → region → country', () => {
    expect(placeForGrain({ country: 'US' }, 'colo')).toBe('US');
    expect(placeForGrain({ region: 'US-CO', country: 'US' }, 'colo')).toBe('US-CO');
  });
});

describe('claimFeedItems', () => {
  it('skips rows without place or time', () => {
    expect(
      claimFeedItems(
        [
          { name: 'a', colo: 'DEN', time_ms: 1 },
          { name: 'b', time_ms: 2 },
          { colo: 'ORD', time_ms: 3 },
        ],
        'colo',
      ),
    ).toEqual([
      {
        kind: 'claim',
        id: 'DEN',
        name: 'a',
        country: '',
        region: '',
        colo: 'DEN',
        ip: '',
        time_ms: 1,
        key: 'claim:a:1',
      },
    ]);
  });

  it('passes through masked ip', () => {
    expect(
      claimFeedItems(
        [{ name: 'a', colo: 'DEN', time_ms: 1, ip: '204.x.x.x' }],
        'colo',
      )[0].ip,
    ).toBe('204.x.x.x');
  });

  it('retainUnscoredOverlay drops rows already in recents', () => {
    const live = { name: 'a', time_ms: 1 };
    const pending = { name: 'b', time_ms: 2 };
    expect(retainUnscoredOverlay([live, pending], [live])).toEqual([pending]);
  });

  it('prependClaimOverlay caps at OVERLAY_CAP newest first', () => {
    let overlay = [];
    for (let i = 0; i < OVERLAY_CAP + 5; i += 1) {
      overlay = prependClaimOverlay(overlay, { name: `n${i}`, time_ms: i + 1 });
    }
    expect(overlay).toHaveLength(OVERLAY_CAP);
    expect(overlay[0]).toEqual({ name: `n${OVERLAY_CAP + 4}`, time_ms: OVERLAY_CAP + 5 });
    expect(overlay[OVERLAY_CAP - 1]).toEqual({ name: 'n5', time_ms: 6 });
  });

  it('mergeFeed still slices the displayed list to FEED_CAP', () => {
    const claims = Array.from({ length: FEED_CAP + 10 }, (_, i) => ({
      kind: 'claim',
      id: 'DEN',
      name: `n${i}`,
      time_ms: i + 1,
      key: `claim:n${i}:${i + 1}`,
    }));
    expect(mergeFeed(claims, [])).toHaveLength(FEED_CAP);
  });

  it('keeps two same-IP recents when name and time differ', () => {
    const rows = [
      { name: 'alice', colo: 'DEN', ip: '203.x.x.x', time_ms: 2 },
      { name: 'bob', colo: 'DEN', ip: '203.x.x.x', time_ms: 1 },
    ];
    const items = claimFeedItems(rows, 'colo');
    expect(items.map((item) => item.key)).toEqual(['claim:alice:2', 'claim:bob:1']);
  });

  it('keeps a stable key when the grain (and place label) changes', () => {
    const row = { name: 'a', country: 'US', region: 'US-CO', colo: 'DEN', time_ms: 9 };
    const country = claimFeedItems([row], 'country')[0];
    const colo = claimFeedItems([row], 'colo')[0];
    expect(country.key).toBe(colo.key);
    expect(country.id).toBe('US');
    expect(colo.id).toBe('DEN');
  });
});

describe('accumulateFlips', () => {
  it('emits flips on successive polls of the same board', () => {
    const prevRef = { current: null };
    const flipsRef = { current: {} };
    accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'bob', territories: 'FR' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 10,
    });
    const flips = accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'alice', territories: 'FR' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 20,
    });
    expect(flips).toHaveLength(1);
    expect(flips[0]).toMatchObject({ kind: 'steal', id: 'FR', from: 'bob', to: 'alice' });
  });

  it('does not flood takes on empty→populated first snapshot', () => {
    const prevRef = { current: null };
    const flipsRef = { current: {} };
    accumulateFlips({
      prevRef,
      flipsRef,
      rows: [],
      geo: 'country',
      time: 'monthly',
      time_ms: 1,
    });
    const flips = accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'alice', territories: 'US,CA,MX' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 2,
    });
    expect(flips).toEqual([]);
  });

  it('keeps flips per grain×window when switching grain', () => {
    const prevRef = { current: null };
    const flipsRef = { current: {} };

    accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'bob', territories: 'FR' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 10,
    });
    accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'alice', territories: 'FR' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 20,
    });

    // Switch to colo — different board, empty until we observe colo polls.
    const coloFlips = accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'a', territories: 'SLC' }],
      geo: 'colo',
      time: 'monthly',
      time_ms: 30,
    });
    expect(coloFlips).toEqual([]);

    // Back to country — prior flips still there.
    const countryAgain = accumulateFlips({
      prevRef,
      flipsRef,
      rows: [{ name: 'alice', territories: 'FR' }],
      geo: 'country',
      time: 'monthly',
      time_ms: 40,
    });
    expect(countryAgain).toHaveLength(1);
    expect(countryAgain[0]).toMatchObject({ id: 'FR', to: 'alice', from: 'bob' });
  });
});

describe('coalesceFlipItems', () => {
  it('merges same from→to×time across grains/windows into one place list', () => {
    const items = coalesceFlipItems([
      { kind: 'steal', id: 'DFW', from: 'sean', to: 'probe', time_ms: 10, grain: 'colo' },
      { kind: 'steal', id: 'US', from: 'sean', to: 'probe', time_ms: 10, grain: 'country' },
      { kind: 'steal', id: 'US-UT', from: 'sean', to: 'probe', time_ms: 10, grain: 'region' },
      { kind: 'steal', id: 'US', from: 'sean', to: 'probe', time_ms: 10, grain: 'country' },
      { kind: 'steal', id: 'CA', from: 'x', to: 'y', time_ms: 9, grain: 'country' },
      {
        kind: 'reroute',
        id: 'SLC',
        name: 'sean',
        from_colo: 'DEN',
        to_colo: 'SLC',
        time_ms: 11,
      },
    ]);
    const flips = items.filter((i) => i.kind === 'steal');
    expect(flips).toHaveLength(2);
    expect(flips[0]).toMatchObject({
      from: 'sean',
      to: 'probe',
      time_ms: 10,
      ids: ['US', 'US-UT', 'DFW'],
    });
    expect(flips[1]).toMatchObject({ id: 'CA', ids: ['CA'] });
    expect(items.filter((i) => i.kind === 'reroute')).toHaveLength(1);
  });

  it('sorts places country → region → colo', () => {
    expect(
      sortFlipPlaceIds(['DFW', 'US', 'US-UT'], new Map([
        ['DFW', 'colo'],
        ['US', 'country'],
        ['US-UT', 'region'],
      ])),
    ).toEqual(['US', 'US-UT', 'DFW']);
  });
});

describe('suppressFlipsExplainedByReroute', () => {
  it('drops only from_colo flips; keeps gain flips on to_colo/country/region', () => {
    const items = suppressFlipsExplainedByReroute([
      {
        kind: 'reroute',
        name: 'sean2',
        from_colo: 'DFW',
        to_colo: 'PHX',
        country: 'US',
        region: 'US-UT',
        time_ms: 1_000,
      },
      {
        kind: 'steal',
        from: 'sean-probe',
        to: 'systemd-ok',
        time_ms: 7_000,
        ids: ['DFW'],
        id: 'DFW',
      },
      {
        kind: 'steal',
        from: 'alice',
        to: 'sean2',
        time_ms: 7_000,
        ids: ['US', 'US-UT', 'PHX'],
        id: 'US',
      },
    ]);
    expect(items.filter((i) => i.kind === 'steal')).toEqual([
      expect.objectContaining({
        to: 'sean2',
        ids: ['US', 'US-UT', 'PHX'],
      }),
    ]);
    expect(items.filter((i) => i.kind === 'reroute')).toHaveLength(1);
  });

  it('strips from_colo out of a coalesced flip but keeps other places', () => {
    const items = suppressFlipsExplainedByReroute([
      {
        kind: 'reroute',
        name: 'bob',
        from_colo: 'DFW',
        to_colo: 'PHX',
        country: 'US',
        region: 'US-UT',
        time_ms: 1,
      },
      {
        kind: 'steal',
        from: 'alice',
        to: 'bob',
        time_ms: 2,
        ids: ['US', 'US-UT', 'DFW', 'PHX'],
        id: 'US',
      },
    ]);
    expect(items.filter((i) => i.kind === 'steal')).toEqual([
      expect.objectContaining({ ids: ['US', 'US-UT', 'PHX'], to: 'bob' }),
    ]);
  });
});

describe('feedWindowForTime', () => {
  it('maps FE time filters to snapshot flip windows', () => {
    expect(feedWindowForTime('hourly')).toBe('hour');
    expect(feedWindowForTime('monthly')).toBe('month');
    expect(feedWindowForTime('all-time')).toBe('all_time');
    expect(feedWindowForTime('bogus')).toBe('month');
  });
});

describe('eventFeedItems', () => {
  const events = [
    {
      kind: 'flip',
      time_ms: 10,
      window: 'month',
      ttype: 'country',
      id: 'US',
      from: 'alice',
      to: 'bob',
    },
    {
      kind: 'flip',
      time_ms: 10,
      window: 'hour',
      ttype: 'region',
      id: 'US-UT',
      from: 'alice',
      to: 'bob',
    },
    {
      kind: 'flip',
      time_ms: 9,
      window: 'day',
      ttype: 'country',
      id: 'CA',
      from: 'x',
      to: 'y',
    },
    {
      kind: 'reroute',
      time_ms: 11,
      name: 'sean',
      from_colo: 'DEN',
      to_colo: 'SLC',
      country: 'US',
      region: 'US-UT',
      colo: 'SLC',
    },
  ];

  it('coalesces same-tick flips and keeps reroutes', () => {
    const items = eventFeedItems(events);
    // US · US-UT alice→bob is suppressed: sean's reroute is unrelated by name, so keep bob flips.
    expect(items.find((i) => i.kind === 'steal' && i.to === 'bob')).toMatchObject({
      from: 'alice',
      time_ms: 10,
      ids: ['US', 'US-UT'],
    });
    expect(items.find((i) => i.kind === 'steal' && i.to === 'y')).toMatchObject({
      id: 'CA',
      ids: ['CA'],
    });
    expect(items.find((i) => i.kind === 'reroute')).toMatchObject({
      name: 'sean',
      from_colo: 'DEN',
      to_colo: 'SLC',
      id: 'SLC',
    });
  });

  it('filters flips to the active grain×window board (chart dock)', () => {
    const monthCountry = eventFeedItems(events, { geo: 'country', time: 'monthly' });
    expect(monthCountry.filter((i) => i.kind === 'steal')).toEqual([
      expect.objectContaining({ id: 'US', ids: ['US'], to: 'bob', time_ms: 10 }),
    ]);
    expect(monthCountry.find((i) => i.kind === 'reroute')).toBeUndefined();

    const hourRegion = eventFeedItems(events, { geo: 'region', time: 'hourly' });
    expect(hourRegion.filter((i) => i.kind === 'steal')).toEqual([
      expect.objectContaining({ id: 'US-UT', ids: ['US-UT'], to: 'bob' }),
    ]);

    const coloMonth = eventFeedItems(events, { geo: 'colo', time: 'monthly' });
    expect(coloMonth.filter((i) => i.kind === 'steal')).toEqual([]);
    expect(coloMonth.find((i) => i.kind === 'reroute')).toMatchObject({
      from_colo: 'DEN',
      to_colo: 'SLC',
    });
  });

  it('suppresses leave-colo flips but keeps gain flips with a nearby reroute', () => {
    const items = eventFeedItems([
      {
        kind: 'reroute',
        time_ms: 5,
        name: 'bob',
        from_colo: 'DFW',
        to_colo: 'PHX',
        country: 'US',
        region: 'US-UT',
      },
      {
        kind: 'flip',
        time_ms: 10,
        window: 'month',
        ttype: 'country',
        id: 'US',
        from: 'alice',
        to: 'bob',
      },
      {
        kind: 'flip',
        time_ms: 10,
        window: 'month',
        ttype: 'colo',
        id: 'DFW',
        from: 'alice',
        to: 'probe',
      },
      {
        kind: 'flip',
        time_ms: 10,
        window: 'month',
        ttype: 'colo',
        id: 'PHX',
        from: 'alice',
        to: 'bob',
      },
    ]);
    expect(items.filter((i) => i.kind === 'steal')).toEqual([
      expect.objectContaining({
        to: 'bob',
        ids: ['US', 'PHX'],
      }),
    ]);
    expect(items.filter((i) => i.kind === 'reroute')).toHaveLength(1);
  });
});

describe('mergeFeed', () => {
  it('sorts newest first and caps', () => {
    const merged = mergeFeed(
      [{ kind: 'claim', id: 'A', name: 'n', time_ms: 1, key: 'c1' }],
      [{ kind: 'steal', id: 'B', from: 'x', to: 'y', time_ms: 5, grain: 'country' }],
    );
    expect(merged[0].id).toBe('B');
    expect(merged[1].id).toBe('A');
  });
});

describe('entity feed filters', () => {
  it('matches claims/flips/reroutes involving a name', () => {
    expect(feedItemInvolvesName({ kind: 'claim', name: 'alice' }, 'alice')).toBe(true);
    expect(feedItemInvolvesName({ kind: 'claim', name: 'bob' }, 'alice')).toBe(false);
    expect(
      feedItemInvolvesName({ kind: 'steal', from: 'bob', to: 'alice' }, 'alice'),
    ).toBe(true);
    expect(
      feedItemInvolvesName({ kind: 'reroute', name: 'alice', from_colo: 'DEN', to_colo: 'ORD' }, 'alice'),
    ).toBe(true);
  });

  it('matches flips/claims/reroutes touching a territory id', () => {
    expect(
      feedItemInvolvesTerritory({ kind: 'steal', id: 'US-VA', ids: ['US', 'US-VA'], to: 'a' }, 'US-VA'),
    ).toBe(true);
    expect(
      feedItemInvolvesTerritory({ kind: 'claim', country: 'US', region: 'US-UT', colo: 'DEN' }, 'DEN'),
    ).toBe(true);
    expect(
      feedItemInvolvesTerritory(
        { kind: 'reroute', name: 'a', from_colo: 'DEN', to_colo: 'ORD', country: 'US' },
        'DEN',
      ),
    ).toBe(true);
    expect(feedItemInvolvesTerritory({ kind: 'claim', colo: 'ORD' }, 'DEN')).toBe(false);
  });
});

describe('holdings margin helpers', () => {
  it('marks contested holds under 5% margin', () => {
    expect(isContestedHold({ rank: 1, count: 100, margin: 4 })).toBe(true);
    expect(isContestedHold({ rank: 1, count: 100, margin: 5 })).toBe(false);
    expect(isContestedHold({ rank: 2, count: 100, margin: 1 })).toBe(false);
  });

  it('sorts thinnest |margin| first', () => {
    const sorted = sortHoldingsByMargin([
      { territory: 'A', rank: 1, margin: 40 },
      { territory: 'B', rank: 1, margin: 3 },
      { territory: 'C', rank: 2, margin: -2 },
      { territory: 'D', rank: 1 },
    ]);
    expect(sorted.map((r) => r.territory)).toEqual(['C', 'B', 'A', 'D']);
  });
});

describe('feed formatting', () => {
  it('formats compact HHMMZ and a full UTC hover stamp', () => {
    const ms = Date.UTC(2024, 0, 1, 15, 57, 35);
    expect(formatFeedClock(ms)).toBe('1557Z');
    expect(formatFeedTimestamp(ms)).toBe('2024-01-01 15:57:35Z');
  });

  it('compacts IPv6 for the dock and leaves masked IPv4 alone', () => {
    expect(formatFeedIp('204.x.x.x')).toBe('204.x.x.x');
    expect(formatFeedIp('2001:db8:4703::')).toBe('2001:db8::');
    expect(formatFeedIp('2001:db8:2404:a::')).toBe('2001:db8::');
    expect(formatFeedIp('')).toBe('');
  });

  it('omits country when region already encodes it', () => {
    expect(
      claimPlaceTokens({
        country: 'US',
        region: 'US-UT',
        colo: 'DEN',
        id: 'DEN',
      }),
    ).toEqual(['US-UT', 'DEN']);
  });

  it('keeps bare country when there is no region', () => {
    expect(claimPlaceTokens({ country: 'US', colo: 'DEN' })).toEqual(['US', 'DEN']);
  });

  it('formats flip callsigns left-to-right with spaced ▶', () => {
    expect(formatFlipCallsign({ to: 'sean', from: 'kyle' })).toBe('KYLE ▶ SEAN');
    expect(formatFlipCallsign({ to: 'sean', from: null })).toBe('SEAN');
  });

  it('middle-truncates long names so numeric suffixes stay visible', () => {
    expect(middleTruncateName('sean')).toBe('SEAN');
    expect(middleTruncateName('loadtest-48', 10)).toBe('LOADTES…48');
    expect(middleTruncateName('loadtest-49', 10)).toBe('LOADTES…49');
    expect(middleTruncateName('YOURNAME', 12)).toBe('YOURNAME');
  });
});
