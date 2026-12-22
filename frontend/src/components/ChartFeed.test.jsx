import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ChartFeed from './ChartFeed';

const snapshotMock = vi.hoisted(() => ({
  recents: [],
  events: [],
  schemaVersion: 2,
  generatedAtMs: 1_700_000_000_000,
  flashIds: null,
  flashKind: 'claim',
}));

const configMock = vi.hoisted(() => ({ feedWsUrl: '' }));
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

function renderFeed(geo = 'region', time = 'monthly') {
  return render(
    <MemoryRouter>
      <ChartFeed rows={[]} geo={geo} time={time} />
    </MemoryRouter>,
  );
}

describe('ChartFeed flip flash highlight', () => {
  beforeEach(() => {
    configMock.feedWsUrl = '';
    feedSocketMock.onFeed = null;
    feedSocketMock.onClaim = null;
    snapshotMock.recents = [];
    snapshotMock.events = [
      {
        kind: 'flip',
        id: 'US-CA',
        from: 'alice',
        to: 'bob',
        ttype: 'region',
        window: 'month',
        time_ms: 1_700_000_000_100,
      },
      {
        kind: 'flip',
        id: 'US-NY',
        from: 'carol',
        to: 'dave',
        ttype: 'region',
        window: 'month',
        time_ms: 1_700_000_000_050,
      },
    ];
    snapshotMock.schemaVersion = 2;
    snapshotMock.generatedAtMs = 1_700_000_000_000;
    snapshotMock.flashIds = null;
    snapshotMock.flashKind = 'claim';
  });

  it('highlights the matching flip row while flip flashIds are live', () => {
    snapshotMock.flashKind = 'flip';
    snapshotMock.flashIds = { region: ['US-CA'] };
    renderFeed();
    const lines = screen.getAllByText('F').map((el) => el.closest('.feed-line'));
    const ca = lines.find((el) => el?.textContent?.includes('US-CA'));
    const ny = lines.find((el) => el?.textContent?.includes('US-NY'));
    expect(ca).toHaveClass('feed-line--flash');
    expect(ca).toHaveAttribute('data-flash', 'flip');
    expect(ny).not.toHaveClass('feed-line--flash');
  });

  it('does not highlight when flash kind is claim', () => {
    snapshotMock.flashKind = 'claim';
    snapshotMock.flashIds = { region: ['US-CA'] };
    renderFeed();
    const ca = screen
      .getAllByText('F')
      .map((el) => el.closest('.feed-line'))
      .find((el) => el?.textContent?.includes('US-CA'));
    expect(ca).not.toHaveClass('feed-line--flash');
  });
});

const liveClaim = {
  name: 'erin',
  country: 'US',
  region: 'US-UT',
  colo: 'SLC',
  time_ms: 1_700_000_000_200,
  ip: '203.x.x.x',
};

describe('ChartFeed live claim overlay', () => {
  beforeEach(() => {
    configMock.feedWsUrl = 'wss://feed.test/ws';
    feedSocketMock.onFeed = null;
    feedSocketMock.onClaim = null;
    snapshotMock.recents = [];
    snapshotMock.events = [];
    snapshotMock.schemaVersion = 2;
    snapshotMock.generatedAtMs = 1_700_000_000_000;
    snapshotMock.flashIds = null;
    snapshotMock.flashKind = 'claim';
  });

  it('shows a live claim without snapshot recents', () => {
    renderFeed('region');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.getByText('US-UT')).toBeInTheDocument();
  });

  it('shows both rows from a type:claims batch', () => {
    renderFeed('region');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
      feedSocketMock.onClaim({ ...liveClaim, name: 'finn', time_ms: liveClaim.time_ms + 1 });
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.getByText('finn')).toBeInTheDocument();
  });

  it('does not double-render a duplicate claim key', () => {
    renderFeed('region');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
      feedSocketMock.onClaim(liveClaim);
    });
    expect(screen.getAllByText('erin')).toHaveLength(1);
  });

  it('keeps an unscored live claim when a current type:feed omits it', () => {
    renderFeed('region');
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

  it('dedupes a live claim once current recents include it', () => {
    renderFeed('region');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    act(() => {
      feedSocketMock.onFeed({
        generated_at_ms: snapshotMock.generatedAtMs,
        events: [],
        recents: [liveClaim],
      });
    });
    expect(screen.getAllByText('erin')).toHaveLength(1);
  });

  it('keeps overlay claims when a stale type:feed loses the generated_at_ms gate', () => {
    renderFeed('region');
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

  it('shows atlas place US-UT for a live US claim', () => {
    renderFeed('atlas');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
    });
    expect(screen.getByText('US-UT')).toBeInTheDocument();
  });

  it('keeps both same-IP claim lines after feed recents include the log', () => {
    const later = { ...liveClaim, name: 'finn', time_ms: liveClaim.time_ms + 10 };
    renderFeed('region');
    act(() => {
      feedSocketMock.onClaim(liveClaim);
      feedSocketMock.onClaim(later);
    });
    act(() => {
      feedSocketMock.onFeed({
        generated_at_ms: snapshotMock.generatedAtMs,
        events: [],
        recents: [later, liveClaim],
      });
    });
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.getByText('finn')).toBeInTheDocument();
  });
});

describe('ChartFeed snapshot same-IP recents', () => {
  beforeEach(() => {
    configMock.feedWsUrl = '';
    feedSocketMock.onFeed = null;
    feedSocketMock.onClaim = null;
    snapshotMock.events = [];
    snapshotMock.schemaVersion = 2;
    snapshotMock.generatedAtMs = 1_700_000_000_000;
    snapshotMock.flashIds = null;
    snapshotMock.flashKind = 'claim';
    snapshotMock.recents = [
      { ...liveClaim, name: 'finn', time_ms: liveClaim.time_ms + 10 },
      liveClaim,
    ];
  });

  it('shows both same-IP claims on snapshot-only refresh', () => {
    renderFeed('region');
    expect(screen.getByText('erin')).toBeInTheDocument();
    expect(screen.getByText('finn')).toBeInTheDocument();
  });
});
