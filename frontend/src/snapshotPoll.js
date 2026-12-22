import { adaptSnapshot } from './adaptSnapshot';
import config from './config';

/**
 * FE poll cadence. 6s so the stamp can show T−05…T−00 with a full second each
 * (5s left five buckets without a stable T−00 before the next success).
 */
export const SNAPSHOT_POLL_MS = 6_000;

/**
 * Snapshot staleness threshold: server publishes every ~10s with CDN max-age=15s,
 * so healthy snapshots are routinely 10–25s old. Flag lag only past 45s.
 */
export const SNAPSHOT_STALE_MS = 45_000;

/** Highest T−N value shown (T−05 … T−00 over {@link SNAPSHOT_POLL_MS}). */
export const SNAPSHOT_COUNTDOWN_MAX_SEC = Math.round(SNAPSHOT_POLL_MS / 1000) - 1;

/**
 * Whole seconds on the stamp countdown. Equal 1s steps from MAX down to 0,
 * then hold 0 until the next successful poll resets the anchor.
 * @param {number} lastSuccessAt
 * @param {number} [now]
 * @param {number} [periodMs]
 */
export function secondsUntilNextPoll(
  lastSuccessAt,
  now = Date.now(),
  periodMs = SNAPSHOT_POLL_MS,
) {
  if (!lastSuccessAt) return 0;
  const maxSec = Math.round(periodMs / 1000) - 1;
  const elapsed = Math.max(0, now - lastSuccessAt);
  return Math.max(0, maxSec - Math.floor(elapsed / 1000));
}

/**
 * Poll unified-state.json immediately and on an interval.
 * Retains last good UI state by only calling onSuccess after ok+schema checks.
 * Returns a cleanup that clears the interval.
 *
 * `cache: 'no-store'` bypasses the browser HTTP cache only — CDN edge can still
 * HIT within max-age. Avoids 6s polls being answered from a stale disk cache.
 */
export function startSnapshotPoll({
  onSuccess,
  intervalMs = SNAPSHOT_POLL_MS,
  fetchImpl = fetch,
  baseUrl = config.claimsStateBaseUrl,
} = {}) {
  let cancelled = false;
  let timeoutId = null;

  const tick = async () => {
    try {
      const response = await fetchImpl(`${baseUrl}/unified-state.json`, {
        cache: 'no-store',
      });
      if (!response.ok) {
        console.error('snapshot poll HTTP', response.status);
        return;
      }
      const body = await response.json();
      const ver = body?.schema_version;
      if (ver !== 1 && ver !== 2) {
        console.error('snapshot schema_version mismatch', ver);
        return;
      }
      if (cancelled) return;
      onSuccess(adaptSnapshot(body));
    } catch (error) {
      console.error('Error fetching scores:', error);
    } finally {
      // Schedule from completion so T−00 can occupy the last second of the period
      // before the next fetch; setInterval-from-mount drifted vs lastSuccessAt.
      if (!cancelled) {
        timeoutId = window.setTimeout(tick, intervalMs);
      }
    }
  };

  tick();
  return () => {
    cancelled = true;
    if (timeoutId != null) window.clearTimeout(timeoutId);
  };
}
