#!/usr/bin/env bash
# One-off: legacy DuckDB claims → local SQLite DB, normalize empties, then -rebuild + -audit.
# Claims base table may be bulk-loaded offline; derived tables MUST come from
# -rebuild. Do NOT point DB_PATH at dallas staging/prod.
#
# Usage:
#   ./api/scripts/import_duckdb_claims.sh \
#     ./legacy-claims.duckdb \
#     ./imported-claims.db
set -euo pipefail

DUCKDB_PATH="${1:?duckdb path}"
OUT_DB="${2:?sqlite out path}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
API="$ROOT/api"
CSV="${TMPDIR:-/tmp}/mapcast-claims-export-$$.csv"
INIT_GO="${TMPDIR:-/tmp}/mapcast-initdb-$$.go"

cleanup() { rm -f "$CSV" "$INIT_GO"; }
trap cleanup EXIT

if [[ "$OUT_DB" == *staging.db* ]] || [[ "$OUT_DB" == /var/lib/api/* ]] || [[ "$OUT_DB" == /var/lib/mapcast/* ]]; then
  echo "refusing OUT_DB that looks like dallas staging/prod: $OUT_DB" >&2
  exit 2
fi

command -v duckdb >/dev/null
command -v sqlite3 >/dev/null

rm -f "$OUT_DB" "${OUT_DB}-wal" "${OUT_DB}-shm"

cat >"$INIT_GO" <<'EOF'
package main

import (
	"log"
	"os"

	"sean.lane.sh/api/db"
)

func main() {
	path := os.Args[1]
	if err := db.InitSqlite(path); err != nil {
		log.Fatal(err)
	}
	if err := db.CloseSqlite(); err != nil {
		log.Fatal(err)
	}
}
EOF

echo "init schema → $OUT_DB"
(cd "$API" && CGO_ENABLED=0 go run "$INIT_GO" "$OUT_DB")

echo "export claims from $DUCKDB_PATH"
duckdb "$DUCKDB_PATH" -c "
COPY (
  SELECT ip, name, asn, colo, country, region, metro, city, CAST(time_ms AS DOUBLE) AS time_ms
  FROM claims
) TO '$CSV' (HEADER, DELIMITER ',');
"

echo "bulk insert claims"
sqlite3 "$OUT_DB" <<EOF
.mode csv
.nullvalue ''
.import --skip 1 $CSV claims
SELECT COUNT(*) AS claim_count FROM claims;
EOF

echo "normalize empty-string claim dimensions (A3; mirrors migrateToV4)"
sqlite3 "$OUT_DB" <<'EOF'
UPDATE claims SET
  colo = NULLIF(colo, ''),
  country = NULLIF(country, ''),
  region = NULLIF(region, ''),
  metro = NULLIF(metro, ''),
  city = NULLIF(city, ''),
  asn = NULLIF(asn, '');
EOF

echo "rebuild + audit"
(cd "$API" && DB_PATH="$OUT_DB" CGO_ENABLED=0 go run . -rebuild)
(cd "$API" && DB_PATH="$OUT_DB" CGO_ENABLED=0 go run . -audit)

echo "done: $OUT_DB"
