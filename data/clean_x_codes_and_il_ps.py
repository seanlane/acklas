#!/usr/bin/env -S uv run --script
"""Drop OSM X* country orphans and snap IL/PS (and IL-*/PS-*) so they share an edge.

Overture's country extract includes many ISO user-assigned `XA`–`XZ` claim/dispute
polygons (Latrun "No man's land" = XZ, Liancourt = XB, etc.). Cloudflare does not
score those codes (except Kosovo `XK`, which MaxMind/CF use). They draw as fog
gaps or double borders against real `IL`/`PS`.

This script:
1. Drops every country code matching `X[A-Z]` except `XK`.
2. Absorbs former Latrun `XZ` into the IL/PS frontier, then fills the Green-Line
   corridor (~up to 3 km) by assigning each gap fragment to the nearer of IL or PS
   so the two share an edge without leaving fog strips (Tulkarm, Jerusalem, etc.).
3. Applies the same clip + corridor fill to `IL-*` / `PS-*` regions.

    uv run data/clean_x_codes_and_il_ps.py
    uv run data/clean_x_codes_and_il_ps.py --check
    uv run data/clean_x_codes_and_il_ps.py --dry-run

Requires shapely. Re-run after `derive_ps_country.py` if you rebuild PS from governorates.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["shapely>=2"]
# ///

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

from shapely import make_valid
from shapely.geometry import mapping, shape
from shapely.ops import unary_union

ROOT = Path(__file__).resolve().parent.parent
COUNTRY_ASSET = ROOT / "frontend/public/simplified-countries-no-antartica-extended.geojson"
REGION_ASSET = ROOT / "frontend/public/simplified-regions-extended.geojson"

# Cloudflare/MaxMind score Kosovo as XK; every other X* in the asset is an OSM dispute overlay.
KEEP_X_COUNTRY_CODES = {"XK"}
X_COUNTRY_RE = re.compile(r"^X[A-Z]$")
# Half-width of the IL↔PS corridor search. OSM/Overture disagree by up to ~1.6 km
# along the Green Line (Tulkarm); 0.025° ≈ 2.8 km closes that without eating districts.
GAP_EPS = 0.025


def load(path: Path) -> dict:
    return json.loads(path.read_text())


def dump(path: Path, geojson: dict) -> None:
    path.write_text(json.dumps(geojson, separators=(",", ":")))


def as_poly(geom):
    """Make valid and collapse GeometryCollections to polygonal parts."""
    g = make_valid(shape(geom) if not hasattr(geom, "geom_type") else geom)
    if g.is_empty:
        return g
    if g.geom_type == "GeometryCollection":
        parts = [
            p
            for p in g.geoms
            if p.geom_type in ("Polygon", "MultiPolygon") and not p.is_empty
        ]
        g = unary_union(parts) if parts else g
    elif g.geom_type not in ("Polygon", "MultiPolygon"):
        return g
    return make_valid(g.buffer(0))


def set_geometry(feature: dict, geom) -> None:
    if geom is None or geom.is_empty:
        raise SystemExit(
            f"empty geometry for {feature.get('properties', {}).get('country') or feature.get('properties', {}).get('region')}"
        )
    feature["geometry"] = mapping(geom)


def drop_x_countries(features: list[dict]) -> tuple[list[dict], list[str]]:
    kept, dropped = [], []
    for f in features:
        code = f.get("properties", {}).get("country")
        if (
            isinstance(code, str)
            and X_COUNTRY_RE.match(code)
            and code not in KEEP_X_COUNTRY_CODES
        ):
            dropped.append(code)
            continue
        kept.append(f)
    return kept, sorted(set(dropped))


def _gap_fragments(gap):
    if gap is None or gap.is_empty:
        return []
    if gap.geom_type == "Polygon":
        return [gap]
    return [p for p in gap.geoms if not p.is_empty]


def _corridor_gap(a, b, eps: float = GAP_EPS):
    """Polygon(s) in the buffer-overlap of a and b that belong to neither."""
    ring = a.buffer(eps).intersection(b.buffer(eps))
    return as_poly(ring.difference(a).difference(b))


def _assign_gap_to_nearer(il, ps, gap, extras_to_consider=None):
    """
    Split the frontier corridor: each fragment goes to whichever of IL/PS is closer.
    `extras_to_consider` (e.g. former XZ) is unioned into the gap first.
    Remaining overlaps after assignment are given to PS, IL is residual.
    """
    pieces = []
    if extras_to_consider is not None and not extras_to_consider.is_empty:
        pieces.append(extras_to_consider)
    if gap is not None and not gap.is_empty:
        pieces.append(gap)
    if not pieces:
        # Still clear any existing overlap.
        ps2 = as_poly(ps)
        il2 = as_poly(il.difference(ps2))
        return il2, ps2

    pool = as_poly(unary_union(pieces))
    # Don't re-assign land already inside IL or PS — only the interstitial scraps.
    pool = as_poly(pool.difference(il).difference(ps))
    # Also include classical corridor between the two.
    pool = as_poly(unary_union([pool, _corridor_gap(il, ps)]))

    il2, ps2 = il, ps
    for frag in _gap_fragments(pool):
        if frag.distance(il2) <= frag.distance(ps2):
            il2 = as_poly(unary_union([il2, frag]))
        else:
            ps2 = as_poly(unary_union([ps2, frag]))

    # Exclusive: PS keeps disputed scraps, IL is residual.
    overlap = as_poly(il2.intersection(ps2))
    if not overlap.is_empty:
        il2 = as_poly(il2.difference(ps2))
    return il2, ps2


def snap_il_ps_countries(features: list[dict], extra_frontier=None) -> None:
    by = {
        f["properties"]["country"]: f
        for f in features
        if f.get("properties", {}).get("country")
    }
    if "IL" not in by or "PS" not in by:
        raise SystemExit("country asset missing IL or PS")

    il = as_poly(by["IL"]["geometry"])
    ps = as_poly(by["PS"]["geometry"])
    # First peel any existing IL∩PS so corridor math sees a real gap.
    ps = as_poly(ps)
    il = as_poly(il.difference(ps))

    gap = _corridor_gap(il, ps)
    il2, ps2 = _assign_gap_to_nearer(il, ps, gap, extras_to_consider=extra_frontier)

    set_geometry(by["IL"], il2)
    set_geometry(by["PS"], ps2)
    src = by["PS"]["properties"].get("primary_source") or "derived"
    if "+IL snap" not in str(src):
        by["PS"]["properties"]["primary_source"] = f"{src}; +IL snap"


def snap_il_ps_regions(features: list[dict]) -> None:
    il_feats = [
        f
        for f in features
        if (f.get("properties") or {}).get("country") == "IL"
        and (f.get("properties") or {}).get("region")
    ]
    ps_feats = [
        f
        for f in features
        if (f.get("properties") or {}).get("country") == "PS"
        and (f.get("properties") or {}).get("region")
    ]
    if not il_feats or not ps_feats:
        raise SystemExit("region asset missing IL-* or PS-*")

    ps_geoms = [(f, as_poly(f["geometry"])) for f in ps_feats]
    ps_u = as_poly(unary_union([g for _, g in ps_geoms]))

    # Peel IL∩PS overlap into PS side first.
    for f in il_feats:
        set_geometry(f, as_poly(as_poly(f["geometry"]).difference(ps_u)))

    il_u = as_poly(unary_union([as_poly(f["geometry"]) for f in il_feats]))
    gap = _corridor_gap(il_u, ps_u)
    if gap.is_empty:
        return

    # Each fragment → nearest PS-* or IL-* region.
    il_geoms = [(f, as_poly(f["geometry"])) for f in il_feats]
    for frag in _gap_fragments(gap):
        best_ps_i, best_ps_d = None, float("inf")
        for i, (_, g) in enumerate(ps_geoms):
            d = g.distance(frag)
            if d < best_ps_d:
                best_ps_d, best_ps_i = d, i
        best_il_i, best_il_d = None, float("inf")
        for i, (_, g) in enumerate(il_geoms):
            d = g.distance(frag)
            if d < best_il_d:
                best_il_d, best_il_i = d, i

        if best_il_d <= best_ps_d:
            f, g = il_geoms[best_il_i]
            g2 = as_poly(unary_union([g, frag]))
            il_geoms[best_il_i] = (f, g2)
            set_geometry(f, g2)
        else:
            f, g = ps_geoms[best_ps_i]
            g2 = as_poly(unary_union([g, frag]))
            ps_geoms[best_ps_i] = (f, g2)
            set_geometry(f, g2)

    # Exclusive again: PS keeps overlaps.
    ps_u2 = as_poly(unary_union([g for _, g in ps_geoms]))
    for f in il_feats:
        set_geometry(f, as_poly(as_poly(f["geometry"]).difference(ps_u2)))


def country_overlap(features: list[dict], a: str, b: str) -> float:
    fa = next(f for f in features if f.get("properties", {}).get("country") == a)
    fb = next(f for f in features if f.get("properties", {}).get("country") == b)
    return as_poly(fa["geometry"]).intersection(as_poly(fb["geometry"])).area


def region_group_overlap(features: list[dict], a: str, b: str) -> float:
    ua = unary_union(
        [
            as_poly(f["geometry"])
            for f in features
            if f.get("properties", {}).get("country") == a
        ]
    )
    ub = unary_union(
        [
            as_poly(f["geometry"])
            for f in features
            if f.get("properties", {}).get("country") == b
        ]
    )
    return as_poly(ua).intersection(as_poly(ub)).area


def remaining_x_codes(features: list[dict]) -> list[str]:
    out = []
    for f in features:
        code = f.get("properties", {}).get("country")
        if (
            isinstance(code, str)
            and X_COUNTRY_RE.match(code)
            and code not in KEEP_X_COUNTRY_CODES
        ):
            out.append(code)
    return sorted(set(out))


def apply(*, check: bool = False, dry_run: bool = False) -> None:
    countries = load(COUNTRY_ASSET)
    regions = load(REGION_ASSET)

    if check:
        bad = remaining_x_codes(countries["features"])
        if bad:
            raise SystemExit(f"country asset still has X* orphans: {' '.join(bad)}")
        ov_c = country_overlap(countries["features"], "IL", "PS")
        ov_r = region_group_overlap(regions["features"], "IL", "PS")
        if ov_c > 1e-9:
            raise SystemExit(f"IL∩PS country overlap still {ov_c}")
        if ov_r > 1e-9:
            raise SystemExit(f"IL∩PS region overlap still {ov_r}")
        print(
            f"OK: X* orphans gone (kept {sorted(KEEP_X_COUNTRY_CODES)}), "
            f"IL∩PS country={ov_c:.3e} region={ov_r:.3e}"
        )
        return

    before_c = len(countries["features"])
    # Pull XZ geometry before drop so Latrun can be absorbed into PS.
    xz_extra = None
    for f in countries["features"]:
        if f.get("properties", {}).get("country") == "XZ":
            xz_extra = as_poly(f["geometry"])
            break

    kept, dropped = drop_x_countries(countries["features"])
    countries["features"] = kept
    print(f"dropped X* countries ({len(dropped)}): {' '.join(dropped)}")

    snap_il_ps_countries(countries["features"], extra_frontier=xz_extra)
    snap_il_ps_regions(regions["features"])

    ov_c = country_overlap(countries["features"], "IL", "PS")
    ov_r = region_group_overlap(regions["features"], "IL", "PS")
    print(f"IL∩PS after snap: country={ov_c:.6e} region={ov_r:.6e}")
    print(
        f"country features {before_c} -> {len(countries['features'])}; "
        f"region feature count={len(regions['features'])}"
    )

    if dry_run:
        print("dry run — not writing")
        return

    dump(COUNTRY_ASSET, countries)
    dump(REGION_ASSET, regions)
    print(
        f"wrote {COUNTRY_ASSET.name} ({COUNTRY_ASSET.stat().st_size / 1048576:.2f}MB), "
        f"{REGION_ASSET.name} ({REGION_ASSET.stat().st_size / 1048576:.2f}MB)"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    apply(check=args.check, dry_run=args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
