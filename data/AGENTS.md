# AGENTS.md (data)

> **Note:** live scoring is SQLite-only. DuckDB was removed from the `api/` binary.
> The DuckDB **CLI** remains the right tool here for offline geodata extraction.

Scope: Geodata extraction and transformation for map assets (country/region geometry and colo territory geometry).

## Start here

- Overture extraction: `extract_overture.py` (uv script), release pinned in `OVERTURE_RELEASE`
- Derived features: `derive_ie_provinces.py`
- H3/colo assignment workflow: `get_h3_from_countries.py` (polars-h3, default res 5)
- Colo seed refresh: `fetch_cloudflare_colos.py` → `cloudflare_dc_colos.json`
- Territory facts sidecar: `build_territory_facts.py` → `scratch/territory-facts-v*.geoparquet` + country JSON
- Project deps: `pyproject.toml`, `uv.lock` (the notebook env; `extract_overture.py` carries its own)

## Local setup

Use one environment workflow:

```bash
uv sync
```

DuckDB CLI is required for the Overture extraction SQL steps.

## Fast verification

- Run SQL scripts in DuckDB and confirm output files are produced.
- Run the Python transformation script/notebook sections end-to-end.
- Verify resulting GeoJSON is loadable and file size is web-friendly after simplification.

## Implementation notes

- This directory contains data-pipeline code and can involve semi-manual steps (e.g., geometry simplification).
- Keep intermediate/generated outputs out of git unless the task explicitly requests checked-in artifacts.
- Ignore local virtual env directories (for example, `.venv/`) during code search and edits.

## Guardrails

- Do not change geopolitical semantics; follow source datasets as-is.
- Document any manual data correction (for example, colo metadata adjustments) in commit/handoff notes.
- If output schema or property names change, call out downstream impact on `frontend/` and `api/`.

## Done criteria

- Pipeline steps touched can be rerun from a clean environment.
- Output schema/fields are stable or explicitly documented.
- Any manual processing step is written down for reproducibility.

## Frontend boundary GeoJSON shrink

Do **not** re-run Overture extraction for routine size wins. Post-process the three
checked-in assets in `frontend/public/` in place (same filenames C1 fetches):

- `simplified-fixed-colo.geojson`
- `simplified-regions-extended.geojson`
- `simplified-countries-no-antartica-extended.geojson`

Requires Node + `npx mapshaper` (mapshaper CLI).

**Never backup into `frontend/public/`** — local wrangler Pages deploys upload the
on-disk `public/` tree, so a `.c2-backup/` there would still ship ~20MB even when
gitignored. Use a path outside `public/` (e.g. `/tmp/mapcast-c2-backup`).

### Overture extraction

`uv run data/extract_overture.py {regions,countries,uncoded,probe}` replaces the old
`get_overture_*.sql`, which pinned `release/2024-06-13-beta.0` — a release Overture has since
deleted, so those scripts could not run at all. The release now lives in `data/OVERTURE_RELEASE`
(`2026-08-19.0`) and is validated against the bucket before anything else, printing the available
releases when it is gone. duckdb comes from the script's inline PEP 723 block, not from
`pyproject.toml`, so extraction is independent of the notebook environment.

Two things about the current release that silently break a naive port of the old SQL:

- `division_area.geometry` is a native `GEOMETRY('OGC:CRS84')` column. `ST_GeomFromWKB` on it is a
  binder error.
- 798 of 3,919 regions have **two** area rows, one land and one territorial-waters. Join on
  `a.is_land` or region codes duplicate; the script fails the run if any code appears twice.

`uncoded` lists subdivisions Overture holds geometry for but gives no ISO code — 40 across HK, BM,
CY, VI, MK, RS. The old SQL selected `region` as the identity and dropped these without a word,
which is most of why scored territories have no polygon.

Extraction output is **unsimplified** — hundreds of MB for a full region extract. The raw→shipped
pass is `uv run data/simplify_geojson.py IN.geojson -o OUT.geojson` (`dp 1%` then
`dp 20% keep-shapes`). Regenerating a shipped asset from a current release is a total rewrite, not
a diff: `id`/`area_id` changed to UUIDs and `country_primary_name` now reads "United States" where
the asset says "United States of America". Treat it as a deliberate, reviewed change.

**Full re-extract checklist (done 2026-10-02 against `2026-08-19.0`):**

1. `extract_overture.py regions` / `countries` → `simplify_geojson.py`.
2. Regions: drop NULL `region` rows (extract already does). Graft any *claimed* codes the release
   deleted (AZ-BA, KR-46, VN-* after Vietnam's 2025 reform) from the previous asset so live scores
   stay drawable — do not invent aliases without a name match.
3. Countries: Overture `subtype=country` is only ~219 rows; dependencies (HK, PR, VI, …) live at
   `subtype=dependency`. Keep prior-asset country polygons for codes the country extract lacks;
   drop `AQ`. Then `add_osm_ps_bq.py` for PS.
4. Re-run `derive_ie_provinces.py` → `add_finer_regions.py` → `add_osm_ps_bq.py` →
   `partition_pe_lima.py`. `make audit-coverage` must stay clean.

### Territory facts (GeoParquet + country JSON)

Offline enrichments for the Territory page — **not** part of SQLite IVM/scoring.

```bash
uv run data/build_territory_facts.py              # scratch outputs + US area spot-check
uv run data/build_territory_facts.py --publish-fe  # also copy countries JSON → frontend/public/
uv run data/build_territory_facts.py --refresh-metadata
```

Reads `frontend/public/simplified-{countries,regions}-extended.geojson`. Writes gitignored
`data/scratch/territory-facts-v1.geoparquet` (geometry + `area_km2`, `population`, `languages`,
`flag_url` for countries), `territory-facts-countries-v1.json` (~FE subset), and
`territory-facts-areas-v1.json` (all ids → `area_km2` only).

**Area:** GeoPandas reproject to EPSG:6933 (equal-area metres). **GeoPolars spike (2026-12):**
`geopolars==0.1.0` installs but fails import on Polars 2.2 (`BaseExtension` removed) — script
logs the error and documents fallback; do not add geopolars to `pyproject.toml` until it tracks Polars.

**Country metadata:** pinned caches under `data/cache/` — languages from MIT
[mledoze/countries](https://github.com/mledoze/countries) `countries.json` (master no longer ships
population/PNG flags); 2023 population from the open [World Bank](https://api.worldbank.org/) `SP.POP.TOTL`
bulk export; flag image URL from `flagcdn.com/w40/{cca2}.png` (derived from ISO 3166-1 alpha-2). No
invented cuisine/AI fields.

**Frontend:** `TerritoryFacts` loads `VITE_TERRITORY_FACTS_COUNTRIES_URL` (default
`/territory-facts-countries.json`). Missing/404 → panel hidden; unmapped territories unchanged.

### Colo seeds + H3 territories

```bash
cd data && uv sync
uv run fetch_cloudflare_colos.py          # refresh cloudflare_dc_colos.json (commit when good)
uv run get_h3_from_countries.py           # res 5 → scratch/fixed-colo.geojson (gitignored)
```

Land mask is `source-geojson/simplified-countries-no-antartica.geojson`. Skip Mapshaper on the
colo output. To ship into `frontend/public/simplified-fixed-colo.geojson`, copy only after local
review — that file is still fetched by the GeoJSON path in the FE.

### Territory MVT

```bash
brew install tippecanoe   # once
./data/build_territory_pmtiles.sh
# review build with regenerated colo (does not upload):
COLO=data/scratch/fixed-colo.geojson VERSION=7 ./data/build_territory_pmtiles.sh
# with R2 creds loaded:
VERSION=7 ./data/build_territory_pmtiles.sh --upload
```

Writes `data/scratch/territories-v${VERSION}.pmtiles` (gitignored; default VERSION=1) with
source-layers `country` / `region` / `colo` / `atlas`. Default inputs are the shipped
`frontend/public/simplified-*.geojson` assets; override `COLO=` (and optionally
`COUNTRY=` / `REGION=` / `ATLAS=`) for local review. Upload lands next to `basemap-v1.pmtiles` in
`tiles`; FE reads `https://t.acklas.com/territories-vN.json` via
`VITE_TERRITORY_TILES_URL`. Bump `VERSION` when replacing an immutable cached archive.

### Atlas FeatureCollection

Derived chart grain: admin-1 for the 12 allowlisted countries in
`api/claims/atlas_countries.json`, admin-0 everywhere else.

```bash
python3 data/build_atlas_geojson.py
# → frontend/public/simplified-atlas-extended.geojson (properties.atlas + properties.ttype)
VERSION=7 ./data/build_territory_pmtiles.sh          # includes -L atlas
VERSION=5 ./data/build_territory_edges.sh            # includes --id-field atlas
```

Allowlist must stay in sync with Go (`//go:embed` in `api/claims/atlas.go`) and
`frontend/src/atlasCountries.js` (parity test).

### Territory edge arcs (empire borders)

Shared border LineStrings for adjacent fills — separate from `territories-vN` fills.
Each feature has `id` (`left|right`), `left_id`, `right_id` (lexicographic territory codes).

```bash
./data/build_territory_edges.sh
VERSION=1 ./data/build_territory_edges.sh --upload   # R2 tiles
```

- Extractor: `uv run --script data/extract_territory_edges.py IN.geojson --id-field country|region|colo|atlas -o edges.geojson`
- Output: `data/scratch/territory-edges-v${VERSION}.pmtiles` (layers `country` / `region` / `colo` / `atlas`)
- MUST NOT change `territories-vN` consumers. FE reads `VITE_TERRITORY_EDGES_TILES_URL` when set.

### Chart-density graft (2026-11-28)

Shipped `frontend/public/simplified-*-extended.geojson` had been crushed to ~median 15 verts/region
(second `dp 20%` pass), which looked jagged against the Protomaps basemap. Geometries for IDs that
exist in `data/source-geojson/simplified-{regions,countries-no-antartica}.geojson` were replaced
with those denser polygons (~3× verts; regions ~8.4MB, countries ~6.0MB). ~193 extended-only region
codes stay at the sparse density until a full Overture re-extract + gentler simplify lands.

### Derived region features

`python3 data/derive_ie_provinces.py` adds Ireland's four ISO 3166-2 provinces (IE-C/L/M/U) to
`simplified-regions-extended.geojson` by dissolving the 26 county polygons already in the asset —
the producers report Ireland at province level, the asset holds counties, and both levels are real
ISO. It shells out to `mapshaper -dissolve2` (polygon-aware, so shared county borders leave no
slivers), keeps every county untouched, and is rerunnable: existing provinces are dropped first.
`--check` verifies without writing.

This regenerates a checked-in artifact, which the rule above otherwise discourages; deriving
geometry from geometry already in the asset is the exception, and needs no Overture re-extract.
Verify any such change by area: each province came out at exactly 1.000000 of the summed area of
its counties, with zero interior rings.

### Finer region features

`uv run data/add_finer_regions.py` adds scored subdivisions missing from the region asset (bdg.3 +
bdg.5): KN/ST/AG/PE-LMA, plus GE/MK (coded upstream), CY/RS (name→ISO), and BM/HK/VI (name→MaxMind;
ISO defines no subdivisions). PS/BQ stay out — absent from Overture; see 2q0.

Everything comes from Overture. KN/ST sit at `subtype='county'` and are attributed by ISO name; RS
okruzi the same way at county with Cyrillic names. CY uses Overture's English exonyms against ISO
`localOtherName`. BM/HK/VI only get rows whose names match scored MaxMind codes cleanly (no invented
codes for the other BM parishes / HK districts). GE/MK/AG are `BY_CODE` whole first-order sets.
PE-LMA is punched out of PE-LIM after merge.

Simplify delegates to `data/simplify_geojson.py` (`dp 1%` then `dp 20%`). On a full
coded-region extract that lands ~3.1MB / median 0.042 verts/km, matching the shipped asset.
`--percentage` forces a single pass (additive imports historically used `1%` alone). Do not run
the bare `dp 20%` block below on raw Overture — alone it leaves ~27× too much detail. `--dry-run`
lists what would land.

### PS / BQ / EH (Overture-absent)

Policy: mirror the Cloudflare/MaxMind scoring vocabulary. Overture has no PS geometry and no BQ-SA/BQ-SE, so
`uv run data/add_osm_ps_bq.py` fills the gap:

- **All 16 ISO PS governorates + BQ-BO/SA/SE** from pinned OSM admin relations via Nominatim
  (`primary_source=OpenStreetMap`). Relation ids live in the script; re-verify before bumping.
  PS uses a gentler single-pass `dp 10%` simplify (BQ stays on the default 1%→20% band) so the
  Green Line isn’t cardboard next to denser `IL-*` districts.
- **PS country** via `python3 data/derive_ps_country.py` — `mapshaper -dissolve2` of those
  governorates so country edges match region. Also drops OSM orphan country codes `XW` /
  `XG` (West Bank / Gaza as fake countries; Cloudflare scores `PS` / `PS-*` only).
- **X* orphans + IL/PS snap** via `uv run data/clean_x_codes_and_il_ps.py` — drops every
  country code matching `X[A-Z]` except Kosovo `XK` (the only X* Cloudflare/MaxMind score);
  absorbs Latrun `XZ` into `PS`; clips `IL`/`IL-*` so they no longer overlap `PS`/`PS-*`
  and fills hairline gaps. Run after `derive_ps_country.py`.
- **Bare `region=EH`** (filed under `country=MA`) is deleted — the worker never scores a
  hyphen-free region. **EH country** is not added until a live `country=EH` claim appears.

Same `dp 1%` simplify band on OSM imports. `--dry-run` supported. Re-derive PS after any
PS-* region geometry change, then re-run the IL/PS cleaner; rebuild `territories-vN` so MVT
matches.

Those three are the only geojson `public/` should ever hold. The pre-simplification
intermediates the `-extended` pair was derived from live in `data/source-geojson/`
(`simplified-regions.geojson`, `simplified-countries-no-antartica.geojson`); they sat
in `public/` and shipped 13.8MB unfetched on every deploy until
they were moved out.

**Raw → shipped** (Overture extract, OSM/NE imports). One command; two internal passes
(`dp 1%` then `dp 20%`):

```bash
uv run data/simplify_geojson.py scratch/regions.geojson -o scratch/regions.simp.geojson --report
```

**Legacy second-pass-only** (already at mid density; prefer `simplify_geojson.py` for anything new):

```bash
# backup originals outside public/
mkdir -p /tmp/mapcast-c2-backup
cp frontend/public/simplified-*.geojson /tmp/mapcast-c2-backup/
npx --yes mapshaper frontend/public/simplified-regions-extended.geojson \
  -simplify dp 20% keep-shapes -o force precision=0.00001 gj2008 /tmp/out.geojson
```

Targets (combined three files): raw ≤ 8 MB, gzip ≤ 2 MB. Keep feature counts and
territory-ID sets identical to the pre-shrink assets (`keep-shapes` + no dissolve).
Verify with a before/after ID manifest (property keys `colo` / `region` / `country`).
