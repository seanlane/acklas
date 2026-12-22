#!/usr/bin/env -S uv run --script
"""Extract country and region boundaries from a current Overture Maps release.

Replaces get_overture_countries.sql / get_overture_regions.sql, which pinned
`release/2024-06-13-beta.0`. That release no longer exists in the bucket, so those scripts cannot
run at all. Two things about the current release break or distort them:

1. `division_area.geometry` is a native `GEOMETRY('OGC:CRS84')` column, so `ST_GeomFromWKB` on it is
   a binder error. Pass the geometry straight through.
2. A division can have two area rows, one land and one territorial-waters, and 798 of 3,919 regions
   do. An unqualified join emits both, so region codes silently duplicate. `is_land` picks the row a
   choropleth should draw, and `report()` fails the run if any code still appears twice.

What did *not* change, having checked rather than assumed: `hierarchies` is still
`STRUCT(division_id, subtype, name)[][]` so the country name is `hierarchies[1][1].name`;
`sources[1].dataset` and `names.primary` are unchanged; and the old `type=*` glob still unions
without error even though `type=division_boundary` now exists beside division and division_area.
This script addresses each type explicitly anyway, since it only needs two of the three.

The old scripts dropped every subdivision whose `region` code is NULL without a word, which is why
territories that Overture holds geometry for still render as "Unknown or unavailable territory".
This one counts them, names them, and can write them out.

Run with uv, which provisions duckdb from the inline PEP 723 block below — deliberately not from
data/pyproject.toml, so extraction does not drag in (or get held back by) the notebook environment:

    uv run data/extract_overture.py probe --codes GT-16,IE-L      # what the release holds
    uv run data/extract_overture.py regions --out ../scratch
    uv run data/extract_overture.py countries --out ../scratch
    uv run data/extract_overture.py uncoded --out ../scratch      # NULL-code subdivisions

Release comes from data/OVERTURE_RELEASE unless --release says otherwise, and is validated against
the bucket before anything else runs — the failure that stranded the old scripts.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["duckdb>=1.4"]
# ///

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import duckdb

DATA_DIR = Path(__file__).resolve().parent
RELEASE_FILE = DATA_DIR / "OVERTURE_RELEASE"
BUCKET = "s3://overturemaps-us-west-2/release"


def release_id(override: str | None) -> str:
    if override:
        return override
    if not RELEASE_FILE.exists():
        raise SystemExit(f"{RELEASE_FILE} is missing and --release was not given")
    return RELEASE_FILE.read_text().strip()


def theme(release: str, division_type: str) -> str:
    """Explicit per-type path: `type=*` would union division_boundary's different schema."""
    return f"{BUCKET}/{release}/theme=divisions/type={division_type}/*.parquet"


def connect(release: str) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;")
    con.execute("SET s3_region='us-west-2'")
    files = con.execute(
        "SELECT count(*) FROM glob(?)", [theme(release, "division")]
    ).fetchone()[0]
    if not files:
        available = [
            row[0]
            for row in con.execute(
                "SELECT DISTINCT regexp_extract(file, 'release/([^/]+)/', 1) FROM glob(?) ORDER BY 1",
                [f"{BUCKET}/*/theme=divisions/type=division/*.parquet"],
            ).fetchall()
        ]
        raise SystemExit(
            f"release {release!r} has no division files. Overture keeps only recent releases; "
            f"available: {', '.join(available) or 'none found'}"
        )
    return con


def country_filter(countries: str | None, alias: str) -> str:
    if not countries:
        return ""
    codes = ",".join(f"'{c.strip().upper()}'" for c in countries.split(",") if c.strip())
    return f"AND {alias}.country IN ({codes})"


def subdivision_query(release: str, subtype: str, countries: str | None) -> str:
    """
    One row per division, land geometry only.

    `region` is carried for every subtype so a country row can still be identified; for countries it
    is NULL by definition and simply unused.
    """
    return f"""
        SELECT
            d.id,
            d.subtype,
            d.country,
            d.region,
            d.names.primary AS primary_name,
            d.sources[1].dataset AS primary_source,
            d.wikidata,
            d.hierarchies[1][1].name AS country_primary_name,
            a.id AS area_id,
            a.geometry AS geometry
        FROM read_parquet('{theme(release, "division")}') AS d
        INNER JOIN read_parquet('{theme(release, "division_area")}') AS a
            ON a.division_id = d.id AND a.is_land
        WHERE d.subtype = '{subtype}'
          {country_filter(countries, "d")}
    """


def report(con: duckdb.DuckDBPyConnection, table: str, subtype: str) -> int:
    """Print what was extracted and how much of it is unusable, returning the coded row count."""
    total, coded, countries = con.execute(
        f"SELECT count(*), count(region), count(DISTINCT country) FROM {table}"
    ).fetchone()
    dupes = con.execute(
        f"SELECT count(*) FROM (SELECT region FROM {table} "
        f"WHERE region IS NOT NULL GROUP BY 1 HAVING count(*) > 1)"
    ).fetchone()[0]
    print(f"{subtype}: {total} rows, {countries} countries", file=sys.stderr)
    if subtype == "region":
        print(
            f"  {total - coded} rows have no region code and cannot be claimed or linked "
            f"(see mapcast-iqh); run the `uncoded` subcommand to list them",
            file=sys.stderr,
        )
    if dupes:
        raise SystemExit(
            f"{dupes} region codes appear more than once — the land/territorial split is not "
            f"deduplicated, so the asset would carry duplicate ids"
        )
    return coded


def write_geojson(con: duckdb.DuckDBPyConnection, table: str, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    con.execute(
        f"COPY (SELECT * FROM {table}) TO '{target}' "
        "WITH (FORMAT GDAL, DRIVER 'GeoJSON', LAYER_CREATION_OPTIONS 'COORDINATE_PRECISION=5')"
    )
    print(f"wrote {target} ({target.stat().st_size / 2**20:.1f}MB)", file=sys.stderr)


def cmd_extract(args, subtype: str, filename: str) -> None:
    release = release_id(args.release)
    con = connect(release)
    print(f"release: {release}", file=sys.stderr)
    con.execute(
        f"CREATE TABLE extracted AS {subdivision_query(release, subtype, args.countries)}"
    )
    coded = report(con, "extracted", subtype)
    if subtype == "region":
        con.execute("DELETE FROM extracted WHERE region IS NULL")
        print(f"  keeping {coded} coded regions", file=sys.stderr)
    write_geojson(con, "extracted", Path(args.out) / filename)


def cmd_uncoded(args) -> None:
    """Subdivisions Overture has geometry for but no ISO code, i.e. the name->ISO backlog."""
    release = release_id(args.release)
    con = connect(release)
    con.execute(
        f"""CREATE TABLE uncoded AS
        SELECT country, primary_name, wikidata, subtype, id, area_id, geometry
        FROM ({subdivision_query(release, "region", args.countries)})
        WHERE region IS NULL"""
    )
    rows = con.execute(
        "SELECT country, count(*) AS n, string_agg(primary_name, ', ' ORDER BY primary_name) "
        "FROM uncoded GROUP BY 1 ORDER BY n DESC, 1"
    ).fetchall()
    print(f"release: {release}", file=sys.stderr)
    print(f"{sum(r[1] for r in rows)} uncoded subdivisions in {len(rows)} countries")
    for country, n, names in rows:
        print(f"  {country} ({n}): {names[:140]}")
    if args.out:
        write_geojson(con, "uncoded", Path(args.out) / "uncoded-regions.geojson")


def cmd_list(args) -> None:
    """
    Every division a country has at the given subtypes, coded or not.

    `uncoded` only looks at subtype='region'; this is for the case where a claimed code sits *below*
    the level we extract, so the question is which subtype holds the unit at all.
    """
    release = release_id(args.release)
    con = connect(release)
    subtypes = ",".join(f"'{s.strip()}'" for s in args.subtypes.split(",") if s.strip())
    print(f"release: {release}", file=sys.stderr)
    rows = con.execute(
        f"""
        SELECT d.country, d.subtype, d.admin_level, d.region, d.names.primary AS name,
               count(a.id) FILTER (WHERE a.is_land) AS land_areas
        FROM read_parquet('{theme(release, "division")}') AS d
        LEFT JOIN read_parquet('{theme(release, "division_area")}') AS a ON a.division_id = d.id
        WHERE d.subtype IN ({subtypes}) {country_filter(args.countries, "d")}
        GROUP BY ALL ORDER BY d.country, d.subtype, name
        """
    ).fetchall()
    print(f"{len(rows)} divisions")
    for country, subtype, level, code, name, land in rows:
        drawable = "land" if land else "NO LAND"
        print(f"  {country} {subtype:12s} L{level or '-'} {code or '(uncoded)':10s} {drawable:7s} {name}")


def cmd_probe(args) -> None:
    """Ask the release directly whether specific territory codes exist, and at which subtype."""
    release = release_id(args.release)
    con = connect(release)
    codes = [c.strip().upper() for c in args.codes.split(",") if c.strip()]
    quoted = ",".join(f"'{c}'" for c in codes)
    print(f"release: {release}", file=sys.stderr)

    found = con.execute(
        f"""
        SELECT d.region AS code, d.subtype, d.admin_level, d.names.primary AS name,
               count(a.id) FILTER (WHERE a.is_land) AS land_areas
        FROM read_parquet('{theme(release, "division")}') AS d
        LEFT JOIN read_parquet('{theme(release, "division_area")}') AS a ON a.division_id = d.id
        WHERE d.region IN ({quoted}) OR (d.subtype = 'country' AND d.country IN ({quoted}))
        GROUP BY ALL ORDER BY 1
        """
    ).fetchall()
    seen = {row[0] for row in found}
    for code, subtype, level, name, land in found:
        drawable = "drawable" if land else "NO LAND AREA"
        print(f"  {code or '?':8s} {subtype:10s} admin_level={level} {drawable:12s} {name}")
    for code in codes:
        if code not in seen:
            print(f"  {code:8s} absent from this release at any subtype")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--release", help="override data/OVERTURE_RELEASE")
    parser.add_argument("--countries", help="comma-separated ISO 3166-1 filter, e.g. GE,MK")
    sub = parser.add_subparsers(dest="cmd", required=True)

    for name, subtype, filename in (
        ("regions", "region", "regions.geojson"),
        ("countries", "country", "countries.geojson"),
    ):
        p = sub.add_parser(name)
        p.add_argument("--out", default="../scratch")
        p.set_defaults(func=lambda a, s=subtype, f=filename: cmd_extract(a, s, f))

    p = sub.add_parser("uncoded")
    p.add_argument("--out", default=None)
    p.set_defaults(func=cmd_uncoded)

    p = sub.add_parser("list")
    p.add_argument("--subtypes", default="region,county,dependency,macrohood")
    p.set_defaults(func=cmd_list)

    p = sub.add_parser("probe")
    p.add_argument("--codes", required=True)
    p.set_defaults(func=cmd_probe)

    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
