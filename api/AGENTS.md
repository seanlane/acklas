# AGENTS.md (api)

> **Architecture:** Queue → single-writer SQLite IVM → optional snapshot/CDN (+ optional SSE).
>
> - **No out-of-band writes (W11):** every mutation of `claims` or any derived table
>   (`scores_*`, `bucket_*`, `sweep_state`) MUST go through the `api/scores` engine on the
>   single write loop. Never write from handlers, scripts, or a shell — drift is permanent.
>   SQLite schema **v6**. `claim_log` is snapshot ancillary state like `chart_events`, not IVM.
>   Engine apply inserts log rows; admin delete-name/ip remove them. Publisher prune and
>   migrate backfill are the same ancillary exceptions as `chart_events`. `-rebuild` does
>   not restore overwritten claims and must leave `claim_log` alone. Recents read the log.
> - **Don't "improve" the guarded upsert or window-membership predicates.** Their exact SQL
>   is normative; the audit depends on it byte-for-byte. The live contract is below.

Scope: Go API for claim ingestion, queue polling, incremental score aggregation, snapshot publish, optional SSE, and loopback admin moderation.

## Start here

- Entry point: `main.go`
- Claim domain logic: `claims/`
- Scoring engine (incremental aggregates, write loop): `scores/`
- Snapshot publisher: `publish/`
- Audit / rebuild: `audit/` (`-audit`, `-rebuild`)
- DB setup/migrations: `db/` (`db/sqlite_schema.go` — SQLite only; no DuckDB)
- SSE plumbing: `sse/` (optional; `APP_SSE_ENABLED`)
- HTTP handlers: `routes/` (`/ping`, `/territory/:ttype/:id/scores`, `/faction/ranks` + compat `/user/ranks`; `/stream` if SSE on); loop-health endpoint: `health/` (`/healthz`)

## Local run

Required env vars:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_QUEUE_ID`
- `DB_PATH`

Common knobs: `APP_SCORING_MODE=incremental` (only mode; `fullscan` fatals),
`APP_SSE_ENABLED`, `APP_SNAPSHOT_ENABLED`, `APP_FEED_URL`, `APP_FEED_TOKEN`,
`APP_HTTP_ADDR`, `APP_ADMIN_ADDR`, `APP_REFRESH_MS`,
`APP_QUEUE_POLL_MS` (idle sleep after empty pull, default 10000),
`APP_QUEUE_BUSY_POLL_MS` (busy sleep after non-empty pull, default 1000; adaptive),

R2/`S3_*` / `STATE_*` for publish.
Live feed notify is best-effort after snapshot PUT (`APP_FEED_URL` / `APP_FEED_TOKEN`).

```bash
CGO_ENABLED=0 go run .
```

Default listen: `APP_HTTP_ADDR` (default `:8123`).

## Ops: audit / rebuild / admin

```bash
# Read-only drift check (API may keep running). Exit 0 = scores_* + bucket_* match reference.
go run . -audit

# Recovery only: STOP the API first. BEGIN EXCLUSIVE rebuild of derived tables from claims.
# Does not restore overwritten claim history; leave claim_log in place.
go run . -rebuild
```

Admin (loopback `APP_ADMIN_ADDR`): `POST /admin/delete-name`, `POST /admin/delete-ip` —
enqueue onto the write loop (W5 negative deltas). Do **not** `DELETE FROM claims` in sqlite3.

API binary deploy to Dallas: `scripts/ops/deploy-api.sh`. Staging first; prod needs `APP_DEPLOY_CONFIRM=prod`.
Staging writer bench: `uv run scripts/ops/bench_staging.py`.

## Fast verification

- `CGO_ENABLED=0 go test ./...` (or `make test-api` from repo root)
- `curl http://localhost:8123/ping`
- `curl http://localhost:8123/territory/country/US/scores?time=all-time` / `/faction/ranks?name=alice&time=all-time`
- Stream only when SSE on: `curl -N http://localhost:8123/stream` (else 404)

Prefer impacted tests first, then `go test ./...`.

## Implementation notes

- Queue polling/ack: `main.go` (`pollingLoop`, `pullMessages`, `ackMessages`).
- Score refresh: single incremental cadence (`APP_REFRESH_MS`); fullscan/DuckDB scoring removed.
- Claim payload must stay compatible with `claim-worker` (`batch`, `workerTimestamp`, `workerId`).
- SQLite only (`zombiezen.com/go/sqlite`). Build/ship with `CGO_ENABLED=0` (~33MB static linux/amd64).
- R2 snapshot = **published read state** (`unified-state.json`), not claim ingest.

## Guardrails

- Keep ScoreData / snapshot contract stable unless the task allows breakage.
- Avoid broad refactors in queue/aggregation loops.
- If you change claim fields or score JSON shape, update frontend in the same task.

## Done criteria

- `CGO_ENABLED=0 go test ./...` passes.
- Touched endpoints exercised locally.
- Stream/snapshot payload changes called out in handoff.

## Scoring / ingest contract

Still-normative live rules. When code and a `MUST` disagree, amend this file in the same change.

### Worker batching

- Coalesce accepted claims in one warm isolate: ≤2s, ≤100 claims, <128 KiB UTF-8 envelope.
- Send with `QUEUE.send(batchEnvelope)` only — never `QUEUE.sendBatch`.
- Only the invocation that creates the shared flush scheduler may `waitUntil` that promise. Later invocations MUST NOT `waitUntil` a foreign promise or retain `Request` / `Response` / `ExecutionContext`.
- Terminal send failure: emit one structured error with the unsent envelope; never silently drop.

### Window membership

A claim with time `t` is live in window `W` iff `bucket_W(t) > watermark[W]`, equivalently `t >= boundary_ms(W)` where `boundary_ms(W) = (watermark[W] + 1) * S_W`. Every insert, decrement, repair, sweep, and audit path MUST use this definition — `>=` on the ms form, never strict `>`, never wall-clock comparisons.

### Write path (W1–W12)

- **W1** Single writer: one goroutine owns one dedicated `sqlite.Conn` (`busy_timeout=5000`, WAL, `synchronous=NORMAL`). Pool is read-only. Sweeper and admin run on this loop.
- **W2** One transaction per `ApplyBatch`. Crash mid-tx leaves messages unacked → redelivery.
- **W3** SQL is the sole arbiter. Go MUST NOT re-implement the guard. `conn.Changes()==0` → no deltas of any kind.
- **W4** Process claims in batch order: pre-image → upsert → (if applied) deltas. Never batch pre-image reads.
- **W5** For each dimension `d ∈ {colo, region, country}`: negative delta on pre-image if non-NULL; positive on post-image if non-NULL. NULL is symmetric.
- **W6 / W7** Positive/negative deltas update `scores_all` always; window scores and tier buckets only when the claim's bucket is still above that window's watermark. Same-name refresh MUST decrement the old bucket and increment the new one.
- **W8** Late arrivals update `claims` and `scores_all` only; watermark comparison is the complete handling.
- **W9** After a negative delta that removed the stored `latest_ms`, recompute `MAX(time_ms)` with the same `>= boundary_ms(W)` membership rule.
- **W10** Re-applying an already-applied batch MUST be a total no-op.
- **W11** Manual edits, backfills, and moderation MUST go through the engine (or be followed immediately by `-audit`).
- **W12** Delete `scores_*` / `bucket_*` rows when `ip_count` reaches 0.

Guarded upsert is `claims.GuardedUpsertSQL`. Steals require strictly newer time; same-name refresh requires a >15-min gap. Do not edit the SQL without updating the audit.

Default tx/ack: one Queue message per `ApplyBatch`; ack only after commit. Optional group commit (`APP_MAX_TX_CLAIMS`, default 1000) may coalesce whole messages; `0` = one message per tx. On group-tx failure, fall back to one-`ApplyBatch`-per-message for that group. Parse failures poison-log + ack.

### Sweeper

- Runs on the write loop every `APP_SWEEP_MS` (default 60000), one tx per run. Watermarks update inside that tx after decrements.
- Windows MUST be processed **hour → day → week → month**. Sweeping month first can permanently inflate `scores_week` after long downtime.
- `bucket_day` rows delete only on the month sweep (they also serve week).

### Snapshot / public reads

- ScoreData arrays sort `score DESC, ip_count DESC, latest DESC, name ASC`. Keep the existing JSON shape for SSE and the snapshot.
- `recents` = latest 100 applied claim events (24h) from `claim_log`. IPv4 MUST mask to first octet + `x.x.x`; IPv6 MUST mask to the first 32 bits. Same masking on snapshot recents and `claims.GetRecentClaims`. Snapshot recents membership MUST match `claims.GetRecentClaims`; `asn`/`metro`/`city` empty.
- `events` = latest 100 chart feed events (24h). Always a JSON array, never omitted/null.
- Territory / Faction pages MUST NOT fetch raw `claims.json`. They read pre-aggregated `scores_*` via the API. Name on `/user/ranks` and `/faction/ranks` MUST be a query parameter.

### Queue consumer

- Ack only after the batch tx commits.
- Parse failures are deterministic: poison-log (or stderr) then ack. Transient failures redeliver with backoff.
- Cap pulls per cycle (`APP_MAX_PULL_BATCHES`, default 2) so leases are acked before visibility expires.

### Audit / rebuild / admin

- `-audit` is read-only, exact (no tolerance bands), and MUST run in one deferred read transaction. Alert, never auto-heal. Reference SQL lives in `api/scores/reference/` and MUST be shared with engine tests.
- `-rebuild` takes `BEGIN EXCLUSIVE`; stop the API first. Recovery for confirmed drift only.
- Admin is loopback-only. Delete-name / delete-ip enqueue onto the write loop and apply W5 negative deltas before deleting. Queued claims for a deleted IP can re-insert via the new-IP path — re-run the delete after a backlog drains.
- Cheap invariant every 100 refreshes: `SUM(scores_all.ip_count WHERE ttype='colo')` equals `COUNT(*) FROM claims WHERE colo IS NOT NULL`. Log loudly otherwise.

