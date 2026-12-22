// src/pages/Main.js
import React, { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import MapComponent from '../components/MapComponent';
import MapErrorBoundary from '../components/MapErrorBoundary';
import HoldersDock from '../components/HoldersDock';
import { useSnapshot } from '../SnapshotContext';
import { resolveViewState } from '../viewState';
import ViewSeg, { GRAIN_OPTIONS, WINDOW_OPTIONS } from '../components/ViewSeg';
import './Main.css';

const Main = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const { scores } = useSnapshot();
  const { geo, time, writeUrl } = resolveViewState({ searchParams, path: '/' });
  const filters = { geo, time };

  useEffect(() => {
    if (writeUrl) {
      setSearchParams({ geo, time }, { replace: true });
    }
  }, [writeUrl, geo, time, setSearchParams]);

  const applyView = (nextGeo, nextTime) => {
    const next = resolveViewState({
      searchParams: new URLSearchParams({ geo: nextGeo, time: nextTime }),
      path: '/',
    });
    setSearchParams({ geo: next.geo, time: next.time });
  };

  const rows = scores?.[filters.geo]?.[filters.time] ?? [];

  return (
    <div className="chart">
      <HoldersDock rows={rows} geo={filters.geo} time={filters.time} />
      <div className="mapwrap">
        <MapErrorBoundary>
          {/* Flight paths deferred; keep wiring off. */}
          <MapComponent
            unifiedScores={scores}
            filters={filters}
            flightPathsEnabled={false}
          />
        </MapErrorBoundary>
        <div className="grain" role="group" aria-label="Grain and window">
          <ViewSeg
            label="Grain"
            value={filters.geo}
            options={GRAIN_OPTIONS}
            onChange={(nextGeo) => applyView(nextGeo, filters.time)}
          />
          <ViewSeg
            label="Window"
            value={filters.time}
            options={WINDOW_OPTIONS}
            onChange={(nextTime) => applyView(filters.geo, nextTime)}
          />
        </div>
      </div>
    </div>
  );
};

export default Main;
