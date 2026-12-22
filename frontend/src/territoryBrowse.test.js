import { describe, expect, it } from 'vitest';
import { parentCountryFromId } from './territoryBrowse';

describe('parentCountryFromId', () => {
  it('reads CC from region ids', () => {
    expect(parentCountryFromId('US-CA')).toBe('US');
    expect(parentCountryFromId('US')).toBeNull();
  });
});
