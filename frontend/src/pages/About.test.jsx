import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import About from './About';

vi.mock('../config', () => ({
  default: {
    apiBaseUrl: '',
    claimsStateBaseUrl: 'https://state.example',
    claimWorkerBaseUrl: 'https://dev.acklas.com',
  },
}));

describe('About sheet', () => {
  it('has current About copy and env-scoped path-form claim URLs', () => {
    const { container } = render(<About />);
    const text = container.textContent;
    expect(text).not.toMatch(/Python|DuckDB|Polars/i);
    expect(text).toContain('dev.acklas.com/claim/<your name here>');
    expect(text).toContain('dev.acklas.com/claim/<your name here>.gif');
    expect(text).toMatch(/case-sensitive/);
    expect(text).toContain('@ : + - _');
    expect(text).toMatch(/no spaces or periods/i);
    expect(text).toMatch(/filtering to prevent slurs/i);
    expect(text).toContain('dev.acklas.com/claim/alice.gif');
    expect(text).toMatch(/claims as\s*alice/i);
    expect(text).toMatch(/invalid names are rejected/i);
    // Formats are a discovery hint (one example), not a registry dump / legacy alias list.
    expect(text).not.toMatch(/Legacy query form/);
    expect(text).not.toContain('claim?name=');
    expect(text).not.toMatch(/gif, png, svg, txt, html, json/);
    expect(text).not.toContain('w.dev.acklas.com/claim');
    expect(text).not.toContain('w.acklas.com/claim');
    expect(text).toMatch(/Cloudflare Workers/i);
    expect(text).toMatch(/Faction/i);
    expect(text).toMatch(/anycast network/i);
    expect(container.querySelector('a[href="https://ipv4.games"]')).not.toBeNull();
    expect(container.querySelector('a[href="https://github.com/seanlane/acklas"]')).not.toBeNull();
    expect(container.querySelector('a[href="https://github.com/seanlane/acklas/issues"]')).not.toBeNull();
    expect(container.querySelector('a[href="https://github.com/seanlane/acklas/pulls"]')).not.toBeNull();
    expect(text).not.toMatch(/SQLite IVM|contested panel in v1|offline geodata|unclaimed land is fog/i);
    expect(screen.getByTestId('about-caution')).toHaveTextContent(
      /Territory follows routing, not geography/i,
    );
    expect(container.querySelector('header')).toBeNull();
    expect(text).toMatch(/Protomaps/i);
    expect(text).not.toMatch(/no third-party basemap/i);
    expect(text).not.toMatch(/CARTO/i);
  });
});
