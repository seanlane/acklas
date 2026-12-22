import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  DEFAULT_GEO,
  DEFAULT_TIME,
  LEGACY_VIEW_STATE_KEY,
  VIEW_STATE_KEY,
  normalizeFilters,
  normalizeTimeFilter,
  resolveViewState,
  resetViewStateForTests,
} from './viewState';

function params(obj) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) sp.set(k, v);
  }
  return sp;
}

describe('viewState', () => {
  beforeEach(() => {
    resetViewStateForTests();
  });
  afterEach(() => {
    resetViewStateForTests();
  });

  it('defaults to atlas/monthly', () => {
    expect(normalizeFilters('bogus', 'bogus')).toEqual({
      geo: DEFAULT_GEO,
      time: DEFAULT_TIME,
    });
    expect(normalizeTimeFilter('nope')).toBe('monthly');
    expect(DEFAULT_GEO).toBe('atlas');
    expect(DEFAULT_TIME).toBe('monthly');
  });

  it('aliases time=all to all-time', () => {
    expect(normalizeTimeFilter('all')).toBe('all-time');
    const r = resolveViewState({
      searchParams: params({ time: 'all' }),
      path: '/',
    });
    expect(r.time).toBe('all-time');
  });

  it('bare / rehydrates storage and asks for URL write', () => {
    sessionStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({ geo: 'region', time: 'hourly' }),
    );
    const r = resolveViewState({ searchParams: params({}), path: '/' });
    expect(r).toEqual({ geo: 'region', time: 'hourly', writeUrl: true });
  });

  it('/?geo=region without time keeps stored time', () => {
    sessionStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({ geo: 'colo', time: 'daily' }),
    );
    const r = resolveViewState({
      searchParams: params({ geo: 'region' }),
      path: '/',
    });
    expect(r.geo).toBe('region');
    expect(r.time).toBe('daily');
    expect(r.writeUrl).toBe(false);
  });

  it('present query keys win; write-through storage', () => {
    sessionStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({ geo: 'colo', time: 'weekly' }),
    );
    const r = resolveViewState({
      searchParams: params({ geo: 'country', time: 'monthly' }),
      path: '/',
    });
    expect(r).toEqual({ geo: 'country', time: 'monthly', writeUrl: false });
    expect(JSON.parse(sessionStorage.getItem(VIEW_STATE_KEY))).toEqual({
      geo: 'country',
      time: 'monthly',
    });
  });

  it('corrupt storage falls back to defaults without throwing', () => {
    sessionStorage.setItem(VIEW_STATE_KEY, '{not-json');
    expect(() =>
      resolveViewState({ searchParams: params({}), path: '/' }),
    ).not.toThrow();
    const r = resolveViewState({ searchParams: params({}), path: '/' });
    expect(r.geo).toBe('atlas');
    expect(r.time).toBe('monthly');
    expect(r.writeUrl).toBe(true);
  });

  it('migrates legacy mapcast view-state onto the acklas key', () => {
    sessionStorage.setItem(
      LEGACY_VIEW_STATE_KEY,
      JSON.stringify({ geo: 'country', time: 'weekly' }),
    );
    const r = resolveViewState({ searchParams: params({}), path: '/' });
    expect(r.geo).toBe('country');
    expect(r.time).toBe('weekly');
    expect(sessionStorage.getItem(LEGACY_VIEW_STATE_KEY)).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(VIEW_STATE_KEY))).toEqual({
      geo: 'country',
      time: 'weekly',
    });
  });

  it('entity path does not request chart URL write', () => {
    const r = resolveViewState({
      searchParams: params({ name: 'alice' }),
      path: '/faction',
    });
    expect(r.writeUrl).toBe(false);
    expect(r.time).toBe('monthly');
  });
});
