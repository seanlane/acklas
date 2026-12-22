// src/pages/Faction.jsx
import React, { useMemo, useState, useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import config from '../config';
import { normalizeGeo, normalizeTimeFilter, resolveViewState } from '../viewState';
import { formatRelative } from '../relativeTime';
import { isContestedHold, sortHoldingsByMargin } from '../chartFeed';
import FactionMark from '../components/FactionMark';
import EntityFeed from '../components/EntityFeed';
import ViewSeg, { GRAIN_OPTIONS, WINDOW_OPTIONS } from '../components/ViewSeg';
import { usePageBar } from '../components/Layout';
import SubjectMap from '../components/SubjectMap';
import MapErrorBoundary from '../components/MapErrorBoundary';
import { synthesizeAtlasRankRows } from '../atlasCountries';

export { normalizeTimeFilter };

export function factionRanksUrl(apiBaseUrl, name, time) {
  const base = String(apiBaseUrl || '').replace(/\/+$/, '');
  const qs = new URLSearchParams({ name, time });
  return `${base}/faction/ranks?${qs}`;
}

function formatMargin(row) {
  if (typeof row.margin !== 'number') return '—';
  if (row.rank === 1) {
    const sign = row.margin >= 0 ? '+' : '';
    return `${sign}${row.margin}`;
  }
  return `lost ${row.margin}`;
}

function RankTable({ title, rows, timeFilter }) {
  const sorted = sortHoldingsByMargin(rows);
  return (
    <section className="panel">
      <h2>
        {title}{' '}
        <span>
          {rows.length}
          {rows.some((r) => typeof r.margin === 'number')
            ? ' · sorted by margin, thinnest first'
            : ''}
        </span>
      </h2>
      <table>
        <thead>
          <tr>
            <th>Territory</th>
            <th className="n">IPs</th>
            <th>Share</th>
            <th className="n">Margin</th>
            <th>Challenger</th>
            <th className="n">#</th>
            <th className="n">Last</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((row) => {
            const total = Number(row.territory_ip_count) || 0;
            const share = total > 0 ? Math.round((row.count / total) * 100) : 0;
            const contested = isContestedHold(row);
            return (
              <tr key={`${row.ttype}-${row.territory}`}>
                <td>
                  <Link
                    to={`/territory?${new URLSearchParams({
                      id: row.territory,
                      time: timeFilter,
                    })}`}
                  >
                    {row.territory}
                  </Link>
                  {contested ? (
                    <span className="ct" title="Contested · margin under 5%">
                      CT
                    </span>
                  ) : null}
                </td>
                <td className="n">{row.count}</td>
                <td>
                  {total > 0 ? (
                    <>
                      <span
                        className="bar"
                        style={{
                          width: `${share}px`,
                          background: 'var(--me)',
                        }}
                      />{' '}
                      {share}%
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className={`n${contested ? ' thin' : ''}`}>{formatMargin(row)}</td>
                <td>
                  {row.challenger ? (
                    <>
                      <FactionMark name={row.challenger} size="md" />
                      <Link
                        to={`/faction?${new URLSearchParams({
                          name: row.challenger,
                          time: timeFilter,
                        })}`}
                      >
                        {row.challenger}
                      </Link>
                      {row.rank !== 1 ? ' holds' : ''}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="n">{row.rank}</td>
                <td className="n">{formatRelative(row.max_time_ms)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

const FactionWithData = ({ name }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { geo: grain, time: timeFilter } = resolveViewState({
    searchParams,
    path: '/faction',
  });
  const [rankState, setRankState] = useState({
    rows: [],
    totals_by_type: { colo: 0, region: 0, country: 0 },
    truncated: false,
    loading: true,
    error: null,
  });

  useEffect(() => {
    const timeMismatch = searchParams.get('time') !== timeFilter;
    const geoMismatch = searchParams.get('geo') !== grain;
    if (timeMismatch || geoMismatch) {
      const next = new URLSearchParams(searchParams);
      next.set('time', timeFilter);
      next.set('geo', grain);
      setSearchParams(next, { replace: true });
    }
  }, [timeFilter, grain, searchParams, setSearchParams]);

  useEffect(() => {
    if (!config.apiBaseUrl) {
      setRankState((prev) => ({
        ...prev,
        loading: false,
        error: 'VITE_API_BASE_URL is not configured',
      }));
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    const fetchRanks = async () => {
      setRankState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const url = factionRanksUrl(config.apiBaseUrl, name, timeFilter);
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`ranks HTTP ${response.status}`);
        }
        const data = await response.json();
        if (cancelled) return;
        setRankState({
          rows: data.rows || [],
          totals_by_type: data.totals_by_type || { colo: 0, region: 0, country: 0 },
          truncated: Boolean(data.truncated),
          loading: false,
          error: null,
        });
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return;
        setRankState((prev) => ({
          ...prev,
          loading: false,
          error: err?.message || 'Failed to load ranks',
        }));
      }
    };
    fetchRanks();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [name, timeFilter]);

  const handleTimeChange = (value) => {
    const newParams = new URLSearchParams(searchParams);
    newParams.set('time', normalizeTimeFilter(value));
    newParams.set('geo', grain);
    setSearchParams(newParams);
  };

  const handleGrainChange = (value) => {
    const newParams = new URLSearchParams(searchParams);
    newParams.set('geo', normalizeGeo(value));
    newParams.set('time', timeFilter);
    setSearchParams(newParams);
  };

  const countryRanks = useMemo(
    () => rankState.rows.filter((r) => r.ttype === 'country'),
    [rankState.rows],
  );
  const regionRanks = useMemo(
    () => rankState.rows.filter((r) => r.ttype === 'region'),
    [rankState.rows],
  );
  const coloRanks = useMemo(
    () => rankState.rows.filter((r) => r.ttype === 'colo'),
    [rankState.rows],
  );
  const atlasRanks = useMemo(
    () => synthesizeAtlasRankRows([...countryRanks, ...regionRanks]),
    [countryRanks, regionRanks],
  );
  const atlasIpTotal = useMemo(
    () => atlasRanks.reduce((sum, r) => sum + (Number(r.count) || 0), 0),
    [atlasRanks],
  );

  const overlay = useMemo(() => {
    const meCountries = countryRanks
      .filter((r) => r.rank === 1)
      .map((r) => r.territory);
    const meRegions = regionRanks
      .filter((r) => r.rank === 1)
      .map((r) => r.territory);
    const meColos = coloRanks.filter((r) => r.rank === 1).map((r) => r.territory);
    const meAtlas = atlasRanks.filter((r) => r.rank === 1).map((r) => r.territory);
    return { grain, ownerName: name, meCountries, meRegions, meColos, meAtlas };
  }, [grain, name, countryRanks, regionRanks, coloRanks, atlasRanks]);

  const lastMs = useMemo(() => {
    let max = 0;
    for (const r of rankState.rows) {
      if (typeof r.max_time_ms === 'number' && r.max_time_ms > max) max = r.max_time_ms;
    }
    return max || null;
  }, [rankState.rows]);

  const totals = rankState.totals_by_type;

  const pageBar = useMemo(
    () => (
      <>
        <div className="ident ident--brand">
          <FactionMark name={name} size="xl" />
          <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, lineHeight: 1 }}>{name}</h1>
        </div>
        <ViewSeg
          label="Grain"
          value={grain}
          options={GRAIN_OPTIONS}
          onChange={handleGrainChange}
        />
        <ViewSeg
          label="Window"
          value={timeFilter}
          options={WINDOW_OPTIONS}
          onChange={handleTimeChange}
        />
        <div className="url" style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>
          /faction?name=<b>{name}</b>&amp;geo=<b>{grain}</b>&amp;time=<b>{timeFilter}</b>
        </div>
      </>
    ),
    // handlers close over searchParams — include grain + timeFilter + name
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [name, grain, timeFilter, searchParams],
  );
  usePageBar(pageBar);

  return (
    <div className="faction-page">
      <style>{`
        .faction-page .stats{grid-template-columns:repeat(4,1fr)}
        .faction-page .stats.with-last{grid-template-columns:repeat(5,1fr)}
        .faction-page .map{height:320px;position:relative;background:var(--water);border-bottom:1.5px solid var(--rule)}
        /* 2×2: four nowrap rank tables cannot share one row without colliding. */
        .faction-page .tables{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
        .faction-page .tables .panel{min-width:0;overflow-x:auto;border-right:1.5px solid var(--rule)}
        .faction-page .tables .panel:nth-child(2n){border-right:0}
        .faction-page .tables .panel:nth-child(n+3){border-top:0}
        @media (max-width:820px){
          .faction-page .stats{grid-template-columns:repeat(4,minmax(0,1fr))}
          .faction-page .stats.with-last{grid-template-columns:repeat(5,minmax(0,1fr))}
          .faction-page .stats > div{padding:6px 5px 5px}
          .faction-page .stats .l{font-size:9px}
          .faction-page .stats .v{font-size:15px}
          .faction-page .tables{grid-template-columns:1fr}
          .faction-page .tables .panel{border-right:0}
          .faction-page .map{height:240px}
        }
      `}</style>

      <div
        className={`stats${lastMs != null ? ' with-last' : ''}`}
        data-testid="dimension-totals"
      >
        <div>
          <span className="l">Atlas IPs</span>
          <span className="v">{atlasIpTotal}</span>
        </div>
        <div>
          <span className="l">Country IPs</span>
          <span className="v">{totals.country}</span>
        </div>
        <div>
          <span className="l">Region IPs</span>
          <span className="v">{totals.region}</span>
        </div>
        <div>
          <span className="l">Colo IPs</span>
          <span className="v">{totals.colo}</span>
        </div>
        {lastMs != null ? (
          <div>
            <span className="l">Last</span>
            <span className="v">{formatRelative(lastMs)}</span>
          </div>
        ) : null}
      </div>

      {rankState.truncated && (
        <p className="warn" data-testid="truncation-warning">
          Showing {rankState.rows.length} placements; more territories exist for this faction.
        </p>
      )}
      {rankState.error && (
        <p className="err" data-testid="ranks-error">
          {rankState.error}
          {rankState.rows.length > 0 ? ' (showing last good results)' : ''}
        </p>
      )}
      {rankState.loading && rankState.rows.length === 0 && (
        <p className="muted">Loading ranks…</p>
      )}

      <div className="map" role="application" aria-label={`Map of ${name}'s holdings`}>
        <MapErrorBoundary>
          <SubjectMap overlay={overlay} />
        </MapErrorBoundary>
      </div>
      <div className="tables">
        <RankTable title="Atlas" rows={atlasRanks} timeFilter={timeFilter} />
        <RankTable title="Colos" rows={coloRanks} timeFilter={timeFilter} />
        <RankTable title="Countries" rows={countryRanks} timeFilter={timeFilter} />
        <RankTable title="Regions" rows={regionRanks} timeFilter={timeFilter} />
      </div>
      <EntityFeed name={name} time={timeFilter} caption={`involving ${name}`} />
    </div>
  );
};

const FactionEmpty = () => {
  const emptyBar = useMemo(
    () => (
      <div className="ident">
        <span className="sw" style={{ width: 14, height: 14, background: 'var(--me)' }} />
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>Faction</h1>
      </div>
    ),
    [],
  );
  usePageBar(emptyBar);
  return <p className="muted" style={{ padding: 10 }}>No name specified.</p>;
};

const Faction = () => {
  const query = new URLSearchParams(useLocation().search);
  const name = query.get('name');
  if (!name) return <FactionEmpty />;
  return <FactionWithData name={name} />;
};

export default Faction;
