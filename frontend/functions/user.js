import { serveWithOg } from './_lib/serveOg.js';
import { factionOg } from './_lib/ogHtml.js';

/**
 * Compat `/user` — same OG card as `/faction` (canonical URL is `/faction`).
 * SPA also redirects `/user` → `/faction`.
 */
export async function onRequestGet(context) {
  return serveWithOg(context, (origin, url) =>
    factionOg(origin, url.searchParams.get('name')),
  );
}
