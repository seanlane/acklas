#!/usr/bin/env python3
"""Punch metropolitan Lima (PE-LMA) out of Lima region (PE-LIM).

Peruvian admin reality (post-2002 regionalization, mirrored in ISO 3166-2:PE): PE-LMA is a
first-order unit *beside* PE-LIM, not inside it. Región Lima's capital is Huacho; the capital
province is under the Metropolitan Municipality. INEI draws them as siblings.

Overture files metro Lima as a county under region=PE-LIM, so a naive add of PE-LMA left both
polygons covering the same ground — and both are claimed in the live snapshot. This erases
PE-LMA from PE-LIM so the asset matches the partition, not a stack.

    python3 data/partition_pe_lima.py           # rewrite asset
    python3 data/partition_pe_lima.py --check   # verify no overlap; exit 1 if still stacked

Uses mapshaper -erase (same toolchain as derive_ie_provinces / add_finer_regions).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
DEFAULT_ASSET = REPO / "frontend/public/simplified-regions-extended.geojson"
PARENT = "PE-LIM"
CHILD = "PE-LMA"


def find_feature(features: list, code: str) -> dict:
    matches = [f for f in features if f.get("properties", {}).get("region") == code]
    if len(matches) != 1:
        raise SystemExit(f"expected exactly one {code}, found {len(matches)}")
    return matches[0]


def erase(parent: dict, child: dict) -> dict:
    with tempfile.TemporaryDirectory() as tmp:
        t = Path(tmp)
        parent_path = t / "parent.geojson"
        child_path = t / "child.geojson"
        out_path = t / "out.geojson"
        parent_path.write_text(json.dumps({"type": "FeatureCollection", "features": [parent]}))
        child_path.write_text(json.dumps({"type": "FeatureCollection", "features": [child]}))
        subprocess.run(
            [
                "npx", "--yes", "mapshaper",
                str(parent_path), str(child_path), "combine-files",
                "-erase", f"target={parent_path.stem}", f"source={child_path.stem}",
                "-o", "force", "precision=0.00001", "gj2008", str(out_path),
            ],
            check=True,
            capture_output=True,
        )
        out = json.loads(out_path.read_text())
        if len(out["features"]) != 1:
            raise SystemExit(f"erase produced {len(out['features'])} features, expected 1")
        result = out["features"][0]
        result["properties"] = parent["properties"]
        return result


def ring_area(ring: list) -> float:
    """Shoelace area in deg² (sign ignored). Good enough to detect a hole punch."""
    a = 0.0
    for i in range(len(ring) - 1):
        x0, y0 = ring[i][0], ring[i][1]
        x1, y1 = ring[i + 1][0], ring[i + 1][1]
        a += x0 * y1 - x1 * y0
    return abs(a) * 0.5


def poly_area(feature: dict) -> float:
    geom = feature["geometry"]
    if geom["type"] == "Polygon":
        return ring_area(geom["coordinates"][0]) - sum(
            ring_area(h) for h in geom["coordinates"][1:]
        )
    if geom["type"] == "MultiPolygon":
        total = 0.0
        for poly in geom["coordinates"]:
            total += ring_area(poly[0]) - sum(ring_area(h) for h in poly[1:])
        return total
    raise SystemExit(f"unsupported geometry {geom['type']}")


def centroid_of(feature: dict) -> tuple[float, float]:
    """Rough outer-ring centroid of the first polygon."""
    geom = feature["geometry"]
    ring = geom["coordinates"][0][0] if geom["type"] == "MultiPolygon" else geom["coordinates"][0]
    xs = [p[0] for p in ring[:-1]]
    ys = [p[1] for p in ring[:-1]]
    return sum(xs) / len(xs), sum(ys) / len(ys)


def point_in_feature(lon: float, lat: float, feature: dict) -> bool:
    """Ray-cast against outer rings, subtracting holes (simple even-odd per polygon)."""

    def in_ring(ring: list) -> bool:
        inside = False
        n = len(ring) - 1
        j = n - 1
        for i in range(n):
            xi, yi = ring[i][0], ring[i][1]
            xj, yj = ring[j][0], ring[j][1]
            if ((yi > lat) != (yj > lat)) and (
                lon < (xj - xi) * (lat - yi) / (yj - yi + 1e-30) + xi
            ):
                inside = not inside
            j = i
        return inside

    geom = feature["geometry"]
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]]
    for poly in polys:
        if in_ring(poly[0]) and not any(in_ring(h) for h in poly[1:]):
            return True
    return False


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--asset", type=Path, default=DEFAULT_ASSET)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    geojson = json.loads(args.asset.read_text())
    features = geojson["features"]
    parent = find_feature(features, PARENT)
    child = find_feature(features, CHILD)
    cx, cy = centroid_of(child)

    if args.check:
        if point_in_feature(cx, cy, parent):
            raise SystemExit(
                f"FAIL: {CHILD} centroid still inside {PARENT} — run without --check"
            )
        print(
            f"OK: {CHILD} centroid outside {PARENT} "
            f"(areas deg²: {PARENT}={poly_area(parent):.4f}, {CHILD}={poly_area(child):.4f})"
        )
        return

    before = poly_area(parent)
    if not point_in_feature(cx, cy, parent):
        print(f"{PARENT} already excludes {CHILD} centroid; nothing to do")
        return

    punched = erase(parent, child)
    after = poly_area(punched)
    if after >= before * 0.99:
        raise SystemExit(
            f"erase barely changed {PARENT} area ({before:.4f} -> {after:.4f} deg²); aborting"
        )
    if point_in_feature(cx, cy, punched):
        raise SystemExit(f"erase left {CHILD} centroid inside {PARENT}")

    for i, f in enumerate(features):
        if f.get("properties", {}).get("region") == PARENT:
            features[i] = punched
            break

    args.asset.write_text(json.dumps(geojson, separators=(",", ":")))
    print(
        f"{args.asset.name}: punched {CHILD} out of {PARENT} "
        f"(area {before:.4f} -> {after:.4f} deg², "
        f"{args.asset.stat().st_size / 2**20:.2f}MB)"
    )


if __name__ == "__main__":
    main()
