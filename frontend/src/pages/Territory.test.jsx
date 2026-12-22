import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import Territory, {
  normalizeTimeFilter,
  territoryDimension,
  territoryScoresUrl,
} from './Territory';
import { GEOJSON_URLS } from '../hooks/useGeojson';
import Layout from '../components/Layout';

vi.mock('../hooks/useGeojson', () => ({
  useGeojson: vi.fn(),
  GEOJSON_URLS: {
    colo: '/simplified-fixed-colo.geojson',
    region: '/simplified-regions-extended.geojson',
    country: '/simplified-countries-no-antartica-extended.geojson',
  },
}));

vi.mock('../hooks/useColoPoints', () => ({
  useColoPoints: vi.fn(),
}));

vi.mock('../hooks/useTerritoryCenters', () => ({
  useTerritoryCenters: vi.fn(),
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

const configMock = vi.hoisted(() => ({
  apiBaseUrl: 'http://api.test',
  claimsStateBaseUrl: 'http://cdn.test',
  claimWorkerBaseUrl: 'http://worker.test',
  territoryTilesUrl: '',
}));

vi.mock('../config', () => ({
  default: configMock,
}));

import { useGeojson } from '../hooks/useGeojson';
import { useColoPoints } from '../hooks/useColoPoints';
import { useTerritoryCenters } from '../hooks/useTerritoryCenters';

const coloFeature = {
  type: 'Feature',
  properties: { colo: 'SLC', name: 'Salt Lake City', country: 'US', region: 'US-UT' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [-112, 40],
        [-111, 40],
        [-111, 41],
        [-112, 41],
        [-112, 40],
      ],
    ],
  },
};

const coloReady = {
  data: { type: 'FeatureCollection', features: [coloFeature] },
  loading: false,
  error: null,
  geometryVersion: GEOJSON_URLS.colo,
  loadedGeo: 'colo',
  ready: true,
};

/** A loaded asset that simply does not contain the requested territory. */
const readyWithout = (geo, features) => ({
  data: { type: 'FeatureCollection', features },
  loading: false,
  error: null,
  geometryVersion: GEOJSON_URLS[geo],
  loadedGeo: geo,
  ready: true,
});

const scoredRows = [
  { name: 'sean', count: 104, max_time_ms: Date.now(), rank: 1 },
  { name: 'GBrayUT', count: 1, max_time_ms: Date.now(), rank: 2 },
];

const stubScores = (rows) =>
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        rows,
        total_ip_count: rows.reduce((sum, r) => sum + r.count, 0),
        truncated: false,
      }),
    }),
  );

function renderTerritory(search) {
  return render(
    <MemoryRouter initialEntries={[search]}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="/territory" element={<Territory />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

const coloPointsReady = {
  data: {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: {
          colo: 'SLC',
          name: 'Salt Lake City, United States',
          country: 'US',
          lat: 40.7,
          lon: -111.9,
        },
        geometry: { type: 'Point', coordinates: [-111.9, 40.7] },
      },
    ],
  },
  error: null,
  ready: true,
};

const centersReady = {
  data: { US: [-98.5, 39.8], 'US-CA': [-119.5, 37.2], 'IE-L': [-8.0, 53.3], PS: [35.2, 31.9], 'GT-16': [-90.3, 15.5] },
  error: null,
  ready: true,
};

const geoNotReady = {
  data: null,
  loading: false,
  error: null,
  geometryVersion: GEOJSON_URLS.colo,
  loadedGeo: null,
  ready: false,
};

describe('Territory aggregate scores', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    configMock.territoryTilesUrl = '';
    vi.mocked(useGeojson).mockReturnValue(coloReady);
    vi.mocked(useColoPoints).mockReturnValue({ data: null, error: null, ready: false });
    vi.mocked(useTerritoryCenters).mockReturnValue({ data: null, error: null, ready: false });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('builds encoded territory URL and defaults invalid time', () => {
    expect(normalizeTimeFilter('bogus')).toBe('monthly');
    expect(normalizeTimeFilter('daily')).toBe('daily');
    expect(territoryScoresUrl('http://api.test/', 'region', 'US-CA', 'weekly')).toBe(
      'http://api.test/territory/region/US-CA/scores?time=weekly',
    );
    expect(territoryScoresUrl('http://api.test', 'colo', 'SLC/X', 'hourly')).toContain(
      encodeURIComponent('SLC/X'),
    );
  });

  it('lazy-fetches scores and renders aggregates + truncation warning', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        rows: [{ name: 'alice', count: 3, max_time_ms: Date.now(), rank: 1 }],
        total_ip_count: 9,
        truncated: true,
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderTerritory('/territory?id=SLC&time=bogus');
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const calledUrl = fetchMock.mock.calls[0][0];
    expect(calledUrl).toBe('http://api.test/territory/colo/SLC/scores?time=monthly');
    expect(await screen.findAllByText('alice')).not.toHaveLength(0);
    expect(screen.getByText('9')).toBeInTheDocument();
    expect(screen.getByTestId('truncation-warning')).toBeInTheDocument();
    expect(screen.getByTestId('entity-feed')).toBeInTheDocument();

    const overlay = JSON.parse(
      (await screen.findByTestId('subject-map-overlay')).textContent,
    );
    expect(overlay.subject).toEqual({ ttype: 'colo', id: 'SLC' });
    expect(overlay.meColos).toContain('SLC');
    expect(screen.queryByTestId('territory-browse')).not.toBeInTheDocument();
    expect(screen.queryByText(/Colos in /)).not.toBeInTheDocument();
  });

  it('aborts superseded requests and keeps last-good on failure', async () => {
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
              rows: [{ name: 'stale', count: 1, max_time_ms: Date.now(), rank: 1 }],
              total_ip_count: 1,
              truncated: false,
            }),
          };
        }),
      )
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          rows: [{ name: 'fresh', count: 2, max_time_ms: Date.now(), rank: 1 }],
          total_ip_count: 2,
          truncated: false,
        }),
      })
      .mockRejectedValueOnce(new Error('network down'));

    vi.stubGlobal('fetch', fetchMock);
    renderTerritory('/territory?id=SLC&time=weekly');

    await user.click(await screen.findByRole('button', { name: 'Day' }));
    resolveSlow();
    expect(await screen.findAllByText('fresh')).not.toHaveLength(0);
    expect(screen.queryByText('stale')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Month' }));
    await waitFor(() => expect(screen.getByTestId('scores-error')).toBeInTheDocument());
    expect(screen.getAllByText('fresh').length).toBeGreaterThan(0);
    expect(screen.getByTestId('scores-error').textContent).toMatch(/last good/i);
  });

  it('shows Loading (not Unknown) while ready===false with retained wrong-dimension data', () => {
    vi.mocked(useGeojson).mockReturnValue({
      data: { type: 'FeatureCollection', features: [coloFeature] },
      loading: true,
      error: null,
      geometryVersion: GEOJSON_URLS.colo,
      loadedGeo: 'colo',
      ready: false,
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ rows: [], total_ip_count: 0, truncated: false }),
    }));

    renderTerritory('/territory?id=US&time=weekly');

    expect(screen.getByText(/Loading territory map/i)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
  });

  it('infers the dimension from id shape', () => {
    expect(territoryDimension('US')).toBe('country');
    expect(territoryDimension('SLC')).toBe('colo');
    expect(territoryDimension('US-CA')).toBe('region');
    // Knowingly wrong, and pinned so the fix is deliberate: EH is a region entry in the asset but
    // is 2 characters, so length inference sends it to the country dimension. The region entry is
    // slated for deletion from the region asset, after which this rule is sound.
    expect(territoryDimension('EH')).toBe('country');
  });

  it('renders standings for a scored region with no polygon, framed on its parent', async () => {
    vi.mocked(useGeojson).mockReturnValue(
      readyWithout('region', [
        { type: 'Feature', properties: { region: 'US-CA', country: 'US' }, geometry: null },
      ]),
    );
    stubScores(scoredRows);

    renderTerritory('/territory?id=IE-L&time=all-time');

    expect(await screen.findAllByText('sean')).not.toHaveLength(0);
    expect(screen.getByText('GBrayUT')).toBeInTheDocument();
    expect(screen.getByText('105')).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();

    expect(screen.getByTestId('no-boundary-note')).toHaveTextContent(
      'No boundary data for IE-L; showing IE.',
    );
    const overlay = JSON.parse(screen.getByTestId('subject-map-overlay').textContent);
    expect(overlay.subject).toEqual({ ttype: 'country', id: 'IE' });
    expect(screen.getByRole('link', { name: 'IE' })).toBeInTheDocument();
  });

  it('drops the map for a scored country with no polygon, keeping standings', async () => {
    vi.mocked(useGeojson).mockReturnValue(
      readyWithout('country', [
        { type: 'Feature', properties: { country: 'US' }, geometry: null },
      ]),
    );
    stubScores([{ name: 'sean', count: 14, max_time_ms: Date.now(), rank: 1 }]);

    renderTerritory('/territory?id=PS&time=all-time');

    expect(await screen.findAllByText('sean')).not.toHaveLength(0);
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
    expect(screen.getByTestId('no-boundary-note')).toHaveTextContent(
      'No boundary data for PS, so there is no map to draw.',
    );
    // No SubjectMap at all: without a subject it would read and write the /faction map view state.
    expect(screen.queryByTestId('subject-map-overlay')).not.toBeInTheDocument();
  });

  it('still calls an id unknown to both the asset and the engine unknown', async () => {
    vi.mocked(useGeojson).mockReturnValue(
      readyWithout('region', [
        { type: 'Feature', properties: { region: 'US-CA', country: 'US' }, geometry: null },
      ]),
    );
    stubScores([]);

    renderTerritory('/territory?id=ZZ-ZZ&time=all-time');

    expect(await screen.findByText(/Unknown or unavailable territory/i)).toBeInTheDocument();
    expect(screen.queryByTestId('no-boundary-note')).not.toBeInTheDocument();
  });

  /*
   * Retired codes (territoryAliases.js): the polygon lives under the asset's code while the claims
   * live under the producer's, so both spellings have to draw the same territory with the same
   * standings. GT-AV is the retired ISO code for Alta Verapaz, now GT-16.
   */
  it.each([
    ['the retired code', 'GT-AV'],
    ['the current code', 'GT-16'],
  ])('draws the aliased region and fetches its scores when given %s', async (_label, id) => {
    const gt16 = {
      type: 'Feature',
      properties: { region: 'GT-16', country: 'GT', primary_name: 'Alta Verapaz' },
      geometry: null,
    };
    vi.mocked(useGeojson).mockReturnValue(readyWithout('region', [gt16]));
    stubScores(scoredRows);

    renderTerritory(`/territory?id=${id}&time=all-time`);

    // Scores always come from the code the engine stored the claims under.
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        'http://api.test/territory/region/GT-AV/scores?time=all-time',
        expect.anything(),
      ),
    );
    expect(await screen.findAllByText('sean')).not.toHaveLength(0);
    expect(screen.queryByTestId('no-boundary-note')).not.toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();

    const overlay = JSON.parse(screen.getByTestId('subject-map-overlay').textContent);
    expect(overlay.subject).toEqual({ ttype: 'region', id: 'GT-16' });
  });

  it('shows boundary-load message on geojson error, not Unknown territory', () => {
    vi.mocked(useGeojson).mockReturnValue({
      data: null,
      loading: false,
      error: new Error('Failed to load'),
      geometryVersion: GEOJSON_URLS.colo,
      loadedGeo: null,
      ready: false,
    });

    renderTerritory('/territory?id=SLC&time=weekly');

    expect(screen.getByText(/Could not load territory boundaries/i)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
  });
});

describe('Territory MVT identity', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    configMock.territoryTilesUrl = 'https://tiles.example/territories.json';
    vi.mocked(useGeojson).mockReturnValue(geoNotReady);
    vi.mocked(useColoPoints).mockReturnValue(coloPointsReady);
    vi.mocked(useTerritoryCenters).mockReturnValue(centersReady);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    configMock.territoryTilesUrl = '';
  });

  it('renders without geoReady and calls useGeojson with enabled false', async () => {
    stubScores([]);
    renderTerritory('/territory?id=SLC&time=monthly');

    expect(await screen.findByRole('heading', { level: 1, name: /SLC/ })).toBeInTheDocument();
    expect(screen.queryByText(/Loading territory map/i)).not.toBeInTheDocument();
    expect(useGeojson).toHaveBeenCalledWith('colo', { enabled: false });
    expect(screen.getByTestId('subject-map-overlay')).toBeInTheDocument();
  });

  it('renders unscored SLC from colo-points, not Unknown', async () => {
    stubScores([]);
    renderTerritory('/territory?id=SLC&time=monthly');

    expect(await screen.findByText('unclaimed')).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Salt Lake City/)).toBeInTheDocument();
  });

  it('shows Unknown for unscored ZZ-ZZ', async () => {
    stubScores([]);
    renderTerritory('/territory?id=ZZ-ZZ&time=all-time');

    expect(await screen.findByText(/Unknown or unavailable territory/i)).toBeInTheDocument();
  });

  it('shows standings for scored IE-L without grain GeoJSON', async () => {
    stubScores(scoredRows);
    renderTerritory('/territory?id=IE-L&time=all-time');

    expect(await screen.findAllByText('sean')).not.toHaveLength(0);
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
    expect(screen.queryByTestId('no-boundary-note')).not.toBeInTheDocument();
    const overlay = JSON.parse(screen.getByTestId('subject-map-overlay').textContent);
    expect(overlay.subject).toEqual({ ttype: 'region', id: 'IE-L' });
  });

  it('treats GT-AV as known when GT-16 is a center', async () => {
    stubScores([]);
    renderTerritory('/territory?id=GT-AV&time=all-time');

    expect(await screen.findByRole('heading', { level: 1, name: /GT-AV/ })).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
    const overlay = JSON.parse(screen.getByTestId('subject-map-overlay').textContent);
    expect(overlay.subject).toEqual({ ttype: 'region', id: 'GT-16' });
  });

  it('shows a load error when the identity fetch fails', () => {
    vi.mocked(useColoPoints).mockReturnValue({
      data: null,
      error: new Error('colo-points 500'),
      ready: false,
    });
    stubScores([]);
    renderTerritory('/territory?id=SLC&time=weekly');

    expect(screen.getByText(/Could not load territory boundaries/i)).toBeInTheDocument();
    expect(screen.queryByText(/Unknown or unavailable territory/i)).not.toBeInTheDocument();
  });
});
