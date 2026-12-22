import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Faction, { normalizeTimeFilter, factionRanksUrl } from './Faction';
import Layout from '../components/Layout';

vi.mock('../config', () => ({
  default: {
    apiBaseUrl: 'http://api.test',
    claimsStateBaseUrl: 'http://cdn.test',
    claimWorkerBaseUrl: 'http://worker.test',
  },
}));

vi.mock('../components/SubjectMap', () => ({
  default: ({ overlay }) => (
    <div data-testid="subject-map-overlay">{JSON.stringify(overlay)}</div>
  ),
}));

vi.mock('../components/Header', () => ({
  default: () => <div data-testid="header-stub" />,
}));

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => ({
    data: null,
    error: null,
    loading: false,
    lastFetchedAt: null,
    recents: [],
    events: [],
    schemaVersion: 2,
    generatedAtMs: 0,
  }),
}));

function renderFaction(search) {
  return render(
    <MemoryRouter initialEntries={[search]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/faction" element={<Faction />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('Faction aggregate ranks', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('encodes slash names via URLSearchParams and defaults invalid time', () => {
    expect(normalizeTimeFilter('nope')).toBe('monthly');
    const url = factionRanksUrl('http://api.test/', 'alice/bob', 'daily');
    expect(url).toBe('http://api.test/faction/ranks?name=alice%2Fbob&time=daily');
  });

  it('shows an xl faction mark as the faction brand in the pagebar (no monogram badge)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          rows: [],
          totals_by_type: { colo: 0, region: 0, country: 0 },
          truncated: false,
        }),
      }),
    );
    renderFaction('/faction?name=quartzlobe&time=monthly');
    await screen.findByRole('heading', { name: 'quartzlobe' });
    const brand = document.querySelector('.ident--brand .faction-mark--xl');
    expect(brand).toBeTruthy();
    expect(brand.querySelector('.faction-mark__mono')).toBeNull();
  });

  it('lazy-fetches ranks, shows dimension totals and truncation', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        rows: [
          {
            ttype: 'country',
            territory: 'US',
            count: 3,
            max_time_ms: Date.now(),
            rank: 1,
            territory_ip_count: 10,
            challenger: 'bob',
            margin: 1,
          },
          {
            ttype: 'colo',
            territory: 'SLC',
            count: 2,
            max_time_ms: Date.now(),
            rank: 4,
            territory_ip_count: 20,
            challenger: 'zoe',
            margin: -8,
          },
        ],
        totals_by_type: { colo: 2, region: 0, country: 3 },
        truncated: true,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderFaction('/faction?name=alice/bob&time=bogus');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://api.test/faction/ranks?name=alice%2Fbob&time=monthly',
    );
    expect(await screen.findByTestId('dimension-totals')).toHaveTextContent('Country IPs');
    expect(screen.getByTestId('dimension-totals')).toHaveTextContent('Colo IPs');
    expect(screen.getByTestId('dimension-totals').textContent).toMatch(/3/);
    expect(screen.getByTestId('truncation-warning')).toBeInTheDocument();
    expect(screen.getByText('US')).toBeInTheDocument();
    expect(screen.getByText('SLC')).toBeInTheDocument();
    expect(screen.getByText('bob')).toBeInTheDocument();
    expect(screen.getByText(/\+1/)).toBeInTheDocument();
    expect(screen.getByText(/lost −8|lost -8/)).toBeInTheDocument();
    expect(screen.getByTestId('entity-feed')).toBeInTheDocument();

    const overlay = JSON.parse(
      (await screen.findByTestId('subject-map-overlay')).textContent,
    );
    expect(overlay.grain).toBe('atlas');
    expect(overlay.meCountries).toContain('US');
    expect(overlay.meColos || []).not.toContain('SLC');
  });

  it('grain switch updates map overlay without refetching ranks', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        rows: [
          { ttype: 'country', territory: 'US', count: 3, max_time_ms: Date.now(), rank: 1 },
          { ttype: 'country', territory: 'GT', count: 1, max_time_ms: Date.now(), rank: 1 },
          { ttype: 'region', territory: 'US-UT', count: 2, max_time_ms: Date.now(), rank: 1 },
          { ttype: 'colo', territory: 'SLC', count: 2, max_time_ms: Date.now(), rank: 1 },
        ],
        totals_by_type: { colo: 2, region: 2, country: 4 },
        truncated: false,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderFaction('/faction?name=sean&time=monthly&geo=country');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await user.click(screen.getByRole('button', { name: 'Colo' }));
    let overlay = JSON.parse(
      (await screen.findByTestId('subject-map-overlay')).textContent,
    );
    expect(overlay.grain).toBe('colo');
    expect(overlay.meColos).toContain('SLC');
    expect(overlay.meRegions).toContain('US-UT');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Atlas' }));
    overlay = JSON.parse(
      (await screen.findByTestId('subject-map-overlay')).textContent,
    );
    expect(overlay.grain).toBe('atlas');
    expect(overlay.meAtlas).toEqual(expect.arrayContaining(['US-UT', 'GT']));
    expect(overlay.meAtlas).not.toContain('US');
    expect(screen.getByTestId('dimension-totals')).toHaveTextContent('Atlas IPs');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels races and retains last-good on error', async () => {
    const user = userEvent.setup();
    let resolveSlow;
    const slow = new Promise((resolve) => {
      resolveSlow = resolve;
    });
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url, opts) =>
        slow.then(() => {
          if (opts?.signal?.aborted) {
            const err = new Error('aborted');
            err.name = 'AbortError';
            throw err;
          }
          return {
            ok: true,
            json: async () => ({
              rows: [{ ttype: 'colo', territory: 'AAA', count: 1, max_time_ms: Date.now(), rank: 1 }],
              totals_by_type: { colo: 1, region: 0, country: 0 },
              truncated: false,
            }),
          };
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          rows: [{ ttype: 'colo', territory: 'BBB', count: 2, max_time_ms: Date.now(), rank: 1 }],
          totals_by_type: { colo: 2, region: 0, country: 0 },
          truncated: false,
        }),
      })
      .mockRejectedValueOnce(new Error('boom'));

    vi.stubGlobal('fetch', fetchMock);
    renderFaction('/faction?name=x&time=weekly');

    await user.click(await screen.findByRole('button', { name: 'Day' }));
    resolveSlow();
    expect(await screen.findByText('BBB')).toBeInTheDocument();
    expect(screen.queryByText('AAA')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Month' }));
    await waitFor(() => expect(screen.getByTestId('ranks-error')).toBeInTheDocument());
    expect(screen.getByText('BBB')).toBeInTheDocument();
    expect(screen.getByTestId('ranks-error').textContent).toMatch(/last good/i);
  });

  it('missing name shows empty state', () => {
    renderFaction('/faction');
    expect(screen.getByText(/No name specified/i)).toBeInTheDocument();
  });
});
