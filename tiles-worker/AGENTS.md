# AGENTS.md (tiles-worker)

Scope: Cloudflare Worker that serves a PMTiles archive from R2 as ZXY tiles and TileJSON. Not the claim path.

## Start here

- Worker: `src/index.ts`
- URL parsing (tested): `src/path.ts`
- Config: `wrangler.jsonc`
- Pinned extract: `data/BASEMAP_VERSION`

## Local run

```bash
npm install
npm test
npm run dev
```

`wrangler dev` simulates R2 locally. Put `basemap-v1.pmtiles` in the local bucket (or `wrangler r2 object put`) before requesting `/basemap-v1.json`.

## Deploy

Needs an interactive `wrangler login` (or `CLOUDFLARE_API_TOKEN`) and an R2 bucket named `tiles`. Custom domain `t.acklas.com` is in `wrangler.jsonc`; the zone must already be on that account. TileJSON advertises the request hostname.

```bash
# after the extract in scratch/ (gitignored)
pmtiles upload scratch/basemap-v1.pmtiles basemap-v1.pmtiles \
  --bucket="s3://tiles?endpoint=https://$CF_ACCOUNT_ID.r2.cloudflarestorage.com&region=auto"
npm run deploy
curl -sI https://t.acklas.com/basemap-v1.json
curl -sI https://t.acklas.com/basemap-v1/0/0/0.mvt   # second request: cf-cache-status HIT
```

TileJSON URL is `/basemap-v1.json` because the object is versioned (`basemap-v1.pmtiles`). Bump the name on the next extract; do not overwrite.

## Fonts

Glyph PBFs live in the same R2 bucket under `fonts/{fontstack}/{range}.pbf` and are served at `https://t.acklas.com/fonts/{fontstack}/{range}.pbf`. Preview: `?fonts=plex`.
