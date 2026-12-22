#!/usr/bin/env -S uv run python
"""Inspect Cloudflare 1.1.1.1 anycast colo routing via public RIPE Atlas data.

Uses ongoing public measurement 156155976 (CHAOS TXT id.server -> 1.1.1.1,
~16k probes, 24h interval) + RIPE's daily probe metadata dump. Caches both
under data/scratch/ so repeat runs are instant.

Usage:
  cd data && uv run python probe_ripe_atlas_colos.py
  cd data && uv run python probe_ripe_atlas_colos.py --refresh
"""

from __future__ import annotations

import argparse
import base64
import bz2
import json
import re
import sys
import time
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SCRATCH = ROOT / "scratch"
COLOS_PATH = ROOT / "cloudflare_dc_colos.json"

DEFAULT_MSM_ID = 156155976
LATEST_URL = "https://atlas.ripe.net/api/v2/measurements/{msm_id}/latest/"
PROBES_DUMP_URL = "https://ftp.ripe.net/ripe/atlas/probes/archive/meta-latest"

# Cloudflare id.server returns e.g. "ams07", "iad02", "gru04", or "172m45" (legacy).
IATA_RE = re.compile(r"^([a-z]{3})\d*$")

# Bounding boxes (min_lon, min_lat, max_lon, max_lat) for the edge cases we care about.
REGIONS: list[tuple[str, tuple[float, float, float, float]]] = [
    ("Cuba", (-85.2, 19.7, -74.0, 23.4)),
    ("Canary Islands", (-18.3, 27.5, -13.3, 29.5)),
    ("Madeira", (-17.4, 32.3, -16.2, 33.2)),
    ("Cabo Verde", (-25.5, 14.7, -22.5, 17.3)),
    ("Balearics (Majorca/Ibiza)", (1.1, 38.6, 4.4, 40.2)),
    ("Crete", (23.4, 34.8, 26.4, 35.7)),
    ("Hawaii (all)", (-160.5, 18.8, -154.7, 22.4)),
    ("Kauai (Lihue)", (-159.9, 21.8, -159.2, 22.3)),
    ("Samoa (WS/AS)", (-173.0, -14.6, -169.0, -13.3)),
    ("Far East Russia (east of 130E, >50N)", (130.0, 50.0, 180.0, 75.0)),
    ("Alaska", (-170.0, 54.0, -130.0, 72.0)),
]


def _download(url: str, dest: Path, refresh: bool) -> Path:
    if dest.exists() and not refresh:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"fetching {url} -> {dest.name}…", file=sys.stderr)
    req = urllib.request.Request(url, headers={"User-Agent": "acklas-data/1.0"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        dest.write_bytes(resp.read())
    print(f"  saved {dest.stat().st_size / 1e6:.1f} MB", file=sys.stderr)
    return dest


def _extract_txt(rec: dict) -> str | None:
    res = rec.get("result") or {}
    # Prefer RIPE's pre-parsed answers list.
    for ans in res.get("answers") or []:
        if ans.get("TYPE") == "TXT":
            rdata = ans.get("RDATA")
            if isinstance(rdata, list) and rdata:
                return str(rdata[0]).strip().strip('"')
            if isinstance(rdata, str):
                return rdata.strip().strip('"')
    # Fallback: parse TXT string from wire abuf tail.
    abuf = res.get("abuf")
    if not abuf:
        return None
    try:
        raw = base64.b64decode(abuf)
        # Last byte-length prefixed string in simple CHAOS TXT response.
        if len(raw) >= 2:
            slen = raw[-1]
            # Walk back from end: rdlength (2B) + txt_len (1B) + txt
            for off in range(2, min(40, len(raw))):
                if raw[-off] == off - 1:
                    cand = raw[-(off - 1) :].decode("ascii")
                    if cand.isprintable():
                        return cand.strip()
    except Exception:
        return None
    return None


def _parse_colo(txt: str | None) -> str | None:
    if not txt:
        return None
    m = IATA_RE.match(txt.lower())
    return m.group(1).upper() if m else None


def load_probes(path: Path) -> dict[int, dict]:
    raw = bz2.decompress(path.read_bytes())
    data = json.loads(raw)
    objs = data.get("objects") if isinstance(data, dict) else data
    out: dict[int, dict] = {}
    for p in objs:
        pid = p.get("id")
        lat = p.get("latitude")
        lon = p.get("longitude")
        if pid is None or lat is None or lon is None:
            continue
        out[int(pid)] = {
            "lat": float(lat),
            "lon": float(lon),
            "cc": p.get("country_code") or "",
            "asn_v4": p.get("asn_v4"),
            "status": p.get("status"),
        }
    return out


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--msm-id", type=int, default=DEFAULT_MSM_ID)
    ap.add_argument("--max-age-days", type=float, default=14.0)
    ap.add_argument("--refresh", action="store_true")
    args = ap.parse_args()

    latest_path = _download(
        LATEST_URL.format(msm_id=args.msm_id),
        SCRATCH / f"ripe_msm_{args.msm_id}_latest.json",
        args.refresh,
    )
    probes_path = _download(
        PROBES_DUMP_URL,
        SCRATCH / "ripe_probes_meta.json.bz2",
        args.refresh,
    )

    known_colos = set(json.loads(COLOS_PATH.read_text()).keys())
    probes = load_probes(probes_path)
    results = json.loads(latest_path.read_text())

    now = time.time()
    cutoff = now - args.max_age_days * 86400

    rows: list[dict] = []
    unparsed: Counter[str] = Counter()
    stale = 0
    no_geo = 0
    no_txt = 0

    for rec in results:
        ts = rec.get("timestamp") or 0
        if ts < cutoff:
            stale += 1
            continue
        pid = rec.get("prb_id")
        meta = probes.get(int(pid)) if pid is not None else None
        if not meta:
            no_geo += 1
            continue
        txt = _extract_txt(rec)
        if not txt:
            no_txt += 1
            continue
        colo = _parse_colo(txt)
        if not colo:
            unparsed[txt] += 1
            continue
        rows.append(
            {
                "prb_id": int(pid),
                "colo": colo,
                "known_colo": colo in known_colos,
                "lat": meta["lat"],
                "lon": meta["lon"],
                "cc": meta["cc"],
                "asn_v4": meta["asn_v4"],
                "rt": (rec.get("result") or {}).get("rt"),
                "ts": ts,
            }
        )

    distinct_colos = Counter(r["colo"] for r in rows)
    unknown_colos = {c: n for c, n in distinct_colos.items() if c not in known_colos}
    countries = {r["cc"] for r in rows if r["cc"]}

    print(
        f"msm {args.msm_id}: {len(results)} latest records -> "
        f"{len(rows)} fresh geolocated (<{args.max_age_days:.0f}d), "
        f"{stale} stale, {no_txt} no-txt, {no_geo} no-geo"
    )
    print(
        f"distinct colos: {len(distinct_colos)} "
        f"({len(distinct_colos) - len(unknown_colos)} in cloudflare_dc_colos.json, "
        f"{len(unknown_colos)} extra: {sorted(unknown_colos.items(), key=lambda x: -x[1])[:10]})"
    )
    print(f"countries represented: {len(countries)}")
    if unparsed:
        print(f"unparsed TXT samples: {unparsed.most_common(5)}")

    print("\n=== Target regions ===")
    for label, (min_lon, min_lat, max_lon, max_lat) in REGIONS:
        hits = [
            r
            for r in rows
            if min_lon <= r["lon"] <= max_lon and min_lat <= r["lat"] <= max_lat
        ]
        counts = Counter(r["colo"] for r in hits)
        asns = len({r["asn_v4"] for r in hits if r["asn_v4"]})
        top = ", ".join(f"{c}:{n}" for c, n in counts.most_common(8)) or "(no probes)"
        print(f"  {label:36} probes={len(hits):3} asns={asns:2}  {top}")

    # Also check by country code for small islands where bbox might miss or overlap.
    print("\n=== By country code (islands / interesting) ===")
    by_cc: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        if r["cc"]:
            by_cc[r["cc"]].append(r)
    for cc in ["CU", "CV", "WS", "AS", "FJ", "PF", "GU", "MT", "CY", "IS", "GL", "DO", "BS", "JM", "PR"]:
        hits = by_cc.get(cc, [])
        counts = Counter(r["colo"] for r in hits)
        top = ", ".join(f"{c}:{n}" for c, n in counts.most_common(6)) or "(none)"
        print(f"  {cc:4} probes={len(hits):3}  {top}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
