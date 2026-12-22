import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GEOJSON_URLS } from '../hooks/useGeojson';
import { COLO_POINTS_URL } from '../hooks/useColoPoints';
import { TERRITORY_CENTERS_URL } from '../hooks/useTerritoryCenters';

vi.mock('../config', () => ({
  default: {
    territoryTilesUrl: 'https://tiles.example/territories.json',
    territoryEdgesTilesUrl: '',
  },
}));

const mapStub = vi.hoisted(() => ({
  jumpTo: vi.fn(),
  fitBounds: vi.fn(),
  getSource: vi.fn(() => ({ type: 'vector' })),
  querySourceFeatures: vi.fn(() => []),
}));

vi.mock('./ChartMap', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ children }) => <div data-testid="map-container">{children}</div>,
    useChartMap: () => mapStub,
  };
});

vi.mock('./GeoJsonOverlay', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: () => <div data-testid="geojson-layer" />,
  };
});

vi.mock('./TerritoryMvtOverlay', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ grain, paintById }) => (
      <div
        data-testid="mvt-layer"
        data-grain={grain}
        data-ids={Object.keys(paintById || {}).sort().join(',')}
      />
    ),
  };
});

vi.mock('./TerritoryEdgesOverlay', () => ({
  default: () => <div data-testid="edges-layer" />,
}));

vi.mock('./ColoBanners', () => ({
  default: ({ features }) => (
    <div
      data-testid="colo-banners"
      data-codes={(features ?? []).map((f) => f.properties?.colo).join(',')}
      data-claimant={(features ?? [])[0]?.properties?.claimant || ''}
    />
  ),
}));

import SubjectMap from './SubjectMap';

function renderMap(ui, { route = '/territory?id=US-CA&time=monthly' } = {}) {
  return render(<MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>);
}

const coloPointsFc = {
  type: 'FeatureCollection',
  features: [
    {
      type: 'Feature',
      properties: { colo: 'SLC', name: 'Salt Lake City', lat: 40.7, lon: -111.9, country: 'US' },
      geometry: { type: 'Point', coordinates: [-111.9, 40.7] },
    },
  ],
};

const centers = {
  US: [-98.5, 39.8],
  'US-CA': [-119.5, 37.2],
};

const regionPoly = {
  type: 'Feature',
  properties: { region: 'US-CA' },
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
};

const regionPolyB = {
  type: 'Feature',
  properties: { region: 'US-CA' },
  geometry: { type: 'Polygon', coordinates: [[[1, 0], [2, 0], [2, 1], [1, 0]]] },
};

function stubFetch() {
  const fetchMock = vi.fn((url) => {
    const href = String(url);
    if (href === COLO_POINTS_URL || href.includes('colo-points')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(coloPointsFc) });
    }
    if (href === TERRITORY_CENTERS_URL || href.includes('territory-centers')) {
      return Promise.resolve({ ok: true, json: () => Promise.resolve(centers) });
    }
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ type: 'FeatureCollection', features: [] }) });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function fetchedUrls(fetchMock) {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

function expectNoGrainGeojson(fetchMock) {
  const urls = fetchedUrls(fetchMock);
  expect(urls.some((u) => u === GEOJSON_URLS.colo || u.includes('simplified-fixed-colo'))).toBe(
    false,
  );
  expect(urls.some((u) => u.includes('simplified-') && u.endsWith('.geojson'))).toBe(false);
}

describe('SubjectMap MVT on', () => {
  beforeEach(() => {
    mapStub.jumpTo.mockClear();
    mapStub.fitBounds.mockClear();
    mapStub.getSource.mockReset();
    mapStub.getSource.mockReturnValue({ type: 'vector' });
    mapStub.querySourceFeatures.mockReset();
    mapStub.querySourceFeatures.mockReturnValue([]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not fetch colo or subject-grain GeoJSON for a region subject', async () => {
    const fetchMock = stubFetch();
    mapStub.querySourceFeatures.mockReturnValue([regionPoly]);

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(() => expect(screen.getByTestId('mvt-layer')).toBeInTheDocument());
    expect(screen.queryByTestId('geojson-layer')).not.toBeInTheDocument();
    expectNoGrainGeojson(fetchMock);
  });

  it('fits a region subject from MVT polygons, not jumpTo', async () => {
    stubFetch();
    mapStub.querySourceFeatures.mockReturnValue([regionPoly]);

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(() => expect(mapStub.fitBounds).toHaveBeenCalledTimes(1));
    expect(mapStub.fitBounds.mock.calls[0][0]).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(mapStub.jumpTo).not.toHaveBeenCalled();
  });

  it('does not jumpTo a fallback while the first MVT query is still empty', async () => {
    stubFetch();
    let calls = 0;
    mapStub.querySourceFeatures.mockImplementation(() => {
      calls += 1;
      return calls === 1 ? [] : [regionPoly];
    });

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(() => expect(mapStub.fitBounds).toHaveBeenCalledTimes(1));
    expect(mapStub.jumpTo).not.toHaveBeenCalled();
  });

  it('unions two MVT tile pieces for one subject id', async () => {
    stubFetch();
    mapStub.querySourceFeatures.mockReturnValue([regionPoly, regionPolyB]);

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(() => expect(mapStub.fitBounds).toHaveBeenCalledTimes(1));
    expect(mapStub.fitBounds.mock.calls[0][0]).toEqual([
      [0, 0],
      [2, 1],
    ]);
    expect(mapStub.jumpTo).not.toHaveBeenCalled();
  });

  it('mounts colo banners from colo-points without fetching colo GeoJSON', async () => {
    const fetchMock = stubFetch();

    renderMap(
      <SubjectMap overlay={{ grain: 'colo', meColos: ['SLC'], ownerName: 'alice' }} />,
      { route: '/faction?name=alice&time=monthly' },
    );

    await waitFor(() => expect(screen.getByTestId('colo-banners')).toBeInTheDocument());
    expect(screen.getByTestId('colo-banners').getAttribute('data-codes')).toBe('SLC');
    expect(screen.getByTestId('colo-banners').getAttribute('data-claimant')).toBe('alice');
    expectNoGrainGeojson(fetchMock);
  });

  it('falls back to territory-centers as [lat, lon] after a completed empty query', async () => {
    stubFetch();
    mapStub.querySourceFeatures.mockReturnValue([]);

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(
      () =>
        expect(mapStub.jumpTo).toHaveBeenCalledWith({
          center: [-119.5, 37.2],
          zoom: 6,
        }),
      { timeout: 3000 },
    );
    expect(mapStub.fitBounds).not.toHaveBeenCalled();
  });
});
