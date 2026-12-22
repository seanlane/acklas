import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ClaimReceipt from './ClaimReceipt';
import PlateHost, { PlateProvider } from './PlateHost';

const snapshotMock = vi.hoisted(() => ({
  lastClaim: null,
  recents: [],
  generatedAtMs: 0,
  lastSuccessAt: 0,
  scores: {},
  dataVersion: 0,
  error: null,
  setLastClaim: vi.fn(),
  flashIds: null,
  flashKind: 'claim',
  triggerFlash: vi.fn(), // flash is owned by Header on accept
}));

vi.mock('../SnapshotContext', () => ({
  useSnapshot: () => snapshotMock,
}));

const claim = {
  name: 'alice',
  recordedIp: '203.0.113.9',
  colo: 'SLC',
  country: 'US',
  region: 'US-CA',
  time_ms: 1_700_000_000_000,
};

function renderReceipt() {
  return render(
    <MemoryRouter>
      <PlateProvider>
        <ClaimReceipt />
        <PlateHost />
      </PlateProvider>
    </MemoryRouter>,
  );
}

describe('ClaimReceipt', () => {
  beforeEach(() => {
    snapshotMock.lastClaim = null;
    snapshotMock.recents = [];
  });
  afterEach(() => {
    snapshotMock.lastClaim = null;
    snapshotMock.recents = [];
  });

  it('does not throw without Router, PlateProvider, or SnapshotProvider', () => {
    expect(() => render(<ClaimReceipt />)).not.toThrow();
  });

  it('stays closed when lastClaim is null (400/429 path)', () => {
    snapshotMock.lastClaim = null;
    renderReceipt();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.getElementById('plate-slot')).toBeNull();
  });

  it('opens a receipt without originalIp and with scored-on links', () => {
    snapshotMock.lastClaim = { ...claim, originalIp: '9.9.9.9' };
    renderReceipt();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('203.0.113.9')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/9\.9\.9\.9/);
    expect(document.body.textContent).not.toMatch(/originalIp/);
    expect(screen.getByRole('link', { name: 'US' })).toHaveAttribute(
      'href',
      '/territory?id=US&time=monthly',
    );
    expect(screen.getByRole('link', { name: 'US-CA' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'SLC' })).toBeInTheDocument();
  });

  it('shows received immediately with empty recents', () => {
    snapshotMock.lastClaim = claim;
    snapshotMock.recents = [];
    renderReceipt();
    expect(screen.getByText('● received')).toBeInTheDocument();
    expect(screen.queryByText(/Waiting for chart snapshot/)).toBeNull();
    expect(screen.queryByText('● on the chart')).toBeNull();
    expect(screen.queryByText(/Timed out/)).toBeNull();
  });

  it('stays closed after dismiss until lastClaim identity changes', () => {
    const first = { ...claim };
    snapshotMock.lastClaim = first;
    const tree = () => (
      <MemoryRouter>
        <PlateProvider>
          <ClaimReceipt />
          <PlateHost />
        </PlateProvider>
      </MemoryRouter>
    );
    const { rerender } = render(tree());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(tree());
    expect(screen.queryByRole('dialog')).toBeNull();

    snapshotMock.lastClaim = { ...claim, time_ms: claim.time_ms + 1 };
    rerender(tree());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
