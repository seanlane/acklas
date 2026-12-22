#!/usr/bin/env -S uv run --script
"""Add scored subdivisions missing from the region asset (bdg.3 + bdg.5).

bdg.3 covered units our asset holds too coarse (KN/ST/AG/PE-LMA). bdg.5 covers the rest of the
Overture-resolvable unmappable set: GE/MK (coded upstream, missing from our stale extract), plus
CY/RS (present, uncoded — name→ISO) and BM/HK/VI (present, uncoded — name→MaxMind/CF codes; ISO
defines no subdivisions for those territories). PS/BQ stay in 2q0 (absent from Overture entirely).

Attribution rules, per country:

- KN/ST: Overture `names.primary` matches ISO 3166-2 exactly; KN also has ISO parentCode == Overture
  `region` on every parish.
- CY: Overture uses English exonyms (Nicosia, …); ISO uses Greek/Turkish (Lefkosia, …). Mapped via
  ISO `localOtherName` eng forms, whole 6-district set.
- RS: okruzi at `subtype='county'` with Cyrillic `управни округ` names → ISO RS-##. Whole set of
  25 districts Overture holds (Kosovo RS-25+ absent upstream). RS-00 (Град Београд) has no coarser
  parent in our asset yet, so no PE-style punch.
- BM/HK/VI: no ISO 3166-2 subdivisions. Codes are MaxMind/CF. Only attribute names that match the
  scored codes cleanly — BM's five claimed parishes (not City of Hamilton vs Hamilton parish
  confusion beyond the parish named "Hamilton" → BM-HC), HK-KKC = Kowloon City District, VI-C/T =
  the two district rows (VI-T is the combined Saint Thomas–Saint John polygon Overture ships).
- GE/MK/AG: already coded in Overture `region`; whole first-order sets.
- PE-LMA: county named Lima under PE-LIM; punched out of PE-LIM after merge.

    uv run data/add_finer_regions.py --dry-run
    uv run data/add_finer_regions.py

Rerunnable: any of these codes already in the asset are replaced. Always ends with the PE-LIM punch.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["duckdb>=1.4"]
# ///

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import duckdb

DATA_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(DATA_DIR))
from simplify_geojson import simplify_features  # noqa: E402

ASSET = DATA_DIR.parent / "frontend/public/simplified-regions-extended.geojson"
RELEASE_FILE = DATA_DIR / "OVERTURE_RELEASE"
BUCKET = "s3://overturemaps-us-west-2/release"

# name.primary -> territory code, for subdivisions Overture holds without a code of their own.
# KN/ST/CY/RS: ISO 3166-2 (CY via English exonym ↔ ISO localOtherName). BM/HK/VI: MaxMind/CF
# (ISO defines no subdivisions). PE-LMA matched with region='PE-LIM' in extract().
BY_NAME = {
    "KN": {
        "Christ Church Nichola Town": "KN-01",
        "Saint Anne Sandy Point": "KN-02",
        "Saint George Basseterre": "KN-03",
        "Saint George Gingerland": "KN-04",
        "Saint James Windward": "KN-05",
        "Saint John Capisterre": "KN-06",
        "Saint John Figtree": "KN-07",
        "Saint Mary Cayon": "KN-08",
        "Saint Paul Capisterre": "KN-09",
        "Saint Paul Charlestown": "KN-10",
        "Saint Peter Basseterre": "KN-11",
        "Saint Thomas Lowland": "KN-12",
        "Saint Thomas Middle Island": "KN-13",
        "Trinity Palmetto Point": "KN-15",
    },
    "ST": {
        "Água Grande": "ST-01",
        "Cantagalo": "ST-02",
        "Caué": "ST-03",
        "Lembá": "ST-04",
        "Lobata": "ST-05",
        "Mé-Zóchi": "ST-06",
    },
    # ISO calls PE-LMA "Lima hatun llaqta" (metropolitan Lima); Overture names it Lima and files it
    # under region PE-LIM, so match on both to avoid catching a same-named unit elsewhere.
    "PE": {"Lima": "PE-LMA"},
    # Overture English exonyms; ISO names are Lefkosia/Lemesos/Larnaka/Ammochostos/Baf/Girne.
    "CY": {
        "Nicosia": "CY-01",
        "Limassol": "CY-02",
        "Larnaca": "CY-03",
        "Famagusta": "CY-04",
        "Paphos": "CY-05",
        "Kyrenia": "CY-06",
    },
    # MaxMind/CF parish codes (ISO 3166-2:BM is empty). "Hamilton" = parish, not City of Hamilton.
    "BM": {
        "Devonshire": "BM-DS",
        "Hamilton": "BM-HC",
        "Pembroke": "BM-PB",
        "Sandys": "BM-SA",
        "Southampton": "BM-SH",
    },
    # MaxMind/CF; ISO 3166-2:HK is empty. Only the scored district — no invented codes for the rest.
    "HK": {"九龍城區 Kowloon City District": "HK-KKC"},
    # MaxMind/CF; ISO 3166-2:VI is empty. Overture ships Thomas+John as one district → VI-T.
    "VI": {
        "Saint Croix District": "VI-C",
        "Saint Thomas - Saint John District": "VI-T",
    },
    # Cyrillic Overture names → ISO 3166-2 districts (+ City of Belgrade). Kosovo RS-25+ absent.
    "RS": {
        "Град Београд": "RS-00",
        "Севернобачки управни округ": "RS-01",
        "Средњобанатски управни округ": "RS-02",
        "Севернобанатски управни округ": "RS-03",
        "Јужнобанатски управни округ": "RS-04",
        "Западнобачки управни округ": "RS-05",
        "Јужнобачки управни округ": "RS-06",
        "Сремски управни округ": "RS-07",
        "Мачвански управни округ": "RS-08",
        "Колубарски управни округ": "RS-09",
        "Подунавски управни округ": "RS-10",
        "Браничевски управни округ": "RS-11",
        "Шумадијски управни округ": "RS-12",
        "Поморавски управни округ": "RS-13",
        "Борски управни округ": "RS-14",
        "Зајечарски управни округ": "RS-15",
        "Златиборски управни округ": "RS-16",
        "Моравички управни округ": "RS-17",
        "Рашки управни округ": "RS-18",
        "Расински управни округ": "RS-19",
        "Нишавски управни округ": "RS-20",
        "Топлички управни округ": "RS-21",
        "Пиротски управни округ": "RS-22",
        "Јабланички управни округ": "RS-23",
        "Пчињски управни округ": "RS-24",
    },
}

# Already carry the right code upstream; only missing from our asset. Whole first-order sets.
BY_CODE = {
    "AG": ["AG-03", "AG-04", "AG-05", "AG-06", "AG-07", "AG-08"],
    "GE": [
        "GE-AB", "GE-AJ", "GE-GU", "GE-IM", "GE-KA", "GE-KK",
        "GE-MM", "GE-RL", "GE-SJ", "GE-SK", "GE-SZ", "GE-TB",
    ],
    # 70 of 80 ISO municipalities; Skopje city + 9 city municipalities are uncoded upstream.
    "MK": [
        "MK-101", "MK-102", "MK-103", "MK-104", "MK-105", "MK-106", "MK-107", "MK-108", "MK-109",
        "MK-201", "MK-202", "MK-203", "MK-204", "MK-205", "MK-206", "MK-207", "MK-208", "MK-209",
        "MK-210", "MK-211",
        "MK-301", "MK-303", "MK-304", "MK-307", "MK-308", "MK-310", "MK-311", "MK-312", "MK-313",
        "MK-401", "MK-402", "MK-403", "MK-404", "MK-405", "MK-406", "MK-407", "MK-408", "MK-409",
        "MK-410",
        "MK-501", "MK-502", "MK-503", "MK-504", "MK-505", "MK-506", "MK-507", "MK-508", "MK-509",
        "MK-601", "MK-602", "MK-603", "MK-604", "MK-605", "MK-606", "MK-607", "MK-608", "MK-609",
        "MK-701", "MK-702", "MK-703", "MK-704", "MK-705", "MK-706",
        "MK-802", "MK-806", "MK-807", "MK-810", "MK-812", "MK-813", "MK-816",
    ],
}

# Overture subtype holding each country's units above.
SUBTYPE = {
    "KN": "county",
    "ST": "county",
    "PE": "county",
    "AG": "region",
    "GE": "region",
    "MK": "region",
    "CY": "region",
    "BM": "region",
    "HK": "region",
    "VI": "region",
    "RS": "county",
}

# Called out at dry-run: after write, partition_pe_lima punches PE-LMA out of PE-LIM (Peru's
# post-2002 partition). Until that runs, the Overture nesting looks like an overlap.
OVERLAPS = {
    "PE-LMA": "will punch out of PE-LIM after merge (Peruvian first-order siblings, not nest)",
}


def sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def extract(release: str) -> list[dict]:
    """Pull land geometry for every targeted unit, tagging each with the code it should carry."""
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;")
    con.execute("SET s3_region='us-west-2'")
    division = f"{BUCKET}/{release}/theme=divisions/type=division/*.parquet"
    area = f"{BUCKET}/{release}/theme=divisions/type=division_area/*.parquet"

    clauses = []
    for country, names in BY_NAME.items():
        name_list = ",".join(sql_quote(n) for n in names)
        extra = " AND d.region = 'PE-LIM'" if country == "PE" else ""
        clauses.append(
            f"(d.country = '{country}' AND d.subtype = '{SUBTYPE[country]}' "
            f"AND d.names.primary IN ({name_list}){extra})"
        )
    for country, codes in BY_CODE.items():
        code_list = ",".join(sql_quote(c) for c in codes)
        clauses.append(
            f"(d.country = '{country}' AND d.subtype = '{SUBTYPE[country]}' "
            f"AND d.region IN ({code_list}))"
        )

    with tempfile.TemporaryDirectory() as tmp:
        raw = Path(tmp) / "raw.geojson"
        con.execute(
            f"""
            COPY (
                SELECT d.country, d.region AS parent_or_own_code, d.names.primary AS primary_name,
                       d.wikidata, d.sources[1].dataset AS primary_source,
                       d.hierarchies[1][1].name AS country_primary_name,
                       d.id, a.id AS area_id, a.geometry AS geometry
                FROM read_parquet('{division}') AS d
                INNER JOIN read_parquet('{area}') AS a ON a.division_id = d.id AND a.is_land
                WHERE {" OR ".join(clauses)}
            ) TO '{raw}' WITH (FORMAT GDAL, DRIVER 'GeoJSON')
            """
        )
        return simplify(raw)


def simplify(raw: Path) -> list[dict]:
    """Raw → shipped density via data/simplify_geojson.py (mapcast-0bb: dp 1% keep-shapes)."""
    return simplify_features(json.loads(raw.read_text())["features"])


def assign_code(props: dict) -> str:
    country = props["country"]
    if country in BY_CODE:
        return props["parent_or_own_code"]
    return BY_NAME[country][props["primary_name"]]


def asset_feature(feature: dict) -> dict:
    props = feature["properties"]
    return {
        "type": "Feature",
        "properties": {
            "id": props.get("id"),
            "subtype": "region",
            "country": props["country"],
            "region": assign_code(props),
            "primary_name": props["primary_name"],
            "primary_source": props.get("primary_source"),
            "area_id": props.get("area_id"),
            "wikidata": props.get("wikidata"),
            "country_primary_name": props.get("country_primary_name"),
        },
        "geometry": feature["geometry"],
    }


def expected_codes() -> set[str]:
    return {c for codes in BY_NAME.values() for c in codes.values()} | {
        c for codes in BY_CODE.values() for c in codes
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--asset", type=Path, default=ASSET)
    parser.add_argument("--release", default=None)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    release = args.release or RELEASE_FILE.read_text().strip()
    print(f"release: {release}", file=sys.stderr)

    added = [asset_feature(f) for f in extract(release)]
    codes = {f["properties"]["region"] for f in added}
    missing = expected_codes() - codes
    if missing:
        raise SystemExit(f"release {release} did not yield: {' '.join(sorted(missing))}")
    if len(added) != len(expected_codes()):
        raise SystemExit(f"{len(added)} features for {len(expected_codes())} codes — duplicate areas?")

    geojson = json.loads(args.asset.read_text())
    before = len(geojson["features"])
    kept = [
        f for f in geojson["features"]
        if f.get("properties", {}).get("region") not in codes
    ]
    replaced = before - len(kept)

    for feature in sorted(added, key=lambda f: f["properties"]["region"]):
        code = feature["properties"]["region"]
        note = OVERLAPS.get(code)
        print(
            f"  {code:8s} {feature['properties']['primary_name']:28s} "
            f"{feature['geometry']['type']}" + (f"  [{note}]" if note else "")
        )

    if args.dry_run:
        print(f"dry run: would add {len(added)}, replace {replaced}, total {len(kept) + len(added)}")
        return

    geojson["features"] = kept + sorted(added, key=lambda f: f["properties"]["region"])
    args.asset.write_text(json.dumps(geojson, separators=(",", ":")))
    print(
        f"{args.asset.name}: {before} -> {len(geojson['features'])} features "
        f"({len(added)} added, {replaced} replaced), {args.asset.stat().st_size / 2**20:.2f}MB"
    )
    # Keep PE-LIM / PE-LMA as a partition matching Peruvian admin + ISO, not Overture's nest.
    subprocess.run(
        [sys.executable, str(DATA_DIR / "partition_pe_lima.py"), "--asset", str(args.asset)],
        check=True,
    )


if __name__ == "__main__":
    main()
