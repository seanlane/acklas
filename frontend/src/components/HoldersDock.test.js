import { describe, it, expect } from 'vitest';
import { computeDockStats, holdersCaption } from './HoldersDock';

describe('computeDockStats', () => {
  it('counts unique IPs, territories, and factions', () => {
    const stats = computeDockStats([
      { name: 'sean', ip_count: 2, territories: 'SJC,DEN' },
      { name: 'kira', ip_count: 1, territories: 'LAX' },
    ]);
    expect(stats).toEqual({ ips: 3, held: 3, factions: 2 });
  });
});

describe('holdersCaption', () => {
  it('is grain · window only', () => {
    expect(holdersCaption('region', 'monthly')).toBe('region · month');
    expect(holdersCaption('colo', 'all-time')).toBe('colo · all-time');
  });
});
