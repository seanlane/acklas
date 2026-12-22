/** Dock feed: METAR/NOTAM-style claim + flip + reroute lines. */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  accumulateFlips,
  claimFeedItems,
  eventFeedItems,
  mergeClaimOverlay,
  mergeFeed,
} from '../chartFeed';
import { feedItemMatchesFlash, flashingTerritoryIds } from '../feedFlashSync';
import { useLiveFeed } from '../hooks/useLiveFeed';
import { useSnapshot } from '../SnapshotContext';
import { FeedRow, feedRowPlaceKey } from './FeedLines';

/**
 * @param {{ rows: Array, geo: string, time: string }} props
 */
export default function ChartFeed({ rows, geo, time }) {
  const {
    schemaVersion,
    generatedAtMs,
    flashIds,
    flashKind,
  } = useSnapshot();
  const { recents: feedRecents, events: feedEvents, liveClaims } = useLiveFeed();
  const prevRef = useRef(null);
  /** @type {React.MutableRefObject<Record<string, Array>>} */
  const flipsRef = useRef({});
  const [localFlips, setLocalFlips] = useState([]);
  const useCdnEvents = schemaVersion >= 2;

  useEffect(() => {
    if (useCdnEvents) {
      setLocalFlips([]);
      return;
    }
    const next = accumulateFlips({
      prevRef,
      flipsRef,
      rows: rows ?? [],
      geo,
      time,
      time_ms: generatedAtMs || Date.now(),
    });
    setLocalFlips(next);
  }, [rows, geo, time, generatedAtMs, useCdnEvents]);

  const eventItems = useMemo(() => {
    if (useCdnEvents) return eventFeedItems(feedEvents, { geo, time });
    return localFlips;
  }, [useCdnEvents, feedEvents, localFlips, geo, time]);

  const items = useMemo(
    () => mergeFeed(claimFeedItems(mergeClaimOverlay(liveClaims, feedRecents), geo), eventItems),
    [liveClaims, feedRecents, geo, eventItems],
  );

  const flashingIds = useMemo(
    () => flashingTerritoryIds(flashIds, geo),
    [flashIds, geo],
  );

  return (
    <section className="panel" data-testid="chart-feed">
      <h2 className="feed-head">
        <span className="feed-title">Recent changes</span>
        <span className="feed-legend">
          <span className="feed-leg feed-leg--c">C</span>laim
          <span className="feed-leg-dot"> · </span>
          <span className="feed-leg feed-leg--f">F</span>lip
          <span className="feed-leg-dot"> · </span>
          <span className="feed-leg feed-leg--r">R</span>eroute
        </span>
      </h2>
      <div className="feed" role="log" aria-live="polite" aria-relevant="additions">
        {items.length === 0 ? (
          <div className="feed-empty">Waiting for changes…</div>
        ) : (
          items.map((item, i) => {
            const prev = items[i - 1];
            const sameBurst =
              prev && prev.time_ms === item.time_ms;
            const dimClock = Boolean(sameBurst);
            const dimPlace =
              sameBurst && feedRowPlaceKey(prev) === feedRowPlaceKey(item);
            const highlighted = feedItemMatchesFlash(
              item,
              flashingIds,
              flashKind,
            );
            return (
              <FeedRow
                key={item.key}
                item={item}
                time={time}
                dimClock={dimClock}
                dimPlace={dimPlace}
                highlighted={highlighted}
              />
            );
          })
        )}
      </div>
    </section>
  );
}
