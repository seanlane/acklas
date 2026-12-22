# claim-worker

Cloudflare Worker that accepts claims, validates names, rate-limits, and enqueues batches for `api/` to score.

Claim ingest is **Worker → Queue → API**. This worker does not write scores.

## Local

```bash
cp wrangler.example.toml wrangler.toml
npm install
npm run dev    # http://localhost:8787
```

Copy the example config and fill in real bindings locally. Do not commit `wrangler.toml`.

## Commands

- `npm run test`
- `npm run types`
- `npm run dev-deploy` — staging
- `npm run prod-deploy` — production (ops go required)

## Claim URLs

- `GET /claim?name=…`
- `GET /claim/<name>` and `/claim/<name>.<ext>` (txt, html, json, gif, badge, ics, rss, …)

Public claim origins: `https://acklas.com/claim/…`, `https://w.acklas.com/claim/…`, plus the `dev.*` twins.

See `AGENTS.md` for format, CORS, and queue-payload rules.
