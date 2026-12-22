import { describe, it, expect } from 'vitest';
import { formatRelative } from './relativeTime';

const rtFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto', style: 'short' });

describe('formatRelative', () => {
  it('formats a recent timestamp with the second bucket', () => {
    const now = 1_700_000_000_000;
    const ms = now - 30_000;
    expect(formatRelative(ms, now)).toBe(rtFormat.format(-30, 'second'));
  });

  it('formats a few minutes ago with the minute bucket', () => {
    const now = 1_700_000_000_000;
    const ms = now - 5 * 60 * 1000;
    expect(formatRelative(ms, now)).toBe(rtFormat.format(-5, 'minute'));
  });

  it('formats a ~3 day delta with the day bucket', () => {
    const now = 1_700_000_000_000;
    const ms = now - 3 * 24 * 60 * 60 * 1000;
    expect(formatRelative(ms, now)).toBe(rtFormat.format(-3, 'day'));
  });
});
