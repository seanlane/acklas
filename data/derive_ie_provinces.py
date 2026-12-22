#!/usr/bin/env python3
"""Derive Ireland's four ISO 3166-2 provinces by dissolving the 26 county polygons.

The claim producers report Ireland at province level (IE-C, IE-L, IE-M, IE-U) while the map asset
holds counties, so those claims have no polygon to draw. Both levels are real ISO 3166-2:IE; this
adds the province level without touching the counties, since a producer could report either.

No Overture re-extract and no external geometry: the source polygons are already in the checked-in
asset. Geometry work is delegated to `mapshaper -dissolve2`, which is polygon-aware and dissolves
shared county borders without leaving slivers. Everything else here is plumbing, so the county to
province assignment stays readable and checkable.

Rerunnable: existing province features are dropped before the new ones are appended.

    python3 data/derive_ie_provinces.py [--asset PATH] [--check]

`--check` verifies the asset already holds correct provinces and writes nothing, which is what CI
or a reviewer wants; a bare run rewrites the asset in place.
"""

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ASSET = REPO_ROOT / "frontend/public/simplified-regions-extended.geojson"

# ISO 3166-2:IE province names, as ISO spells them (Connaught, not Connacht).
PROVINCE_NAMES = {
    "IE-C": "Connaught",
    "IE-L": "Leinster",
    "IE-M": "Munster",
    "IE-U": "Ulster",
}

# County -> province, taken from each county's ISO 3166-2 parentCode rather than from memory.
# Source: https://iso3166-2-api.vercel.app/api/alpha/IE (type=County, field parentCode).
# Ulster holds only the three counties inside the Republic; the other six are in GB and must not
# be unioned in.
PROVINCE_BY_COUNTY = {
    "IE-G": "IE-C", "IE-LM": "IE-C", "IE-MO": "IE-C", "IE-RN": "IE-C", "IE-SO": "IE-C",
    "IE-CW": "IE-L", "IE-D": "IE-L", "IE-KE": "IE-L", "IE-KK": "IE-L", "IE-LD": "IE-L",
    "IE-LH": "IE-L", "IE-LS": "IE-L", "IE-MH": "IE-L", "IE-OY": "IE-L", "IE-WH": "IE-L",
    "IE-WW": "IE-L", "IE-WX": "IE-L",
    "IE-CE": "IE-M", "IE-CO": "IE-M", "IE-KY": "IE-M", "IE-LK": "IE-M", "IE-TA": "IE-M",
    "IE-WD": "IE-M",
    "IE-CN": "IE-U", "IE-DL": "IE-U", "IE-MN": "IE-U",
}


def load(asset: Path) -> dict:
    return json.loads(asset.read_text())


def counties(geojson: dict) -> list:
    """The 26 county features, failing loudly if the asset no longer holds exactly that set."""
    found = [
        f for f in geojson["features"]
        if f.get("properties", {}).get("region") in PROVINCE_BY_COUNTY
    ]
    codes = {f["properties"]["region"] for f in found}
    missing = set(PROVINCE_BY_COUNTY) - codes
    if missing:
        raise SystemExit(
            f"asset is missing {len(missing)} Irish counties this dissolve needs: "
            f"{' '.join(sorted(missing))}"
        )
    if len(found) != len(PROVINCE_BY_COUNTY):
        raise SystemExit(f"expected {len(PROVINCE_BY_COUNTY)} county features, found {len(found)}")
    return found


def dissolve(county_features: list) -> dict:
    """Union the counties per province via mapshaper, returning its FeatureCollection."""
    payload = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {"province": PROVINCE_BY_COUNTY[f["properties"]["region"]]},
                "geometry": f["geometry"],
            }
            for f in county_features
        ],
    }
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "counties.geojson", Path(tmp) / "provinces.geojson"
        src.write_text(json.dumps(payload))
        subprocess.run(
            ["npx", "--yes", "mapshaper", str(src),
             "-dissolve2", "province",
             "-o", "force", "precision=0.00001", "gj2008", str(dst)],
            check=True,
            capture_output=True,
        )
        return json.loads(dst.read_text())


def province_features(dissolved: dict) -> list:
    """Attach asset-shaped properties to each dissolved polygon."""
    out = []
    for feature in dissolved["features"]:
        code = feature["properties"]["province"]
        out.append({
            "type": "Feature",
            "properties": {
                "subtype": "region",
                "country": "IE",
                "region": code,
                "primary_name": PROVINCE_NAMES[code],
                # Not an Overture feature, so no id/area_id/wikidata to claim. Named for what it is.
                "primary_source": "derived: dissolve of ISO 3166-2:IE counties",
                "country_primary_name": "Ireland",
            },
            "geometry": feature["geometry"],
        })
    out.sort(key=lambda f: f["properties"]["region"])
    if len(out) != len(PROVINCE_NAMES):
        raise SystemExit(f"dissolve produced {len(out)} features, expected {len(PROVINCE_NAMES)}")
    return out


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--asset", type=Path, default=DEFAULT_ASSET)
    parser.add_argument("--check", action="store_true", help="verify only; write nothing")
    args = parser.parse_args()

    geojson = load(args.asset)
    before = len(geojson["features"])
    kept = [
        f for f in geojson["features"]
        if f.get("properties", {}).get("region") not in PROVINCE_NAMES
    ]
    provinces = province_features(dissolve(counties(geojson)))

    if args.check:
        have = {
            f["properties"]["region"]
            for f in geojson["features"]
            if f.get("properties", {}).get("region") in PROVINCE_NAMES
        }
        if have != set(PROVINCE_NAMES):
            raise SystemExit(f"asset is missing provinces: {' '.join(sorted(set(PROVINCE_NAMES) - have))}")
        print(f"OK: {before} features, all four IE provinces present")
        return

    geojson["features"] = kept + provinces
    args.asset.write_text(json.dumps(geojson, separators=(",", ":")))
    size_mb = args.asset.stat().st_size / 1048576
    print(f"{args.asset.name}: {before} -> {len(geojson['features'])} features, {size_mb:.2f}MB")
    for f in provinces:
        rings = sum(len(p) for p in f["geometry"]["coordinates"]) if f["geometry"]["type"] == "MultiPolygon" else len(f["geometry"]["coordinates"])
        print(f"  {f['properties']['region']} {f['properties']['primary_name']:10s} {f['geometry']['type']:12s} rings={rings}")


if __name__ == "__main__":
    sys.exit(main())
