#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "duckdb>=1.1.0",
# ]
# ///
"""Export chart_events flips from a *read-only* SQLite copy to public history Parquet.

Hard rules
----------------------------------------------------------
- NEVER open the live writer DB (``/var/lib/api/prod.db`` / ``staging.db``).
- Prefer Litestream restore to a temp path, or pass an already-restored replica via ``--db``.
- Do not run inside live ``mapcast-api``. Parquet lives in the public history layout only.

``chart_events`` is pruned after ~24h on the publish path — cron must run often enough
(default suggestion: every 10 minutes) so flips land in hour parts before prune.

Examples
--------
::

    # Local fixture / restored replica (no upload)
    uv run api/scripts/ops/export-history-flips.py \\
      --db /tmp/staging-restore.db --out-root /tmp/history-out

    # Dallas: restore staging replica then export (+ optional R2 put)
    uv run api/scripts/ops/export-history-flips.py \\
      --restore staging --upload
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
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

FLIP_SQL = """
SELECT
  CAST(time_ms AS INTEGER) AS time_ms,
  window,
  ttype,
  territory AS id,
  from_name,
  to_name
FROM chart_events
WHERE kind = 'flip'
  AND time_ms > ?
  AND window IS NOT NULL
  AND ttype IS NOT NULL
  AND territory IS NOT NULL
  AND to_name IS NOT NULL
ORDER BY time_ms ASC, id ASC
"""


@dataclass(frozen=True)
class FlipRow:
    time_ms: int
    window: str
    ttype: str
    id: str
    from_name: str | None
    to_name: str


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
    # Also refuse if basename matches and parent is the live dir.
    if resolved.name in {"prod.db", "staging.db"} and resolved.parent in LIVE_DB_DIRS:
        raise SystemExit(f"refusing live writer DB: {resolved}")


def app_env(suffix: str, default: str | None = None) -> str | None:
    return os.environ.get(f"APP_{suffix}") or default


def default_state_dir() -> Path:
    return Path(app_env("OPS_STATE", str(Path.home() / ".local/state/api")))


def watermark_path(state_dir: Path, which: str) -> Path:
    return state_dir / f"history-flips-watermark-{which}.json"


def load_watermark(path: Path) -> int:
    if not path.is_file():
        return 0
    data = json.loads(path.read_text())
    return int(data.get("after_time_ms", 0))


def save_watermark(path: Path, after_time_ms: int, *, rows: int, part: str | None) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "after_time_ms": after_time_ms,
        "updated_at_ms": int(datetime.now(tz=timezone.utc).timestamp() * 1000),
        "last_rows": rows,
        "last_part": part,
    }
    path.write_text(json.dumps(payload, indent=2) + "\n")


def litestream_restore(which: str, out: Path) -> None:
    if which not in {"prod", "staging"}:
        raise SystemExit("--restore must be prod or staging")
    envfile = Path(app_env("LITESTREAM_ENV", "/etc/api/litestream.env"))
    bin_path = Path(app_env("LITESTREAM", str(Path.home() / ".local/bin/litestream")))
    if not envfile.is_file():
        raise SystemExit(f"missing Litestream env: {envfile}")
    if not bin_path.is_file():
        raise SystemExit(f"missing litestream binary: {bin_path}")

    # Source env into this process for restore URL pieces.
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


def fetch_flips(db_path: Path, after_time_ms: int) -> list[FlipRow]:
    assert_not_live_db(db_path)
    # immutable=1 → refuse writers; also opens without creating the file.
    uri = f"file:{db_path}?mode=ro&immutable=1"
    conn = sqlite3.connect(uri, uri=True)
    try:
        cur = conn.execute(FLIP_SQL, (after_time_ms,))
        rows: list[FlipRow] = []
        for time_ms, window, ttype, tid, from_name, to_name in cur.fetchall():
            rows.append(
                FlipRow(
                    time_ms=int(time_ms),
                    window=str(window),
                    ttype=str(ttype),
                    id=str(tid),
                    from_name=None if from_name is None or from_name == "" else str(from_name),
                    to_name=str(to_name),
                )
            )
        return rows
    finally:
        conn.close()


def partition_key(time_ms: int) -> tuple[str, int]:
    dt = datetime.fromtimestamp(time_ms / 1000.0, tz=timezone.utc)
    return dt.strftime("%Y-%m-%d"), dt.hour


def write_parquet_parts(rows: list[FlipRow], out_root: Path) -> list[Path]:
    """Write one parquet per (dt, hour) bucket. Returns relative paths under out_root."""
    import duckdb

    if not rows:
        return []

    buckets: dict[tuple[str, int], list[FlipRow]] = {}
    for r in rows:
        buckets.setdefault(partition_key(r.time_ms), []).append(r)

    written: list[Path] = []
    con = duckdb.connect(database=":memory:")
    try:
        for (dt, hour), bucket_rows in sorted(buckets.items()):
            start_ms = bucket_rows[0].time_ms
            end_ms = bucket_rows[-1].time_ms
            rel = Path(f"history/flips/dt={dt}/hour={hour:02d}/part-{start_ms}-{end_ms}.parquet")
            dest = out_root / rel
            dest.parent.mkdir(parents=True, exist_ok=True)

            con.execute("DROP TABLE IF EXISTS flips_export")
            # "window" is reserved in DuckDB — quote identifiers.
            con.execute(
                """
                CREATE TABLE flips_export (
                  time_ms BIGINT,
                  "window" VARCHAR,
                  ttype VARCHAR,
                  id VARCHAR,
                  from_name VARCHAR,
                  to_name VARCHAR
                )
                """
            )
            con.executemany(
                'INSERT INTO flips_export VALUES (?, ?, ?, ?, ?, ?)',
                [
                    (r.time_ms, r.window, r.ttype, r.id, r.from_name, r.to_name)
                    for r in bucket_rows
                ],
            )
            dest_sql = dest.as_posix().replace("'", "''")
            con.execute(
                f"COPY flips_export TO '{dest_sql}' (FORMAT PARQUET, COMPRESSION ZSTD)"
            )
            written.append(rel)
    finally:
        con.close()
    return written


def upload_parts(out_root: Path, rels: list[Path]) -> None:
    """Optional R2 upload via AWS CLI (S3-compatible). No-op if bucket unset."""
    bucket = app_env("HISTORY_BUCKET")
    if not bucket:
        raise SystemExit("--upload requires APP_HISTORY_BUCKET")
    endpoint = app_env("HISTORY_ENDPOINT") or os.environ.get("R2_ENDPOINT")
    if not endpoint:
        raise SystemExit("--upload requires APP_HISTORY_ENDPOINT or R2_ENDPOINT")
    prefix = (app_env("HISTORY_PREFIX") or "").strip("/")
    aws = shutil.which("aws")
    if not aws:
        raise SystemExit("aws CLI not found (needed for --upload)")

    env = os.environ.copy()
    # Prefer dedicated history creds; fall back to Litestream/R2 pair if present.
    for src, dst in (
        ("HISTORY_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID"),
        ("HISTORY_SECRET_ACCESS_KEY", "AWS_SECRET_ACCESS_KEY"),
    ):
        val = app_env(src)
        if val and not env.get(dst):
            env[dst] = val

    for rel in rels:
        key = f"{prefix}/{rel.as_posix()}" if prefix else rel.as_posix()
        key = key.lstrip("/")
        uri = f"s3://{bucket}/{key}"
        cmd = [
            aws,
            "s3",
            "cp",
            str(out_root / rel),
            uri,
            "--endpoint-url",
            endpoint,
        ]
        subprocess.run(cmd, check=True, env=env)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    src = p.add_mutually_exclusive_group(required=True)
    src.add_argument("--db", type=Path, help="Read-only SQLite path (restored replica / fixture)")
    src.add_argument(
        "--restore",
        choices=("prod", "staging"),
        help="Litestream-restore prod|staging to a temp DB, then export",
    )
    p.add_argument(
        "--out-root",
        type=Path,
        default=None,
        help="Local tree root for history/… parts (default: $APP_OPS_STATE/history-out)",
    )
    p.add_argument(
        "--state-dir",
        type=Path,
        default=None,
        help="Watermark directory (default: $APP_OPS_STATE)",
    )
    p.add_argument(
        "--which",
        default=None,
        help="Watermark key label (default: restore target or 'db')",
    )
    p.add_argument(
        "--after-time-ms",
        type=int,
        default=None,
        help="Override watermark (exclusive lower bound on time_ms)",
    )
    p.add_argument(
        "--dry-run",
        action="store_true",
        help="Print row counts / partitions; do not write parquet or advance watermark",
    )
    p.add_argument(
        "--upload",
        action="store_true",
        help="Upload written parts to APP_HISTORY_BUCKET (S3 API)",
    )
    p.add_argument(
        "--keep-restore",
        action="store_true",
        help="With --restore, keep the temp DB under state dir instead of deleting",
    )
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    state_dir = args.state_dir or default_state_dir()
    out_root = args.out_root or (state_dir / "history-out")
    which = args.which or args.restore or "db"

    tmp_dir: tempfile.TemporaryDirectory[str] | None = None
    db_path: Path
    try:
        if args.restore:
            if args.keep_restore:
                db_path = state_dir / f"history-flips-restore-{args.restore}.db"
                litestream_restore(args.restore, db_path)
            else:
                tmp_dir = tempfile.TemporaryDirectory(prefix="mapcast-history-flips-")
                db_path = Path(tmp_dir.name) / f"{args.restore}.db"
                litestream_restore(args.restore, db_path)
        else:
            assert args.db is not None
            db_path = args.db
            # Refuse live paths even when the file is absent on this host.
            assert_not_live_db(db_path)
            if not db_path.is_file():
                raise SystemExit(f"--db not found: {db_path}")

        assert_not_live_db(db_path)
        wm_file = watermark_path(state_dir, which)
        after = args.after_time_ms if args.after_time_ms is not None else load_watermark(wm_file)
        rows = fetch_flips(db_path, after)
        print(
            json.dumps(
                {
                    "db": str(db_path),
                    "which": which,
                    "after_time_ms": after,
                    "rows": len(rows),
                    "dry_run": bool(args.dry_run),
                }
            )
        )
        if not rows:
            return 0
        if args.dry_run:
            by_part: dict[str, int] = {}
            for r in rows:
                dt, hour = partition_key(r.time_ms)
                key = f"dt={dt}/hour={hour:02d}"
                by_part[key] = by_part.get(key, 0) + 1
            print(json.dumps({"partitions": by_part}, indent=2))
            return 0

        written = write_parquet_parts(rows, out_root)
        max_ms = max(r.time_ms for r in rows)
        last_part = written[-1].as_posix() if written else None
        if args.upload:
            upload_parts(out_root, written)
        save_watermark(wm_file, max_ms, rows=len(rows), part=last_part)
        print(json.dumps({"wrote": [w.as_posix() for w in written], "watermark": max_ms}))
        return 0
    finally:
        if tmp_dir is not None:
            tmp_dir.cleanup()


if __name__ == "__main__":
    sys.exit(main())
