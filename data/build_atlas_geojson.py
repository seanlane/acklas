#!/usr/bin/env python3
"""Build simplified-atlas-extended.geojson for the Atlas chart grain.

Partitions the world so allowlisted countries contribute admin-1 regions and
everyone else contributes admin-0 countries. Reads the shared allowlist from
api/claims/atlas_countries.json (same file Go //go:embed uses).

Usage:
  python3 data/build_atlas_geojson.py
  python3 data/build_atlas_geojson.py --out /tmp/atlas.geojson
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ALLOWLIST_PATH = ROOT / "api" / "claims" / "atlas_countries.json"
REGIONS_PATH = ROOT / "frontend" / "public" / "simplified-regions-extended.geojson"
COUNTRIES_PATH = (
    ROOT / "frontend" / "public" / "simplified-countries-no-antartica-extended.geojson"
)
DEFAULT_OUT = ROOT / "frontend" / "public" / "simplified-atlas-extended.geojson"


def load_allowlist(path: Path) -> set[str]:
    codes = json.loads(path.read_text())
    if not isinstance(codes, list) or not all(isinstance(c, str) for c in codes):
        raise SystemExit(f"{path}: expected JSON array of ISO-2 strings")
    return set(codes)


def country_of_region(props: dict) -> str:
    cc = props.get("country")
    if isinstance(cc, str) and cc:
        return cc
    region = props.get("region") or ""
    if "-" in region:
        return region.split("-", 1)[0]
    return ""


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--allowlist", type=Path, default=ALLOWLIST_PATH)
    ap.add_argument("--regions", type=Path, default=REGIONS_PATH)
    ap.add_argument("--countries", type=Path, default=COUNTRIES_PATH)
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = ap.parse_args()

    allow = load_allowlist(args.allowlist)
    regions = json.loads(args.regions.read_text())
    countries = json.loads(args.countries.read_text())

    features: list[dict] = []
    seen: set[str] = set()
    allowlisted_adm0: list[str] = []

    for ft in regions.get("features") or []:
        props = dict(ft.get("properties") or {})
        cc = country_of_region(props)
        if cc not in allow:
            continue
        code = props.get("region")
        if not code:
            raise SystemExit(f"region feature missing region id: {props}")
        if code in seen:
            raise SystemExit(f"duplicate atlas id {code!r}")
        seen.add(code)
        props["atlas"] = code
        props["ttype"] = "region"
        features.append({"type": "Feature", "properties": props, "geometry": ft["geometry"]})

    for ft in countries.get("features") or []:
        props = dict(ft.get("properties") or {})
        code = props.get("country")
        if not code:
            raise SystemExit(f"country feature missing country id: {props}")
        if code in allow:
            allowlisted_adm0.append(code)
            continue
        if code in seen:
            raise SystemExit(f"duplicate atlas id {code!r} (country vs region)")
        seen.add(code)
        props["atlas"] = code
        props["ttype"] = "country"
        features.append({"type": "Feature", "properties": props, "geometry": ft["geometry"]})

    if allowlisted_adm0:
        # Expected: we skip them. Just report.
        pass

    n_region = sum(1 for f in features if f["properties"]["ttype"] == "region")
    n_country = sum(1 for f in features if f["properties"]["ttype"] == "country")
    fc = {"type": "FeatureCollection", "features": features}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(fc, separators=(",", ":")))

    print(
        f"wrote {args.out} — {len(features)} features "
        f"({n_region} region + {n_country} country); "
        f"skipped {len(allowlisted_adm0)} allowlisted ADM0",
        file=sys.stderr,
    )
    if not (550 <= len(features) <= 700):
        print(
            f"WARNING: feature count {len(features)} outside expected ~600–650 band",
            file=sys.stderr,
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
