import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom';
import PlateHost, { PlateProvider, usePlate } from './PlateHost';
import Layout from './Layout';

vi.mock('./Header', () => ({
  default: () => <div data-testid="header">header</div>,
}));

vi.mock('../SnapshotContext', () => ({
  SnapshotProvider: ({ children }) => children,
  useSnapshot: () => ({
    scores: { colo: {}, region: {}, country: {}, recents: [], dataVersion: 0 },
    recents: [],
    dataVersion: 0,
    generatedAtMs: 0,
    lastSuccessAt: 0,
    error: null,
    lastClaim: null,
    setLastClaim: () => {},
  }),
}));

function Probe() {
  const { openPlace, openReceipt, close, plate } = usePlate();
  return (
    <div>
      <button type="button" onClick={() => openPlace({ id: 'US' })}>
        place
      </button>
      <button type="button" onClick={() => openReceipt({ name: 'alice' })}>
        receipt
      </button>
      <button type="button" onClick={close}>
        close-api
      </button>
      <span data-testid="kind">{plate?.kind ?? 'none'}</span>
    </div>
  );
}

describe('PlateHost', () => {
  it('usePlate is a no-op outside the provider', () => {
    expect(() => render(<Probe />)).not.toThrow();
    fireEvent.click(screen.getByText('place'));
    expect(screen.getByTestId('kind')).toHaveTextContent('none');
  });

  it('opens one plate at a time and Escape closes', () => {
    render(
      <MemoryRouter>
        <PlateProvider>
          <Probe />
          <PlateHost />
        </PlateProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('place'));
    expect(screen.getByTestId('kind')).toHaveTextContent('place');
    expect(document.getElementById('plate-slot')).toBeTruthy();
    fireEvent.click(screen.getByText('receipt'));
    expect(screen.getByTestId('kind')).toHaveTextContent('receipt');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('kind')).toHaveTextContent('none');
  });

  it('clears the plate when the route path changes', () => {
    function NavProbe() {
      const { openPlace, plate } = usePlate();
      return (
        <div>
          <button type="button" onClick={() => openPlace({ id: 'US' }, 'country')}>
            place
          </button>
          <span data-testid="kind">{plate?.kind ?? 'none'}</span>
          <Link to="/about">about</Link>
        </div>
      );
    }
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            element={
              <PlateProvider>
                <Outlet />
                <PlateHost />
              </PlateProvider>
            }
          >
            <Route path="/" element={<NavProbe />} />
            <Route path="/about" element={<div data-testid="about">about</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByText('place'));
    expect(screen.getByTestId('kind')).toHaveTextContent('place');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByText('about'));
    expect(screen.getByTestId('about')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('Layout mounts plate host chrome without a map', () => {
    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/about" element={<div>about page</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('about page')).toBeInTheDocument();
    expect(screen.getByTestId('header')).toBeInTheDocument();
  });
});
