import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PlacePlate from './PlacePlate';
import PlateHost, { PlateProvider, usePlate } from './PlateHost';

function Harness({ children }) {
  return (
    <MemoryRouter initialEntries={['/?geo=country&time=monthly']}>
      <PlateProvider>
        <PlateHost />
        {children}
      </PlateProvider>
    </MemoryRouter>
  );
}

function OpenPlace({ feature, grain }) {
  const { openPlace, openReceipt, plate } = usePlate();
  return (
    <div>
      <button type="button" onClick={() => openPlace(feature, grain)}>
        open-place
      </button>
      <button
        type="button"
        onClick={() => openReceipt({ name: 'x', time_ms: 1 })}
      >
        open-receipt
      </button>
      <button type="button" onClick={() => openPlace(feature, grain)}>
        open-place-again
      </button>
      <pre data-testid="plate-kind">{plate?.kind || ''}</pre>
      <PlacePlate />
    </div>
  );
}

/*
 * Properties copied from the shipped assets, because the bug this file guards only appears with
 * real ones: every region and colo feature also carries `country`, and the colo asset's `region` is
 * a continent string rather than a code.
 */
const claimed = {
  type: 'Feature',
  properties: {
    country: 'US',
    primary_name: 'United States of America',
    claimant: 'alice',
  },
};

const regionFeature = {
  type: 'Feature',
  properties: {
    country: 'US',
    region: 'US-CA',
    primary_name: 'California',
    country_primary_name: 'United States of America',
  },
};

const unclaimed = {
  type: 'Feature',
  properties: {
    colo: 'SLC',
    country: 'US',
    city: 'Salt Lake City',
    name: 'Salt Lake City, UT, United States',
    region: 'North America',
    lat: 40.7883987427,
    lon: -111.977996826,
  },
};

describe('PlacePlate', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ['country', claimed, 'US'],
    ['region', regionFeature, 'US-CA'],
    ['colo', unclaimed, 'SLC'],
  ])('reads the code and links the name to the territory page for %s', async (grain, feature, code) => {
    render(
      <Harness>
        <OpenPlace feature={feature} grain={grain} />
      </Harness>,
    );
    await act(async () => {
      screen.getByText('open-place').click();
    });
    expect(screen.getByTestId('place-plate-body')).toHaveTextContent(code);
    const name = feature.properties.primary_name || feature.properties.name || code;
    expect(
      screen.getByRole('link', { name }).getAttribute('href'),
    ).toContain(`id=${encodeURIComponent(code)}`);
    expect(screen.queryByRole('link', { name: 'territory →' })).not.toBeInTheDocument();
  });

  it('falls back to property order when a non-map caller supplies no grain', async () => {
    render(
      <Harness>
        <OpenPlace feature={claimed} />
      </Harness>,
    );
    await act(async () => {
      screen.getByText('open-place').click();
    });
    expect(screen.getByTestId('place-plate-body')).toHaveTextContent('US');
  });

  it('shows holder FactionMark+name for claimed features', async () => {
    render(
      <Harness>
        <OpenPlace feature={claimed} grain="country" />
      </Harness>,
    );
    await act(async () => {
      screen.getByText('open-place').click();
    });
    // Must portal into the plate, not render inline next to the map.
    const body = within(screen.getByRole('dialog')).getByTestId('place-plate-body');
    expect(body).toBeInTheDocument();
    expect(body).toHaveTextContent('US');
    expect(body).toHaveTextContent('United States of America');
    expect(body).toHaveTextContent('alice');
    expect(body.textContent).not.toMatch(/\bIP\b|margin|CT/i);
    expect(screen.getByRole('link', { name: 'alice' }).getAttribute('href')).toContain(
      'name=alice',
    );
    const mark = body.querySelector('.faction-mark');
    expect(mark).not.toBeNull();
    expect(mark.style.getPropertyValue('--fm-stroke')).toMatch(/^var\(--f\d+\)$/);
    expect(mark.style.getPropertyValue('--fm-fill')).toMatch(/^var\(--f\d+\)$/);
    expect(mark.style.getPropertyValue('--fm-stroke')).not.toBe(
      mark.style.getPropertyValue('--fm-fill'),
    );
  });

  it('shows unclaimed with no fake holder', async () => {
    render(
      <Harness>
        <OpenPlace feature={unclaimed} grain="colo" />
      </Harness>,
    );
    await act(async () => {
      screen.getByText('open-place').click();
    });
    expect(screen.getByTestId('place-plate-body')).toHaveTextContent('unclaimed');
    expect(screen.getByTestId('place-plate-body')).toHaveTextContent('SLC');
    expect(screen.queryByText('alice')).not.toBeInTheDocument();
  });

  it('openPlace while receipt is open leaves plate.kind===place', async () => {
    render(
      <Harness>
        <OpenPlace feature={claimed} grain="country" />
      </Harness>,
    );
    await act(async () => {
      screen.getByText('open-receipt').click();
    });
    expect(screen.getByTestId('plate-kind').textContent).toBe('receipt');
    await act(async () => {
      screen.getByText('open-place-again').click();
    });
    expect(screen.getByTestId('plate-kind').textContent).toBe('place');
    expect(
      within(screen.getByRole('dialog')).getByTestId('place-plate-body'),
    ).toBeInTheDocument();
  });
});
