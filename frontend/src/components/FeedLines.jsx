/** Shared Recent-feed row rendering (chart dock + entity pages). */

import React from 'react';
import { Link } from 'react-router-dom';
import {
  FLIP_ARROW,
  claimPlaceTokens,
  formatFeedClock,
  formatFeedIp,
  formatFeedTimestamp,
} from '../chartFeed';
import FactionMark from './FactionMark';

function FeedClock({ timeMs, dimmed }) {
  const clock = formatFeedClock(timeMs);
  const full = formatFeedTimestamp(timeMs);
  return (
    <span className={`t${dimmed ? ' t--dim' : ''}`} title={full || undefined}>
      {clock}
    </span>
  );
}

/** FactionMark + name, same kit chrome as the holders board. */
export function FactionName({ name, time, muted = false }) {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const to = `/faction?${new URLSearchParams({ name: raw, time: time || 'monthly' })}`;
  return (
    <Link
      className={`feed-faction-cell${muted ? ' feed-faction-cell--muted' : ''}`}
      to={to}
      title={raw}
    >
      <FactionMark name={raw} size="md" className="feed-faction-mark" />
      <span className="feed-faction-name">{raw}</span>
    </Link>
  );
}

/** Old ▶ new, each name with its kit mark. */
export function FlipTransfer({ from, to, time }) {
  const toRaw = String(to || '').trim();
  if (!toRaw) return null;
  const fromRaw = String(from || '').trim();
  if (!fromRaw) return <FactionName name={toRaw} time={time} />;
  return (
    <span className="feed-transfer">
      <FactionName name={fromRaw} time={time} muted />
      <span className="feed-arrow" aria-hidden="true">
        {FLIP_ARROW}
      </span>
      <FactionName name={toRaw} time={time} />
    </span>
  );
}

export function FeedIp({ ip }) {
  const full = String(ip || '').trim();
  if (!full) return null;
  const compact = formatFeedIp(full);
  return (
    <span className="feed-ip" title={full}>
      {compact}
    </span>
  );
}

export function FeedPlaces({ codes, time, dimmed }) {
  const list = (codes || []).filter(Boolean);
  if (!list.length) return null;
  return (
    <span className={`feed-places${dimmed ? ' feed-places--dim' : ''}`}>
      {list.map((code, i) => (
        <React.Fragment key={code}>
          {i > 0 ? <span className="feed-sep"> · </span> : null}
          <Link to={`/territory?${new URLSearchParams({ id: code, time })}`}>
            {code}
          </Link>
        </React.Fragment>
      ))}
    </span>
  );
}

/** Stable place column for repeat-dim (same burst at one timestamp). */
export function feedRowPlaceKey(item) {
  if (!item) return '';
  if (item.kind === 'steal' || item.kind === 'take') {
    const places = item.ids?.length ? item.ids : [item.id];
    return places.join(',');
  }
  if (item.kind === 'reroute') {
    return `${item.from_colo || ''}\u2192${item.to_colo || ''}`;
  }
  return claimPlaceTokens(item).join(',');
}

function feedLineClass(highlighted) {
  return highlighted ? 'feed-line feed-line--flash' : 'feed-line';
}

export function FeedRow({ item, time, dimClock, dimPlace, highlighted = false }) {
  if (item.kind === 'steal' || item.kind === 'take') {
    const places = item.ids?.length ? item.ids : [item.id];
    return (
      <div
        className={feedLineClass(highlighted)}
        data-kind={item.kind}
        data-flash={highlighted ? 'flip' : undefined}
      >
        <FeedClock timeMs={item.time_ms} dimmed={dimClock} />
        <span className="feed-kw" aria-label="FLIP">
          F
        </span>
        <FeedPlaces codes={places} time={time} dimmed={dimPlace} />
        <FlipTransfer from={item.from} to={item.to} time={time} />
      </div>
    );
  }

  if (item.kind === 'reroute') {
    return (
      <div className={feedLineClass(highlighted)} data-kind="reroute">
        <FeedClock timeMs={item.time_ms} dimmed={dimClock} />
        <span className="feed-kw" aria-label="REROUTE">
          R
        </span>
        <span className={`feed-route${dimPlace ? ' feed-places--dim' : ''}`}>
          {item.from_colo}
          <span className="feed-arrow" aria-hidden="true">
            {FLIP_ARROW}
          </span>
          {item.to_colo}
        </span>
        <FactionName name={item.name} time={time} />
        <FeedIp ip={item.ip} />
      </div>
    );
  }

  return (
    <div className={feedLineClass(highlighted)} data-kind="claim">
      <FeedClock timeMs={item.time_ms} dimmed={dimClock} />
      <span className="feed-kw" aria-label="CLAIM">
        C
      </span>
      <FeedPlaces codes={claimPlaceTokens(item)} time={time} dimmed={dimPlace} />
      <FactionName name={item.name} time={time} />
      <FeedIp ip={item.ip} />
    </div>
  );
}
