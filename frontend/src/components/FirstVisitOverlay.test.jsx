import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import FirstVisitOverlay from './FirstVisitOverlay';
import { PlateProvider } from './PlateHost';
import { FIRST_VISIT_DONE_KEY } from '../firstVisit';

vi.mock('../config', () => ({
  default: {
    apiBaseUrl: '',
    claimsStateBaseUrl: 'https://state.example',
    claimWorkerBaseUrl: 'https://claim.example',
  },
}));

const snapshotMock = vi.hoisted(() => ({
  setLastClaim: vi.fn(),
  triggerClaimReveal: vi.fn(),
}));

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => snapshotMock,
}));

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PlateProvider>
        <FirstVisitOverlay />
      </PlateProvider>
    </MemoryRouter>,
  );
}

describe('FirstVisitOverlay', () => {
  beforeEach(() => {
    localStorage.clear();
    snapshotMock.setLastClaim.mockClear();
    snapshotMock.triggerClaimReveal.mockClear();
    vi.stubGlobal('fetch', vi.fn());
  });

  it('shows on chart when unset', () => {
    renderAt('/');
    expect(screen.getByTestId('first-visit')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /make your first claim/i })).toBeInTheDocument();
  });

  it('marks the document so the header claim form is inert while open', () => {
    renderAt('/');
    expect(document.documentElement.dataset.firstVisit).toBe('1');
  });

  it('clears the first-visit document mark on dismiss', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await user.click(screen.getByRole('button', { name: /explore the chart/i }));
    expect(document.documentElement.dataset.firstVisit).toBeUndefined();
  });

  it('does not show on about', () => {
    renderAt('/about');
    expect(screen.queryByTestId('first-visit')).not.toBeInTheDocument();
  });

  it('does not show when a name is already stored', () => {
    localStorage.setItem('acklas_claim_name', 'alice');
    renderAt('/');
    expect(screen.queryByTestId('first-visit')).not.toBeInTheDocument();
  });

  it('dismisses via explore and persists', async () => {
    const user = userEvent.setup();
    renderAt('/');
    await user.click(screen.getByRole('button', { name: /explore the chart/i }));
    expect(screen.queryByTestId('first-visit')).not.toBeInTheDocument();
    expect(localStorage.getItem(FIRST_VISIT_DONE_KEY)).toBe('1');
  });

  it('claims, stores name, and closes', async () => {
    fetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        recordedIp: '203.x.x.x',
        colo: 'SLC',
        country: 'US',
        region: 'US-UT',
        time_ms: 1_700_000_000_000,
      }),
    });
    const user = userEvent.setup();
    renderAt('/');
    await user.type(screen.getByLabelText(/claim name/i), 'alice');
    await user.click(screen.getByRole('button', { name: /claim this ip/i }));
    await waitFor(() => expect(snapshotMock.setLastClaim).toHaveBeenCalled());
    expect(localStorage.getItem('acklas_claim_name')).toBe('alice');
    expect(localStorage.getItem(FIRST_VISIT_DONE_KEY)).toBe('1');
    expect(screen.queryByTestId('first-visit')).not.toBeInTheDocument();
  });
});
