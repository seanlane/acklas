import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import TerritoryFacts, { resetTerritoryFactsCache } from './TerritoryFacts';

vi.mock('../config', () => ({
  default: {
    territoryFactsCountriesUrl: '/territory-facts-countries.json',
  },
}));

const payload = {
  version: 1,
  by_id: {
    US: {
      ttype: 'country',
      area_km2: 9_800_000,
      population: 331_000_000,
      languages: 'English',
      flag_url: 'https://flagcdn.com/w40/us.png',
    },
  },
};

describe('TerritoryFacts', () => {
  beforeEach(() => {
    resetTerritoryFactsCache();
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () => Promise.resolve(payload),
        }),
      ),
    );
  });

  it('renders at least two facts for a known country', async () => {
    render(<TerritoryFacts territoryId="US" territoryType="country" />);
    await waitFor(() => {
      expect(screen.getByTestId('territory-facts')).toBeInTheDocument();
    });
    expect(screen.getByText('9,800,000 km²')).toBeInTheDocument();
    expect(screen.getByText('331,000,000')).toBeInTheDocument();
  });

  it('renders nothing when territory is missing from facts', async () => {
    render(<TerritoryFacts territoryId="XX" territoryType="country" />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId('territory-facts')).not.toBeInTheDocument();
  });

  it('renders nothing for colo without fetching', () => {
    render(<TerritoryFacts territoryId="SLC" territoryType="colo" />);
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId('territory-facts')).not.toBeInTheDocument();
  });
});