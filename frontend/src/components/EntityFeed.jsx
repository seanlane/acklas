/** Entity-page Recent feed: CDN/live events filtered to a name or territory. */

import React, { useMemo } from 'react';
import {
  claimFeedItems,
  eventFeedItems,
  feedItemInvolvesName,
  feedItemInvolvesTerritory,
  mergeClaimOverlay,
  mergeFeed,
} from '../chartFeed';
import { useLiveFeed } from '../hooks/useLiveFeed';
import { useSnapshot } from '../SnapshotContext';
import { FeedRow } from './FeedLines';

/**
 * @param {{
 *   time: string,
 *   name?: string,
 *   territoryId?: string,
 *   caption?: string,
 * }} props
 */
export default function EntityFeed({ time, name, territoryId, caption }) {
  const { schemaVersion } = useSnapshot();
  const { recents: feedRecents, events: feedEvents, liveClaims } = useLiveFeed();
  const useCdnEvents = schemaVersion >= 2;

  const items = useMemo(() => {
    const eventItems = useCdnEvents ? eventFeedItems(feedEvents) : [];
    // Entity pages have no grain control for claims — show all place tokens.
    const claimItems = claimFeedItems(mergeClaimOverlay(liveClaims, feedRecents), 'colo');
    const merged = mergeFeed(claimItems, eventItems);
    if (name) {
      return merged.filter((item) => feedItemInvolvesName(item, name));
    }
    if (territoryId) {
      return merged.filter((item) => feedItemInvolvesTerritory(item, territoryId));
    }
    return [];
  }, [useCdnEvents, feedEvents, feedRecents, liveClaims, name, territoryId]);

  const titleCap = caption || (name ? `involving ${name}` : territoryId || '');

  return (
    <section className="panel entity-feed" data-testid="entity-feed">
      <h2>
        Recent changes <span>{titleCap}</span>
      </h2>
      <div className="feed" role="log" aria-live="polite" aria-relevant="additions">
        {items.length === 0 ? (
          <div className="feed-empty">No recent changes…</div>
        ) : (
          items.map((item) => <FeedRow key={item.key} item={item} time={time} />)
        )}
      </div>
    </section>
  );
}
