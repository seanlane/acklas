import { describe, expect, it } from 'vitest';
import { territoryHoverPrimary } from './territoryHoverLabel';

describe('territoryHoverPrimary', () => {
  it('appends country code for region and atlas', () => {
    expect(
      territoryHoverPrimary(
        { primary_name: 'California', country: 'US', region: 'US-CA' },
        'region',
      ),
    ).toBe('California (US)');
    expect(
      territoryHoverPrimary(
        { primary_name: 'California', country: 'US', atlas: 'US-CA' },
        'atlas',
      ),
    ).toBe('California (US)');
  });

  it('derives country from region id when country prop missing', () => {
    expect(
      territoryHoverPrimary({ primary_name: 'Utah', region: 'US-UT' }, 'region'),
    ).toBe('Utah (US)');
  });

  it('leaves colo/country labels unchanged', () => {
    expect(
      territoryHoverPrimary({ primary_name: 'Salt Lake City', colo: 'SLC' }, 'colo'),
    ).toBe('Salt Lake City');
    expect(
      territoryHoverPrimary({ primary_name: 'Guatemala', country: 'GT' }, 'country'),
    ).toBe('Guatemala');
  });

  it('does not double-append an existing (CC)', () => {
    expect(
      territoryHoverPrimary(
        { primary_name: 'California (US)', country: 'US', region: 'US-CA' },
        'region',
      ),
    ).toBe('California (US)');
  });
});
