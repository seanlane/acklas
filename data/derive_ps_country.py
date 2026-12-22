#!/usr/bin/env python3
"""Derive country PS by dissolving the 16 ISO PS governorates; drop OSM XW/XG orphans.

Cloudflare scores Palestine as `PS` / `PS-*`, never `XW`/`XG`. The country asset had a
Natural Earth 4-vertex triangle for PS plus separate OSM West Bank (XW) and Gaza (XG)
country-ish polygons that double-drew on the chart. Region polygons are already good
OSM governorates from `add_osm_ps_bq.py`.

This dissolves those governorates with `mapshaper -dissolve2` (same pattern as
`derive_ie_provinces.py`) so country edges match region edges, replaces `country=PS`,
and removes `XW`/`XG`.

    python3 data/derive_ps_country.py
    python3 data/derive_ps_country.py --check
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
COUNTRY_ASSET = REPO_ROOT / "frontend/public/simplified-countries-no-antartica-extended.geojson"
REGION_ASSET = REPO_ROOT / "frontend/public/simplified-regions-extended.geojson"

# All 16 ISO 3166-2:PS governorates (same set as data/add_osm_ps_bq.py OSM_REGIONS).
PS_REGIONS = {
    "PS-BTH",
    "PS-DEB",
    "PS-GZA",
    "PS-HBN",
    "PS-JEM",
    "PS-JEN",
    "PS-JRH",
    "PS-KYS",
    "PS-NBS",
    "PS-NGZ",
    "PS-QQA",
    "PS-RBH",
    "PS-RFH",
    "PS-SLT",
    "PS-TBS",
    "PS-TKM",
}

# OSM country-extract leftovers for PS; broader X* cleanup lives in clean_x_codes_and_il_ps.py.
DROP_COUNTRY_CODES = {"XW", "XG"}


def load(path: Path) -> dict:
    return json.loads(path.read_text())


def ps_governorates(region_geojson: dict) -> list:
    found = [
        f
        for f in region_geojson["features"]
        if f.get("properties", {}).get("region") in PS_REGIONS
    ]
    codes = {f["properties"]["region"] for f in found}
    missing = PS_REGIONS - codes
    if missing:
        raise SystemExit(
            "region asset missing PS governorates needed for dissolve: "
            + " ".join(sorted(missing))
        )
    if len(found) != len(PS_REGIONS):
        raise SystemExit(
            f"expected {len(PS_REGIONS)} PS governorate features, found {len(found)}"
        )
    return found


def dissolve(gov_features: list) -> dict:
    payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"country": "PS"},
                "geometry": f["geometry"],
            }
            for f in gov_features
        ],
    }
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "govs.geojson", Path(tmp) / "ps.geojson"
        src.write_text(json.dumps(payload))
        subprocess.run(
            [
                "npx",
                "--yes",
                "mapshaper",
                str(src),
                "-dissolve2",
                "country",
                "-o",
                "force",
                "precision=0.00001",
                "gj2008",
                str(dst),
            ],
            check=True,
            capture_output=True,
        )
        return json.loads(dst.read_text())


def ps_country_feature(dissolved: dict) -> dict:
    feats = dissolved.get("features") or []
    if len(feats) != 1:
        raise SystemExit(f"dissolve produced {len(feats)} features, expected 1")
    geom = feats[0]["geometry"]
    return {
        "type": "Feature",
        "properties": {
            "id": "derived:dissolve:PS",
            "subtype": "country",
            "country": "PS",
            "primary_name": "Palestine",
            "primary_source": "derived: dissolve of ISO 3166-2:PS governorates",
            "wikidata": "Q219060",
        },
        "geometry": geom,
    }


def apply(
    country_asset: Path = COUNTRY_ASSET,
    region_asset: Path = REGION_ASSET,
    *,
    check: bool = False,
    dry_run: bool = False,
) -> None:
    regions = load(region_asset)
    govs = ps_governorates(regions)
    ps = ps_country_feature(dissolve(govs))

    countries = load(country_asset)
    before = len(countries["features"])
    drop = DROP_COUNTRY_CODES | {"PS"}
    kept = [
        f
        for f in countries["features"]
        if f.get("properties", {}).get("country") not in drop
    ]
    removed = {
        f.get("properties", {}).get("country")
        for f in countries["features"]
        if f.get("properties", {}).get("country") in DROP_COUNTRY_CODES
    }

    if check:
        have_ps = any(
            f.get("properties", {}).get("country") == "PS" for f in countries["features"]
        )
        have_orphans = any(
            f.get("properties", {}).get("country") in DROP_COUNTRY_CODES
            for f in countries["features"]
        )
        src = next(
            (
                f.get("properties", {}).get("primary_source")
                for f in countries["features"]
                if f.get("properties", {}).get("country") == "PS"
            ),
            None,
        )
        if not have_ps:
            raise SystemExit("country asset missing PS")
        if have_orphans:
            raise SystemExit("country asset still has XW and/or XG")
        if not (src or "").startswith("derived:"):
            raise SystemExit(f"PS primary_source is not derived dissolve: {src!r}")
        print(
            f"OK: PS present ({src}), XW/XG absent, "
            f"{before} country features, {len(govs)} governorates dissolved"
        )
        return

    out_features = kept + [ps]
    geom_type = ps["geometry"]["type"]
    print(
        f"PS: {geom_type} from {len(govs)} governorates; "
        f"drop {sorted(removed) or '(none already gone)'} + replace PS"
    )
    if dry_run:
        print(
            f"dry run {country_asset.name}: {before} -> {len(out_features)} features"
        )
        return

    countries["features"] = out_features
    country_asset.write_text(json.dumps(countries, separators=(",", ":")))
    size_mb = country_asset.stat().st_size / 1048576
    print(
        f"{country_asset.name}: {before} -> {len(out_features)} features, {size_mb:.2f}MB"
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--country-asset", type=Path, default=COUNTRY_ASSET)
    parser.add_argument("--region-asset", type=Path, default=REGION_ASSET)
    parser.add_argument("--check", action="store_true", help="verify only; write nothing")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    apply(
        args.country_asset,
        args.region_asset,
        check=args.check,
        dry_run=args.dry_run,
    )


if __name__ == "__main__":
    sys.exit(main())
