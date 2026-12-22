import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../historyDuckdb', async () => {
  const actual = await vi.importActual('../historyDuckdb');
  return {
    ...actual,
    createHistoryDuckDB: vi.fn(async () => {
      throw new Error('duckdb should not init without base URL');
    }),
  };
});

describe('History page', () => {
  it('shows unconfigured state when VITE_HISTORY_BASE_URL is unset', async () => {
    vi.stubEnv('VITE_HISTORY_BASE_URL', '');
    const { default: History } = await import('./History');
    render(<History />);
    expect(screen.getByTestId('history-sheet')).toBeTruthy();
    const idle = screen.getByTestId('history-unconfigured').textContent;
    expect(idle).toMatch(/VITE_HISTORY_BASE_URL/);
    expect(idle).toMatch(/public history origin/);
    expect(idle).not.toMatch(/docs\//);
    expect(screen.queryByTestId('history-sql')).toBeNull();
    vi.unstubAllEnvs();
  });
});
