import { describe, it, expect } from 'vitest';
import {
  adaptSnapshot,
  DEFAULT_DATA_VERSION,
  DEFAULT_GEO,
  DEFAULT_TIME,
  normalizeFilters,
} from './adaptSnapshot';

describe('adaptSnapshot', () => {
  it('transposes time→geo scores into geo→time UI shape', () => {
    const fixture = {
      schema_version: 1,
      generated_at_ms: 1,
      scores: {
        hour: {
          colo: [{ name: 'a', territories: 'SJC', ip_count: 1, latest: 1, score: 1 }],
          region: [],
          country: [],
        },
        week: {
          colo: [{ name: 'b', territories: 'SLC', ip_count: 2, latest: 2, score: 1 }],
          region: [],
          country: [],
        },
        all_time: {
          colo: [],
          region: [{ name: 'c', territories: 'US-CA', ip_count: 3, latest: 3, score: 1 }],
          country: [],
        },
      },
      recents: [{ name: 'a', country: 'US', region: 'US-CA', colo: 'SJC', time_ms: 1, ip: '203.x.x.x' }],
    };
    const ui = adaptSnapshot(fixture);
    expect(ui.colo.hourly[0].name).toBe('a');
    expect(ui.colo.weekly[0].name).toBe('b');
    expect(ui.region['all-time'][0].name).toBe('c');
    expect(ui.recents).toHaveLength(1);
    expect(ui.colo.daily).toEqual([]);
    expect(ui.dataVersion).toBe(1);
  });

  it('rewrites retired region codes so claims land on a polygon', () => {
    const row = (territories) => ({ name: 'c', territories, ip_count: 1, latest: 1, score: 1 });
    const ui = adaptSnapshot({
      generated_at_ms: 1,
      scores: {
        all_time: {
          colo: [row('SJC')],
          region: [row('GT-AV,US-CA'), row('NO-02'), row('US-UT')],
          // The region table must not touch other dimensions: NO the country stays NO.
          country: [row('NO,US')],
        },
      },
      recents: [
        { name: 'a', country: 'GT', region: 'GT-QZ', colo: 'GUA', time_ms: 1 },
        { name: 'b', country: 'US', region: 'US-CA', colo: 'SJC', time_ms: 2 },
      ],
    });

    expect(ui.region['all-time'].map((r) => r.territories)).toEqual([
      'GT-16,US-CA',
      'NO-32',
      'US-UT',
    ]);
    expect(ui.country['all-time'][0].territories).toBe('NO,US');
    expect(ui.colo['all-time'][0].territories).toBe('SJC');
    expect(ui.recents.map((r) => r.region)).toEqual(['GT-09', 'US-CA']);
  });

  it('preserves generated_at_ms as dataVersion', () => {
    const ui = adaptSnapshot({ generated_at_ms: 1700000000000, scores: {}, recents: [] });
    expect(ui.dataVersion).toBe(1700000000000);
  });

  it('defaults dataVersion for empty/legacy wrappers', () => {
    expect(adaptSnapshot({ scores: {}, recents: [] }).dataVersion).toBe(DEFAULT_DATA_VERSION);
    expect(adaptSnapshot(null).dataVersion).toBe(DEFAULT_DATA_VERSION);
    expect(adaptSnapshot({ generated_at_ms: 'nope', scores: {} }).dataVersion).toBe(DEFAULT_DATA_VERSION);
  });

  it('passes through schema_version 2 events and aliases flip/reroute places', () => {
    const ui = adaptSnapshot({
      schema_version: 2,
      generated_at_ms: 9,
      scores: {},
      recents: [],
      events: [
        {
          kind: 'flip',
          time_ms: 1,
          window: 'month',
          ttype: 'region',
          id: 'GT-AV',
          from: 'a',
          to: 'b',
        },
        {
          kind: 'reroute',
          time_ms: 2,
          name: 'sean',
          from_colo: 'DEN',
          to_colo: 'SLC',
          country: 'GT',
          region: 'GT-QZ',
          colo: 'GUA',
        },
      ],
    });
    expect(ui.schemaVersion).toBe(2);
    expect(ui.events[0].id).toBe('GT-16');
    expect(ui.events[1].region).toBe('GT-09');
  });

  it('defaults empty events and schemaVersion 1 when omitted', () => {
    const ui = adaptSnapshot({ scores: {}, recents: [] });
    expect(ui.events).toEqual([]);
    expect(ui.schemaVersion).toBe(1);
  });

  it('synthesizes atlas from region+country when snapshot omits atlas', () => {
    const row = (name, territories, ip, latest, score) => ({
      name,
      territories,
      ip_count: ip,
      latest,
      score,
    });
    const ui = adaptSnapshot({
      generated_at_ms: 1,
      scores: {
        all_time: {
          colo: [],
          // US allowlisted → region enters atlas; bare US country does not.
          // GT not allowlisted → country enters atlas; GT-01 region does not.
          region: [row('alice', 'US-CA', 10, 100, 1), row('bob', 'GT-01', 7, 200, 1), row('dave', 'US-TX', 5, 150, 1)],
          country: [row('alice', 'US', 10, 100, 1), row('bob', 'GT', 7, 200, 1), row('dave', 'DE', 4, 160, 1)],
        },
      },
      recents: [],
    });
    expect(ui.atlas['all-time'].map((r) => r.name)).toEqual(['dave', 'alice', 'bob']);
    expect(ui.atlas['all-time'][0]).toMatchObject({
      name: 'dave',
      territories: 'DE,US-TX',
      score: 2,
      ip_count: 9,
    });
    expect(ui.atlas['all-time'][1]).toMatchObject({
      name: 'alice',
      territories: 'US-CA',
      score: 1,
      ip_count: 10,
    });
    expect(ui.atlas['all-time'][2]).toMatchObject({
      name: 'bob',
      territories: 'GT',
      score: 1,
      ip_count: 7,
    });
  });

  it('keeps server atlas rows when present', () => {
    const ui = adaptSnapshot({
      generated_at_ms: 1,
      scores: {
        all_time: {
          colo: [],
          region: [{ name: 'alice', territories: 'US-CA', ip_count: 10, latest: 1, score: 1 }],
          country: [{ name: 'bob', territories: 'GT', ip_count: 7, latest: 2, score: 1 }],
          atlas: [{ name: 'server', territories: 'US-CA', ip_count: 1, latest: 3, score: 1 }],
        },
      },
      recents: [],
    });
    expect(ui.atlas['all-time']).toEqual([
      { name: 'server', territories: 'US-CA', ip_count: 1, latest: 3, score: 1 },
    ]);
  });
});

describe('normalizeFilters', () => {
  it('keeps valid geo/time', () => {
    expect(normalizeFilters('region', 'daily')).toEqual({ geo: 'region', time: 'daily' });
  });

  it('falls back on bogus or missing params', () => {
    expect(normalizeFilters('bogus', 'bogus')).toEqual({
      geo: DEFAULT_GEO,
      time: DEFAULT_TIME,
    });
    expect(normalizeFilters(undefined, null)).toEqual({
      geo: DEFAULT_GEO,
      time: DEFAULT_TIME,
    });
    expect(normalizeFilters('colo', 'nope')).toEqual({ geo: 'colo', time: DEFAULT_TIME });
  });
});
