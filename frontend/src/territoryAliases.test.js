import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  RETIRED_REGION_CODES,
  canonicalTerritory,
  canonicalTerritoryList,
  engineTerritory,
  retiredCodesFor,
} from './territoryAliases';

describe('territory aliases', () => {
  it('resolves retired codes to the asset code and back to the engine code', () => {
    expect(canonicalTerritory('region', 'GT-AV')).toBe('GT-16');
    expect(canonicalTerritory('region', 'NO-02')).toBe('NO-32');
    expect(engineTerritory('region', 'GT-16')).toBe('GT-AV');
    expect(engineTerritory('region', 'NO-32')).toBe('NO-02');
    expect(retiredCodesFor('region', 'GT-21')).toEqual(['GT-JA']);
  });

  it('leaves codes it has no opinion about alone, in both directions', () => {
    for (const code of ['US-CA', 'GT-05', 'NO-03', 'ZZ-ZZ', '']) {
      expect(canonicalTerritory('region', code)).toBe(code);
      expect(engineTerritory('region', code)).toBe(code);
    }
    // Aliases are region-scoped: a country or colo code must never be rewritten by the region table.
    expect(canonicalTerritory('country', 'NO')).toBe('NO');
    expect(canonicalTerritory('colo', 'OSL')).toBe('OSL');
    expect(retiredCodesFor('country', 'NO')).toEqual([]);
  });

  it('rewrites only the aliased members of a comma-joined list', () => {
    expect(canonicalTerritoryList('region', 'US-CA,GT-AV,NO-02,NO-03')).toBe(
      'US-CA,GT-16,NO-32,NO-03',
    );
    expect(canonicalTerritoryList('region', 'US-CA,US-UT')).toBe('US-CA,US-UT');
    expect(canonicalTerritoryList('region', '')).toBe('');
    expect(canonicalTerritoryList('region', undefined)).toBe('');
    expect(canonicalTerritoryList('country', 'NO,US')).toBe('NO,US');
  });

  /*
   * The point of an alias is that it can be drawn, so a target missing from the asset is the one
   * failure mode that makes the whole table useless. Reads the shipped geojson rather than a fixture.
   */
  it('points every alias at a region the shipped asset actually contains', () => {
    const asset = JSON.parse(
      readFileSync(
        resolve(__dirname, '../public/simplified-regions-extended.geojson'),
        'utf8',
      ),
    );
    const drawable = new Map(
      asset.features
        .map((f) => [f.properties?.region, f.properties?.primary_name])
        .filter(([code]) => code),
    );

    for (const [retired, canonical] of Object.entries(RETIRED_REGION_CODES)) {
      expect(drawable.has(canonical), `${retired} -> ${canonical} missing from asset`).toBe(
        true,
      );
      // A retired code must not also be present, or the alias would shadow a real feature.
      expect(drawable.has(retired), `${retired} is in the asset and needs no alias`).toBe(
        false,
      );
    }
    expect(drawable.get('GT-16')).toBe('Alta Verapaz');
    expect(drawable.get('NO-32')).toBe('Akershus');
  });
});
