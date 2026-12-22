import { serveWithOg } from './_lib/serveOg.js';
import { territoryOg } from './_lib/ogHtml.js';

/** `/territory` — bot-visible OG; humans get the SPA shell. */
export async function onRequestGet(context) {
  return serveWithOg(context, (origin, url) =>
    territoryOg(origin, url.searchParams.get('id')),
  );
}
