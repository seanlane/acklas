#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.12"
# dependencies = [
#   "duckdb>=1.1.0",
# ]
# ///
"""Tests for export-history-flips.py (mapcast-history-log-s0m.3)."""

from __future__ import annotations

import json
import sqlite3
import subprocess
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "export-history-flips.py"


def _uv_run(args: list[str], *, check: bool = True) -> subprocess.CompletedProcess[str]:
    cmd = ["uv", "run", "--script", str(SCRIPT), *args]
    return subprocess.run(cmd, check=check, capture_output=True, text=True)


def _make_fixture(db: Path) -> None:
    conn = sqlite3.connect(db)
    try:
        conn.execute(
            """
            CREATE TABLE chart_events (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              kind TEXT NOT NULL,
              time_ms REAL NOT NULL,
              window TEXT,
              ttype TEXT,
              territory TEXT,
              from_name TEXT,
              to_name TEXT
            )
            """
        )
        rows = [
            ("flip", 1765648800000, "month", "country", "US", "alice", "bob"),
            ("flip", 1765650600000, "month", "region", "US-TX", "bob", "carol"),
            ("reroute", 1765650600001, None, None, None, None, None),
            ("flip", 1765652400000, "day", "colo", "DFW", None, "dave"),
        ]
        conn.executemany(
            "INSERT INTO chart_events (kind, time_ms, window, ttype, territory, from_name, to_name) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            rows,
        )
        conn.commit()
    finally:
        conn.close()


class ExportHistoryFlipsTest(unittest.TestCase):
    def test_refuses_live_writer_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            out = root / "out"
            state = root / "state"
            state.mkdir()
            proc = _uv_run(
                [
                    "--db",
                    "/var/lib/api/prod.db",
                    "--out-root",
                    str(out),
                    "--state-dir",
                    str(state),
                ],
                check=False,
            )
            self.assertNotEqual(proc.returncode, 0)
            self.assertIn("refusing live writer DB", proc.stderr + proc.stdout)

    def test_exports_hour_parts_and_watermark(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = root / "fixture.db"
            out = root / "out"
            state = root / "state"
            state.mkdir()
            _make_fixture(db)

            proc = _uv_run(
                [
                    "--db",
                    str(db),
                    "--out-root",
                    str(out),
                    "--state-dir",
                    str(state),
                    "--which",
                    "fixture",
                ]
            )
            self.assertEqual(proc.returncode, 0, proc.stderr)
            parts = sorted(out.glob("history/flips/dt=*/hour=*/part-*.parquet"))
            self.assertEqual(len(parts), 2, parts)

            import duckdb

            con = duckdb.connect(database=":memory:")
            try:
                n = con.execute(
                    f"SELECT count(*) FROM read_parquet('{(out / 'history/flips').as_posix()}/**/*.parquet', hive_partitioning=false)"
                ).fetchone()[0]
                cols = [
                    c[0]
                    for c in con.execute(
                        f"DESCRIBE SELECT * FROM read_parquet('{parts[0].as_posix()}', hive_partitioning=false)"
                    ).fetchall()
                ]
            finally:
                con.close()
            self.assertEqual(n, 3)
            self.assertEqual(cols, ["time_ms", "window", "ttype", "id", "from_name", "to_name"])

            wm = json.loads((state / "history-flips-watermark-fixture.json").read_text())
            self.assertEqual(wm["after_time_ms"], 1765652400000)

            before = {p.name for p in parts}
            proc2 = _uv_run(
                [
                    "--db",
                    str(db),
                    "--out-root",
                    str(out),
                    "--state-dir",
                    str(state),
                    "--which",
                    "fixture",
                ]
            )
            self.assertEqual(proc2.returncode, 0, proc2.stderr)
            self.assertIn('"rows": 0', proc2.stdout)
            after = {p.name for p in out.glob("history/flips/dt=*/hour=*/part-*.parquet")}
            self.assertEqual(before, after)


if __name__ == "__main__":
    unittest.main()
