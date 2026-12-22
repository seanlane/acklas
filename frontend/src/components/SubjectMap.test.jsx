import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SubjectMap, {
  holdingsPaintById,
  overlayGrain,
  overlayStyle,
  subjectBounds,
  territoryPathFromFeature,
} from './SubjectMap';
import { clearGeojsonCache, GEOJSON_URLS } from '../hooks/useGeojson';

function renderMap(ui, { route = '/faction?name=alice&time=monthly' } = {}) {
  return render(<MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>);
}

const mapStub = vi.hoisted(() => ({
  jumpTo: vi.fn(),
  fitBounds: vi.fn(),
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
    default: ({ data, styleFeature }) => (
      <div
        data-testid="geojson-layer"
        data-layer-kind={
          data?.features?.[0]?.properties?.region
            ? 'region'
            : data?.features?.[0]?.properties?.colo
              ? 'colo'
              : 'country'
        }
        data-feature-ids={(data?.features ?? [])
          .map(
            (f) =>
              f.properties?.region ||
              f.properties?.colo ||
              f.properties?.country,
          )
          .filter(Boolean)
          .join(',')}
        data-style-sample={JSON.stringify(
          data?.features?.[0] ? styleFeature?.(data.features[0]) : null,
        )}
      />
    ),
  };
});

vi.mock('./TerritoryMvtOverlay', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ grain, paintById, drawLines }) => (
      <div
        data-testid="mvt-layer"
        data-grain={grain}
        data-draw-lines={String(drawLines !== false)}
        data-ids={Object.keys(paintById || {}).sort().join(',')}
      />
    ),
  };
});

vi.mock('./TerritoryEdgesOverlay', () => {
  const React = require('react');
  return {
    __esModule: true,
    default: ({ grain, paintById }) => (
      <div
        data-testid="edges-layer"
        data-grain={grain}
        data-ids={Object.keys(paintById || {}).sort().join(',')}
      />
    ),
  };
});

vi.mock('./ColoBanners', () => ({
  default: ({ features }) => (
    <div
      data-testid="colo-banners"
      data-codes={(features ?? []).map((f) => f.properties?.colo).join(',')}
    />
  ),
}));

const countryFc = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'country-US',
      type: 'Feature',
      properties: { country: 'US', primary_name: 'United States' },
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    },
    {
      id: 'country-CA',
      type: 'Feature',
      properties: { country: 'CA', primary_name: 'Canada' },
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    },
  ],
};

const regionFc = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'region-US-CA',
      type: 'Feature',
      properties: { region: 'US-CA', country: 'US' },
      geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    },
  ],
};

const coloFc = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'colo-SLC',
      type: 'Feature',
      properties: { colo: 'SLC', lat: 40.7, lon: -111.9, country: 'US' },
      geometry: { type: 'MultiPolygon', coordinates: [] },
    },
  ],
};

describe('overlayStyle', () => {
  it('paints meCountries with owner kit and others with --fog', () => {
    const us = { properties: { country: 'US' } };
    const ca = { properties: { country: 'CA' } };
    const overlay = { meCountries: ['US'], ownerName: 'alice' };
    expect(overlayStyle(us, overlay).fill).toBe('var(--f1)');
    expect(overlayStyle(us, overlay).fillOpacity).toBe(0.28);
    expect(overlayStyle(us, overlay).color).toMatch(/^var\(--f\d+\)$/);
    expect(overlayStyle(us, overlay).color).not.toBe('var(--f1)');
    expect(overlayStyle(ca, overlay).fill).toBe('var(--fog)');
  });

  it('emphasizes subject with weight 3 / fillOpacity 0.40 using owner kit', () => {
    const us = { properties: { country: 'US' } };
    const s = overlayStyle(us, {
      subject: { ttype: 'country', id: 'US' },
      ownerName: 'bob',
    });
    expect(s.fill).toBe('var(--f2)');
    expect(s.fillOpacity).toBe(0.4);
    expect(s.weight).toBe(3);
  });

  it('matches subject colo / region by properties keys not feature.id', () => {
    const colo = { id: 'colo-SLC', properties: { colo: 'SLC' } };
    const region = { id: 'region-US-CA', properties: { region: 'US-CA' } };
    expect(
      overlayStyle(colo, {
        subject: { ttype: 'colo', id: 'SLC' },
        meColos: ['SLC'],
        ownerName: 'alice',
      }).weight,
    ).toBe(3);
    expect(
      overlayStyle(region, {
        subject: { ttype: 'region', id: 'US-CA' },
        ownerName: 'alice',
      }).fill,
    ).toBe('var(--f1)');
  });

  it('paints meRegions with owner kit', () => {
    const held = { properties: { region: 'US-UT' } };
    const other = { properties: { region: 'US-CA' } };
    expect(overlayStyle(held, { meRegions: ['US-UT'], ownerName: 'alice' }).fill).toBe(
      'var(--f1)',
    );
    expect(overlayStyle(other, { meRegions: ['US-UT'], ownerName: 'alice' }).fill).toBe(
      'var(--fog)',
    );
  });

  it('falls back to fog kit when subject has no ownerName', () => {
    const us = { properties: { country: 'US' } };
    const s = overlayStyle(us, { subject: { ttype: 'country', id: 'US' } });
    expect(s.fill).toBe('var(--fog)');
    expect(s.weight).toBe(3);
  });

  it('does not let a held country light every region/colo child', () => {
    const region = { properties: { region: 'US-CA', country: 'US' } };
    const colo = { properties: { colo: 'LAX', country: 'US', region: 'US-CA' } };
    const overlay = {
      ownerName: 'alice',
      meCountries: ['US'],
      meRegions: ['US-UT'],
      meColos: ['SLC'],
    };
    expect(overlayStyle(region, overlay).fill).toBe('var(--fog)');
    expect(overlayStyle(colo, overlay).fill).toBe('var(--fog)');
    expect(
      overlayStyle({ properties: { region: 'US-UT', country: 'US' } }, overlay).fill,
    ).toBe('var(--f1)');
    expect(
      overlayStyle({ properties: { colo: 'SLC', country: 'US' } }, overlay).fill,
    ).toBe('var(--f1)');
  });
});

describe('overlayGrain', () => {
  it('prefers explicit grain, then subject, then country', () => {
    expect(overlayGrain({ grain: 'colo' })).toBe('colo');
    expect(overlayGrain({ grain: 'atlas' })).toBe('atlas');
    expect(overlayGrain({ subject: { ttype: 'region', id: 'US-CA' } })).toBe('region');
    expect(overlayGrain({})).toBe('country');
  });
});

describe('territoryPathFromFeature', () => {
  it('builds territory URL from grain property and window', () => {
    expect(
      territoryPathFromFeature(
        { properties: { region: 'US-UT' } },
        'region',
        'weekly',
      ),
    ).toBe('/territory?id=US-UT&time=weekly');
    expect(
      territoryPathFromFeature({ id: 'SJC', properties: { colo: 'SJC' } }, 'colo'),
    ).toBe('/territory?id=SJC&time=monthly');
    expect(territoryPathFromFeature({ properties: {} }, 'atlas')).toBeNull();
  });
});

describe('subjectBounds', () => {
  it('covers every ring and falls back to a colo lat/lon point', () => {
    expect(subjectBounds(regionFc.features[0])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    expect(subjectBounds(coloFc.features[0])).toEqual([
      [40.7, -111.9],
      [40.7, -111.9],
    ]);
    expect(subjectBounds({ properties: {}, geometry: null })).toBeNull();
  });

  it('frames CONUS for US-like antimeridian multipolygons instead of ±180', () => {
    const us = {
      type: 'Feature',
      properties: { country: 'US' },
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [-125, 24],
              [-67, 24],
              [-67, 49],
              [-125, 49],
              [-125, 24],
            ],
          ],
          [
            [
              [-180, 50],
              [-179, 50],
              [-179, 52],
              [-180, 52],
              [-180, 50],
            ],
          ],
          [
            [
              [179, 50],
              [180, 50],
              [180, 52],
              [179, 52],
              [179, 50],
            ],
          ],
        ],
      },
    };
    expect(subjectBounds(us)).toEqual([
      [24, -125],
      [49, -67],
    ]);
  });
});

describe('holdingsPaintById', () => {
  it('paints held countries with kit hatch props', () => {
    // loadtest-47 → slash under even multiplicative hatch index.
    const paint = holdingsPaintById(
      { ownerName: 'loadtest-47', meCountries: ['US', 'CA'] },
      'country',
    );
    expect(Object.keys(paint).sort()).toEqual(['CA', 'US']);
    expect(paint.US.claimant).toBe('loadtest-47');
    expect(paint.US.has_hatch).toBe(true);
    expect(paint.US.pattern).toBe('slash');
  });

  it('includes subject id even when not in me* lists', () => {
    const paint = holdingsPaintById(
      {
        ownerName: 'sean',
        subject: { ttype: 'region', id: 'US-UT' },
        meRegions: [],
      },
      'region',
    );
    expect(paint['US-UT']).toBeTruthy();
    expect(paint['US-UT'].stroke_width).toBe(3);
  });

  it('paints atlas holdings from meAtlas', () => {
    const paint = holdingsPaintById(
      { ownerName: 'alice', meAtlas: ['US-CA', 'GT'], grain: 'atlas' },
      'atlas',
    );
    expect(Object.keys(paint).sort()).toEqual(['GT', 'US-CA']);
    expect(paint['US-CA'].claimant).toBe('alice');
  });
});

describe('SubjectMap', () => {
  beforeEach(() => {
    clearGeojsonCache();
    mapStub.jumpTo.mockClear();
    mapStub.fitBounds.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    clearGeojsonCache();
  });

  it('shows country polygons for me holdings without colo banners', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <SubjectMap overlay={{ meCountries: ['US'], meColos: ['SLC'] }} />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    expect(screen.getByTestId('geojson-layer').getAttribute('data-feature-ids')).toContain('US');
    expect(screen.queryByTestId('colo-banners')).not.toBeInTheDocument();
  });

  it('region subject shows region layer (not country)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    const layer = screen.getByTestId('geojson-layer');
    expect(layer.getAttribute('data-layer-kind')).toBe('region');
    expect(layer.getAttribute('data-feature-ids')).toBe('US-CA');
  });

  it('frames the subject region instead of keeping the world view', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(<SubjectMap overlay={{ subject: { ttype: 'region', id: 'US-CA' } }} />);

    await waitFor(() => expect(mapStub.fitBounds).toHaveBeenCalledTimes(1));
    expect(mapStub.fitBounds.mock.calls[0][0]).toEqual([
      [0, 0],
      [1, 1],
    ]);
  });

  it('centers a colo subject on its lat/lon when catchment coords are empty', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(<SubjectMap overlay={{ subject: { ttype: 'colo', id: 'SLC' } }} />);

    await waitFor(() =>
      expect(mapStub.jumpTo).toHaveBeenCalledWith({ center: [-111.9, 40.7], zoom: 6 }),
    );
    expect(mapStub.fitBounds).not.toHaveBeenCalled();
  });

  it('paints colo polygons for a colo subject and still mounts the banner', async () => {
    const coloWithPoly = {
      type: 'FeatureCollection',
      features: [
        {
          id: 'colo-SLC',
          type: 'Feature',
          properties: { colo: 'SLC', lat: 40.7, lon: -111.9, country: 'US' },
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
        },
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloWithPoly;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(<SubjectMap overlay={{ subject: { ttype: 'colo', id: 'SLC' } }} />);

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    const layer = screen.getByTestId('geojson-layer');
    expect(layer.getAttribute('data-layer-kind')).toBe('colo');
    expect(layer.getAttribute('data-feature-ids')).toBe('SLC');
    await waitFor(() => expect(screen.getByTestId('colo-banners')).toBeInTheDocument());
    await waitFor(() => expect(mapStub.fitBounds).toHaveBeenCalledTimes(1));
    expect(mapStub.jumpTo).not.toHaveBeenCalled();
  });

  it('at colo grain paints colo holdings polygons', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        const body =
          url === GEOJSON_URLS.country
            ? countryFc
            : url === GEOJSON_URLS.region
              ? regionFc
              : coloFc;
        return Promise.resolve({ ok: true, json: () => Promise.resolve(body) });
      }),
    );

    renderMap(
      <SubjectMap overlay={{ grain: 'colo', meColos: ['SLC'] }} />,
    );

    await waitFor(() => expect(screen.getByTestId('geojson-layer')).toBeInTheDocument());
    expect(screen.getByTestId('geojson-layer').getAttribute('data-layer-kind')).toBe('colo');
    await waitFor(() => expect(screen.getByTestId('colo-banners')).toBeInTheDocument());
  });
});
