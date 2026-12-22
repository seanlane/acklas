import { serveWithOg } from './_lib/serveOg.js';
import { factionOg } from './_lib/ogHtml.js';

/** `/faction` — bot-visible OG; humans get the SPA shell. */
export async function onRequestGet(context) {
  return serveWithOg(context, (origin, url) =>
    factionOg(origin, url.searchParams.get('name')),
  );
}
