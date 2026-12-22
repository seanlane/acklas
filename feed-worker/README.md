# feed-worker

Hibernatable WebSocket fan-out for the chart Recent dock. Board and map state stay on the CDN snapshot.

## Surface

- `GET /ws` — browser WebSocket
- `POST /publish` — Dallas API, `Authorization: Bearer $FEED_PUBLISH_TOKEN`
- RPC `appendClaim` — claim-worker live dock notify
- `GET /healthz` — liveness

## Local

```bash
cp wrangler.example.toml wrangler.toml
npm install
npm test
npm run types
```

Set `FEED_PUBLISH_TOKEN` with `wrangler secret put`. Do not commit `wrangler.toml`.

- `npm run deploy:staging`
- `npm run deploy:prod`
