#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "duckdb>=1.1.0",
# ]
# ///
"""One-shot offline claims → public history Parquet (mapcast-history-log-s0m.5).

Reads the SQLite ``claims`` table from a Litestream restore or other read-only
copy. The live table is **current state per IP** (PRIMARY KEY ip), not an
append-only log — so this backfill seeds partitions with each IP's latest claim
row. Firsts derived from these rows before continuous history writers exist are
**approximate**; a sidecar JSON records that.

Hard rules
----------
- NEVER open ``/var/lib/api/prod.db`` / ``staging.db``.
- Mask IPs like ``claims.MaskIP`` (IPv4 ``a.x.x.x``, IPv6 first 32 bits + ``::``).
- ``via`` / ``ua_class`` are null (attribution not landed).

Examples
--------
::

    uv run api/scripts/ops/export-history-claims-backfill.py \\
      --db /tmp/staging-restore.db --out-root /tmp/history-out

    uv run api/scripts/ops/export-history-claims-backfill.py --restore staging
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

LIVE_DB_PATHS = (
    Path("/var/lib/api/prod.db"),
    Path("/var/lib/api/staging.db"),
    Path("/var/lib/mapcast/prod.db"),
    Path("/var/lib/mapcast/staging.db"),
)
LIVE_DB_DIRS = {Path("/var/lib/api"), Path("/var/lib/mapcast")}

CLAIMS_SQL = """
SELECT
  CAST(time_ms AS INTEGER) AS time_ms,
  name,
  ip,
  country,
  region,
  colo
FROM claims
WHERE name IS NOT NULL AND name != ''
  AND time_ms IS NOT NULL
ORDER BY time_ms ASC, ip ASC
"""


@dataclass(frozen=True)
class ClaimRow:
    time_ms: int
    name: str
    ip_masked: str
    ip_version: int
    country: str | None
    region: str | None
    colo: str | None


def _resolve(path: Path) -> Path:
    try:
        return path.resolve()
    except OSError:
        return path.absolute()


def assert_not_live_db(db_path: Path) -> None:
    resolved = _resolve(db_path)
    live = {_resolve(p) for p in LIVE_DB_PATHS}
    if resolved in live:
        raise SystemExit(
            f"refusing live writer DB: {resolved}\n"
            "Restore via Litestream to a temp path (see --restore) or pass a replica copy."
        )
    if resolved.name in {"prod.db", "staging.db"} and resolved.parent in LIVE_DB_DIRS:
        raise SystemExit(f"refusing live writer DB: {resolved}")


def app_env(suffix: str, default: str | None = None) -> str | None:
    return os.environ.get(f"APP_{suffix}") or default


def default_state_dir() -> Path:
    return Path(app_env("OPS_STATE", str(Path.home() / ".local/state/api")))


def mask_ip(ip: str) -> tuple[str, int]:
    """Match api/claims/mask.go MaskIP. Returns (masked, ip_version)."""
    if not ip:
        return ip, 0
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ip, 0
    if isinstance(addr, ipaddress.IPv4Address):
        first = int(str(addr).split(".", 1)[0])
        return f"{first}.x.x.x", 4
    # IPv6: first 32 bits (two hextets) + "::"
    b = addr.packed
    h0 = (b[0] << 8) | b[1]
    h1 = (b[2] << 8) | b[3]
    return f"{h0:x}:{h1:x}::", 6


def litestream_restore(which: str, out: Path) -> None:
    if which not in {"prod", "staging"}:
        raise SystemExit("--restore must be prod or staging")
    envfile = Path(app_env("LITESTREAM_ENV", "/etc/api/litestream.env"))
    bin_path = Path(app_env("LITESTREAM", str(Path.home() / ".local/bin/litestream")))
    if not envfile.is_file():
        raise SystemExit(f"missing Litestream env: {envfile}")
    if not bin_path.is_file():
        raise SystemExit(f"missing litestream binary: {bin_path}")

    env = os.environ.copy()
    for line in envfile.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        env[k] = v.strip().strip('"').strip("'")

    bucket = env.get("LITESTREAM_BUCKET")
    endpoint = env.get("R2_ENDPOINT")
    if not bucket or not endpoint:
        raise SystemExit(f"{envfile} must set LITESTREAM_BUCKET and R2_ENDPOINT")

    out.parent.mkdir(parents=True, exist_ok=True)
    for suffix in ("", "-wal", "-shm"):
        p = Path(str(out) + suffix) if suffix else out
        if p.exists():
            p.unlink()

    url = f"s3://{bucket}/{which}?endpoint={endpoint}&region=auto"
    subprocess.run([str(bin_path), "restore", "-o", str(out), url], check=True, env=env)


def fetch_claims(db_path: Path) -> list[ClaimRow]:
    assert_not_live_db(db_path)
    uri = f"file:{db_path}?mode=ro&immutable=1"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.execute(CLAIMS_SQL)
        rows: list[ClaimRow] = []
        for time_ms, name, ip, country, region, colo in cur.fetchall():
            masked, ver = mask_ip(str(ip) if ip is not None else "")
            if ver == 0:
                # Malformed / empty — still emit with version 0 so ops can spot junk.
                ver = 0
            rows.append(
                ClaimRow(
                    time_ms=int(time_ms),
                    name=str(name),
                    ip_masked=masked,
                    ip_version=ver,
                    country=None if country is None or country == "" else str(country),
                    region=None if region is None or region == "" else str(region),
                    colo=None if colo is None or colo == "" else str(colo),
                )
            )
        return rows
    finally:
        conn.close()


def partition_day(time_ms: int) -> str:
    return datetime.fromtimestamp(time_ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")


def write_day_parquet(rows: list[ClaimRow], out_root: Path) -> list[Path]:
    import duckdb

    if not rows:
        return []

    buckets: dict[str, list[ClaimRow]] = {}
    for r in rows:
        buckets.setdefault(partition_day(r.time_ms), []).append(r)

    written: list[Path] = []
    con = duckdb.connect(database=":memory:")
    try:
        for dt, bucket_rows in sorted(buckets.items()):
            rel = Path(f"history/claims/dt={dt}/day.parquet")
            dest = out_root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            con.execute("DROP TABLE IF EXISTS claims_export")
            con.execute(
                """
                CREATE TABLE claims_export (
                  time_ms BIGINT,
                  name VARCHAR,
                  ip_masked VARCHAR,
                  ip_version TINYINT,
                  country VARCHAR,
                  region VARCHAR,
                  colo VARCHAR,
                  via VARCHAR,
                  ua_class VARCHAR
                )
                """
            )
            con.executemany(
                "INSERT INTO claims_export VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (
                        r.time_ms,
                        r.name,
                        r.ip_masked,
                        r.ip_version,
                        r.country,
                        r.region,
                        r.colo,
                        None,
                        None,
                    )
                    for r in bucket_rows
                ],
            )
            dest_sql = dest.as_posix().replace("'", "''")
            con.execute(
                f"COPY claims_export TO '{dest_sql}' (FORMAT PARQUET, COMPRESSION ZSTD)"
            )
            written.append(rel)
    finally:
        con.close()
    return written


def write_backfill_meta(out_root: Path, *, rows: int, parts: list[Path], which: str) -> Path:
    rel = Path("history/claims/backfill-meta.json")
    dest = out_root / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    now_ms = int(datetime.now(tz=timezone.utc).timestamp() * 1000)
    payload = {
        "schema_version": 1,
        "kind": "claims_sqlite_backfill",
        "source": "claims_table_current_state_per_ip",
        "which": which,
        "exported_at_ms": now_ms,
        "rows": rows,
        "parts": [p.as_posix() for p in parts],
        "firsts_before_backfill": "approximate",
        "notes": [
            "SQLite claims PRIMARY KEY is ip — each row is the latest claim for that IP, not full history.",
            "Firsts / Uncharted derived solely from this backfill before continuous history writers "
            "(s0m.2) are approximate; mark Hall of Fame accordingly.",
            "via and ua_class are null until attribution lands.",
        ],
    }
    dest.write_text(json.dumps(payload, indent=2) + "\n")
    return rel


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--db", type=Path, help="Read-only SQLite path (restored replica / fixture)")
    src.add_argument("--restore", choices=("prod", "staging"), help="Litestream-restore then export")
    p.add_argument("--out-root", type=Path, default=None)
    p.add_argument("--which", default=None, help="Label for backfill-meta.json (default: restore|db)")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--keep-restore", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    state_dir = default_state_dir()
    out_root = args.out_root or (state_dir / "history-out")
    which = args.which or args.restore or "db"

    tmp_dir: tempfile.TemporaryDirectory[str] | None = None
    try:
        if args.restore:
            if args.keep_restore:
                db_path = state_dir / f"history-claims-restore-{args.restore}.db"
                litestream_restore(args.restore, db_path)
            else:
                tmp_dir = tempfile.TemporaryDirectory(prefix="mapcast-history-claims-")
                db_path = Path(tmp_dir.name) / f"{args.restore}.db"
                litestream_restore(args.restore, db_path)
        else:
            assert args.db is not None
            db_path = args.db
            assert_not_live_db(db_path)
            if not db_path.is_file():
                raise SystemExit(f"--db not found: {db_path}")

        assert_not_live_db(db_path)
        rows = fetch_claims(db_path)
        print(
            json.dumps(
                {
                    "db": str(db_path),
                    "which": which,
                    "rows": len(rows),
                    "dry_run": bool(args.dry_run),
                }
            )
        )
        if args.dry_run or not rows:
            return 0

        written = write_day_parquet(rows, out_root)
        meta = write_backfill_meta(out_root, rows=len(rows), parts=written, which=which)
        print(json.dumps({"wrote": [w.as_posix() for w in written], "meta": meta.as_posix()}))
        return 0
    finally:
        if tmp_dir is not None:
            tmp_dir.cleanup()


if __name__ == "__main__":
    sys.exit(main())
