#!/usr/bin/env python3
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "geopandas>=1.1.1",
#   "shapely>=2.0",
# ]
# ///
"""Extract shared border arcs between adjacent territory polygons.

Emits LineString/MultiLineString GeoJSON features with:
  id       — stable "{left_id}|{right_id}" (lexicographic)
  left_id  — territory code on one side
  right_id — territory code on the other side

Used by build_territory_edges.sh → tippecanoe territory-edges-vN.pmtiles.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import geopandas as gpd
from shapely import STRtree, make_valid
from shapely.geometry import LineString, MultiLineString, mapping
from shapely.ops import linemerge, unary_union


def _as_lines(geom):
    """Reduce an intersection geom to linework only (drop points/polygons)."""
    if geom is None or geom.is_empty:
        return None
    t = geom.geom_type
    if t in ("LineString", "LinearRing"):
        return LineString(geom.coords) if t == "LinearRing" else geom
    if t == "MultiLineString":
        return geom
    if t == "GeometryCollection":
        parts = []
        for g in geom.geoms:
            line = _as_lines(g)
            if line is not None and not line.is_empty:
                parts.append(line)
        if not parts:
            return None
        merged = unary_union(parts)
        if merged.is_empty:
            return None
        if merged.geom_type == "LineString":
            return merged
        if merged.geom_type == "MultiLineString":
            try:
                lm = linemerge(merged)
                return lm if not lm.is_empty else merged
            except ValueError:
                return merged
        return _as_lines(merged)
    # Polygon / MultiPolygon / Point — not a shared border arc
    return None


def extract_shared_edges(gdf: gpd.GeoDataFrame, id_field: str) -> list[dict]:
    """Return GeoJSON Feature dicts for each unique shared border between ids."""
    if id_field not in gdf.columns:
        raise SystemExit(f"missing id field {id_field!r}; columns={list(gdf.columns)}")

    # Repair invalid rings, then one geometry per territory id.
    work = gdf[[id_field, "geometry"]].dropna(subset=[id_field]).copy()
    work["geometry"] = work.geometry.map(lambda g: make_valid(g) if g is not None else g)
    work = work[~work.geometry.is_empty & work.geometry.notna()]

    def _merge_group(series):
        parts = [g for g in series.tolist() if g is not None and not g.is_empty]
        if not parts:
            return None
        if len(parts) == 1:
            return parts[0]
        try:
            return unary_union(parts)
        except Exception:
            # Overlapping/invalid siblings: keep largest by area.
            return max(parts, key=lambda g: g.area)

    dissolved = (
        work.groupby(id_field, as_index=False)
        .agg(geometry=("geometry", _merge_group))
    )
    dissolved = gpd.GeoDataFrame(dissolved, geometry="geometry", crs=gdf.crs)
    dissolved = dissolved[dissolved.geometry.notna() & ~dissolved.geometry.is_empty]
    ids = [str(v) for v in dissolved[id_field].tolist()]
    geoms = list(dissolved.geometry)
    tree = STRtree(geoms)
    seen: set[tuple[str, str]] = set()
    features: list[dict] = []

    for i, (tid, geom) in enumerate(zip(ids, geoms)):
        if geom is None or geom.is_empty:
            continue
        for j in tree.query(geom):
            j = int(j)
            if j <= i:
                continue
            other = geoms[j]
            if other is None or other.is_empty:
                continue
            if not geom.touches(other) and not geom.intersects(other):
                continue
            shared = _as_lines(geom.intersection(other))
            if shared is None or shared.is_empty:
                continue
            left, right = sorted((tid, ids[j]))
            key = (left, right)
            if key in seen:
                continue
            seen.add(key)
            # Flatten MultiLineString into one feature (MapLibre fine with MultiLineString).
            if isinstance(shared, (LineString, MultiLineString)):
                geom_out = shared
            else:
                continue
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "id": f"{left}|{right}",
                        "left_id": left,
                        "right_id": right,
                    },
                    "geometry": mapping(geom_out),
                }
            )
    return features


def write_feature_collection(features: list[dict], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    fc = {"type": "FeatureCollection", "features": features}
    out_path.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("input", type=Path, help="Polygon GeoJSON (country/region/colo)")
    p.add_argument("-o", "--output", type=Path, required=True, help="Edge LineString GeoJSON")
    p.add_argument(
        "--id-field",
        required=True,
        help="Property used as territory id (country | region | colo)",
    )
    args = p.parse_args(argv)

    if not args.input.is_file():
        print(f"missing input {args.input}", file=sys.stderr)
        return 1

    gdf = gpd.read_file(args.input)
    features = extract_shared_edges(gdf, args.id_field)
    write_feature_collection(features, args.output)
    print(f"wrote {len(features)} edges → {args.output}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
