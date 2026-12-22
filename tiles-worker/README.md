# tiles-worker

Serves a PMTiles archive from R2 as ZXY tiles and TileJSON. Not on the claim path.

Custom domain: `t.acklas.com`. Config is tracked in `wrangler.jsonc` (no secrets).

## Local

```bash
npm install
npm test
npm run dev
```

Put `basemap-v1.pmtiles` in the local bucket before requesting `/basemap-v1.json`.

## Deploy

Needs `wrangler login` (or `CLOUDFLARE_API_TOKEN`) and an R2 bucket named `tiles`.

```bash
npm run deploy
curl -sI https://t.acklas.com/basemap-v1.json
```

TileJSON URL is `/basemap-v1.json` because the object is versioned (`basemap-v1.pmtiles`). Bump the name on the next extract; do not overwrite.
