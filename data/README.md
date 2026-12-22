# acklas data

Offline scripts and notebooks that generate the map assets. Live scoring does not use this pipeline.

## Install dependencies

```sh
uv sync
```

## Get data from Overture Maps

Overture Maps geospatial data is queryable with DuckDB. This project is not making a statement on geographical conflicts; it uses Overture defaults.

```sh
uv run extract_overture.py regions --out ../scratch
uv run extract_overture.py countries --out ../scratch
```

That writes `regions.geojson` and `countries.geojson`. The release is pinned in `OVERTURE_RELEASE`. See `AGENTS.md` and `extract_overture.py --help`.

## Simplify the GeoJSON

Raw extracts are too large for the site. Simplify with [MapShaper](https://mapshaper.org/) (or `uv run simplify_geojson.py`) until files are a few MB. Antarctica is omitted from the country asset.

Checked-in simplification inputs live in `data/source-geojson/`. The site loads the `-extended` / `fixed-colo` assets listed in `frontend/src/hooks/useGeojson.js`. Do not move the source files back under `frontend/public/`.

## Cloudflare colo seeds

`cloudflare_dc_colos.json` is the checked-in seed list (IATA → lat/lon + metadata) used by the H3 colo territory generator:

```sh
uv run fetch_cloudflare_colos.py
```

That merges Netrvin colo list + locations, Manfredi active PoPs, hard overrides for known bad pins, and a drop list for phantom/alias codes. Also rewrites `frontend/public/colo-points.geojson`. Commit both when the merge looks right.

## Get H3 cells for colos

```sh
uv run get_h3_from_countries.py                 # res 5 → data/scratch/fixed-colo.geojson
uv run get_h3_from_countries.py --resolution 4  # legacy density
```

Reads `source-geojson/simplified-countries-no-antartica.geojson` as the land mask and `cloudflare_dc_colos.json` as seeds, flood-fills land H3 cells to the nearest colo, and dissolves to one multipolygon per colo. Do not Mapshaper the result — tippecanoe handles display simplification when building territory PMTiles.

```sh
COLO="$PWD/scratch/fixed-colo.geojson" VERSION=7 ./build_territory_pmtiles.sh
```
