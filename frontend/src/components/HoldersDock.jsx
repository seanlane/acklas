/** Dock stats + holders board + recent feed for the chart. */

import React from 'react';
import { Link } from 'react-router-dom';
import ChartFeed from './ChartFeed';
import FactionMark from './FactionMark';

const TIME_CAPTION = {
  hourly: 'hour',
  daily: 'day',
  weekly: 'week',
  monthly: 'month',
  'all-time': 'all-time',
};

const GRAIN_CAPTION = {
  country: 'country',
  region: 'region',
  colo: 'colo',
  atlas: 'atlas',
};

export function computeDockStats(rows) {
  const list = rows ?? [];
  let ips = 0;
  const held = new Set();
  for (const row of list) {
    ips += Number(row.ip_count) || 0;
    String(row.territories || '')
      .split(',')
      .forEach((code) => {
        if (code) held.add(code);
      });
  }
  return {
    ips,
    held: held.size,
    factions: list.length,
  };
}

/** Holders subtitle: grain × window only (IPs live in the table). */
export function holdersCaption(geo, time) {
  const g = GRAIN_CAPTION[geo] || geo;
  const t = TIME_CAPTION[time] || time;
  return `${g} · ${t}`;
}

export default function HoldersDock({ rows, geo, time }) {
  const list = rows ?? [];
  const stats = computeDockStats(list);
  const caption = holdersCaption(geo, time);

  return (
    <aside className="dock">
      <div className="stats" data-testid="dock-stats">
        <div>
          <span className="l">Territories Held</span>
          <span className="v">{stats.held.toLocaleString()}</span>
        </div>
        <div>
          <span className="l">IPs in Held</span>
          <span className="v">{stats.ips.toLocaleString()}</span>
        </div>
        <div>
          <span className="l">{stats.factions === 1 ? 'Faction' : 'Factions'}</span>
          <span className="v">{stats.factions.toLocaleString()}</span>
        </div>
      </div>
      <section className="panel">
        <h2>
          Holders <span>{caption}</span>
        </h2>
        <table data-testid="holders">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th className="n">Held</th>
              <th className="n">IPs</th>
            </tr>
          </thead>
          <tbody>
            {list.map((row, i) => (
              <tr key={row.name}>
                <td>{i + 1}</td>
                <td>
                  <span className="faction-cell">
                    <FactionMark name={row.name} size="md" />
                    <Link
                      className="faction-name"
                      title={row.name}
                      to={`/faction?name=${encodeURIComponent(row.name)}&time=${time}`}
                    >
                      {row.name}
                    </Link>
                  </span>
                </td>
                <td className="n">{row.score}</td>
                <td className="n">{Number(row.ip_count || 0).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <ChartFeed rows={list} geo={geo} time={time} />
    </aside>
  );
}
