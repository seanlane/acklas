import React, { useEffect, useRef, useState } from 'react';
import {
  SAMPLE_QUERIES,
  createHistoryDuckDB,
  historyManifestUrl,
  registerHistoryViews,
  runHistorySQL,
} from '../historyDuckdb';
import './History.css';

function historyBaseFromEnv() {
  const raw = import.meta.env.VITE_HISTORY_BASE_URL;
  if (raw == null || String(raw).trim() === '') return '';
  return String(raw).trim().replace(/\/+$/, '');
}

/**
 * Lazy-loaded History shell: DuckDB-Wasm + public Parquet manifest.
 * Does not import duckdb until the page mounts with a configured base URL.
 */
export default function History() {
  const baseUrl = historyBaseFromEnv();
  const dbRef = useRef(null);
  const [status, setStatus] = useState(baseUrl ? 'loading' : 'unconfigured');
  const [error, setError] = useState('');
  const [manifest, setManifest] = useState(null);
  const [ready, setReady] = useState(false);
  const [sql, setSql] = useState(SAMPLE_QUERIES.claimsByColo);
  const [result, setResult] = useState(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (!baseUrl) return undefined;
    let cancelled = false;

    (async () => {
      try {
        setStatus('loading');
        setError('');
        const res = await fetch(historyManifestUrl(baseUrl), { credentials: 'omit' });
        if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
        const man = await res.json();
        if (cancelled) return;
        setManifest(man);

        const { db } = await createHistoryDuckDB();
        if (cancelled) {
          await db.terminate();
          return;
        }
        dbRef.current = db;
        const registered = await registerHistoryViews(db, baseUrl, man);
        if (cancelled) {
          await db.terminate();
          dbRef.current = null;
          return;
        }
        setReady(true);
        setStatus(
          `ready · claims files ${registered.claimsFiles} · flips files ${registered.flipsFiles}`,
        );
      } catch (err) {
        if (cancelled) return;
        setError(err?.message || String(err));
        setStatus('error');
      }
    })();

    return () => {
      cancelled = true;
      const db = dbRef.current;
      dbRef.current = null;
      if (db) db.terminate().catch(() => {});
    };
  }, [baseUrl]);

  async function onRun(e) {
    e?.preventDefault?.();
    const db = dbRef.current;
    if (!db || !sql.trim()) return;
    setRunning(true);
    setError('');
    try {
      const out = await runHistorySQL(db, sql);
      setResult(out);
    } catch (err) {
      setError(err?.message || String(err));
      setResult(null);
    } finally {
      setRunning(false);
    }
  }

  return (
    <main className="history-sheet" data-testid="history-sheet">
      <header className="history-hero">
        <h1>History</h1>
        <p>
          Browser DuckDB-Wasm over public claim/flip Parquet. Lazy-loaded — not on the chart
          bundle.
        </p>
      </header>

      {!baseUrl ? (
        <section className="history-panel" data-testid="history-unconfigured">
          <p>
            Set <code>VITE_HISTORY_BASE_URL</code> to the public history origin.
            Until the public bucket exists, this page stays idle.
          </p>
        </section>
      ) : (
        <>
          <section className="history-panel">
            <div className="history-meta">
              <span data-testid="history-status">{status}</span>
              {manifest?.updated_at_ms != null && (
                <span>manifest updated_at_ms={manifest.updated_at_ms}</span>
              )}
            </div>
            {error ? (
              <p className="history-error" data-testid="history-error" role="alert">
                {error}
              </p>
            ) : null}
          </section>

          <section className="history-panel">
            <div className="history-presets">
              <button
                type="button"
                disabled={!ready}
                onClick={() => setSql(SAMPLE_QUERIES.claimsByColo)}
              >
                Claims by colo
              </button>
              <button
                type="button"
                disabled={!ready}
                onClick={() => setSql(SAMPLE_QUERIES.flipsByFaction)}
              >
                Flips by faction
              </button>
            </div>
            <form onSubmit={onRun}>
              <label className="history-sql-label" htmlFor="history-sql">
                SQL
              </label>
              <textarea
                id="history-sql"
                data-testid="history-sql"
                value={sql}
                onChange={(ev) => setSql(ev.target.value)}
                rows={8}
                spellCheck={false}
                disabled={!ready}
              />
              <button type="submit" disabled={!ready || running} data-testid="history-run">
                {running ? 'Running…' : 'Run'}
              </button>
            </form>
          </section>

          {result ? (
            <section className="history-panel" data-testid="history-result">
              <div className="history-table-wrap">
                <table>
                  <thead>
                    <tr>
                      {result.columns.map((c) => (
                        <th key={c}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.slice(0, 100).map((row, i) => (
                      <tr key={i}>
                        {result.columns.map((c) => (
                          <td key={c}>{row[c] == null ? '' : String(row[c])}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="history-footnote">
                Showing {Math.min(result.rows.length, 100)} of {result.rows.length} rows.
              </p>
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}
