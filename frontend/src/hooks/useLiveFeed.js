import { useEffect, useRef, useState } from 'react';
import { prependClaimOverlay, retainUnscoredOverlay } from '../chartFeed';
import config from '../config';
import { connectFeedSocket } from '../feedSocket';
import { useSnapshot } from '../SnapshotContext';

/**
 * CDN snapshot recents/events plus FeedHub WS overlay.
 * Picks live vs CDN with generated_at_ms >= snapshot; overlay cap lives in prependClaimOverlay.
 *
 * @returns {{ recents: unknown[], events: unknown[], liveClaims: unknown[] }}
 */
export function useLiveFeed() {
  const { recents, events, generatedAtMs } = useSnapshot();
  /** @type {[null | { generated_at_ms: number, events: unknown[], recents: unknown[] }, Function]} */
  const [live, setLive] = useState(null);
  const [liveClaims, setLiveClaims] = useState([]);
  const generatedAtMsRef = useRef(generatedAtMs);
  generatedAtMsRef.current = generatedAtMs;

  useEffect(() => {
    if (!config.feedWsUrl) return undefined;
    return connectFeedSocket(
      config.feedWsUrl,
      (feed) => {
        setLive(feed);
        if (feed.generated_at_ms >= (generatedAtMsRef.current || 0)) {
          setLiveClaims((prev) => retainUnscoredOverlay(prev, feed.recents));
        }
      },
      (row) => {
        setLiveClaims((prev) => prependClaimOverlay(prev, row));
      },
    );
  }, []);

  const feedEvents = live && live.generated_at_ms >= (generatedAtMs || 0) ? live.events : events;
  const feedRecents =
    live && live.generated_at_ms >= (generatedAtMs || 0) ? live.recents : recents;

  return { recents: feedRecents, events: feedEvents, liveClaims };
}
