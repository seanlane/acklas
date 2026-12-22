// src/pages/Territory.jsx
import React, { useMemo, useState, useEffect } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { useGeojson } from '../hooks/useGeojson';
import { useColoPoints } from '../hooks/useColoPoints';
import { useTerritoryCenters } from '../hooks/useTerritoryCenters';
import config from '../config';
import { normalizeTimeFilter, resolveViewState } from '../viewState';
import { formatRelative } from '../relativeTime';
import { factionVar } from '../faction';
import { readStoredName } from '../claimName';
import { canonicalTerritory, engineTerritory } from '../territoryAliases';
import FactionMark from '../components/FactionMark';
import EntityFeed from '../components/EntityFeed';
import ViewSeg, { WINDOW_OPTIONS } from '../components/ViewSeg';
import { usePageBar } from '../components/Layout';
import SubjectMap from '../components/SubjectMap';
import MapErrorBoundary from '../components/MapErrorBoundary';
import TerritoryFacts from '../components/TerritoryFacts';
import { parentCountryFromId } from '../territoryBrowse';

export { normalizeTimeFilter };

const TIME_LABELS = Object.fromEntries(WINDOW_OPTIONS);

/** Territory remount key: identity + geometry only (claim polls must not remount). */
export function territoryGeoJsonKey(territoryType, territory, geometryVersion) {
  return `${territoryType}:${territory}:${geometryVersion}`;
}

export function territoryScoresUrl(apiBaseUrl, ttype, territoryId, time) {
  const base = String(apiBaseUrl || '').replace(/\/+$/, '');
  const idSeg = encodeURIComponent(territoryId);
  const qs = new URLSearchParams({ time });
  return `${base}/territory/${encodeURIComponent(ttype)}/${idSeg}/scores?${qs}`;
}

/**
 * Infer the geo dimension from the territory id's shape. Doubles as the API `ttype` and as the
 * geojson property key, which are the same three names.
 *
 * The length rule holds for every id the producers emit (`US`, `SLC`, `US-CA`) but not for the
 * region asset's `EH` entry, which lands on 'country'.
 */
export function territoryDimension(territory) {
  if (!territory) return 'colo';
  if (territory.length === 2) return 'country';
  if (territory.length === 3) return 'colo';
  return 'region';
}

/** h1 shows the territory code; the subtitle names it (mockup `US-VA` + `Virginia · region of …`). */
function titleBits(territory, territoryType, props) {
  if (!props) return { subtitle: null, wiki: null };
  const wiki = props.wikidata
    ? `https://www.wikidata.org/wiki/${props.wikidata}`
    : null;
  if (territoryType === 'colo') {
    return { subtitle: props.name ? `${props.name} · colo` : 'colo', wiki: null };
  }
  if (territoryType === 'country') {
    return { subtitle: props.primary_name || null, wiki };
  }
  if (territoryType === 'region') {
    const parent = props.country_primary_name;
    const name = props.primary_name;
    const subtitle = [name, parent ? `region of ${parent}` : 'region']
      .filter(Boolean)
      .join(' · ');
    return { subtitle, wiki };
  }
  return { subtitle: null, wiki: null };
}

/**
 * The subject map, or a note when the territory has no polygon. With a parent country the map still
 * frames roughly where the territory is; without one the panel is dropped entirely, because a
 * SubjectMap with no subject reads and writes the /faction holdings view state.
 */
function MapPanel({ territory, unmappable, parentCountry, overlay }) {
  if (unmappable && !parentCountry) {
    return (
      <p className="muted" data-testid="no-boundary-note" style={{ padding: 10 }}>
        No boundary data for {territory}, so there is no map to draw.
      </p>
    );
  }
  return (
    <>
      <div
        className="map"
        role="application"
        aria-label={
          unmappable
            ? `Map of ${parentCountry}, which contains ${territory}`
            : `Map of territory ${territory}`
        }
      >
        <MapErrorBoundary>
          <SubjectMap overlay={overlay} />
        </MapErrorBoundary>
      </div>
      {unmappable ? (
        <p
          className="muted"
          data-testid="no-boundary-note"
          style={{ padding: '6px 10px', margin: 0 }}
        >
          No boundary data for {territory}; showing {parentCountry}.
        </p>
      ) : null}
    </>
  );
}

const TerritoryWithData = ({ territory }) => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { time: timeFilter } = resolveViewState({
    searchParams,
    path: '/territory',
  });
  const territoryType = territoryDimension(territory);
  /* Producers still emit retired codes (see territoryAliases.js), so the polygon and the scores can
     live under two different spellings of the same territory. Both spellings work as a URL id. */
  const geometryId = canonicalTerritory(territoryType, territory);
  const scoresId = engineTerritory(territoryType, territory);
  const tilesOn = Boolean(config.territoryTilesUrl);
  const {
    data: selectedGeoJSON,
    error: geoError,
    ready: geoReady,
  } = useGeojson(territoryType, { enabled: !tilesOn });
  const coloPoints = useColoPoints({ enabled: tilesOn });
  const territoryCenters = useTerritoryCenters({ enabled: tilesOn });

  const [scoreState, setScoreState] = useState({
    rows: [],
    total_ip_count: 0,
    truncated: false,
    loading: true,
    error: null,
  });

  useEffect(() => {
    if (searchParams.get('time') !== timeFilter) {
      const next = new URLSearchParams(searchParams);
      next.set('time', timeFilter);
      setSearchParams(next, { replace: true });
    }
  }, [timeFilter, searchParams, setSearchParams]);

  useEffect(() => {
    if (!config.apiBaseUrl) {
      setScoreState((prev) => ({
        ...prev,
        loading: false,
        error: 'VITE_API_BASE_URL is not configured',
      }));
      return undefined;
    }
    const controller = new AbortController();
    let cancelled = false;
    const fetchScores = async () => {
      setScoreState((prev) => ({ ...prev, loading: true, error: null }));
      try {
        const url = territoryScoresUrl(
          config.apiBaseUrl,
          territoryType,
          scoresId,
          timeFilter,
        );
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(`scores HTTP ${response.status}`);
        }
        const data = await response.json();
        if (cancelled) return;
        setScoreState({
          rows: data.rows || [],
          total_ip_count: data.total_ip_count ?? 0,
          truncated: Boolean(data.truncated),
          loading: false,
          error: null,
        });
      } catch (err) {
        if (cancelled || err?.name === 'AbortError') return;
        setScoreState((prev) => ({
          ...prev,
          loading: false,
          error: err?.message || 'Failed to load scores',
        }));
      }
    };
    fetchScores();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [scoresId, territoryType, timeFilter]);

  const handleFilterChange = (value) => {
    const newParams = new URLSearchParams(searchParams);
    newParams.set('time', normalizeTimeFilter(value));
    setSearchParams(newParams);
  };

  const territoryFeature = useMemo(() => {
    const features = selectedGeoJSON?.features || [];
    return features.find((f) => f.properties?.[territoryType] === geometryId) || null;
  }, [selectedGeoJSON, territoryType, geometryId]);

  const coloPointFeature = useMemo(() => {
    if (!tilesOn || territoryType !== 'colo') return null;
    const features = coloPoints.data?.features || [];
    return features.find((f) => f.properties?.colo === geometryId) || null;
  }, [tilesOn, territoryType, coloPoints.data, geometryId]);

  const identityReady = tilesOn
    ? territoryType === 'colo'
      ? coloPoints.ready
      : territoryCenters.ready
    : geoReady;
  const identityError = tilesOn
    ? territoryType === 'colo'
      ? coloPoints.error
      : territoryCenters.error
    : geoError;
  const knownIdentity = tilesOn
    ? territoryType === 'colo'
      ? Boolean(coloPointFeature)
      : Boolean(
          territoryCenters.data &&
            Object.prototype.hasOwnProperty.call(territoryCenters.data, geometryId),
        )
    : Boolean(territoryFeature);

  const territoryProperties = tilesOn
    ? coloPointFeature?.properties ?? null
    : territoryFeature?.properties ?? null;
  const { subtitle, wiki } = titleBits(territory, territoryType, territoryProperties);
  /* Scored territories can be missing from the asset, so fall
     back to the id prefix rather than dropping the crumb with the polygon. */
  const parentCountry =
    territoryType === 'region'
      ? territoryProperties?.country || parentCountryFromId(geometryId)
      : territoryType === 'colo'
        ? territoryProperties?.country || null
        : null;
  /* MVT mode has no grain GeoJSON, so polygon-gap notes stay on the GeoJSON path. */
  const unmappable = !tilesOn && geoReady && !territoryFeature;

  const [youName] = useState(readStoredName);
  const holder = scoreState.rows[0] || null;
  const holderBorder = holder
    ? `6px solid var(${factionVar(holder.name)})`
    : '6px solid transparent';

  /* Without a polygon there is nothing to frame, so borrow the parent country's. */
  const overlay = useMemo(
    () =>
      unmappable
        ? {
            subject: parentCountry ? { ttype: 'country', id: parentCountry } : undefined,
            ownerName: holder?.name,
            meColos: [],
          }
        : {
            subject: { ttype: territoryType, id: geometryId },
            ownerName: holder?.name,
            meColos: territoryType === 'colo' ? [territory] : [],
          },
    [unmappable, parentCountry, territoryType, territory, geometryId, holder?.name],
  );

  const pageBar = useMemo(
    () => (
      <>
        <div className="crumb">
          <Link to="/">World</Link>
          {' › '}
          {parentCountry ? (
            <>
              <Link to={`/territory?${new URLSearchParams({ id: parentCountry, time: timeFilter })}`}>
                {parentCountry}
              </Link>
              {' › '}
            </>
          ) : null}
        </div>
        <div className="ident">
          <h1 style={{ borderLeft: holderBorder, paddingLeft: 8 }}>
            {territory}
            {subtitle ? (
              <small>{wiki ? <a href={wiki}>{subtitle}</a> : subtitle}</small>
            ) : null}
          </h1>
        </div>
        <ViewSeg
          label="Window"
          value={timeFilter}
          options={WINDOW_OPTIONS}
          onChange={handleFilterChange}
        />
        <div className="url">
          /territory?id=<b>{territory}</b>&amp;time=<b>{timeFilter}</b>
        </div>
      </>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [territory, timeFilter, searchParams, subtitle, wiki, holderBorder, parentCountry],
  );
  usePageBar(pageBar);

  const total = scoreState.total_ip_count || 0;
  const vsSecond =
    scoreState.rows.length >= 2
      ? scoreState.rows[0].count - scoreState.rows[1].count
      : null;

  if (identityError) {
    return (
      <div className="territory-page">
        <p className="err" style={{ padding: 10 }}>
          Could not load territory boundaries. Please try again.
        </p>
      </div>
    );
  }

  if (!identityReady) {
    return (
      <div className="territory-page">
        <p className="muted" style={{ padding: 10 }}>
          Loading territory map…
        </p>
      </div>
    );
  }

  /* Unknown only when neither the asset nor the engine knows the id. A missing polygon alone is an
     asset gap, and the scores below are still real. The API answers 200 with an empty rows array for
     a nonexistent id, so status codes cannot make this call. */
  const scoresSettled = !scoreState.loading && !scoreState.error;
  if (!knownIdentity && scoresSettled && scoreState.rows.length === 0) {
    return (
      <div className="territory-page">
        <p className="muted" style={{ padding: 10 }}>
          Unknown or unavailable territory.
        </p>
      </div>
    );
  }

  return (
    <div className="territory-page">
      <style>{`
        .territory-page .stats{grid-template-columns:repeat(3,1fr)}
        .territory-page .stats.with-margin{grid-template-columns:repeat(4,1fr)}
        .territory-page .grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr)}
        .territory-page .col{min-width:0}
        .territory-page .col.r{border-left:1.5px solid var(--rule)}
        .territory-page .map{height:320px;position:relative;background:var(--water);border-bottom:1.5px solid var(--rule)}
        .territory-page .territory-facts-grid{margin:0;padding:0 10px 10px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 16px;font-size:13px}
        .territory-page .territory-facts-grid dt{margin:0;color:var(--muted);font-size:11px;text-transform:uppercase;letter-spacing:.04em}
        .territory-page .territory-facts-grid dd{margin:2px 0 0;font-weight:600}
        .territory-page .territory-facts-flag{grid-column:1/-1}
        @media (max-width:820px){
          .territory-page .stats,.territory-page .stats.with-margin{grid-template-columns:repeat(3,1fr)}
          .territory-page .grid{grid-template-columns:1fr}
          .territory-page .col.r{border-left:0}
          .territory-page .map{height:240px}
        }
      `}</style>

      <div className={`stats${vsSecond != null ? ' with-margin' : ''}`}>
        <div>
          <span className="l">Held by</span>
          <span className="v">{holder ? holder.name : 'unclaimed'}</span>
        </div>
        <div>
          <span className="l">Unique IPs · {TIME_LABELS[timeFilter] || timeFilter}</span>
          <span className="v">{total}</span>
        </div>
        <div>
          <span className="l">
            {scoreState.rows.length === 1 ? 'Faction' : 'Factions'}
          </span>
          <span className="v">
            {scoreState.rows.length}{' '}
            <small>
              {scoreState.truncated
                ? 'shown'
                : scoreState.rows.length === 1
                  ? 'faction'
                  : 'factions'}
            </small>
          </span>
        </div>
        {vsSecond != null ? (
          <div>
            <span className="l">vs #2</span>
            <span className="v">
              {vsSecond >= 0 ? '+' : ''}
              {vsSecond} <small>IPs</small>
            </span>
          </div>
        ) : null}
      </div>

      {scoreState.truncated && (
        <p className="warn" data-testid="truncation-warning">
          Showing the top {scoreState.rows.length} factions; more competitors exist in this
          territory.
        </p>
      )}
      {scoreState.error && (
        <p className="err" data-testid="scores-error">
          {scoreState.error}
          {scoreState.rows.length > 0 ? ' (showing last good results)' : ''}
        </p>
      )}
      {scoreState.loading && scoreState.rows.length === 0 && (
        <p className="muted">Loading scores…</p>
      )}

      <div className="grid">
        <div className="col">
          <MapPanel
            territory={territory}
            unmappable={unmappable}
            parentCountry={parentCountry}
            overlay={overlay}
          />
        </div>
        <div className="col r">
          <TerritoryFacts territoryId={geometryId} territoryType={territoryType} />
          <section className="panel">
            <h2>
              Standings{' '}
              <span>
                {(TIME_LABELS[timeFilter] || timeFilter).toLowerCase()} · unique IPs in{' '}
                {territory}
              </span>
            </h2>
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>Name</th>
                  <th className="n">IPs</th>
                  <th>Share</th>
                  <th className="n">vs holder</th>
                  <th className="n">Last</th>
                </tr>
              </thead>
              <tbody>
                {scoreState.rows.map((row) => {
                  const share =
                    total > 0 ? Math.round((row.count / total) * 100) : 0;
                  const vsHolder = holder ? row.count - holder.count : 0;
                  const fv = factionVar(row.name);
                  return (
                    <tr
                      key={`${row.rank}-${row.name}`}
                      className={row.name === youName ? 'me' : undefined}
                    >
                      <td>{row.rank}</td>
                      <td>
                        <FactionMark name={row.name} size="md" />
                        <Link
                          to={`/faction?${new URLSearchParams({
                            name: row.name,
                            time: timeFilter,
                          })}`}
                        >
                          {row.name}
                        </Link>
                      </td>
                      <td className="n">{row.count}</td>
                      <td>
                        <span
                          className="bar"
                          style={{ width: `${share}px`, background: `var(${fv})` }}
                        />{' '}
                        {share}%
                      </td>
                      <td className="n">
                        {row === holder
                          ? 'holder'
                          : vsHolder > 0
                            ? `+${vsHolder}`
                            : vsHolder}
                      </td>
                      <td className="n">{formatRelative(row.max_time_ms)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
          <EntityFeed
            territoryId={scoresId}
            time={timeFilter}
            caption={territory}
          />
        </div>
      </div>
    </div>
  );
};

const TerritoryEmpty = () => {
  const emptyBar = useMemo(
    () => (
      <div className="ident">
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0 }}>Territory</h1>
      </div>
    ),
    [],
  );
  usePageBar(emptyBar);
  return (
    <p className="muted" style={{ padding: 10 }}>
      No territory specified.
    </p>
  );
};

const Territory = () => {
  const query = new URLSearchParams(useLocation().search);
  const territory = query.get('id');
  if (!territory) return <TerritoryEmpty />;
  return <TerritoryWithData territory={territory} />;
};

export default Territory;
