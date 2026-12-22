import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import MapComponent, { mapGeoJsonKey, featureTooltipHtml } from './MapComponent';
import { escapeHtml } from '../escapeHtml';
import { clearGeojsonCache, GEOJSON_URLS } from '../hooks/useGeojson';
import { BASEMAP_ATTRIBUTION } from '../mapStyles';
import { PlateProvider, usePlate } from './PlateHost';

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => ({
    flashIds: null,
    flashKind: 'claim',
    claimReveal: null,
    triggerFlash: () => {},
    triggerClaimReveal: () => {},
    clearClaimReveal: () => {},
    recents: [],
    generatedAtMs: 0,
  }),
}));

function renderMap(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

function featureIdsFrom(testId = 'geojson-layer') {
  const layer = screen.queryByTestId(testId);
  if (!layer) return [];
  const raw = layer.getAttribute('data-feature-ids') || '';
  return raw === '' ? [] : raw.split(',');
}

function featureIdsFromLayer() {
  return featureIdsFrom('geojson-layer');
}

/** Reports what the click site actually put on the plate, grain included. */
function PlateProbe() {
  const { plate } = usePlate();
  return (
    <div data-testid="plate-state">
      {plate
        ? `${plate.kind}|${plate.grain}|${plate.payload?.properties?.region ?? ''}`
        : 'none'}
    </div>
  );
}

vi.mock('./ChartMap', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ children, attribution }) => (
      <div data-testid="map-container">
        <div data-testid="attribution" data-prefix={attribution} />
        {children}
      </div>
    ),
    useChartMap: () => ({
      getZoom: () => 2,
      project: () => ({ x: 0, y: 0 }),
      loaded: () => true,
      isMoving: () => false,
      getSource: () => null,
      querySourceFeatures: () => [],
      fitBounds: () => {},
      once: () => {},
      off: () => {},
      on: () => {},
      triggerRepaint: () => {},
    }),
  };
});

vi.mock('./ColoBanners', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ features }) => (
      <div
        data-testid="colo-banners"
        data-count={String(features?.length ?? 0)}
      />
    ),
  };
});

vi.mock('./GeoJsonOverlay', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ data, onFeatureClick, interactive = true }) => (
      <div
        data-testid={interactive === false ? 'land-base-layer' : 'geojson-layer'}
        data-feature-ids={(data?.features ?? [])
          .map((f) => f.id ?? f.properties?.colo ?? f.properties?.country ?? f.properties?.region)
          .filter(Boolean)
          .join(',')}
      >
        {(data?.features ?? []).map((feature) => (
          <button
            key={feature.id}
            type="button"
            data-testid={`feature-click-${feature.id}`}
            onClick={() => onFeatureClick?.(feature)}
          />
        ))}
      </div>
    ),
  };
});

/** Cross-pollinated colo feature: lat/lon on properties (not MultiPolygon coords). */
const coloFc = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'colo-SJC',
      type: 'Feature',
      properties: {
        colo: 'SJC',
        country: 'US',
        region: 'US-CA',
        lat: 37.4,
        lon: -121.9,
        name: 'San Jose',
      },
      geometry: { type: 'Point', coordinates: [-122, 37] },
    },
  ],
};

const countryFc = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'country-US',
      type: 'Feature',
      properties: { country: 'US', primary_name: 'United States' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-125, 24],
            [-66, 24],
            [-66, 50],
            [-125, 50],
            [-125, 24],
          ],
        ],
      },
    },
    {
      id: 'country-CA',
      type: 'Feature',
      properties: { country: 'CA', primary_name: 'Canada' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-140, 48],
            [-50, 48],
            [-50, 70],
            [-140, 70],
            [-140, 48],
          ],
        ],
      },
    },
  ],
};

const emptyScores = {
  colo: { weekly: [] },
  region: { weekly: [] },
  country: { weekly: [] },
  dataVersion: 100,
};

const scored = {
  ...emptyScores,
  colo: {
    weekly: [{ name: 'alice', territories: 'SJC' }],
  },
  country: {
    weekly: [{ name: 'alice', territories: 'US' }],
  },
};

describe('MapComponent lazy geojson', () => {
  beforeEach(() => {
    clearGeojsonCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearGeojsonCache();
  });

  it('renders MapContainer/attribution while useGeojson is still pending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise(() => {})),
    );

    renderMap(
      <MapComponent
        unifiedScores={emptyScores}
        filters={{ geo: 'colo', time: 'weekly' }}
      />,
    );

    expect(screen.getByTestId('map-container')).toBeInTheDocument();
    expect(screen.getByTestId('attribution')).toHaveAttribute(
      'data-prefix',
      BASEMAP_ATTRIBUTION,
    );
    expect(screen.queryByTestId('tile-layer')).toBeNull();
    expect(screen.queryByTestId('geojson-layer')).not.toBeInTheDocument();
    expect(screen.getByText(/Loading territories/i)).toBeInTheDocument();
  });

  it('at colo grain paints polygons and mounts decluttered banners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.colo || String(url).includes('colo-points')
            ? coloFc
            : countryFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <MapComponent
        unifiedScores={scored}
        filters={{ geo: 'colo', time: 'weekly' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    expect(featureIdsFromLayer()).toEqual(['SJC']);
    await waitFor(() => expect(screen.getByTestId('colo-banners')).toBeInTheDocument());
    expect(screen.getByTestId('colo-banners').getAttribute('data-count')).toBe('1');
    expect(screen.queryByText(/Loading territories/i)).not.toBeInTheDocument();
  });

  it('mounts no land base at country grain, where the choropleth is the land', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body = url === GEOJSON_URLS.colo ? coloFc : countryFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <MapComponent
        unifiedScores={scored}
        filters={{ geo: 'country', time: 'weekly' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    expect(screen.queryByTestId('land-base-layer')).not.toBeInTheDocument();
  });

  it('at country grain keeps unclaimed features and mounts no colo banners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body = url === GEOJSON_URLS.colo ? coloFc : countryFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <MapComponent
        unifiedScores={scored}
        filters={{ geo: 'country', time: 'weekly' }}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    expect(featureIdsFromLayer()).toEqual(['US', 'CA']);
    expect(screen.queryByTestId('colo-banner')).not.toBeInTheDocument();
  });

  it('hands the plate the clicked feature and the active grain', async () => {
    /* Real region props carry `country` as well, which is exactly why the plate cannot infer the
       grain from the feature and has to be told. */
    const regionFc = {
      type: 'FeatureCollection',
      features: [
        {
          id: 'region-US-CA',
          type: 'Feature',
          properties: { country: 'US', region: 'US-CA', primary_name: 'California' },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [-124, 32],
                [-114, 32],
                [-114, 42],
                [-124, 42],
                [-124, 32],
              ],
            ],
          },
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.colo
            ? coloFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : countryFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    render(
      <MemoryRouter>
        <PlateProvider>
          <MapComponent
            unifiedScores={emptyScores}
            filters={{ geo: 'region', time: 'weekly' }}
          />
          <PlateProbe />
        </PlateProvider>
      </MemoryRouter>,
    );

    const click = await screen.findByTestId('feature-click-US-CA');
    await act(async () => {
      click.click();
    });
    expect(screen.getByTestId('plate-state').textContent).toBe('place|region|US-CA');
  });

  it('colo→country with deferred country fetch renders zero features mid-flight, then country IDs', async () => {
    let resolveCountry;
    const countryDeferred = new Promise((resolve) => {
      resolveCountry = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        if (url === GEOJSON_URLS.colo) {
          return Promise.resolve({ ok: true, json: () => Promise.resolve(coloFc) });
        }
        if (url === GEOJSON_URLS.country) {
          return countryDeferred.then((body) => ({
            ok: true,
            json: () => Promise.resolve(body),
          }));
        }
        return Promise.reject(new Error(`unexpected ${url}`));
      }),
    );

    const { rerender } = renderMap(
      <MapComponent unifiedScores={scored} filters={{ geo: 'colo', time: 'weekly' }} />,
    );
    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());

    rerender(
      <MemoryRouter>
        <MapComponent unifiedScores={scored} filters={{ geo: 'country', time: 'weekly' }} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText(/Loading territories/i)).toBeInTheDocument());
    expect(screen.getByTestId('attribution')).toBeInTheDocument();
    expect(featureIdsFromLayer()).toEqual([]);
    expect(screen.queryByTestId('geojson-layer')).not.toBeInTheDocument();

    await act(async () => {
      resolveCountry(countryFc);
    });
    await waitFor(() => expect(featureIdsFromLayer()).toEqual(['US', 'CA']));
    expect(screen.queryByText(/Loading territories/i)).not.toBeInTheDocument();
  });

  it('shows an error notice when geojson fetch rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('network down'))),
    );

    renderMap(
      <MapComponent
        unifiedScores={emptyScores}
        filters={{ geo: 'colo', time: 'weekly' }}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText(/Could not load territory boundaries/i)).toBeInTheDocument(),
    );
    expect(screen.getByTestId('attribution')).toBeInTheDocument();
    expect(screen.queryByTestId('geojson-layer')).not.toBeInTheDocument();
  });
});

describe('mapGeoJsonKey', () => {
  it('is stable across equivalent inputs and changes with geo/time/versions', () => {
    const a = mapGeoJsonKey('colo', 'weekly', 1, GEOJSON_URLS.colo);
    const b = mapGeoJsonKey('colo', 'weekly', 1, GEOJSON_URLS.colo);
    expect(a).toBe(b);
    expect(a).toBe(`colo:weekly:1:${GEOJSON_URLS.colo}`);

    expect(mapGeoJsonKey('region', 'weekly', 1, GEOJSON_URLS.colo)).not.toBe(a);
    expect(mapGeoJsonKey('colo', 'daily', 1, GEOJSON_URLS.colo)).not.toBe(a);
    expect(mapGeoJsonKey('colo', 'weekly', 2, GEOJSON_URLS.colo)).not.toBe(a);
    expect(mapGeoJsonKey('colo', 'weekly', 1, GEOJSON_URLS.region)).not.toBe(a);
  });
});

describe('featureTooltipHtml', () => {
  it('escapes holder and primary before HTML', () => {
    const html = featureTooltipHtml(
      {
        properties: {
          colo: 'SLC',
          primary_name: '<script>x</script>',
          claimant: 'a"b&c',
        },
      },
      'colo',
    );
    expect(html).toBe(
      `<b>${escapeHtml('<script>x</script>')}</b> · ${escapeHtml('a"b&c')}`,
    );
    expect(html).not.toMatch(/<script>/);
  });

  it('includes country code on region and atlas hover', () => {
    const region = featureTooltipHtml(
      {
        properties: {
          region: 'US-CA',
          country: 'US',
          primary_name: 'California',
          claimant: 'sean',
        },
      },
      'region',
    );
    expect(region).toBe(`<b>California (US)</b> · sean`);
    const atlas = featureTooltipHtml(
      {
        properties: {
          atlas: 'US-CA',
          country: 'US',
          primary_name: 'California',
          claimant: 'unclaimed',
        },
      },
      'atlas',
    );
    expect(atlas).toBe(`<b>California (US)</b> · unclaimed`);
  });
});
