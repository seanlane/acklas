import React, { useEffect, useMemo, useState } from 'react';
import config from '../config';

let countriesCache = null;
let countriesInflight = null;

function loadCountriesFacts(url) {
  if (countriesCache) return Promise.resolve(countriesCache);
  if (countriesInflight) return countriesInflight;
  countriesInflight = fetch(url)
    .then((res) => {
      if (!res.ok) throw new Error(`facts HTTP ${res.status}`);
      return res.json();
    })
    .then((data) => {
      countriesCache = data;
      countriesInflight = null;
      return data;
    })
    .catch((err) => {
      countriesInflight = null;
      throw err;
    });
  return countriesInflight;
}

/** Reset cached facts (tests). */
export function resetTerritoryFactsCache() {
  countriesCache = null;
  countriesInflight = null;
}

function formatPopulation(n) {
  if (n == null || Number.isNaN(n)) return null;
  return new Intl.NumberFormat('en-US').format(n);
}

function formatArea(km2) {
  if (km2 == null || Number.isNaN(km2)) return null;
  return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(km2)} km²`;
}

/**
 * Static territory facts (area, population, languages, flag) when a JSON asset is present.
 * Isolated from neighbors/scoring UI — props only.
 */
export default function TerritoryFacts({ territoryId, territoryType }) {
  const factsUrl = config.territoryFactsCountriesUrl;
  const [record, setRecord] = useState(null);
  const [ready, setReady] = useState(!factsUrl);

  useEffect(() => {
    if (!factsUrl || territoryType !== 'country' || !territoryId) {
      setRecord(null);
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    setReady(false);
    loadCountriesFacts(factsUrl)
      .then((payload) => {
        if (cancelled) return;
        const row = payload?.by_id?.[territoryId] ?? null;
        setRecord(row);
        setReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        setRecord(null);
        setReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [factsUrl, territoryId, territoryType]);

  const rows = useMemo(() => {
    if (!record) return [];
    const out = [];
    const area = formatArea(record.area_km2);
    if (area) out.push({ label: 'Area', value: area });
    const pop = formatPopulation(record.population);
    if (pop) out.push({ label: 'Population', value: pop });
    if (record.languages) out.push({ label: 'Languages', value: record.languages });
    return out;
  }, [record]);

  if (!ready || rows.length < 2) return null;

  return (
    <section className="panel territory-facts" data-testid="territory-facts">
      <h2>
        Facts <span>{territoryType}</span>
      </h2>
      <dl className="territory-facts-grid">
        {record.flag_url ? (
          <div className="territory-facts-flag">
            <dt>Flag</dt>
            <dd>
              <img src={record.flag_url} alt="" width={40} height={30} loading="lazy" />
            </dd>
          </div>
        ) : null}
        {rows.map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}