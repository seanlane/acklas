import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ATLAS_REGION_COUNTRIES,
  ATLAS_REGION_COUNTRY_LIST,
  atlasIncludes,
  atlasPlaceForClaim,
  isAtlasFlip,
  synthesizeAtlasRankRows,
  synthesizeAtlasScores,
} from './atlasCountries';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const allowlistPath = resolve(root, 'api/claims/atlas_countries.json');

describe('atlasCountries parity', () => {
  it('matches api/claims/atlas_countries.json', () => {
    const fromGo = JSON.parse(readFileSync(allowlistPath, 'utf8'));
    expect([...ATLAS_REGION_COUNTRY_LIST]).toEqual(fromGo);
    expect(ATLAS_REGION_COUNTRIES.size).toBe(12);
  });
});

describe('isAtlasFlip', () => {
  it('includes allowlisted regions and non-allowlisted countries', () => {
    expect(isAtlasFlip('region', 'US-CA')).toBe(true);
    expect(isAtlasFlip('country', 'GT')).toBe(true);
    expect(isAtlasFlip('country', 'US')).toBe(false);
    expect(isAtlasFlip('region', 'GT-01')).toBe(false);
    expect(isAtlasFlip('colo', 'SJC')).toBe(false);
  });
});

describe('atlasPlaceForClaim', () => {
  it('picks region for allowlisted countries else country', () => {
    expect(atlasPlaceForClaim({ country: 'US', region: 'US-CA', colo: 'SJC' })).toBe('US-CA');
    expect(atlasPlaceForClaim({ country: 'GT', region: 'GT-01', colo: 'GUA' })).toBe('GT');
  });
});

describe('synthesizeAtlasRankRows', () => {
  it('keeps allowlisted regions and non-allowlisted countries', () => {
    const rows = synthesizeAtlasRankRows([
      { ttype: 'country', territory: 'US', count: 3, rank: 1 },
      { ttype: 'country', territory: 'GT', count: 2, rank: 1 },
      { ttype: 'region', territory: 'US-CA', count: 5, rank: 1 },
      { ttype: 'region', territory: 'GT-01', count: 1, rank: 2 },
      { ttype: 'colo', territory: 'SJC', count: 9, rank: 1 },
    ]);
    expect(rows.map((r) => r.territory).sort()).toEqual(['GT', 'US-CA']);
    expect(rows.every((r) => r.ttype === 'atlas')).toBe(true);
  });
});

describe('atlasIncludes', () => {
  it('matches isAtlasFlip', () => {
    expect(atlasIncludes('region', 'US-CA')).toBe(isAtlasFlip('region', 'US-CA'));
    expect(atlasIncludes('country', 'US')).toBe(false);
  });
});

describe('synthesizeAtlasScores', () => {
  it('rolls allowlisted regions + non-allowlisted countries', () => {
    const rows = synthesizeAtlasScores(
      [
        { name: 'alice', territories: 'US-CA', ip_count: 10, latest: 100 },
        { name: 'bob', territories: 'GT-01', ip_count: 7, latest: 200 },
      ],
      [
        { name: 'bob', territories: 'GT', ip_count: 7, latest: 200 },
        { name: 'dave', territories: 'DE', ip_count: 4, latest: 160 },
      ],
    );
    expect(rows.map((r) => r.name)).toEqual(['alice', 'bob', 'dave']);
    expect(rows.find((r) => r.name === 'bob').territories).toBe('GT');
  });
});
