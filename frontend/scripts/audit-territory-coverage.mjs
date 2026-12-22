#!/usr/bin/env node
/**
 * Territory coverage audit: every territory the engine scores must have a polygon to draw.
 *
 * Compares the claimed territory codes in the published snapshot against the ids present in
 * the checked-in geojson assets. Reports, per dimension, any code that is scored but cannot be
 * rendered — the drift that left 48 territories showing "Unknown or unavailable territory".
 *
 * Ids come from the assets themselves, never from the .c2-manifest-*-ids.txt sidecars: those are
 * gitignored (frontend/.gitignore) leftovers of the C2 shrink task and do not exist on a fresh clone.
 *
 * Usage:
 *   node scripts/audit-territory-coverage.mjs
 *   node scripts/audit-territory-coverage.mjs --snapshot /tmp/unified-state.json
 *   node scripts/audit-territory-coverage.mjs --window month --strict
 *
 * Exit codes: 0 when the only unmappable codes are the documented baseline below, 1 when new drift
 * appears (or when anything at all is unmappable under --strict), 2 on an operational failure.
 */

import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { retiredCodesFor } from '../src/territoryAliases.js';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const frontendDir = resolve(scriptDir, '..');

/**
 * Dimension -> the asset that holds its geometry and the property key carrying its id.
 * Must stay in sync with the paths the app actually fetches in src/hooks/useGeojson.js;
 * a rename there without one here fails this audit loudly (exit 2, file not found).
 */
const DIMENSIONS = {
  colo: { file: 'simplified-fixed-colo.geojson', key: 'colo' },
  region: { file: 'simplified-regions-extended.geojson', key: 'region' },
  country: { file: 'simplified-countries-no-antartica-extended.geojson', key: 'country' },
  // Derived Atlas grain: only audited when snapshot has scores.*.atlas.
  atlas: { file: 'simplified-atlas-extended.geojson', key: 'atlas' },
};

/**
 * Territories known to be scored without a polygon, so CI can gate on NEW drift while the
 * backlog is open. Prune entries as they are fixed; the audit prints the ones that became drawable.
 */
const KNOWN_UNMAPPABLE = {
  colo: [],
  country: [],
  // Overture region vocab + OSM/NE for PS/BQ cleared the scored-unmappable set.
  region: [],
  atlas: [],
};

/** Parse `--flag value` pairs and bare `--flag` switches into a plain object. */
function parseArgs(argv) {
  const args = { window: 'all_time', strict: false };
  const value = (flag, i) => {
    const next = argv[i];
    if (next === undefined || next.startsWith('--')) throw new Error(`${flag} needs a value`);
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--strict') args.strict = true;
    else if (arg === '--snapshot') args.snapshot = value(arg, ++i);
    else if (arg === '--assets-dir') args.assetsDir = value(arg, ++i);
    else if (arg === '--window') args.window = value(arg, ++i);
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

/**
 * The snapshot base URL, preferring the caller's env so this can audit staging, and falling back
 * to the committed production value rather than hardcoding a host in the script.
 */
async function resolveSnapshotBase() {
  const fromEnv = process.env.VITE_CLAIMS_STATE_BASE_URL;
  if (fromEnv) return fromEnv.replace(/\/+$/, '');
  const envFile = await readFile(resolve(frontendDir, '.env.production'), 'utf8');
  const match = envFile.match(/^VITE_CLAIMS_STATE_BASE_URL=(.+)$/m);
  if (!match) throw new Error('VITE_CLAIMS_STATE_BASE_URL not set and absent from .env.production');
  return match[1].trim().replace(/\/+$/, '');
}

/** Load the snapshot from an explicit file/URL, or from the configured snapshot base. */
async function loadSnapshot(source) {
  const target = source ?? `${await resolveSnapshotBase()}/unified-state.json`;
  if (/^https?:\/\//.test(target)) {
    const response = await fetch(target);
    if (!response.ok) throw new Error(`snapshot HTTP ${response.status} from ${target}`);
    return { origin: target, body: await response.json() };
  }
  const path = isAbsolute(target) ? target : resolve(process.cwd(), target);
  return { origin: path, body: JSON.parse(await readFile(path, 'utf8')) };
}

/**
 * Territory codes a dimension's asset can actually draw, including the retired codes the app
 * resolves to a polygon (src/territoryAliases.js) — those are drawable even though the asset does
 * not carry the string.
 */
async function assetIds(assetsDir, { file, key }) {
  const path = resolve(assetsDir, file);
  const geojson = JSON.parse(await readFile(path, 'utf8'));
  const ids = new Set();
  for (const feature of geojson.features ?? []) {
    const id = feature?.properties?.[key];
    if (id) {
      ids.add(String(id));
      for (const retired of retiredCodesFor(key, String(id))) ids.add(retired);
    }
  }
  if (ids.size === 0) throw new Error(`no "${key}" ids found in ${file} — wrong asset or schema?`);
  return ids;
}

/** Territory codes scored in one window, read from the snapshot's comma-joined winner lists. */
function claimedIds(snapshot, window, dimension) {
  const rows = snapshot?.scores?.[window]?.[dimension];
  if (!Array.isArray(rows)) {
    throw new Error(`snapshot has no scores.${window}.${dimension} array`);
  }
  const ids = new Set();
  for (const row of rows) {
    for (const code of String(row?.territories ?? '').split(',')) {
      if (code) ids.add(code);
    }
  }
  return ids;
}

const sorted = (values) => [...values].sort();

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const assetsDir = args.assetsDir
    ? resolve(process.cwd(), args.assetsDir)
    : resolve(frontendDir, 'public');
  const { origin, body } = await loadSnapshot(args.snapshot);

  const windows = Object.keys(body?.scores ?? {});
  if (!windows.includes(args.window)) {
    throw new Error(`unknown window "${args.window}"; snapshot has: ${windows.join(', ') || 'none'}`);
  }

  console.log(`snapshot: ${origin}`);
  console.log(`window:   ${args.window}`);
  console.log(`assets:   ${assetsDir}`);
  console.log('');

  let unexpected = 0;
  let baselineHits = 0;
  const stale = [];

  for (const [dimension, spec] of Object.entries(DIMENSIONS)) {
    const assets = await assetIds(assetsDir, spec);
    // Derived grains (atlas) are absent from older snapshots until the API ships them.
    if (!Array.isArray(body?.scores?.[args.window]?.[dimension])) {
      console.log(
        `${dimension}: skipped (no scores.${args.window}.${dimension} in snapshot); asset has ${assets.size} ids`,
      );
      continue;
    }
    const claimed = claimedIds(body, args.window, dimension);
    const unmappable = sorted([...claimed].filter((code) => !assets.has(code)));
    const known = new Set(KNOWN_UNMAPPABLE[dimension] ?? []);
    const isNew = unmappable.filter((code) => !known.has(code));
    baselineHits += unmappable.length - isNew.length;
    unexpected += args.strict ? unmappable.length : isNew.length;

    for (const code of known) {
      if (claimed.has(code) && assets.has(code)) stale.push(`${dimension}:${code}`);
    }

    console.log(
      `${dimension}: ${claimed.size} claimed, ${assets.size} in asset, ${unmappable.length} unmappable`,
    );
    if (unmappable.length > 0) {
      console.log(`  unmappable: ${unmappable.join(' ')}`);
    }
    if (isNew.length > 0) {
      console.log(`  NEW (not in baseline): ${isNew.join(' ')}`);
    }
  }

  if (stale.length > 0) {
    console.log('');
    console.log(`fixed — prune from KNOWN_UNMAPPABLE: ${stale.join(' ')}`);
  }

  console.log('');
  if (unexpected > 0) {
    const scope = args.strict ? 'unmappable' : 'new unmappable';
    console.log(`FAIL: ${unexpected} ${scope} territor${unexpected === 1 ? 'y' : 'ies'}.`);
    process.exit(1);
  }
  console.log(
    `OK: no new drift (${baselineHits} known-unmappable territories remain; run --strict to gate on those too).`,
  );
}

main().catch((error) => {
  console.error(`audit failed: ${error.message}`);
  process.exit(2);
});
