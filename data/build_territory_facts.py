#!/usr/bin/env -S uv run --script
"""Build versioned territory facts (area + best-effort country metadata).

Reads the shipped choropleth GeoJSON under ``frontend/public/``, computes CRS-aware
``area_km2`` for every country and region polygon, enriches countries from the pinned
`mledoze/countries <https://github.com/mledoze/countries>`_ export (language names),
World Bank 2023 population, and flagcdn.com PNG URLs, and writes:

- ``scratch/territory-facts-v{VERSION}.geoparquet`` — full table + geometry
- ``scratch/territory-facts-countries-v{VERSION}.json`` — small FE subset (countries)
- ``scratch/territory-facts-areas-v{VERSION}.json`` — id → area_km2 for all territories

GeoPolars spike: ``geopolars==0.1.0`` imports against ``polars>=2`` but calls
``polars.datatypes.BaseExtension``, which Polars 2.2 removed — install succeeds, import
fails. Area therefore uses GeoPandas → EPSG:6933 (equal-area metres). Revisit when
GeoPolars tracks a compatible Polars release.

Run:

    uv run data/build_territory_facts.py
    uv run data/build_territory_facts.py --publish-fe   # copy countries JSON → frontend/public
    uv run data/build_territory_facts.py --check-us     # spot-check US area only

Optional: ``--refresh-metadata`` re-downloads the countries JSON cache.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "geopandas>=1.1.1",
#   "pyarrow>=18.0.0",
# ]
# ///

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely.geometry import shape

DATA_DIR = Path(__file__).resolve().parent
REPO_ROOT = DATA_DIR.parent
DEFAULT_COUNTRIES_GEO = (
    REPO_ROOT / "frontend/public/simplified-countries-no-antartica-extended.geojson"
)
DEFAULT_REGIONS_GEO = REPO_ROOT / "frontend/public/simplified-regions-extended.geojson"
SCRATCH = DATA_DIR / "scratch"
CACHE_DIR = DATA_DIR / "cache"
METADATA_URL = (
    "https://raw.githubusercontent.com/mledoze/countries/master/countries.json"
)
METADATA_CACHE = CACHE_DIR / "mledoze-countries.json"
# World Bank open API — latest calendar year with data per country (ISO2 id).
POPULATION_URL = (
    "https://api.worldbank.org/v2/country/all/indicator/SP.POP.TOTL"
    "?format=json&date=2023&per_page=400"
)
POPULATION_CACHE = CACHE_DIR / "worldbank-population-2023.json"
FLAG_CDN_TEMPLATE = "https://flagcdn.com/w40/{cca2}.png"
FACTS_VERSION = 1
AREA_CRS = "EPSG:6933"  # WGS 84 / World Equidistant Cylindrical (equal-area, metres)


def geopolars_import_error() -> str | None:
    try:
        import geopolars as gpl  # noqa: F401
    except Exception as exc:  # pragma: no cover - environment-dependent
        return f"{type(exc).__name__}: {exc}"
    return None


def load_geojson_features(path: Path, id_field: str, ttype: str) -> list[dict]:
    geo = json.loads(path.read_text())
    rows: list[dict] = []
    for feat in geo.get("features") or []:
        props = feat.get("properties") or {}
        tid = props.get(id_field)
        if not tid:
            continue
        geom = shape(feat["geometry"])
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = geom.buffer(0)
        rows.append(
            {
                "id": str(tid),
                "ttype": ttype,
                "primary_name": props.get("primary_name") or props.get("country_primary_name"),
                "geometry": geom,
            }
        )
    return rows


def area_km2_geopandas(gdf: gpd.GeoDataFrame) -> pd.Series:
    projected = gdf.to_crs(AREA_CRS)
    return (projected.geometry.area / 1_000_000).astype("float64")


def _download(url: str, dest: Path) -> None:
    print(f"Downloading {url}…", file=sys.stderr)
    req = urllib.request.Request(url, headers={"User-Agent": "acklas-data/territory-facts"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        dest.write_bytes(resp.read())


def fetch_population_by_iso2(refresh: bool) -> dict[str, int]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if refresh or not POPULATION_CACHE.exists():
        _download(POPULATION_URL, POPULATION_CACHE)
    payload = json.loads(POPULATION_CACHE.read_text())
    rows = payload[1] if isinstance(payload, list) and len(payload) > 1 else []
    by_iso2: dict[str, int] = {}
    for row in rows:
        iso2 = (row.get("country") or {}).get("id")
        value = row.get("value")
        if not iso2 or value is None:
            continue
        by_iso2[str(iso2).upper()] = int(value)
    return by_iso2


def fetch_country_metadata(refresh: bool) -> dict[str, dict]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if refresh or not METADATA_CACHE.exists():
        _download(METADATA_URL, METADATA_CACHE)
    population = fetch_population_by_iso2(refresh=refresh)
    raw = json.loads(METADATA_CACHE.read_text())
    by_cca2: dict[str, dict] = {}
    for entry in raw:
        cca2 = entry.get("cca2")
        if not cca2:
            continue
        code = str(cca2).upper()
        langs = entry.get("languages") or {}
        lang_str = ", ".join(sorted(langs.values())) if langs else None
        by_cca2[code] = {
            "population": population.get(code),
            "languages": lang_str,
            "flag_url": FLAG_CDN_TEMPLATE.format(cca2=code.lower()),
        }
    return by_cca2


def build_frame(
    countries_geo: Path,
    regions_geo: Path,
) -> gpd.GeoDataFrame:
    rows = load_geojson_features(countries_geo, "country", "country")
    rows += load_geojson_features(regions_geo, "region", "region")
    if not rows:
        raise SystemExit("No features loaded — check GeoJSON paths")
    gdf = gpd.GeoDataFrame(rows, geometry="geometry", crs="EPSG:4326")
    gdf["area_km2"] = area_km2_geopandas(gdf)
    gdf["facts_version"] = FACTS_VERSION
    gdf["area_method"] = "geopandas_epsg6933"
    return gdf


def attach_country_metadata(gdf: gpd.GeoDataFrame, meta: dict[str, dict]) -> gpd.GeoDataFrame:
    populations: list[int | None] = []
    languages: list[str | None] = []
    flag_urls: list[str | None] = []
    for _, row in gdf.iterrows():
        if row["ttype"] != "country":
            populations.append(None)
            languages.append(None)
            flag_urls.append(None)
            continue
        m = meta.get(str(row["id"]).upper(), {})
        populations.append(m.get("population"))
        languages.append(m.get("languages"))
        flag_urls.append(m.get("flag_url"))
    gdf = gdf.copy()
    gdf["population"] = populations
    gdf["languages"] = languages
    gdf["flag_url"] = flag_urls
    return gdf


def write_outputs(
    gdf: gpd.GeoDataFrame,
    out_dir: Path,
    publish_fe: bool,
) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    gp_path = out_dir / f"territory-facts-v{FACTS_VERSION}.geoparquet"
    countries_path = out_dir / f"territory-facts-countries-v{FACTS_VERSION}.json"
    areas_path = out_dir / f"territory-facts-areas-v{FACTS_VERSION}.json"

    gdf.to_parquet(gp_path, index=False)
    print(f"Wrote {gp_path} ({gp_path.stat().st_size:,} bytes)", file=sys.stderr)

    countries = gdf[gdf["ttype"] == "country"]
    country_payload = {
        "version": FACTS_VERSION,
        "generated_at": stamp,
        "area_method": "geopandas_epsg6933",
        "geopolars_status": geopolars_import_error() or "import_ok_unused",
        "by_id": {
            row["id"]: {
                "ttype": "country",
                "area_km2": round(float(row["area_km2"]), 1),
                "population": int(row["population"])
                if row["population"] is not None and not pd.isna(row["population"])
                else None,
                "languages": row["languages"],
                "flag_url": row["flag_url"],
                "primary_name": row["primary_name"],
            }
            for _, row in countries.iterrows()
        },
    }
    countries_path.write_text(json.dumps(country_payload, indent=2, ensure_ascii=False) + "\n")
    print(f"Wrote {countries_path} ({countries_path.stat().st_size:,} bytes)", file=sys.stderr)

    areas_payload = {
        "version": FACTS_VERSION,
        "generated_at": stamp,
        "area_method": "geopandas_epsg6933",
        "by_id": {
            row["id"]: round(float(row["area_km2"]), 1)
            for _, row in gdf.iterrows()
        },
    }
    areas_path.write_text(json.dumps(areas_payload, separators=(",", ":")) + "\n")
    print(f"Wrote {areas_path} ({areas_path.stat().st_size:,} bytes)", file=sys.stderr)

    if publish_fe:
        fe_path = REPO_ROOT / "frontend/public/territory-facts-countries.json"
        fe_path.write_text(countries_path.read_text())
        print(f"Published {fe_path}", file=sys.stderr)


def check_us(gdf: gpd.GeoDataFrame) -> None:
    us = gdf[(gdf["id"] == "US") & (gdf["ttype"] == "country")]
    if us.empty:
        raise SystemExit("US row missing from facts frame")
    km2 = float(us.iloc[0]["area_km2"])
    print(f"US area_km2 (EPSG:6933): {km2:,.0f}")
    # CIA Factbook land area ~9.15M km²; simplified polygons often read high but same order.
    if not (5_000_000 <= km2 <= 15_000_000):
        raise SystemExit(f"US area_km2 out of expected range: {km2}")
    print("US area spot-check OK (order-of-magnitude sane)")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--countries-geo", type=Path, default=DEFAULT_COUNTRIES_GEO)
    parser.add_argument("--regions-geo", type=Path, default=DEFAULT_REGIONS_GEO)
    parser.add_argument("--out-dir", type=Path, default=SCRATCH)
    parser.add_argument("--refresh-metadata", action="store_true")
    parser.add_argument("--publish-fe", action="store_true")
    parser.add_argument("--check-us", action="store_true")
    args = parser.parse_args()

    gp_err = geopolars_import_error()
    if gp_err:
        print(f"GeoPolars skipped ({gp_err})", file=sys.stderr)
    else:
        print("GeoPolars import OK (area still uses GeoPandas EPSG:6933 this run)", file=sys.stderr)

    gdf = build_frame(args.countries_geo, args.regions_geo)
    meta = fetch_country_metadata(refresh=args.refresh_metadata)
    gdf = attach_country_metadata(gdf, meta)

    if args.check_us:
        check_us(gdf)
        return

    write_outputs(gdf, args.out_dir, publish_fe=args.publish_fe)
    check_us(gdf)


if __name__ == "__main__":
    main()