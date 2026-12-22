import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DocumentMeta from './DocumentMeta';

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <DocumentMeta />
    </MemoryRouter>,
  );
}

describe('DocumentMeta titles', () => {
  it.each([
    ['/', 'Chart · ACKLas'],
    ['/about', 'About · ACKLas'],
    ['/history', 'History · ACKLas'],
    ['/faction', 'Faction · ACKLas'],
    ['/faction?name=alice', 'alice · ACKLas'],
    ['/territory', 'Territory · ACKLas'],
    ['/territory?id=SLC', 'SLC · ACKLas'],
    ['/nope', 'Not found · ACKLas'],
  ])('%s → %s', (path, title) => {
    renderAt(path);
    expect(document.title).toBe(title);
  });
});
