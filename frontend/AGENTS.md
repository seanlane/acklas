# AGENTS.md (frontend)

> **Architecture:** poll CDN snapshot (`unified-state.json`) + claim via Worker URLs from `src/config.jsx` (`VITE_*`).
> Recent dock also takes FeedHub WS deltas (`VITE_FEED_WS_URL`): `{type:"feed"}` reconcile plus
> live `{type:"claim"}` (and reserved `{type:"claims"}`). Snapshot remains board truth.

Scope: React + Vite map UI that renders territory state, claims, and entity score views.

## Visual source of truth

- Tokens, chrome, chart/entity idioms: `src/tokens.css`, `src/layout.css`.
- Do not fake fields the API/snapshot lack (contested/steal/IP-on-plate/etc.).

Do **not** resurrect the old Tailwind/Preline dashboard look, Sonner toasts, or hybrid utility+token styling.

## Start here

- App entry: `src/index.jsx`, `src/App.jsx`
- Runtime config/env mapping: `src/config.jsx`
- Design tokens / layout chrome: `src/tokens.css`, `src/layout.css`
- Main map/UI components: `src/components/`
- Route pages: `src/pages/`

## Local run

```bash
npm install
npm start
```

Useful scripts:

- `npm run build`
- `npm run serve`
- `npm run test`

## Environment

Configured via `VITE_*` variables (see `.env.example`):

- `VITE_PUBLIC_ORIGIN` — canonical Pages origin for static OG tags (`https://acklas.com` prod / `https://dev.acklas.com` staging)
- `VITE_CLAIMS_STATE_BASE_URL` (**required**) — base URL hosting `unified-state.json`. Staging/prod pin the acklas twins so the HTML preconnect matches the runtime fetch.
- `VITE_CLAIM_WORKER_BASE_URL` (**required**) — public claim origin (apex `https://acklas.com` / `https://dev.acklas.com`; same worker as `w.*`). `/claim*` is a Worker route and never reaches Pages.
- `VITE_API_BASE_URL` (optional but required for Territory/Faction) — Go API (`/territory/.../scores`, `/faction/ranks`; `/user/ranks` compat alias); local default `http://localhost:8123`
- `VITE_TILES_URL` / `VITE_GLYPHS_URL` (optional) — chart basemap TileJSON + Plex SDF glyphs; default / staging / prod pin `https://t.acklas.com/basemap-v1.json` and `…/fonts/{fontstack}/{range}.pbf`. Rollback: point both at the prior `basemap-vN` archive name (immutable R2 object + TileJSON).
- `VITE_TERRITORY_TILES_URL` (optional) — territory MVT TileJSON (`territories-vN.json`); when unset, chart loads GeoJSON from `public/`
- `VITE_TERRITORY_EDGES_TILES_URL` (optional) — faction border arcs TileJSON (`territory-edges-vN.json`); when set with territory tiles, same-holder neighbors merge
- `VITE_HISTORY_BASE_URL` (optional) — public history Parquet origin for lazy `/history` (DuckDB-Wasm). Leave unset until the public history bucket exists.
- `VITE_FEED_WS_URL` (optional) — FeedHub WebSocket (`wss://feed.acklas.com/ws` / staging twin). Unset → dock stays snapshot/poll only.

If API endpoints or stream paths change in `api/`, update frontend config and calls in the same task.

## Fast verification

- Build check: `npm run build` (or `make test-frontend` from repo root — same as CI).
- Smoke run: `npm start` and verify key routes/components load.
- Chart + entity pages: desktop and ≤820px (claim sheet, dock sheet).

### Territory coverage audit

Every territory the engine scores needs a polygon in the map assets, or the territory page has
nothing to draw. `make audit-coverage` (or `node scripts/audit-territory-coverage.mjs` from
`frontend/`) compares the claimed codes in the published snapshot against the ids in the
checked-in geojson assets and fails on codes we cannot render.

It reads ids from the assets themselves — the `public/.c2-manifest-*` sidecars are gitignored
local leftovers and must never be treated as the source of truth. It is **not** part of
`make test` because it needs network access to fetch the snapshot.

42 territories are known-unmappable today (1 country + 41 regions), so they are
allowlisted in the script and the audit exits 0
while still failing on any *new* drift. Prune that list as the asset work lands — the audit prints
which entries have become mappable. Use `--strict` to gate on the backlog too, `--snapshot <file|url>`
and `--assets-dir <dir>` to audit staging or a work-in-progress asset.

### Retired territory codes

`src/territoryAliases.js` maps codes the producers still emit to the code our geometry uses — six
today (Guatemala's pre-2021 alpha departments, and Norway's retired `NO-02` Akershus). Claims are
never rewritten; the alias is applied at snapshot ingest (`adaptSnapshot`, the only ingest path) and
on the territory page, which draws the canonical polygon while asking the engine for scores under the
code it actually stored. Both spellings therefore work as a `/territory?id=` value. The audit script
imports the same table, so an alias shows up as a drawable territory rather than hiding the gap.

Add a mapping only with a dated source and the subdivision name, and keep the table in that module
rather than in the geojson: it needs comments to be reviewable, and duplicating geometry under a
second code would cost the size budget.

### Manual smoke (design refresh)

1. **W1** chart fog / colo banners at colo grain
2. **W2** `/` → `/about` → `/` keeps geo/time
3. **W3/W4** claim + receipt plate
4. **W6** `/faction` rank-1 holdings map
5. **W7** `/about` engine-accurate copy (no Python/DuckDB backend claim)
6. **W8** 820px claim sheet + visual dock handle

## Implementation notes

- Keep map interactions and score/claim updates responsive; avoid heavy synchronous work in render paths.
- Prefer small component-level changes over broad app rewrites.
- Plain CSS + DESIGN tokens/classes (`.seg`, `.panel`, `.stats`, `.sw`, …). No Tailwind/Preline/Sonner.

## Guardrails

- Do not hardcode environment-specific URLs; use `src/config.jsx` + `VITE_*`.
- Avoid introducing breaking API assumptions without coordinating with `api/`.
- Keep dependency additions minimal and justified.
- Never paint `originalIp` on public surfaces.

## Done criteria

- App builds successfully; `make test-frontend` green.
- Changed UI paths are manually exercised.
- Any API contract dependency is documented in handoff.
