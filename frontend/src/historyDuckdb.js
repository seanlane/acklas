/**
 * Lazy DuckDB-Wasm helpers for the History dashboard.
 * Kept out of the main chart bundle — only imported from pages/History.jsx.
 */

/** @param {string} baseUrl */
export function historyManifestUrl(baseUrl) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return `${base}/history/manifest.json`;
}

/** @param {string} baseUrl @param {string} relPath */
export function historyObjectUrl(baseUrl, relPath) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const rel = String(relPath || '').replace(/^\/+/, '');
  return `${base}/${rel}`;
}

/**
 * Prefer day parquet when present; otherwise hour parts for the same table.
 * @param {{ path: string, kind?: string }[]} entries
 */
export function pickParquetPaths(entries) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const days = entries.filter((e) => e.kind === 'day');
  if (days.length) return days.map((e) => e.path);
  return entries.map((e) => e.path);
}

export const SAMPLE_QUERIES = {
  claimsByColo: `SELECT colo, count(*) AS n
FROM claims
WHERE colo IS NOT NULL
GROUP BY 1
ORDER BY n DESC
LIMIT 25`,
  flipsByFaction: `SELECT to_name AS faction, count(*) AS flips
FROM flips
WHERE to_name IS NOT NULL
GROUP BY 1
ORDER BY flips DESC
LIMIT 25`,
};

/**
 * Create an AsyncDuckDB using jsDelivr bundles (avoids bundling wasm into the chart chunk).
 * Dynamic-imports `@duckdb/duckdb-wasm`.
 */
export async function createHistoryDuckDB() {
  const duckdb = await import('@duckdb/duckdb-wasm');
  const bundles = duckdb.getJsDelivrBundles();
  const bundle = await duckdb.selectBundle(bundles);
  const workerUrl = URL.createObjectURL(
    new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }),
  );
  const worker = new Worker(workerUrl);
  const logger = new duckdb.ConsoleLogger();
  const db = new duckdb.AsyncDuckDB(logger, worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  return { db, duckdb };
}

/**
 * Register httpfs-style parquet views from a history manifest.
 * @param {import('@duckdb/duckdb-wasm').AsyncDuckDB} db
 * @param {string} baseUrl
 * @param {{ claims?: {path:string,kind?:string}[], flips?: {path:string,kind?:string}[] }} manifest
 */
export async function registerHistoryViews(db, baseUrl, manifest) {
  const conn = await db.connect();
  try {
    const claimPaths = pickParquetPaths(manifest.claims || []);
    const flipPaths = pickParquetPaths(manifest.flips || []);

    if (claimPaths.length) {
      const urls = claimPaths.map((p) => historyObjectUrl(baseUrl, p));
      const list = urls.map((u) => `'${u.replace(/'/g, "''")}'`).join(', ');
      await conn.query(
        `CREATE OR REPLACE VIEW claims AS SELECT * FROM read_parquet([${list}], union_by_name=true)`,
      );
    }
    if (flipPaths.length) {
      const urls = flipPaths.map((p) => historyObjectUrl(baseUrl, p));
      const list = urls.map((u) => `'${u.replace(/'/g, "''")}'`).join(', ');
      await conn.query(
        `CREATE OR REPLACE VIEW flips AS SELECT * FROM read_parquet([${list}], union_by_name=true)`,
      );
    }
    return {
      claimsFiles: claimPaths.length,
      flipsFiles: flipPaths.length,
    };
  } finally {
    await conn.close();
  }
}

/** @param {import('@duckdb/duckdb-wasm').AsyncDuckDB} db @param {string} sql */
export async function runHistorySQL(db, sql) {
  const conn = await db.connect();
  try {
    const result = await conn.query(sql);
    const rows = result.toArray().map((row) => {
      const obj = {};
      for (const k of result.schema.fields.map((f) => f.name)) {
        const v = row[k];
        obj[k] = typeof v === 'bigint' ? v.toString() : v;
      }
      return obj;
    });
    const columns = result.schema.fields.map((f) => f.name);
    return { columns, rows };
  } finally {
    await conn.close();
  }
}
