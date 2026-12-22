import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import Main from './Main';
import { SnapshotProvider } from '../SnapshotContext';
import { resetViewStateForTests, VIEW_STATE_KEY } from '../viewState';

const NOW = 1_700_000_000_000;

function row(name, territories, ip_count, score, latest = NOW) {
  return { name, territories, ip_count, latest, score };
}

const countryMonthly = [
  row('alice', 'US,CA', 10, 2),
  row('bob', 'MX', 3, 1),
  row('cara', 'BR', 2, 1),
  row('dan', 'AR', 2, 1),
  row('erin', 'CL', 1, 1),
  row('fay', 'PE', 1, 1),
  row('gus', 'CO', 1, 1),
  row('hadi', 'VE', 1, 1),
  row('ina', 'EC', 4, 3),
  row('jay', 'BO', 5, 4),
];

const coloMonthly = [
  row('alice', 'SJC,SLC', 8, 2),
  row('kira', 'IAD', 1, 1),
];

const atlasMonthly = [
  row('alice', 'US-UT,GT', 8, 2),
  row('kira', 'US-CA', 1, 1),
];

const scoresFixture = {
  colo: { hourly: [], daily: [], weekly: [], monthly: coloMonthly, 'all-time': [] },
  region: { hourly: [], daily: [], weekly: [], monthly: [], 'all-time': [] },
  country: { hourly: [], daily: [], weekly: [], monthly: countryMonthly, 'all-time': [] },
  atlas: { hourly: [], daily: [], weekly: [], monthly: atlasMonthly, 'all-time': [] },
  recents: [],
  dataVersion: 1,
};

vi.mock('../snapshotPoll', () => ({
  startSnapshotPoll: () => () => {},
}));

vi.mock('../SnapshotContext', () => ({
  SnapshotProvider: ({ children }) => children,
  useSnapshot: () => ({
    scores: scoresFixture,
    recents: scoresFixture.recents,
    generatedAtMs: scoresFixture.dataVersion,
    flashIds: null,
    flashKind: 'claim',
    claimReveal: null,
    triggerFlash: () => {},
    triggerClaimReveal: () => {},
  }),
}));

vi.mock('../components/MapComponent', () => ({
  default: ({ filters }) => (
    <div data-testid="map">map:{filters.geo}:{filters.time}</div>
  ),
}));

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.search}</div>;
}

function renderMain(search) {
  return render(
    <MemoryRouter initialEntries={[search]}>
      <SnapshotProvider>
        <LocationProbe />
        <Routes>
          <Route path="/" element={<Main />} />
        </Routes>
      </SnapshotProvider>
    </MemoryRouter>,
  );
}

describe('Main chart dock', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    resetViewStateForTests();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetViewStateForTests();
  });

  it('renders the recent feed panel', () => {
    renderMain('/?geo=country&time=monthly');
    expect(screen.getByTestId('chart-feed')).toBeInTheDocument();
    expect(screen.getByText(/Waiting for changes/)).toBeInTheDocument();
  });

  it('renders defaults for missing params', () => {
    renderMain('/');
    expect(screen.getByTestId('map')).toHaveTextContent('map:atlas:monthly');
    expect(screen.getByTestId('location').textContent).toMatch(/geo=atlas/);
    expect(screen.getByTestId('location').textContent).toMatch(/time=monthly/);
    expect(screen.getByTestId('dock-stats')).toHaveTextContent('IPs in Held');
    expect(screen.getByTestId('dock-stats')).toHaveTextContent('Territories Held');
    expect(screen.getByTestId('holders')).toHaveTextContent('alice');
  });

  it('renders defaults for bogus params without throwing', () => {
    expect(() => renderMain('/?geo=bogus&time=bogus')).not.toThrow();
    expect(screen.getByTestId('map')).toHaveTextContent('map:atlas:monthly');
  });

  it('honors valid params', () => {
    renderMain('/?geo=country&time=daily');
    expect(screen.getByTestId('map')).toHaveTextContent('map:country:daily');
  });

  it('bare / rehydrates sessionStorage grain/window', () => {
    sessionStorage.setItem(
      VIEW_STATE_KEY,
      JSON.stringify({ geo: 'region', time: 'hourly' }),
    );
    renderMain('/');
    expect(screen.getByTestId('map')).toHaveTextContent('map:region:hourly');
  });

  it('grain change updates stats and holders from the same slice', async () => {
    const user = userEvent.setup();
    renderMain('/?geo=country&time=monthly');
    expect(screen.getByTestId('holders')).toHaveTextContent('alice');
    expect(screen.queryByTestId('legend')).not.toBeInTheDocument();
    expect(screen.getByTestId('dock-stats')).toHaveTextContent('IPs in Held');
    expect(screen.getByRole('heading', { name: /Holders/i })).toHaveTextContent(
      'country · month',
    );

    await user.click(screen.getByRole('button', { name: 'Colo' }));
    expect(screen.getByTestId('map')).toHaveTextContent('map:colo:monthly');
    expect(screen.getByTestId('location').textContent).toMatch(/geo=colo/);
    expect(screen.getByTestId('holders')).toHaveTextContent('kira');
    expect(screen.getByTestId('dock-stats')).toHaveTextContent('IPs in Held');
    expect(screen.getByRole('heading', { name: /Holders/i })).toHaveTextContent(
      'colo · month',
    );
  });

  it('holders board lists every faction (not a top-N cut)', () => {
    renderMain('/?geo=country&time=monthly');
    const holders = screen.getByTestId('holders');
    expect(holders).toHaveTextContent('alice');
    expect(holders).toHaveTextContent('jay');
    expect(screen.queryByRole('button', { name: /show all/i })).not.toBeInTheDocument();
  });

  it('holders board uses md faction marks so hatch reads', () => {
    renderMain('/?geo=country&time=monthly');
    const marks = screen.getByTestId('holders').querySelectorAll('.faction-mark--md');
    expect(marks.length).toBeGreaterThan(0);
  });

  it('has no recents, steal copy, or the words score/points', () => {
    const { container } = renderMain('/?geo=country&time=monthly');
    expect(screen.queryByTestId('recents')).not.toBeInTheDocument();
    expect(container.textContent.toLowerCase()).not.toMatch(/score|points|steal/);
    expect(screen.getByTestId('holders')).toHaveTextContent('Held');
    expect(screen.getByTestId('holders')).toHaveTextContent('Name');
  });
});
