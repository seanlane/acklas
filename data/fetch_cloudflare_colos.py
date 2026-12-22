#!/usr/bin/env -S uv run python
"""Build data/cloudflare_dc_colos.json from Netrvin + Manfredi.

Merge recipe (active-leaning):
  1. Union Manfredi active PoPs with Netrvin codes that have coordinates.
  2. Prefer Netrvin lat/lon when present; otherwise Manfredi (fills CN etc.).
  3. Hard overrides for known bad pins (SSA→mf, MNL/TLV/NJF→net).
  4. Drop Manfredi-inactive codes (no tombstones).

Refresh when Cloudflare's footprint changes (new markets, China partner churn)
or before regenerating colo H3 polygons. See data/README.md § Cloudflare colo seeds.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

NETRVIN_DC = (
    "https://raw.githubusercontent.com/Netrvin/cloudflare-colo-list/"
    "refs/heads/main/DC-Colos.json"
)
NETRVIN_LOCATIONS = (
    "https://raw.githubusercontent.com/Netrvin/cloudflare-colo-list/"
    "refs/heads/main/locations.json"
)
MANFREDI_POPS = "https://cloudflare.manfredi.io/api/v1/pops"

# Real ≥100km disagreements: who wins.
# SSA: Netrvin pin is inland Bahia; Manfredi is Salvador coast.
# MNL: Manfredi geocodes to Mindoro; Netrvin ≈ NAIA.
# TLV: Manfredi near Galilee; Netrvin ≈ TLV metro.
# NJF: both plausible; keep airport-style Netrvin.
COORD_OVERRIDES: dict[str, str] = {
    "SSA": "manfredi",
    "MNL": "netrvin",
    "TLV": "netrvin",
    "NJF": "netrvin",
}

# Manfredi-only phantoms / aliases that collide with a real IATA seed.
# PIG observes as San Jose, CA — same metro as SJC; keep SJC.
DROP_CODES: set[str] = {"PIG"}

ROOT = Path(__file__).resolve().parent
DEFAULT_OUT = ROOT / "cloudflare_dc_colos.json"
DEFAULT_POINTS = ROOT.parent / "frontend" / "public" / "colo-points.geojson"


def _get_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "acklas-data/1.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    return math.hypot(
        (a_lat - b_lat) * 111.0,
        (a_lon - b_lon) * 111.0 * math.cos(math.radians((a_lat + b_lat) / 2.0)),
    )


def _netrvin_coords(dc: dict, locations: list[dict]) -> dict[str, dict]:
    """Codes with usable lat/lon from Netrvin (DC preferred, else locations)."""
    out: dict[str, dict] = {}
    for code, row in dc.items():
        if row.get("lat") is not None and row.get("lon") is not None:
            out[code.upper()] = {
                "lat": float(row["lat"]),
                "lon": float(row["lon"]),
                "city": row.get("city") or "",
                "cca2": row.get("cca2") or "",
                "name": row.get("name") or "",
                "region": row.get("region") or "",
                "country_name": row.get("country") or "",
                "src": "netrvin-dc",
            }
    for row in locations:
        code = row["iata"].upper()
        if code in out:
            continue
        out[code] = {
            "lat": float(row["lat"]),
            "lon": float(row["lon"]),
            "city": row.get("city") or "",
            "cca2": row.get("cca2") or "",
            "name": row.get("city") or "",
            "region": row.get("region") or "",
            "country_name": "",
            "src": "netrvin-locations",
        }
    return out


def _manfredi_active(pops: list[dict]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    for row in pops:
        if not row.get("active"):
            continue
        code = row["iata"].upper()
        location = row.get("location") or ""
        city = location.split(",")[0].strip() if location else ""
        out[code] = {
            "lat": float(row["lat"]),
            "lon": float(row["lon"]),
            "city": city,
            "cca2": "",
            "name": location,
            "region": "",
            "country_name": "",
            "src": "manfredi",
            "location": location,
        }
    return out


def _pick_meta(code: str, net: dict | None, mf: dict | None) -> dict:
    """Prefer Netrvin metadata (cca2/region/name); fill gaps from Manfredi."""
    n = net or {}
    m = mf or {}
    city = n.get("city") or m.get("city") or ""
    name = n.get("name") or m.get("name") or m.get("location") or city
    region = n.get("region") or m.get("region") or ""
    cca2 = n.get("cca2") or m.get("cca2") or ""
    return {
        "cca2": cca2,
        "city": city,
        "lat": None,  # filled by caller
        "lon": None,
        "name": name,
        "region": region,
    }


def _dc_meta(dc: dict) -> dict[str, dict]:
    """Metadata from every DC row (including China entries that lack lat/lon)."""
    out: dict[str, dict] = {}
    for code, row in dc.items():
        out[code.upper()] = {
            "lat": row.get("lat"),
            "lon": row.get("lon"),
            "city": row.get("city") or "",
            "cca2": row.get("cca2") or "",
            "name": row.get("name") or "",
            "region": row.get("region") or "",
            "country_name": row.get("country") or "",
            "src": "netrvin-dc-meta",
        }
    return out


def merge(dc: dict, locations: list[dict], pops: list[dict]) -> tuple[dict, dict]:
    net = _netrvin_coords(dc, locations)
    dc_meta = _dc_meta(dc)
    mf = _manfredi_active(pops)

    codes = (set(mf) | set(net)) - DROP_CODES
    merged: dict[str, dict] = {}
    report = {
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "manfredi_active": len(mf),
        "netrvin_with_coords": len(net),
        "dropped": sorted(DROP_CODES),
        "union": 0,
        "coord_source": {"netrvin": 0, "manfredi": 0, "override": {}},
        "overrides_applied": [],
        "conflicts_ge_100km": [],
    }

    for code in sorted(codes):
        n = net.get(code)
        m = mf.get(code)
        # Prefer coord-bearing Netrvin row; else DC metadata (CN without coords); else Manfredi.
        meta = _pick_meta(code, n or dc_meta.get(code), m)

        override = COORD_OVERRIDES.get(code)
        if override == "manfredi":
            if not m:
                raise SystemExit(f"override {code}=manfredi but Manfredi missing")
            lat, lon, src = m["lat"], m["lon"], "override:manfredi"
            report["overrides_applied"].append(code)
        elif override == "netrvin":
            if not n:
                raise SystemExit(f"override {code}=netrvin but Netrvin missing")
            lat, lon, src = n["lat"], n["lon"], "override:netrvin"
            report["overrides_applied"].append(code)
        elif n is not None:
            lat, lon, src = n["lat"], n["lon"], "netrvin"
        elif m is not None:
            lat, lon, src = m["lat"], m["lon"], "manfredi"
        else:
            continue

        if n and m and override is None:
            d = _km(m["lat"], m["lon"], n["lat"], n["lon"])
            if d >= 100:
                report["conflicts_ge_100km"].append(
                    {
                        "colo": code,
                        "km": round(d, 1),
                        "manfredi": [m["lat"], m["lon"]],
                        "netrvin": [n["lat"], n["lon"]],
                        "chosen": src,
                    }
                )

        meta["lat"] = lat
        meta["lon"] = lon
        merged[code] = meta

        if src.startswith("override:"):
            report["coord_source"]["override"][code] = src.split(":", 1)[1]
        else:
            report["coord_source"][src] = report["coord_source"].get(src, 0) + 1

    report["union"] = len(merged)
    return merged, report


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "-o",
        "--out",
        type=Path,
        default=DEFAULT_OUT,
        help=f"output path (default: {DEFAULT_OUT})",
    )
    ap.add_argument(
        "--report",
        type=Path,
        default=None,
        help="optional JSON report path (default: stdout summary only)",
    )
    ap.add_argument(
        "--points-out",
        type=Path,
        default=DEFAULT_POINTS,
        help=f"banner Point GeoJSON (default: {DEFAULT_POINTS})",
    )
    ap.add_argument(
        "--dry-run",
        action="store_true",
        help="fetch + merge but do not write the colo JSON",
    )
    args = ap.parse_args()

    print(f"fetching {NETRVIN_DC}", file=sys.stderr)
    dc = _get_json(NETRVIN_DC)
    print(f"fetching {NETRVIN_LOCATIONS}", file=sys.stderr)
    locations = _get_json(NETRVIN_LOCATIONS)
    print(f"fetching {MANFREDI_POPS}", file=sys.stderr)
    pops = _get_json(MANFREDI_POPS)

    merged, report = merge(dc, locations, pops)

    print(
        f"merged {report['union']} colos "
        f"(netrvin coords={report['coord_source'].get('netrvin', 0)}, "
        f"manfredi fill={report['coord_source'].get('manfredi', 0)}, "
        f"overrides={report['overrides_applied']})",
        file=sys.stderr,
    )
    if report["conflicts_ge_100km"]:
        print("≥100km conflicts (after override policy):", file=sys.stderr)
        for row in report["conflicts_ge_100km"]:
            print(f"  {row}", file=sys.stderr)

    if args.report:
        args.report.write_text(json.dumps(report, indent=2) + "\n")
        print(f"wrote report {args.report}", file=sys.stderr)

    if args.dry_run:
        print("dry-run: not writing", file=sys.stderr)
        return 0

    args.out.parent.mkdir(parents=True, exist_ok=True)
    # Stable key order for readable diffs.
    payload = {k: merged[k] for k in sorted(merged)}
    args.out.write_text(json.dumps(payload, indent=2) + "\n")
    print(f"wrote {args.out} ({len(payload)} colos)", file=sys.stderr)

    # Tiny Point FC for chart banners (MVT path has no lat/lon without this).
    points = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "colo": code,
                    "lat": meta["lat"],
                    "lon": meta["lon"],
                    "name": meta.get("name") or meta.get("city") or code,
                    "city": meta.get("city") or "",
                    "country": meta.get("cca2") or "",
                    "region": meta.get("region") or "",
                },
                "geometry": {
                    "type": "Point",
                    "coordinates": [meta["lon"], meta["lat"]],
                },
            }
            for code, meta in payload.items()
        ],
    }
    args.points_out.parent.mkdir(parents=True, exist_ok=True)
    args.points_out.write_text(json.dumps(points, separators=(",", ":")))
    print(
        f"wrote {args.points_out} ({len(points['features'])} points)",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
