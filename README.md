# acklas

[![Acklas claim badge for sean](https://acklas.com/claim/sean/badge.svg)](https://acklas.com)

Acklas is a territory game played with internet routing. Clients submit claims from real anycast measurements; those claims are scored over time; the frontend draws who holds each territory.

Live site: [acklas.com](https://acklas.com). Staging: [dev.acklas.com](https://dev.acklas.com).

## System overview

1. **Claim intake (`claim-worker/`)**
   - Cloudflare Worker that validates and rate-limits claims, then sends batches to a **Cloudflare Queue**.
   - Claim ingest is queue → API. R2 on the worker is not the write path.

2. **Ingest + scoring API (`api/`)**
   - CGO-less Go service that polls the queue, upserts claims into SQLite, and maintains incremental score aggregates (hour / day / week / month / all-time) on a single write loop.
   - Publishes a CDN-cached state snapshot to R2 (`unified-state.json`) when `APP_SNAPSHOT_ENABLED` is on. R2 holds read state, not claim ingest.
   - Optional SSE at `GET /stream` behind `APP_SSE_ENABLED` (default off; the snapshot is the primary read path).

3. **Frontend (`frontend/`)**
   - React + Vite + MapLibre chart. Polls the snapshot CDN and, for Territory/Faction, the API.
   - Deployed to Cloudflare Pages (`dev.acklas.com` staging / `acklas.com` prod).

4. **Live Recent feed (`feed-worker/`)**
   - Durable Object + hibernatable WebSocket fan-out. Board state stays on the snapshot.

5. **Basemap (`tiles-worker/`)**
   - Serves Protomaps PMTiles from R2 (`t.acklas.com`).

6. **Geodata pipeline (`data/`)**
   - Offline Python + DuckDB scripts that pull boundaries from Overture Maps and build map assets. DuckDB here is not part of the live API.

## Data flow

1. Client: `GET https://acklas.com/claim?name=…` (also `dev.acklas.com`).
2. `claim-worker` → Cloudflare Queue.
3. `api` pull/ack → guarded upsert into SQLite → incremental score engine.
4. Refresh publishes winners; optional R2 snapshot (`s.acklas.com` / `s.dev.acklas.com`).
5. Frontend polls the snapshot. Territory/Faction pages read `/territory/:ttype/:id/scores` and `/faction/ranks`. Recent dock may also take FeedHub WebSocket deltas.

Scoring contract: single writer, guarded upsert, no out-of-band writes to `claims` or derived tables. Details live in `api/AGENTS.md`.

## Developer setup

Prereqs (suggested):

- Go `1.26+` (`CGO_ENABLED=0` for the API)
- Node.js (see `.node-version` / `mise.toml`)
- Python `3.12+`
- DuckDB CLI (geodata extraction only)
- Cloudflare account + credentials for queues / workers / pages / R2

From the repo root, `make install` installs the Node services. `make test` runs every service check.

### 1) API (`api/`)

```bash
cd api
export CLOUDFLARE_API_TOKEN=...
export CLOUDFLARE_ACCOUNT_ID=...
export CLOUDFLARE_QUEUE_ID=...
export DB_PATH=./acklas.db
export APP_SCORING_MODE=incremental   # only supported mode
# optional: APP_SSE_ENABLED=false APP_SNAPSHOT_ENABLED=true …
go run .
```

Server default: `http://localhost:8123`

Ops (stop the API before rebuild):

```bash
go run . -audit    # read-only drift check; exit 0 = match
go run . -rebuild  # exclusive rebuild of derived tables from claims
```

See `api/AGENTS.md` for the write-path rules and loopback admin delete endpoints. Copy `claim-worker/wrangler.example.toml` and `feed-worker/wrangler.example.toml` to `wrangler.toml` before local worker runs. Keep real account IDs and secrets out of git.

### 2) Claim worker (`claim-worker/`)

```bash
cd claim-worker
cp wrangler.example.toml wrangler.toml
npm install
npm run dev
```

- `npm run dev-deploy` → staging worker
- `npm run prod-deploy` → prod worker (do not run without ops go)

### 3) Frontend (`frontend/`)

```bash
cd frontend
npm install
npm start
```

- `npm run build` / `npm run build:staging`
- `npm run serve`

### 4) Data pipeline (`data/`)

```bash
cd data
uv sync
```

Then `uv run extract_overture.py countries` and `... regions` (release pinned in `data/OVERTURE_RELEASE`). See `data/README.md`.

## Notes

- Boundaries come from upstream datasets (Overture Maps) and are not normative geopolitical statements.
- Some geodata prep is intentionally semi-manual (simplification and a few colo metadata corrections).

## License

Copyright (C) 2026 Sean Lane. The code is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you run a modified version as a public service, you must offer its users your source code.

Map data, icons, fonts and some other files have their own terms. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Sources and references

- https://www.volkerkrause.eu/2021/02/13/osm-country-subdivision-boundary-polygons.html
- https://github.com/Netrvin/cloudflare-colo-list
- https://docs.overturemaps.org/getting-data/duckdb/#country-polygons
- https://mapshaper.org/
- https://www.cloudflarestatus.com/
