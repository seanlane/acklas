import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi } from 'vitest';
import App from './App';
import { usePageBar } from './components/Layout';

vi.mock('./snapshotPoll', () => ({
  startSnapshotPoll: () => () => {},
}));

test('renders app header', async () => {
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('link', { name: /ackl/i })).toBeInTheDocument();
});

describe('usePageBar', () => {
  it('does not throw outside Layout', () => {
    function Probe() {
      usePageBar(<span>bar</span>);
      return <div>ok</div>;
    }
    expect(() => render(<Probe />)).not.toThrow();
    expect(screen.getByText('ok')).toBeInTheDocument();
  });
});
