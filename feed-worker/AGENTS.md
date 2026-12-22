# AGENTS.md (feed-worker)

> **Role:** Hibernatable WebSocket fan-out for chart Recent feed.
> Board/map state stays on the CDN snapshot — do not put scores here.
> Claim-worker `appendClaim` is best-effort after HTTP accept. Dallas POSTs `/publish` after snapshot build.

## Surface

| Route | Who | Notes |
|-------|-----|--------|
| `GET /ws` | Browsers | WebSocket upgrade → `FeedHub` DO (`getByName("global")`) |
| `POST /publish` | Dallas API | `Authorization: Bearer $FEED_PUBLISH_TOKEN`; body `{ type:"feed", generated_at_ms, events, recents }` |
| RPC `appendClaim(row)` | claim-worker | Cross-script `FEED_HUB.getByName("global").appendClaim(row)`; broadcasts `{type:"claim", row}`. Clients also accept reserved `{type:"claims", rows}`. No persist, no public HTTP claim route. |
| `GET /healthz` | Ops | Liveness |

## Guardrails

- Always `ctx.acceptWebSocket` (hibernation). Never `ws.accept()` — that pins duration.
- Keep `setWebSocketAutoResponse(ping/pong)` so clients can keepalive without waking the DO.
- Publish auth is a shared secret; rotate via `wrangler secret put FEED_PUBLISH_TOKEN`.
- One global DO is enough until multi-10k concurrent; shard only when measured.

## Local

```bash
cp wrangler.example.toml wrangler.toml   # if missing
npm install
npm test
npm run types
```

Deploy after secrets + custom domain DNS.
