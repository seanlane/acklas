import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { adaptSnapshot } from './adaptSnapshot';

const dir = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(dir, 'test/fixtures/unified-state.v1.json'), 'utf8'),
);

describe('T11 unified-state.v1 fixture via adaptSnapshot', () => {
  it('parses publisher fixture into hourly / all-time UI + recents', () => {
    const ui = adaptSnapshot(fixture);

    expect(fixture.schema_version).toBe(1);
    expect(ui.colo.hourly).toHaveLength(1);
    expect(ui.colo.hourly[0]).toMatchObject({
      name: 'alice',
      territories: 'SJC',
      ip_count: 2,
    });
    expect(ui.colo['all-time'][0].name).toBe('alice');
    expect(ui.colo['all-time'][0].territories).toBe('SJC,SLC');
    expect(ui.country.monthly[0].name).toBe('carol');

    expect(ui.recents).toHaveLength(2);
    expect(ui.recents[0].ip).toBe('203.x.x.x');
    expect(ui.recents[1].ip).toBe('2001:db8:abcd::1');
    expect(ui.dataVersion).toBe(fixture.generated_at_ms);
  });
});
