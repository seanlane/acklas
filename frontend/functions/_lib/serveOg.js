import { applyOgTags, isOgBot } from './ogHtml.js';

/**
 * SPA pass-through for browsers; rewrite index.html OG tags for preview bots.
 * @param {EventContext} context
 * @param {(origin: string, url: URL) => { title: string, description: string, url: string, image: string }} buildOg
 */
export async function serveWithOg(context, buildOg) {
  const url = new URL(context.request.url);
  const ua = context.request.headers.get('User-Agent') || '';

  if (!isOgBot(ua)) {
    return context.env.ASSETS.fetch(new URL('/index.html', url.origin));
  }

  const asset = await context.env.ASSETS.fetch(new URL('/index.html', url.origin));
  const html = await asset.text();
  const og = buildOg(url.origin, url);
  const body = applyOgTags(html, og);
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}
