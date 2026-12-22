/**
 * Live chart feed over hibernatable WebSocket (feed-worker → FeedHub DO).
 * Optional: when VITE_FEED_WS_URL is unset, callers keep using CDN snapshot only.
 */

/**
 * @typedef {{ generated_at_ms: number, events: unknown[], recents: unknown[] }} LiveFeed
 */

/**
 * @typedef {{ name: string, country: string|null, region: string|null, colo: string|null, time_ms: number, ip: string }} LiveClaim
 */

function asPlace(value) {
  if (value == null) return null;
  return typeof value === 'string' ? value : null;
}

/** @returns {LiveClaim | null} */
export function parseLiveClaim(row) {
  if (!row || typeof row !== 'object') return null;
  const name = typeof row.name === 'string' ? row.name : '';
  const time_ms = Number(row.time_ms);
  if (!name || !Number.isFinite(time_ms)) return null;
  return {
    name,
    country: asPlace(row.country),
    region: asPlace(row.region),
    colo: asPlace(row.colo),
    time_ms,
    ip: typeof row.ip === 'string' ? row.ip : '',
  };
}

/**
 * Connect to the feed Worker and invoke onFeed for each `type:"feed"` payload.
 * Optional onClaim receives each valid `type:"claim"` row, and each valid row
 * inside a reserved `type:"claims"` batch. Reconnects with backoff.
 * Returns a dispose function.
 *
 * @param {string} wsUrl  wss://feed…/ws
 * @param {(feed: LiveFeed) => void} onFeed
 * @param {(row: LiveClaim) => void} [onClaim]
 * @returns {() => void}
 */
export function connectFeedSocket(wsUrl, onFeed, onClaim) {
  const url = String(wsUrl || '').trim();
  if (!url || typeof WebSocket === 'undefined') {
    return () => {};
  }

  let ws = null;
  let closed = false;
  let attempt = 0;
  let timer = null;

  const clearTimer = () => {
    if (timer != null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = () => {
    if (closed) return;
    const delay = Math.min(10_000, 500 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    clearTimer();
    timer = setTimeout(connect, delay);
  };

  const connect = () => {
    if (closed) return;
    clearTimer();
    try {
      ws = new WebSocket(url);
    } catch {
      schedule();
      return;
    }

    ws.addEventListener('open', () => {
      attempt = 0;
    });

    ws.addEventListener('message', (ev) => {
      let body;
      try {
        body = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (body?.type === 'claim') {
        const row = parseLiveClaim(body.row);
        if (row && typeof onClaim === 'function') onClaim(row);
        return;
      }
      if (body?.type === 'claims') {
        if (!Array.isArray(body.rows) || typeof onClaim !== 'function') return;
        for (const raw of body.rows) {
          const row = parseLiveClaim(raw);
          if (row) onClaim(row);
        }
        return;
      }
      if (body?.type !== 'feed' || !Number.isFinite(body.generated_at_ms)) return;
      onFeed({
        generated_at_ms: body.generated_at_ms,
        events: Array.isArray(body.events) ? body.events : [],
        recents: Array.isArray(body.recents) ? body.recents : [],
      });
    });

    ws.addEventListener('close', () => {
      ws = null;
      schedule();
    });

    ws.addEventListener('error', () => {
      // close will fire and schedule reconnect
    });
  };

  connect();

  return () => {
    closed = true;
    clearTimer();
    try {
      ws?.close();
    } catch {
      // ignore
    }
    ws = null;
  };
}
