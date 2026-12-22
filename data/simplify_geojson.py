#!/usr/bin/env -S uv run --script
"""Raw → shipped GeoJSON simplification (mapcast-0bb).

The `dp 20% keep-shapes` block in data/AGENTS.md is a *second* shrink over assets that were
already GUI-simplified. On raw Overture it leaves ~27× too much detail (mapcast-83d).

This is the raw → shipped recipe (two mapshaper passes):

    # pass A — crush raw Overture
    npx mapshaper IN.geojson -simplify dp 1% keep-shapes -o tmp.geojson
    # pass B — the historical second shrink (was the only documented pass; insufficient alone)
    npx mapshaper tmp.geojson -simplify dp 20% keep-shapes \\
      -o force precision=0.00001 gj2008 OUT.geojson

Measured 2026-10-02 on Overture 2026-08-19.0:

bdg.3 set (27 KN/ST/AG/PE-LMA), vs shipped small-island band (~0.15 verts/km):

| setting            | median verts/km | vs island band |
|--------------------|-----------------|----------------|
| raw                | 20.5            | ~137×          |
| dp 20% alone       | 4.10            | ~27×           |
| dp 1% alone        | 0.38            | ~2.5×          |
| **dp 1% → dp 20%** | **~0.15–0.25**  | **~1–1.6×**    |

Full coded-region extract (3,553 features):

| setting            | size   | median verts/km |
|--------------------|--------|-----------------|
| shipped asset      | 3.05MB | 0.040           |
| dp 1% alone        | 8.54MB | 0.110           |
| **dp 1% → dp 20%** | **3.08MB** | **0.042**   |

So the old `dp 20%` block was never wrong — it was the *second* pass. Pass A (`dp 1%`)
was the missing piece. Together they reproduce the shipped density band.

Also flattens GDAL `GeometryCollection` rows (land poly + stray lines) to MultiPolygon before
mapshaper — otherwise mapshaper splits the output into per-type files.

`--percentage` runs a *single* dp pass (for experiments / small additive imports). Default is
the two-pass recipe.

    uv run data/simplify_geojson.py IN.geojson -o OUT.geojson
    uv run data/simplify_geojson.py IN.geojson --report
    uv run data/simplify_geojson.py IN.geojson --report --codes KN-03,ST-01

Also importable: `from simplify_geojson import simplify_file, density_rows`.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from statistics import median

# The raw→shipped recipe (two passes). Keep in sync with the docstring and data/AGENTS.md.
PASS_A = ["dp", "1%", "keep-shapes"]
PASS_B = ["dp", "20%", "keep-shapes"]
OUTPUT_ARGS = ["force", "precision=0.00001", "gj2008"]


def ring_len_km(coords: list) -> float:
    """Perimeter in km; lon deltas scaled by cos(mid-lat) (same metric as mapcast-83d)."""
    if len(coords) < 2:
        return 0.0
    km = 0.0
    for (lon1, lat1), (lon2, lat2) in zip(coords, coords[1:]):
        mid_lat = math.radians((lat1 + lat2) / 2)
        dx = (lon2 - lon1) * 111.32 * math.cos(mid_lat)
        dy = (lat2 - lat1) * 110.57
        km += math.hypot(dx, dy)
    return km


def _polygon_parts(geom: dict | None) -> list[list]:
    """Return polygon coordinate arrays, flattening GeometryCollections."""
    if not geom:
        return []
    gtype = geom.get("type")
    if gtype == "Polygon":
        return [geom["coordinates"]]
    if gtype == "MultiPolygon":
        return list(geom["coordinates"])
    if gtype == "GeometryCollection":
        parts: list[list] = []
        for child in geom.get("geometries") or []:
            parts.extend(_polygon_parts(child))
        return parts
    return []


def as_polygon_geometry(geom: dict | None) -> dict | None:
    """Drop non-polygon members so mapshaper does not split the file by geometry type."""
    parts = _polygon_parts(geom)
    if not parts:
        return None
    if len(parts) == 1:
        return {"type": "Polygon", "coordinates": parts[0]}
    return {"type": "MultiPolygon", "coordinates": parts}


def geom_verts_perimeter(geom: dict) -> tuple[int, float]:
    verts = 0
    peri = 0.0
    for poly in _polygon_parts(geom):
        for ring in poly:
            verts += len(ring)
            peri += ring_len_km(ring)
    return verts, peri


def clean_feature_collection(geojson: dict) -> dict:
    """Rewrite GeometryCollections to MultiPolygon; drop features with no polygon area."""
    cleaned = []
    for f in geojson.get("features") or []:
        geom = as_polygon_geometry(f.get("geometry"))
        if geom is None:
            continue
        cleaned.append({**f, "geometry": geom})
    return {**geojson, "features": cleaned}


def density_rows(features: list[dict], id_key: str = "region") -> list[dict]:
    rows = []
    for f in features:
        props = f.get("properties") or {}
        code = props.get(id_key) or props.get("country") or props.get("id")
        verts, peri = geom_verts_perimeter(f["geometry"])
        if peri <= 0:
            continue
        rows.append(
            {
                "id": code,
                "country": props.get("country"),
                "verts": verts,
                "perimeter_km": peri,
                "verts_per_km": verts / peri,
            }
        )
    return rows


def summarize(rows: list[dict]) -> str:
    if not rows:
        return "no measurable features"
    dens = sorted(r["verts_per_km"] for r in rows)
    n = len(dens)
    return (
        f"n={n} median={median(dens):.3f} "
        f"p10={dens[n // 10]:.3f} p90={dens[9 * n // 10]:.3f} "
        f"min={dens[0]:.3f} max={dens[-1]:.3f} verts/km"
    )


def _run_mapshaper(src: Path, dest: Path, simplify_args: list[str]) -> None:
    proc = subprocess.run(
        [
            "npx", "--yes", "mapshaper", str(src),
            "-simplify", *simplify_args,
            "-o", *OUTPUT_ARGS, "format=geojson", str(dest),
        ],
        capture_output=True,
        text=True,
    )
    if proc.returncode != 0:
        raise SystemExit(f"mapshaper failed:\n{proc.stderr or proc.stdout}")
    if dest.exists():
        return
    # mapshaper suffixes (out1.geojson) when multiple layers slip through
    parts = sorted(dest.parent.glob(f"{dest.stem}*.geojson"))
    if not parts:
        raise SystemExit(f"mapshaper wrote nothing; stderr:\n{proc.stderr}")
    merged: list[dict] = []
    for part in parts:
        merged.extend(json.loads(part.read_text()).get("features") or [])
    dest.write_text(
        json.dumps({"type": "FeatureCollection", "features": merged}, separators=(",", ":"))
    )


def simplify_file(src: Path, dest: Path, percentage: str | None = None) -> Path:
    """
    Raw→shipped mapshaper recipe.

    Default: dp 1% then dp 20%. Pass `--percentage` / `percentage=` for a single dp pass
    (used by experiments; small additive imports may prefer single-pass too).
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    cleaned = clean_feature_collection(json.loads(src.read_text()))
    with tempfile.TemporaryDirectory() as tmp:
        clean_path = Path(tmp) / "clean.geojson"
        mid_path = Path(tmp) / "mid.geojson"
        out_path = Path(tmp) / "out.geojson"
        clean_path.write_text(json.dumps(cleaned, separators=(",", ":")))
        if percentage is not None:
            _run_mapshaper(clean_path, out_path, ["dp", percentage, "keep-shapes"])
        else:
            _run_mapshaper(clean_path, mid_path, PASS_A)
            _run_mapshaper(mid_path, out_path, PASS_B)
        dest.write_text(out_path.read_text())
    return dest


def simplify_features(features: list[dict], percentage: str | None = None) -> list[dict]:
    """Simplify a feature list in memory via a temp geojson round-trip."""
    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / "raw.geojson"
        out = Path(tmp) / "out.geojson"
        raw.write_text(json.dumps({"type": "FeatureCollection", "features": features}))
        simplify_file(raw, out, percentage=percentage)
        return json.loads(out.read_text())["features"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("input", type=Path, help="GeoJSON FeatureCollection")
    parser.add_argument("-o", "--output", type=Path, help="write simplified GeoJSON here")
    parser.add_argument(
        "--percentage",
        default=None,
        help="single dp pass at this percentage (default: two-pass 1%% then 20%%)",
    )
    parser.add_argument("--report", action="store_true", help="print verts/km summary")
    parser.add_argument("--id-key", default="region", help="property used as feature id")
    parser.add_argument("--codes", default=None, help="comma-separated ids to highlight")
    args = parser.parse_args()

    if args.output:
        simplify_file(args.input, args.output, percentage=args.percentage)
        print(
            f"wrote {args.output} ({args.output.stat().st_size / 2**20:.2f}MB)",
            file=sys.stderr,
        )
        geojson = json.loads(args.output.read_text())
    else:
        geojson = clean_feature_collection(json.loads(args.input.read_text()))

    if args.report or not args.output:
        rows = density_rows(geojson["features"], id_key=args.id_key)
        print(summarize(rows))
        if args.codes:
            want = {c.strip() for c in args.codes.split(",") if c.strip()}
            for r in rows:
                if r["id"] in want:
                    print(
                        f"  {r['id']:8s} {r['verts']:5d} verts  "
                        f"{r['perimeter_km']:8.1f} km  {r['verts_per_km']:.3f} v/km"
                    )


if __name__ == "__main__":
    main()
