#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "duckdb>=1.1.0",
# ]
# ///
"""Tests for export-history-claims-backfill.py (mapcast-history-log-s0m.5)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "export-history-claims-backfill.py"


def _uv_run(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["uv", "run", "--script", str(SCRIPT), *args],
        check=check,
        capture_output=True,
        text=True,
    )


def _make_fixture(db: Path) -> None:
    conn = sqlite3.connect(db)
    try:
        conn.execute(
            """
            CREATE TABLE claims (
              ip TEXT PRIMARY KEY NOT NULL,
              name TEXT NOT NULL,
              asn INTEGER,
              colo TEXT,
              country TEXT,
              region TEXT,
              metro TEXT,
              city TEXT,
              time_ms REAL NOT NULL
            )
            """
        )
        rows = [
            ("203.0.113.10", "alice", "DFW", "US", "US-TX", 1765648800000),
            ("2001:db8:abcd::1", "bob", "SLC", "US", "US-UT", 1765735200000),
            ("not-an-ip", "carol", "", "", "", 1765735200001),
        ]
        conn.executemany(
            "INSERT INTO claims (ip, name, colo, country, region, time_ms) VALUES (?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
    finally:
        conn.close()


class ClaimsBackfillTest(unittest.TestCase):
    def test_refuses_live_writer_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            proc = _uv_run(
                ["--db", "/var/lib/api/staging.db", "--out-root", str(root / "out")],
                check=False,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("refusing live writer DB", proc.stderr + proc.stdout)

    def test_mask_and_day_parts(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = root / "fixture.db"
            out = root / "out"
            _make_fixture(db)
            proc = _uv_run(["--db", str(db), "--out-root", str(out), "--which", "fixture"])
            self.assertEqual(proc.returncode, 0, proc.stderr)

            parts = sorted(out.glob("history/claims/dt=*/day.parquet"))
            self.assertEqual(len(parts), 2, parts)

            meta_path = out / "history/claims/backfill-meta.json"
            meta = json.loads(meta_path.read_text())
            self.assertEqual(meta["firsts_before_backfill"], "approximate")
            self.assertEqual(meta["rows"], 3)

            import duckdb

            con = duckdb.connect(database=":memory:")
            try:
                rows = con.execute(
                    f"SELECT ip_masked, ip_version, name FROM read_parquet("
                    f"'{ (out / 'history/claims').as_posix() }/**/*.parquet', hive_partitioning=false) "
                    f"ORDER BY name"
                ).fetchall()
            finally:
                con.close()
            by_name = {r[2]: (r[0], r[1]) for r in rows}
            self.assertEqual(by_name["alice"], ("203.x.x.x", 4))
            self.assertEqual(by_name["bob"], ("2001:db8::", 6))
            self.assertEqual(by_name["carol"][1], 0)


if __name__ == "__main__":
    unittest.main()
