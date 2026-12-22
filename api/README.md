# api

CGO-less Go backend: Cloudflare Queue ingest → single-writer SQLite IVM scoring → REST (`/territory/:ttype/:id/scores`, `/faction/ranks`) and optional SSE / R2 state snapshot. See [`AGENTS.md`](AGENTS.md).

## Structure

- **main.go**: Entrypoint — queue poll loop, refresh/sweep/publish, HTTP + optional admin listener.
- **claims/**: Claim types, submit path into the scoring engine, recents query helpers.
- **scores/**: Incremental aggregate engine; `scores/reference/` = audit fullscan SQL.
- **db/**: SQLite only (`zombiezen.com/go/sqlite`); schema migrations in `sqlite_schema.go`.
- **publish/**: R2/CDN `unified-state.json` snapshot publisher.
- **routes/**: REST handlers (`/territory/:ttype/:id/scores`, `/faction/ranks`, …).
- **sse/**: Optional SSE (`APP_SSE_ENABLED`).
- **admin/**: Loopback moderation enqueue.
- **audit/**: `-audit` / `-rebuild` entrypoints.

## Environment Variables

Required: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_QUEUE_ID`, `DB_PATH`.

Common knobs: `APP_SCORING_MODE=incremental` (only mode), `APP_SSE_ENABLED`,
`APP_SNAPSHOT_ENABLED`, `APP_FEED_URL` (full `…/publish`), `APP_FEED_TOKEN`,
`APP_HTTP_ADDR`, `APP_ADMIN_ADDR`, `APP_REFRESH_MS`,
R2/`S3_*` / `STATE_*` for publish.

## Running

```sh
CGO_ENABLED=0 go run .
```

Listens on `APP_HTTP_ADDR` (default `:8123`).

## API Endpoints

- `GET /ping` — listener liveness only
- `GET /healthz` — loop health: 200 when refresh + queue-poll loops are fresh, 503 (`"degraded"`) when stale; JSON ages in ms
- `GET /territory/:ttype/:id/scores` — territory leaderboard
- `GET /faction/ranks` — faction holdings (`name` query param; `/user/ranks` compat alias)
- `GET /stream` — SSE when `APP_SSE_ENABLED=true` (else 404)

Ops: `go run . -audit` (read-only drift check); `go run . -rebuild` (stop API first).

## How It Works

1. Poll Cloudflare Queue → guarded upsert + incremental deltas on the single write loop.
2. Refresh derived `scores_*` / `bucket_*` on `APP_REFRESH_MS`.
3. Optionally publish snapshot to R2; optionally push SSE.

## Dependencies

- [gin-gonic/gin](https://github.com/gin-gonic/gin)
- [cloudflare/cloudflare-go](https://github.com/cloudflare/cloudflare-go)
- [zombiezen/go-sqlite](https://github.com/zombiezen/go-sqlite)
- [cockroachdb/errors](https://github.com/cockroachdb/errors)

DuckDB is not an API dependency. Offline geodata DuckDB lives under `../data/` only.
