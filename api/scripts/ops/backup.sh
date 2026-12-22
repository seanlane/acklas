#!/usr/bin/env bash
# Consistent SQLite backup, gzip, age-encrypt. Plaintext stays in a private temp dir.
set -euo pipefail

STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
DEST="${APP_BACKUP_DIR:-$HOME/.local/share/api/backups}"
PUB="${APP_BACKUP_RECIPIENT:-$HOME/.config/api/backup.age.pub}"
AGE="${APP_AGE:-$HOME/.local/bin/age}"
KEEP="${APP_BACKUP_KEEP:-48}"

mkdir -p "$STATE" "$DEST"
chmod 700 "$DEST"

if [[ ! -x "$AGE" || ! -f "$PUB" ]]; then
  logger -t api-backup -p user.err "age binary or recipient missing"
  exit 1
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
tmpdir="$(mktemp -d "$STATE/backup.XXXXXX")"
chmod 700 "$tmpdir"
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT

backup_one() {
  local name="$1" src="$2"
  local plain="$tmpdir/${name}.db"
  python3 - "$src" "$plain" <<'PY'
import sqlite3, sys
src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f"file:{src_path}?mode=ro", uri=True)
dst = sqlite3.connect(dst_path)
try:
    src.backup(dst)
finally:
    dst.close()
    src.close()
PY
  gzip -c "$plain" | "$AGE" -r "$(cat "$PUB")" -o "$DEST/${name}-${stamp}.db.gz.age"
  chmod 600 "$DEST/${name}-${stamp}.db.gz.age"
}

backup_one prod /var/lib/api/prod.db
backup_one staging /var/lib/api/staging.db

# Drop older encrypted copies, newest KEEP files per database.
for name in prod staging; do
  ls -1t "$DEST"/${name}-*.db.gz.age 2>/dev/null | tail -n +"$((KEEP + 1))" | while read -r old; do
    rm -f "$old"
  done
done

printf '%s ok\n' "$stamp" >"$STATE/backup.status"
logger -t api-backup "encrypted backup $stamp"
