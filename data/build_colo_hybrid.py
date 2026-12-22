#!/usr/bin/env -S uv run python
"""Prototype hybrid colo assignment: Land H3 + TeleGeography cables + RIPE Atlas.

Pipeline:
  1. Land H3 cells (res 5) from simplified-countries-no-antartica.geojson, keeping
     antimeridian cells (fixes the Chukotka/Siberia gap) and adding centroid cells
     for micro-islands smaller than one res-5 hex.
  2. Primary seeds: all Cloudflare colos in cloudflare_dc_colos.json snapped to
     distinct land cells (every real colo stays on the map).
  3. Empirical probe seeds (RIPE Atlas msm 156155976, cached in scratch/):
     - For any land connected component with NO primary colo (e.g. Crete, Majorca,
       Tenerife, Madeira, Cabo Verde), seed probe cells with the component's
       majority observed colo.
     - For any country with NO primary colo (e.g. Cuba, Puerto Rico), seed probe
       cells with that country's majority observed colo so real routing beats
       accidental res-5 island-chaining.
  4. Multi-source Dijkstra over:
     - Land H3 adjacency (edge weight = great-circle km between cell centers)
     - TeleGeography submarine cables (landing-station pairs on the same cable,
       edge weight = great-circle km + 30 km landing penalty)
  5. Fallback: any remaining unreached cell (no colo, no probe, no cable) is
     assigned to the exact great-circle nearest Cloudflare colo.
  6. Antimeridian-safe dissolve: polygons crossing ±180° are split cleanly at
     ±180° instead of dropping cells or wrapping the globe.

Writes to data/scratch/hybrid-colo.geojson by default so you can inspect before
promoting to frontend/public/simplified-fixed-colo.geojson.
"""

from __future__ import annotations

import argparse
import heapq
import json
import math
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
import polars as pl
import polars_h3 as plh3
from shapely import from_wkt
from shapely.affinity import translate
from shapely.geometry import Point, box, mapping, shape
from shapely.ops import transform, unary_union
from shapely.validation import make_valid

from probe_ripe_atlas_colos import (
    DEFAULT_MSM_ID,
    LATEST_URL,
    PROBES_DUMP_URL,
    _download,
    _extract_txt,
    _parse_colo,
    load_probes,
)

ROOT = Path(__file__).resolve().parent
SCRATCH = ROOT / "scratch"
DEFAULT_COUNTRIES = ROOT / "source-geojson" / "simplified-countries-no-antartica.geojson"
DEFAULT_COLOS = ROOT / "cloudflare_dc_colos.json"
DEFAULT_OUT = SCRATCH / "hybrid-colo.geojson"

CABLES_URL = "https://www.submarinecablemap.com/api/v3/cable/cable-geo.json"
LANDING_POINTS_URL = "https://www.submarinecablemap.com/api/v3/landing-point/landing-point-geo.json"

EARTH_R_KM = 6371.0
CABLE_LANDING_PENALTY_KM = 30.0


def _to_xyz(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    la = np.radians(lat)
    lo = np.radians(lon)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1)


def _land_cells_by_country(path: Path, resolution: int) -> tuple[pl.DataFrame, dict[int, str]]:
    """Return unique land cells (keeping ±180°) plus cell -> ISO-2 country map."""
    geo = json.loads(path.read_text())
    rows = []
    rep_points = []
    for feat in geo["features"]:
        cc = (feat.get("properties") or {}).get("country") or ""
        geom = shape(feat["geometry"])
        if geom.is_empty:
            continue
        if not geom.is_valid:
            geom = geom.buffer(0)
        rows.append({"country": cc, "wkt": geom.wkt})
        # Also record a representative point per polygon part so micro-islands
        # smaller than a res-5 hex still get at least one cell.
        parts = list(geom.geoms) if hasattr(geom, "geoms") else [geom]
        for part in parts:
            if not part.is_empty:
                pt = part.representative_point()
                rep_points.append({"country": cc, "lat": pt.y, "lon": pt.x})

    df = pl.DataFrame(rows)
    print(f"polygon_to_cells res={resolution}…", file=sys.stderr)
    covered = (
        df.with_columns(cells=plh3.polygon_to_cells("wkt", resolution=resolution))
        .select(["country", "cells"])
        .explode("cells")
        .rename({"cells": "cell"})
        .drop_nulls()
    )

    rep_df = (
        pl.DataFrame(rep_points)
        .with_columns(cell=plh3.latlng_to_cell("lat", "lon", resolution=resolution))
        .select(["country", "cell"])
    )

    combined = pl.concat([covered, rep_df]).unique(subset=["cell"], keep="first").sort("cell")
    combined = combined.with_columns(
        lat=plh3.cell_to_lat("cell"),
        lon=plh3.cell_to_lng("cell"),
    )
    print(f"  land cells (incl. antimeridian + micro-islands): {combined.height}", file=sys.stderr)
    cell_cc = dict(zip(combined["cell"].to_list(), combined["country"].to_list()))
    return combined, cell_cc


def _snap_to_land(
    lat: float, lon: float, land_set: set[int], land_ids: np.ndarray, land_xyz: np.ndarray,
    resolution: int, taken: set[int] | None = None,
) -> int:
    """Snap (lat, lon) to its H3 land cell, or nearest free land cell."""
    c0 = int(
        pl.DataFrame({"lat": [lat], "lon": [lon]})
        .with_columns(c=plh3.latlng_to_cell("lat", "lon", resolution=resolution))["c"][0]
    )
    if c0 in land_set and (taken is None or c0 not in taken):
        return c0
    # Fast exact nearest on unit sphere.
    xyz = _to_xyz(np.array([lat]), np.array([lon]))[0]
    dots = land_xyz @ xyz
    if taken is None:
        return int(land_ids[int(np.argmax(dots))])
    # Check top candidates until we find one not in taken.
    top = np.argpartition(-dots, min(64, len(dots) - 1))[:64]
    top = top[np.argsort(-dots[top])]
    for idx in top:
        cid = int(land_ids[int(idx)])
        if cid not in taken:
            return cid
    return int(land_ids[int(top[0])])


# Maritime-extended country polygons touch across a few narrow sea straits where
# no terrestrial fiber exists. Excluding those cross-strait pairs keeps Greenland
# an island so Stage 2 routes it via submarine cables (Greenland Connect -> KEF).
MARITIME_STRAIT_CUTS: set[tuple[str, str]] = {
    ("CA", "GL"),
    ("GL", "CA"),
}


def _build_land_graph(
    land_df: pl.DataFrame,
    cell_cc: dict[int, str],
) -> tuple[list[list[tuple[int, float]]], dict[int, int]]:
    """Build undirected adjacency list (idx -> [(nbr_idx, km), ...]) over land H3 cells."""
    cells = land_df["cell"].to_list()
    lats = land_df["lat"].to_numpy()
    lons = land_df["lon"].to_numpy()
    xyz = _to_xyz(lats, lons)
    cell_to_idx = {int(c): i for i, c in enumerate(cells)}

    print("building H3 land adjacency…", file=sys.stderr)
    edges_df = (
        land_df.select("cell")
        .with_columns(nbr=plh3.grid_disk("cell", 1))
        .explode("nbr")
        .filter(pl.col("cell") < pl.col("nbr"))
        .join(land_df.select(pl.col("cell").alias("nbr")), on="nbr", how="semi")
    )
    u_cells = edges_df["cell"].to_list()
    v_cells = edges_df["nbr"].to_list()

    if MARITIME_STRAIT_CUTS:
        kept_u = []
        kept_v = []
        for u, v in zip(u_cells, v_cells):
            if (cell_cc.get(int(u), ""), cell_cc.get(int(v), "")) in MARITIME_STRAIT_CUTS:
                continue
            kept_u.append(u)
            kept_v.append(v)
        u_cells, v_cells = kept_u, kept_v

    u_idx = np.fromiter((cell_to_idx[int(c)] for c in u_cells), dtype=np.int32, count=len(u_cells))
    v_idx = np.fromiter((cell_to_idx[int(c)] for c in v_cells), dtype=np.int32, count=len(v_cells))
    dots = np.clip(np.sum(xyz[u_idx] * xyz[v_idx], axis=1), -1.0, 1.0)
    dists = np.arccos(dots) * EARTH_R_KM

    adj: list[list[tuple[int, float]]] = [[] for _ in range(len(cells))]
    for u, v, d in zip(u_idx.tolist(), v_idx.tolist(), dists.tolist()):
        adj[u].append((v, d))
        adj[v].append((u, d))
    print(f"  land edges: {len(u_cells)}", file=sys.stderr)
    return adj, cell_to_idx


def _connected_components(adj: list[list[tuple[int, float]]]) -> list[int]:
    """Return component id per node."""
    n = len(adj)
    comp = [-1] * n
    cid = 0
    for start in range(n):
        if comp[start] != -1:
            continue
        stack = [start]
        comp[start] = cid
        while stack:
            u = stack.pop()
            for v, _ in adj[u]:
                if comp[v] == -1:
                    comp[v] = cid
                    stack.append(v)
        cid += 1
    print(f"  land connected components: {cid}", file=sys.stderr)
    return comp


def _add_cable_edges(
    adj: list[list[tuple[int, float]]],
    land_set: set[int],
    land_ids: np.ndarray,
    land_xyz: np.ndarray,
    cell_to_idx: dict[int, int],
    resolution: int,
    refresh: bool,
) -> int:
    cables_path = _download(CABLES_URL, SCRATCH / "telegeography_cables.json", refresh)
    lps_path = _download(LANDING_POINTS_URL, SCRATCH / "telegeography_landing_points.json", refresh)

    cables = json.loads(cables_path.read_text())["features"]
    lps = json.loads(lps_path.read_text())["features"]

    lp_coords = np.array(
        [[f["geometry"]["coordinates"][1], f["geometry"]["coordinates"][0]] for f in lps]
    )
    lp_xyz = _to_xyz(lp_coords[:, 0], lp_coords[:, 1])

    # Snap each landing point to its nearest land H3 cell index.
    lp_land_idx: list[int] = []
    for lat, lon in lp_coords:
        cid = _snap_to_land(float(lat), float(lon), land_set, land_ids, land_xyz, resolution)
        lp_land_idx.append(cell_to_idx[cid])

    added: dict[tuple[int, int], float] = {}
    for feat in cables:
        geom = feat["geometry"]
        lines = geom["coordinates"] if geom["type"] == "MultiLineString" else [geom["coordinates"]]
        pts = []
        for line in lines:
            if len(line) >= 2:
                pts.append(line[0])
                pts.append(line[-1])
        if not pts:
            continue
        arr = np.array([[p[1], p[0]] for p in pts])
        xyz = _to_xyz(arr[:, 0], arr[:, 1])
        dots = np.clip(xyz @ lp_xyz.T, -1.0, 1.0)
        idx = np.argmax(dots, axis=1)
        dists_km = np.arccos(dots[np.arange(len(pts)), idx]) * EARTH_R_KM
        lp_set = sorted({int(i) for i, d in zip(idx, dists_km) if d < 25.0})
        if len(lp_set) < 2:
            continue
        for i_pos, a in enumerate(lp_set):
            ua = lp_land_idx[a]
            for b in lp_set[i_pos + 1 :]:
                ub = lp_land_idx[b]
                if ua == ub:
                    continue
                dot = float(np.clip(np.dot(lp_xyz[a], lp_xyz[b]), -1.0, 1.0))
                w = math.acos(dot) * EARTH_R_KM + CABLE_LANDING_PENALTY_KM
                key = (ua, ub) if ua < ub else (ub, ua)
                if key not in added or w < added[key]:
                    added[key] = w

    for (u, v), w in added.items():
        adj[u].append((v, w))
        adj[v].append((u, w))
    print(f"  submarine cable edges added: {len(added)}", file=sys.stderr)
    return len(added)


MAX_PROBE_DIST_KM = 3500.0


def _load_ripe_probe_seeds(
    colos_meta: dict[str, dict],
    land_set: set[int],
    land_ids: np.ndarray,
    land_xyz: np.ndarray,
    cell_to_idx: dict[int, int],
    comp: list[int],
    seeded_comps: set[int],
    resolution: int,
    refresh: bool,
) -> list[tuple[int, str]]:
    """Return (node_idx, colo) empirical seeds for UNSEEDED island components only.

    Never seeds onto landmasses that already have a Cloudflare colo (avoids
    mainland teleports like MIA in Venezuela/Nicaragua or MAD in Togo/Ghana).
    Ignores probes whose observed colo is > MAX_PROBE_DIST_KM away (avoids
    long-haul trombones like Nauru -> LAX).
    """
    latest_path = _download(
        LATEST_URL.format(msm_id=DEFAULT_MSM_ID),
        SCRATCH / f"ripe_msm_{DEFAULT_MSM_ID}_latest.json",
        refresh,
    )
    probes_path = _download(PROBES_DUMP_URL, SCRATCH / "ripe_probes_meta.json.bz2", refresh)
    probes = load_probes(probes_path)
    results = json.loads(latest_path.read_text())

    cutoff = time.time() - 14.0 * 86400
    by_comp: dict[int, list[tuple[int, str]]] = defaultdict(list)

    for rec in results:
        if (rec.get("timestamp") or 0) < cutoff:
            continue
        pid = rec.get("prb_id")
        meta = probes.get(int(pid)) if pid is not None else None
        if not meta:
            continue
        colo = _parse_colo(_extract_txt(rec))
        if not colo or colo not in colos_meta:
            continue
        # Reject absurd long-haul trombones (e.g. Nauru -> LAX at ~7,000 km).
        cm = colos_meta[colo]
        p_xyz = _to_xyz(np.array([meta["lat"]]), np.array([meta["lon"]]))[0]
        c_xyz = _to_xyz(np.array([float(cm["lat"])]), np.array([float(cm["lon"])]))[0]
        dist_km = math.acos(float(np.clip(np.dot(p_xyz, c_xyz), -1.0, 1.0))) * EARTH_R_KM
        if dist_km > MAX_PROBE_DIST_KM:
            continue

        cid = _snap_to_land(meta["lat"], meta["lon"], land_set, land_ids, land_xyz, resolution)
        idx = cell_to_idx[cid]
        c_id = comp[idx]
        if c_id not in seeded_comps:
            by_comp[c_id].append((idx, colo))

    extra_seeds: list[tuple[int, str]] = []
    for c_id, obs in by_comp.items():
        winner = Counter(c for _, c in obs).most_common(1)[0][0]
        for idx in sorted({i for i, _ in obs}):
            extra_seeds.append((idx, winner))

    print(
        f"  RIPE Atlas empirical seeds (unseeded islands, <={MAX_PROBE_DIST_KM:.0f}km): "
        f"{len(extra_seeds)} cells across {len(by_comp)} island components",
        file=sys.stderr,
    )
    return extra_seeds


def _multi_source_dijkstra(
    n: int,
    adj: list[list[tuple[int, float]]],
    seeds: list[tuple[int, str]],
) -> list[str | None]:
    """Multi-source Dijkstra returning assigned colo per node."""
    dist = [math.inf] * n
    owner: list[str | None] = [None] * n
    pq: list[tuple[float, str, int]] = []
    for idx, colo in seeds:
        if 0.0 < dist[idx]:
            dist[idx] = 0.0
            owner[idx] = colo
            heapq.heappush(pq, (0.0, colo, idx))

    while pq:
        d, colo, u = heapq.heappop(pq)
        if d > dist[u]:
            continue
        for v, w in adj[u]:
            nd = d + w
            if nd < dist[v]:
                dist[v] = nd
                owner[v] = colo
                heapq.heappush(pq, (nd, colo, v))
    return owner


def _split_antimeridian_geom(geom):
    """Split a polygon/multipolygon cleanly at ±180° if any ring jumps >180° lon."""
    parts = list(geom.geoms) if hasattr(geom, "geoms") else [geom]
    out = []
    east_clip = box(0.0, -90.0, 180.0, 90.0)
    west_clip = box(180.0, -90.0, 360.0, 90.0)
    for poly in parts:
        xs = [c[0] for c in poly.exterior.coords]
        if max(xs) - min(xs) <= 180.0:
            out.append(poly)
            continue
        # Shift negative lons by +360 so the polygon is contiguous across 180°.
        shifted = transform(lambda x, y, z=None: (x + 360.0 if x < 0 else x, y), poly)
        shifted = make_valid(shifted)
        e = shifted.intersection(east_clip)
        w = shifted.intersection(west_clip)
        if not e.is_empty:
            out.append(e)
        if not w.is_empty:
            out.append(translate(w, xoff=-360.0))
    return unary_union(out).buffer(0)


def _dissolve_geojson(
    land_df: pl.DataFrame,
    owners: list[str],
    colos_meta: dict[str, dict],
    out: Path,
) -> None:
    print("dissolving cells -> antimeridian-safe multipolygons…", file=sys.stderr)
    assigned = land_df.select(["cell", "lon"]).with_columns(pl.Series("colo", owners))

    # Split each colo's cells into safe bands: |lon| < 178 vs near-antimeridian (|lon| >= 178)
    # so cells_to_multi_polygon_wkt never merges across the ±180° seam in one giant wrapped ring.
    safe_df = assigned.filter(pl.col("lon").abs() < 178.0)
    seam_df = assigned.filter(pl.col("lon").abs() >= 178.0)

    safe_dissolved = (
        safe_df.group_by("colo")
        .agg(pl.col("cell"))
        .with_columns(wkt=plh3.cells_to_multi_polygon_wkt("cell"))
        .drop("cell")
    )
    safe_by_colo = dict(zip(safe_dissolved["colo"].to_list(), safe_dissolved["wkt"].to_list()))

    seam_by_colo: dict[str, list] = defaultdict(list)
    if seam_df.height > 0:
        seam_wkt = seam_df.with_columns(
            wkt=plh3.cells_to_multi_polygon_wkt(pl.concat_list("cell"))
        )
        for colo, wkt in zip(seam_wkt["colo"].to_list(), seam_wkt["wkt"].to_list()):
            g = from_wkt(wkt)
            if not g.is_empty:
                seam_by_colo[colo].append(_split_antimeridian_geom(g))

    features = []
    for colo in sorted(set(owners)):
        geoms = []
        if colo in safe_by_colo:
            g = from_wkt(safe_by_colo[colo])
            if not g.is_empty:
                geoms.append(g)
        if colo in seam_by_colo:
            geoms.extend(seam_by_colo[colo])
        if not geoms:
            continue
        fixed = unary_union(geoms).buffer(0)
        meta = colos_meta[colo]
        features.append(
            {
                "type": "Feature",
                "properties": {
                    "colo": colo,
                    "country": meta.get("cca2") or "",
                    "city": meta.get("city") or "",
                    "lat": float(meta["lat"]),
                    "lon": float(meta["lon"]),
                    "name": meta.get("name") or meta.get("city") or colo,
                    "region": meta.get("region") or "",
                },
                "geometry": mapping(fixed),
            }
        )

    fc = {"type": "FeatureCollection", "features": features}
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(fc, separators=(",", ":")))
    print(f"wrote {out} ({len(features)} features, {out.stat().st_size / 1e6:.1f} MB)", file=sys.stderr)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--countries", type=Path, default=DEFAULT_COUNTRIES)
    ap.add_argument("--colos", type=Path, default=DEFAULT_COLOS)
    ap.add_argument("-o", "--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--resolution", type=int, default=5)
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()

    t0 = time.time()
    colos_meta = json.loads(args.colos.read_text())
    known_colos = set(colos_meta.keys())

    land_df, cell_cc = _land_cells_by_country(args.countries, args.resolution)
    land_ids = land_df["cell"].to_numpy()
    land_set = set(int(c) for c in land_ids.tolist())
    land_xyz = _to_xyz(land_df["lat"].to_numpy(), land_df["lon"].to_numpy())

    adj, cell_to_idx = _build_land_graph(land_df, cell_cc)
    comp = _connected_components(adj)

    # 1. Primary Cloudflare colo seeds (all 348 colos).
    taken: set[int] = set()
    primary_seeds: list[tuple[int, str]] = []
    seeded_comps: set[int] = set()
    seeded_countries: set[str] = set()
    colo_names = sorted(colos_meta.keys())
    colo_xyz = _to_xyz(
        np.array([float(colos_meta[c]["lat"]) for c in colo_names]),
        np.array([float(colos_meta[c]["lon"]) for c in colo_names]),
    )
    for colo in colo_names:
        meta = colos_meta[colo]
        cid = _snap_to_land(
            float(meta["lat"]), float(meta["lon"]), land_set, land_ids, land_xyz,
            args.resolution, taken=taken,
        )
        taken.add(cid)
        idx = cell_to_idx[cid]
        primary_seeds.append((idx, colo))
        seeded_comps.add(comp[idx])
        if meta.get("cca2"):
            seeded_countries.add(meta["cca2"])
        if cell_cc.get(cid):
            seeded_countries.add(cell_cc[cid])

    # Stage 1: Pure land-only Dijkstra on seeded landmasses (no cables, no RIPE seeds).
    # Keeps continents and seeded islands contiguous with zero cross-ocean invasions.
    print(f"stage 1: land-only Dijkstra ({len(primary_seeds)} colos)…", file=sys.stderr)
    stage1_owners = _multi_source_dijkstra(len(land_ids), adj, primary_seeds)
    locked = {i for i, o in enumerate(stage1_owners) if o is not None}

    # Stage 2: Add submarine cable edges + distance-capped RIPE Atlas seeds ONLY for
    # unseeded island components (Stage 1 assignments are locked and never overwritten).
    _add_cable_edges(adj, land_set, land_ids, land_xyz, cell_to_idx, args.resolution, args.refresh)
    probe_seeds = _load_ripe_probe_seeds(
        colos_meta, land_set, land_ids, land_xyz, cell_to_idx,
        comp, seeded_comps, args.resolution, args.refresh,
    )
    # Seed Stage 2 from Stage 1's assigned frontier (at their real land distance? 0 is fine
    # since cables only cross out of locked cells into unlocked islands) + island RIPE seeds.
    stage2_seeds = [(i, o) for i, o in enumerate(stage1_owners) if o is not None] + probe_seeds
    print(f"stage 2: cable + island-probe Dijkstra ({len(probe_seeds)} island probes)…", file=sys.stderr)
    owners = _multi_source_dijkstra(len(land_ids), adj, stage2_seeds)
    # Restore Stage 1 locked cells (belt-and-suspenders).
    for i in locked:
        owners[i] = stage1_owners[i]

    # Stage 3: Great-circle fallback for any still-unreached cells (no colo, no probe, no cable).
    unreached = [i for i, o in enumerate(owners) if o is None]
    if unreached:
        uxyz = land_xyz[unreached]
        nearest_idx = np.argmax(uxyz @ colo_xyz.T, axis=1)
        for i, ci in zip(unreached, nearest_idx.tolist()):
            owners[i] = colo_names[ci]
    print(
        f"  assigned {len(owners)} cells ({len(locked)} land-only, "
        f"{len(owners) - len(locked) - len(unreached)} via cable/probe, "
        f"{len(unreached)} via great-circle fallback, "
        f"{len(set(owners))}/{len(colo_names)} colos) in {time.time() - t0:.1f}s",
        file=sys.stderr,
    )

    _dissolve_geojson(land_df, owners, colos_meta, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
