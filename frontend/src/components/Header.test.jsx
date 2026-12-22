import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Header, { curlCommand } from './Header';
import ClaimErrorPlate from './ClaimErrorPlate';
import PlateHost, { PlateProvider } from './PlateHost';
import { SNAPSHOT_STALE_MS } from '../snapshotPoll';

vi.mock('../config', () => ({
  default: {
    apiBaseUrl: '',
    claimsStateBaseUrl: 'https://state.example',
    claimWorkerBaseUrl: 'https://claim.example',
  },
}));

const snapshotMock = vi.hoisted(() => ({
  generatedAtMs: 0,
  lastSuccessAt: 0,
  lastClaim: null,
  setLastClaim: vi.fn((value) => {
    snapshotMock.lastClaim = value;
  }),
  triggerClaimReveal: vi.fn(),
}));

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => snapshotMock,
}));

function okResponse(extra = {}) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      recordedIp: '203.x.x.x',
      country: 'US',
      region: 'US-CA',
      colo: 'SLC',
      time_ms: 1_700_000_000_000,
      originalIp: '9.9.9.9',
      ...extra,
    }),
  };
}

function renderHeader(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PlateProvider>
        <Header />
        <PlateHost />
        <ClaimErrorPlate />
      </PlateProvider>
    </MemoryRouter>,
  );
}

function cmdForm() {
  return document.querySelector('.cmd');
}

describe('curlCommand', () => {
  it('uses path-form from config host and URL-encodes the name', () => {
    expect(curlCommand('a b&c')).toBe(
      'curl "https://claim.example/claim/a%20b%26c"',
    );
  });
});

describe('Header claim submission', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    snapshotMock.generatedAtMs = 0;
    snapshotMock.lastSuccessAt = 0;
    snapshotMock.lastClaim = null;
    snapshotMock.setLastClaim.mockClear();
    snapshotMock.triggerClaimReveal.mockClear();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('submits on Enter, keeps the name, and records lastClaim without originalIp', async () => {
    fetch.mockResolvedValueOnce(okResponse());
    const user = userEvent.setup();
    renderHeader();

    const input = within(cmdForm()).getByRole('textbox');
    await user.type(input, 'alice{Enter}');

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls[0][0]).toBe('https://claim.example/claim?name=alice');
    expect(input).toHaveValue('alice');
    await waitFor(() => expect(snapshotMock.setLastClaim).toHaveBeenCalled());
    expect(snapshotMock.lastClaim).toEqual({
      name: 'alice',
      recordedIp: '203.x.x.x',
      colo: 'SLC',
      country: 'US',
      region: 'US-CA',
      time_ms: 1_700_000_000_000,
    });
    expect(snapshotMock.lastClaim).not.toHaveProperty('originalIp');
    expect(document.body.textContent).not.toMatch(/9\.9\.9\.9/);
    expect(typeof snapshotMock.lastClaim.time_ms).toBe('number');
    expect(snapshotMock.triggerClaimReveal).toHaveBeenCalledWith({
      country: 'US',
      region: 'US-CA',
      colo: 'SLC',
    });
  });

  it('defaults time_ms to Date.now when the payload omits it', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(42);
    fetch.mockResolvedValueOnce(okResponse({ time_ms: undefined }));
    const user = userEvent.setup();
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'alice{Enter}');
    await waitFor(() => expect(snapshotMock.setLastClaim).toHaveBeenCalled());
    expect(snapshotMock.lastClaim.time_ms).toBe(42);
    nowSpy.mockRestore();
  });

  it('submits via claim button and URL-encodes the name', async () => {
    fetch.mockResolvedValueOnce(okResponse());
    const user = userEvent.setup();
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'a b/c');
    await user.click(
      within(cmdForm()).getByRole('button', { name: /^claim this ip$/i }),
    );

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(fetch.mock.calls[0][0]).toBe(
      'https://claim.example/claim?name=a%20b%2Fc',
    );
  });

  it('opens an error plate on 400', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({}) });
    const user = userEvent.setup();
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'bad name{Enter}');

    await waitFor(() =>
      expect(within(cmdForm()).getByRole('button', { name: /^bad name$/i })).toBeInTheDocument(),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/rejected/i);
    expect(within(cmdForm()).getByRole('textbox')).toHaveValue('bad name');
    expect(snapshotMock.lastClaim).toBeNull();
  });

  it('opens an error plate on 429', async () => {
    fetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
    const user = userEvent.setup();
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'alice{Enter}');

    await waitFor(() =>
      expect(within(cmdForm()).getByRole('button', { name: /^wait$/i })).toBeInTheDocument(),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/rate limited/i);
    expect(snapshotMock.lastClaim).toBeNull();
  });

  it('opens an error plate for an empty name', async () => {
    const user = userEvent.setup();
    renderHeader();

    await user.click(
      within(cmdForm()).getByRole('button', { name: /^claim this ip$/i }),
    );

    expect(fetch).not.toHaveBeenCalled();
    expect(within(cmdForm()).getByRole('button', { name: /^need name$/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a name/i);
  });

  it('copies the prod curl string with encoding', async () => {
    const user = userEvent.setup();
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'a&b');
    await user.click(within(cmdForm()).getByRole('button', { name: /^curl$/i }));

    await waitFor(() =>
      expect(within(cmdForm()).getByRole('button', { name: /^copied$/i })).toBeInTheDocument(),
    );
    expect(document.querySelector('.claim-sheet code')).toHaveTextContent(
      'curl "https://claim.example/claim/a%26b"',
    );
  });

  it('refuses curl copy with an empty name (same gate as claim)', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    renderHeader();

    await user.click(within(cmdForm()).getByRole('button', { name: /^curl$/i }));

    expect(writeText).not.toHaveBeenCalled();
    expect(within(cmdForm()).getByRole('button', { name: /^need name$/i })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a name/i);
  });

  it('opens an error plate with curl when clipboard write fails', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
    });
    renderHeader();

    await user.type(within(cmdForm()).getByRole('textbox'), 'alice');
    await user.click(within(cmdForm()).getByRole('button', { name: /^curl$/i }));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(/clipboard/i),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'curl "https://claim.example/claim/alice"',
    );
  });

  it('prefills only from localStorage — never /faction?name=', async () => {
    localStorage.setItem('acklas_claim_name', 'stored');
    const { unmount } = renderHeader('/');
    expect(within(cmdForm()).getByRole('textbox')).toHaveValue('stored');
    unmount();

    renderHeader('/faction?name=alice');
    expect(within(cmdForm()).getByRole('textbox')).toHaveValue('stored');
  });

  it('marks the stamp hot when generatedAtMs is older than SNAPSHOT_STALE_MS', () => {
    snapshotMock.generatedAtMs = Date.now() - SNAPSHOT_STALE_MS - 5_000;
    snapshotMock.lastSuccessAt = Date.now();
    renderHeader();
    const dot = document.querySelector('.stamp-sync .hot');
    expect(dot).not.toBeNull();
    expect(dot).toHaveTextContent('●');
    const stamp = screen.getByTestId('stamp');
    expect(stamp).toHaveTextContent(/sync\s*lag/);
    expect(stamp).not.toHaveTextContent(/T−/);
  });

  it('stays fresh (T−) during normal publish + CDN cache age (<45s)', () => {
    const now = Date.UTC(2026, 0, 1, 6, 52, 22);
    vi.setSystemTime(now);
    snapshotMock.generatedAtMs = now - 25_000;
    snapshotMock.lastSuccessAt = now;
    renderHeader();
    const stamp = screen.getByTestId('stamp');
    expect(stamp).toHaveTextContent(/sync\s*T−\d{2}s/);
    expect(document.querySelector('.stamp-sync .ok')).not.toBeNull();
    vi.useRealTimers();
  });

  it('pairs the live dot with sync + countdown, clock labeled last snapshot', () => {
    const generatedAtMs = Date.UTC(2026, 0, 1, 6, 51, 57);
    // Freshness uses age vs now; pin both so the stamp stays in the T− path.
    const now = generatedAtMs + 1_000;
    vi.setSystemTime(now);
    snapshotMock.generatedAtMs = generatedAtMs;
    snapshotMock.lastSuccessAt = now;
    renderHeader();
    const stamp = screen.getByTestId('stamp');
    expect(stamp).toHaveTextContent('last snapshot');
    expect(stamp).toHaveTextContent('06:51:57Z');
    expect(stamp).toHaveTextContent(/sync\s*T−\d{2}s/);
    expect(stamp.querySelector('.stamp-sync .ok, .stamp-sync .hot')).not.toBeNull();
    vi.useRealTimers();
  });

  it('exposes acklas to screen readers on the wordmark', () => {
    renderHeader();
    expect(screen.getByRole('link', { name: /ACKLAS home/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /ACKLAS home/i })).toHaveTextContent('ACKL▲S');
  });
});
