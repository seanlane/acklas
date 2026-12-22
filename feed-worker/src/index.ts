export { FeedHub } from './feed-hub';

function hubStub(env: Env) {
  return env.FEED_HUB.getByName('global');
}

function unauthorized(): Response {
  return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
}

/**
 * Public: GET /ws (WebSocket upgrade) → FeedHub.
 * Dallas: POST /publish with Authorization: Bearer <FEED_PUBLISH_TOKEN>.
 */
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/healthz') {
      return Response.json({ ok: true, service: 'feed' });
    }

    if (url.pathname === '/ws') {
      const upgrade = request.headers.get('Upgrade');
      if (!upgrade || upgrade.toLowerCase() !== 'websocket') {
        return new Response('expected Upgrade: websocket', { status: 426 });
      }
      if (request.method !== 'GET') {
        return new Response('expected GET', { status: 400 });
      }
      return hubStub(env).fetch(request);
    }

    if (url.pathname === '/publish' && request.method === 'POST') {
      const token = env.FEED_PUBLISH_TOKEN;
      if (!token) {
        return Response.json({ ok: false, error: 'publish not configured' }, { status: 503 });
      }
      const auth = request.headers.get('Authorization') || '';
      if (auth !== `Bearer ${token}`) {
        return unauthorized();
      }
      // Forward body to DO (same Request is fine — body still unread).
      return hubStub(env).fetch(request);
    }

    return new Response('not found', { status: 404 });
  },
};
