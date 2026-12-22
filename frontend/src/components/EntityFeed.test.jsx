import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import EntityFeed from './EntityFeed';

const snapshotMock = vi.hoisted(() => ({
  recents: [],
  events: [],
  schemaVersion: 2,
  generatedAtMs: 1_700_000_000_000,
}));

const configMock = vi.hoisted(() => ({ feedWsUrl: 'wss://feed.test/ws' }));
const feedSocketMock = vi.hoisted(() => ({ onFeed: null, onClaim: null }));

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => snapshotMock,
}));

vi.mock('../config', () => ({
  default: configMock,
}));

vi.mock('../feedSocket', () => ({
  connectFeedSocket: (_url, onFeed, onClaim) => {
    feedSocketMock.onFeed = onFeed;
    feedSocketMock.onClaim = onClaim;
    return () => {};
  },
}));

const liveClaim = {
  name: 'erin',
  country: 'US',
  region: 'US-UT',
  colo: 'SLC',
  time_ms: 1_700_000_000_200,
  ip: '203.x.x.x',
};

function renderEntity(props) {
  return render(
    <MemoryRouter>
      <EntityFeed time="monthly" {...props} />
    </MemoryRouter>,
  );
}

describe('EntityFeed live claim overlay', () => {
  beforeEach(() => {
    configMock.feedWsUrl = 'wss://feed.test/ws';
    feedSocketMock.onFeed = null;
    feedSocketMock.onClaim = null;
    snapshotMock.recents = [];
    snapshotMock.events = [];
    snapshotMock.schemaVersion = 2;
    snapshotMock.generatedAtMs = 1_700_000_000_000;
  });

  it('shows a matching live claim on the entity feed', () => {
    renderEntity({ name: 'erin' });
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    expect(screen.getByTestId('entity-feed')).toBeInTheDocument();
    expect(screen.getByText('erin')).toBeInTheDocument();
  });

  it('filters live claims to the entity', () => {
    renderEntity({ name: 'erin' });
    act(() => {
      feedSocketMock.onClaim({ ...liveClaim, name: 'other' });
    });
    expect(screen.queryByText('other')).toBeNull();
  });

  it('keeps an unscored live claim when a current type:feed omits it', () => {
    renderEntity({ name: 'erin' });
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
    act(() => {
      feedSocketMock.onFeed({
        generated_at_ms: snapshotMock.generatedAtMs,
        events: [],
        recents: [],
      });
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
  });

  it('keeps overlay claims when a stale type:feed loses the generated_at_ms gate', () => {
    renderEntity({ territoryId: 'SLC' });
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    act(() => {
      feedSocketMock.onFeed({
        generated_at_ms: snapshotMock.generatedAtMs - 1,
        events: [],
        recents: [],
      });
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
  });

  it('keeps an overwritten claim for the page name when recents still have the log row', () => {
    snapshotMock.recents = [
      { ...liveClaim, name: 'finn', time_ms: liveClaim.time_ms + 10 },
      liveClaim,
    ];
    renderEntity({ name: 'erin' });
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.queryByText('finn')).toBeNull();
  });

  it('keeps an overwritten claim whose colo matches the territory page', () => {
    snapshotMock.recents = [
      { ...liveClaim, name: 'finn', time_ms: liveClaim.time_ms + 10 },
      liveClaim,
    ];
    renderEntity({ territoryId: 'SLC' });
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.getByText('finn')).toBeInTheDocument();
  });
});
