#!/usr/bin/env -S uv run python
"""Assign land H3 cells to the nearest Cloudflare colo and write dissolved GeoJSON.

Inputs:
  - data/source-geojson/simplified-countries-no-antartica.geojson (land mask)
  - data/cloudflare_dc_colos.json (colo seeds; refresh via fetch_cloudflare_colos.py)

Default resolution is 5. Does **not** Mapshaper-simplify — hex edges stay exact.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import polars as pl
import polars_h3 as plh3
from shapely import from_wkt
from shapely.geometry import mapping, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent
DEFAULT_COUNTRIES = ROOT / "source-geojson" / "simplified-countries-no-antartica.geojson"
DEFAULT_COLOS = ROOT / "cloudflare_dc_colos.json"
DEFAULT_OUT = ROOT / "scratch" / "fixed-colo.geojson"


def _countries_wkt(path: Path) -> pl.DataFrame:
    geo = json.loads(path.read_text())
    rows = []
    for feat in geo["features"]:
        geom = shape(feat["geometry"])
        if geom.is_empty:
            continue
        # Fix mild invalidity from Mapshaper so polygon_to_cells doesn't choke.
        if not geom.is_valid:
            geom = geom.buffer(0)
        rows.append({"wkt": geom.wkt})
    return pl.DataFrame(rows)


def _land_cells(countries: pl.DataFrame, resolution: int) -> pl.Series:
    print(f"polygon_to_cells res={resolution}…", file=sys.stderr)
    covered = countries.with_columns(
        cells=plh3.polygon_to_cells("wkt", resolution=resolution)
    )
    cells = (
        covered.select(pl.col("cells").explode().alias("cell"))
        .drop_nulls()
        .unique()
        .sort("cell")
    )
    # Drop antimeridian-straddling hexes (centers within 1° of ±180).
    # Same idea as the old notebook; keeps dissolve from wrapping the globe.
    cells = (
        cells.with_columns(lng=plh3.cell_to_lng("cell"))
        .filter(pl.col("lng").abs() < 179.0)
        .select("cell")
    )
    print(f"  land cells: {cells.height}", file=sys.stderr)
    return cells["cell"]


def _colo_seeds(path: Path, resolution: int) -> pl.DataFrame:
    raw = json.loads(path.read_text())
    rows = []
    for colo, meta in raw.items():
        rows.append(
            {
                "colo": colo,
                "country": meta.get("cca2") or "",
                "city": meta.get("city") or "",
                "lat": float(meta["lat"]),
                "lon": float(meta["lon"]),
                "name": meta.get("name") or meta.get("city") or colo,
                "region": meta.get("region") or "",
            }
        )
    df = pl.DataFrame(rows).with_columns(
        cell=plh3.latlng_to_cell("lat", "lon", resolution=resolution)
    )
    print(f"colo seeds: {df.height}", file=sys.stderr)
    return df


def _nearest_land_cell(cell: int, land: set[int], taken: set[int], max_k: int = 40) -> int:
    """Find nearest land cell for `cell`, preferring cells not already in `taken`."""
    if cell in land and cell not in taken:
        return cell
    for k in range(0 if cell in land else 1, max_k + 1):
        disk = (
            pl.DataFrame({"cell": [cell]})
            .select(plh3.grid_disk("cell", k).alias("disk"))
            .explode("disk")["disk"]
            .to_list()
        )
        # Prefer free land cells; fall back to any land cell at this ring.
        free = [int(c) for c in disk if int(c) in land and int(c) not in taken]
        if free:
            return free[0]
        any_land = [int(c) for c in disk if int(c) in land]
        if any_land and k == max_k:
            return any_land[0]
    raise SystemExit(f"could not snap cell {cell} to free land within k={max_k}")


def _snap_seeds_to_land(seeds: pl.DataFrame, land: set[int], resolution: int) -> pl.DataFrame:
    """Snap ocean seeds to land and give colliding seeds distinct land cells."""
    # Stable order so collisions resolve deterministically.
    rows = sorted(seeds.iter_rows(named=True), key=lambda r: r["colo"])
    taken: set[int] = set()
    out = []
    for row in rows:
        cell = int(row["cell"])
        snapped = _nearest_land_cell(cell, land, taken)
        if snapped != cell:
            print(
                f"    snap {row['colo']}: {cell} → {snapped}",
                file=sys.stderr,
            )
        row = dict(row)
        row["cell"] = snapped
        taken.add(snapped)
        out.append(row)
    return pl.DataFrame(out)


def _bfs_assign(
    seeds: pl.DataFrame, land_cells: pl.Series, resolution: int
) -> pl.DataFrame:
    """Multi-source BFS over the land H3 graph; first reach wins (seed=42 shuffle)."""
    land = set(int(c) for c in land_cells.to_list())
    land_df = pl.DataFrame({"cell": land_cells}).unique()
    seeds = _snap_seeds_to_land(seeds, land, resolution=resolution)

    # Dedupe seed cells (two colos in same hex → keep first after shuffle).
    frontier = (
        seeds.sample(fraction=1.0, seed=42)
        .unique(subset=["cell"], keep="first")
        .with_columns(distance=pl.lit(0))
        .select(
            ["colo", "country", "city", "lat", "lon", "name", "region", "cell", "distance"]
        )
    )
    claimed = frontier
    step = frontier
    n = 0
    while step.height:
        nxt = (
            step.with_columns(disk=plh3.grid_disk("cell", 1))
            .explode("disk")
            .filter(pl.col("disk") != pl.col("cell"))
            .with_columns(distance=pl.col("distance") + 1)
            .select(pl.exclude("cell"))
            .rename({"disk": "cell"})
            .join(land_df, on="cell", how="semi")
            .join(claimed.select("cell"), on="cell", how="anti")
            .sample(fraction=1.0, seed=42)
            .unique(subset=["cell"], keep="first")
            .select(
                ["colo", "country", "city", "lat", "lon", "name", "region", "cell", "distance"]
            )
        )
        if nxt.height == 0:
            break
        claimed = pl.concat([claimed, nxt])
        step = nxt
        n += 1
        if n % 5 == 0 or nxt.height < 1000:
            print(
                f"  BFS step {n}: +{nxt.height} (claimed {claimed.height})",
                file=sys.stderr,
            )

    out = claimed.drop("distance")
    print(f"assigned cells: {out.height} / land {land_df.height}", file=sys.stderr)
    return out


def _dissolve_geojson(assigned: pl.DataFrame, out: Path) -> None:
    print("dissolving cells → multipolygons…", file=sys.stderr)
    dissolved = (
        assigned.group_by("colo")
        .agg(
            pl.col("cell"),
            pl.col("country").first(),
            pl.col("city").first(),
            pl.col("lat").first(),
            pl.col("lon").first(),
            pl.col("name").first(),
            pl.col("region").first(),
        )
        .with_columns(wkt=plh3.cells_to_multi_polygon_wkt("cell"))
        .drop("cell")
        .sort("colo")
    )

    features = []
    for row in dissolved.iter_rows(named=True):
        geom = from_wkt(row["wkt"])
        if geom.is_empty:
            print(f"  skip empty {row['colo']}", file=sys.stderr)
            continue
        # Tiny buffer in WebMercator to close hex edge slivers before export
        # (same rationale as the old notebook).
        fixed = (
            unary_union([geom])
            .buffer(0)
        )
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "colo": row["colo"],
                    "country": row["country"],
                    "city": row["city"],
                    "lat": row["lat"],
                    "lon": row["lon"],
                    "name": row["name"],
                    "region": row["region"],
                },
                "geometry": mapping(fixed),
            }
        )

    fc = {"type": "FeatureCollection", "features": features}
    out.parent.mkdir(parents=True, exist_ok=True)
    # Compact-ish GeoJSON (no indent) — r5 rings are large.
    out.write_text(json.dumps(fc, separators=(",", ":")))
    mb = out.stat().st_size / 1e6
    print(f"wrote {out} ({len(features)} features, {mb:.1f} MB)", file=sys.stderr)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--countries", type=Path, default=DEFAULT_COUNTRIES)
    ap.add_argument("--colos", type=Path, default=DEFAULT_COLOS)
    ap.add_argument("-o", "--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--resolution", type=int, default=5)
    args = ap.parse_args()

    for p in (args.countries, args.colos):
        if not p.is_file():
            raise SystemExit(f"missing {p}")

    countries = _countries_wkt(args.countries)
    land = _land_cells(countries, args.resolution)
    seeds = _colo_seeds(args.colos, args.resolution)
    assigned = _bfs_assign(seeds, land, resolution=args.resolution)
    _dissolve_geojson(assigned, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
