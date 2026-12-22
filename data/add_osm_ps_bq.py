#!/usr/bin/env -S uv run --script
"""Add PS/BQ territories Overture lacks, from OSM + dissolve (2q0).

Overture 2026-08-19.0 has no PS divisions and no BQ-SA/BQ-SE (only an uncoded Bonaire
dependency). Scoring still emits PS, PS-*, BQ-SA, BQ-SE via Cloudflare/MaxMind, so the map
has to draw them from somewhere else.

- PS governorates (all 16 ISO 3166-2:PS) + BQ-BO/SA/SE: OSM admin relations looked up by
  pinned relation id via Nominatim (`primary_source=OpenStreetMap`). Whole sets, not just
  the claimed codes.
- PS country: dissolve of those governorates via `derive_ps_country.py` (also drops OSM
  orphan country codes XW/XG). Do not reintroduce Natural Earth's 4-vertex PS triangle.
- Bare `region=EH` (country=MA) is deleted: the worker never scores a hyphen-free region.
- EH country polygon: skipped until a live `country=EH` claim appears.

    uv run data/add_osm_ps_bq.py --dry-run
    uv run data/add_osm_ps_bq.py

Rerunnable: replaces any of these codes already in the assets. Needs network for Nominatim.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = []
# ///

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(DATA_DIR))
from derive_ps_country import apply as derive_ps_country  # noqa: E402
from simplify_geojson import simplify_features  # noqa: E402

ROOT = DATA_DIR.parent
REGION_ASSET = ROOT / "frontend/public/simplified-regions-extended.geojson"
COUNTRY_ASSET = ROOT / "frontend/public/simplified-countries-no-antartica-extended.geojson"
NOMINATIM = "https://nominatim.openstreetmap.org/lookup"
USER_AGENT = "Acklas/1.0 (territory geometry; https://acklas.com)"

# Pinned OSM admin relation ids (verified 2026-10-01 via Nominatim ISO/state_code match).
# Re-check before a release bump if Nominatim starts returning a different relation.
OSM_REGIONS = {
    "BQ-BO": 2324450,
    "BQ-SA": 2324451,
    "BQ-SE": 2324452,
    "PS-BTH": 4733518,
    "PS-DEB": 4731198,
    "PS-GZA": 3935814,
    "PS-HBN": 4733519,
    "PS-JEM": 4733522,
    "PS-JEN": 4733520,
    "PS-JRH": 4733521,
    "PS-KYS": 4731199,
    "PS-NBS": 4733523,
    "PS-NGZ": 4731200,
    "PS-QQA": 4733524,
    "PS-RBH": 4733525,
    "PS-RFH": 4731201,
    "PS-SLT": 4733526,
    "PS-TBS": 4733527,
    "PS-TKM": 4733528,
}


def http_json(url: str) -> dict:
    req = urllib.request.Request(
        url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        return json.loads(resp.read().decode())


def fetch_osm_regions() -> list[dict]:
    """Pull land polygons for every pinned relation via Nominatim lookup."""
    by_osm = {osm_id: code for code, osm_id in OSM_REGIONS.items()}
    osm_ids = list(OSM_REGIONS.values())
    features: list[dict] = []
    for i in range(0, len(osm_ids), 5):
        batch = osm_ids[i : i + 5]
        param = ",".join(f"R{x}" for x in batch)
        url = f"{NOMINATIM}?osm_ids={param}&format=geojson&polygon_geojson=1&extratags=1"
        try:
            fc = http_json(url)
        except urllib.error.HTTPError as exc:
            raise SystemExit(f"Nominatim HTTP {exc.code} for {param}") from exc
        got = {int(f["properties"]["osm_id"]): f for f in fc.get("features", [])}
        missing = [x for x in batch if x not in got]
        if missing:
            raise SystemExit(f"Nominatim omitted relations: {missing}")
        for osm_id in batch:
            f = got[osm_id]
            code = by_osm[osm_id]
            props = f["properties"]
            et = props.get("extratags") or {}
            name = (props.get("display_name") or "").split(",")[0] or code
            features.append(
                {
                    "type": "Feature",
                    "properties": {
                        "id": f"osm:R{osm_id}",
                        "subtype": "region",
                        "country": code.split("-", 1)[0],
                        "region": code,
                        "primary_name": name,
                        "primary_source": "OpenStreetMap",
                        "wikidata": et.get("wikidata") or props.get("wikidata"),
                        "country_primary_name": None,
                    },
                    "geometry": f["geometry"],
                }
            )
        if i + 5 < len(osm_ids):
            time.sleep(1.1)
    return features


def merge_features(asset: Path, key: str, added: list[dict], dry_run: bool) -> None:
    codes = {f["properties"][key] for f in added}
    geojson = json.loads(asset.read_text())
    before = len(geojson["features"])
    kept = [
        f for f in geojson["features"]
        if f.get("properties", {}).get(key) not in codes
    ]
    replaced = before - len(kept)
    for feature in sorted(added, key=lambda f: f["properties"][key]):
        print(
            f"  {feature['properties'][key]:8s} "
            f"{(feature['properties'].get('primary_name') or ''):28s} "
            f"{feature['geometry']['type']}  "
            f"[{feature['properties'].get('primary_source')}]"
        )
    if dry_run:
        print(
            f"dry run {asset.name}: would add {len(added)}, replace {replaced}, "
            f"total {len(kept) + len(added)}"
        )
        return
    geojson["features"] = kept + sorted(added, key=lambda f: f["properties"][key])
    asset.write_text(json.dumps(geojson, separators=(",", ":")))
    print(
        f"{asset.name}: {before} -> {len(geojson['features'])} features "
        f"({len(added)} added, {replaced} replaced), "
        f"{asset.stat().st_size / 2**20:.2f}MB"
    )


def drop_eh_region(asset: Path, dry_run: bool) -> None:
    geojson = json.loads(asset.read_text())
    before = len(geojson["features"])
    kept = [
        f for f in geojson["features"]
        if f.get("properties", {}).get("region") != "EH"
    ]
    removed = before - len(kept)
    if removed == 0:
        print("EH region: already absent")
        return
    if dry_run:
        print(f"dry run: would remove {removed} bare EH region feature(s)")
        return
    geojson["features"] = kept
    asset.write_text(json.dumps(geojson, separators=(",", ":")))
    print(f"removed {removed} bare EH region feature(s) from {asset.name}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--skip-country", action="store_true")
    parser.add_argument("--skip-regions", action="store_true")
    args = parser.parse_args()

    if not args.skip_regions:
        print("fetching OSM PS/BQ regions via Nominatim…", file=sys.stderr)
        raw_features = fetch_osm_regions()
        # PS governorates are tiny; the default 1%→20% crush leaves ~10–40 verts and
        # makes the Green Line look like cardboard next to denser IL districts. Keep
        # BQ on the shipped band; give PS a gentler single-pass 10%.
        bq_raw = [f for f in raw_features if f["properties"]["region"].startswith("BQ-")]
        ps_raw = [f for f in raw_features if f["properties"]["region"].startswith("PS-")]
        simplified = simplify_features(bq_raw) + simplify_features(ps_raw, percentage="10%")
        # Re-attach our properties (mapshaper keeps them, but be strict on codes).
        by_code = {f["properties"]["region"]: f for f in simplified}
        missing = set(OSM_REGIONS) - set(by_code)
        if missing:
            raise SystemExit(f"simplify dropped codes: {sorted(missing)}")
        added = [by_code[c] for c in sorted(OSM_REGIONS)]
        # Ensure property shape after mapshaper (it preserves properties).
        for f in added:
            f["properties"]["subtype"] = "region"
            f["properties"]["primary_source"] = "OpenStreetMap"
        merge_features(REGION_ASSET, "region", added, args.dry_run)

    drop_eh_region(REGION_ASSET, args.dry_run)

    if not args.skip_country:
        print("deriving PS country from PS-* governorates…", file=sys.stderr)
        derive_ps_country(
            COUNTRY_ASSET,
            REGION_ASSET,
            dry_run=args.dry_run,
        )


if __name__ == "__main__":
    main()
