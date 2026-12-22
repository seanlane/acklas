#!/usr/bin/env bash
# Restore an encrypted backup to a temp path and audit it. Does not touch the live DB.
# Usage: restore-drill.sh <encrypted-file> <prod|staging> <age-identity-file>
set -euo pipefail

enc="${1:?encrypted backup path}"
which="${2:?prod or staging}"
identity="${3:?age identity file}"
AGE="${APP_AGE:-$HOME/.local/bin/age}"
STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
mkdir -p "$STATE"

case "$which" in
  prod) bin=/usr/local/bin/api-prod; envfile=/etc/api/prod.env ;;
  staging) bin=/usr/local/bin/api-staging; envfile=/etc/api/staging.env ;;
  *) echo "which must be prod or staging" >&2; exit 2 ;;
esac

tmpdir="$(mktemp -d "$STATE/restore.XXXXXX")"
chmod 700 "$tmpdir"
cleanup() { rm -rf "$tmpdir"; }
trap cleanup EXIT

"$AGE" -d -i "$identity" -o "$tmpdir/restore.db.gz" "$enc"
gzip -dc "$tmpdir/restore.db.gz" >"$tmpdir/restore.db"
chmod 600 "$tmpdir/restore.db"

set -a
# shellcheck disable=SC1090
source "$envfile"
set +a
DB_PATH="$tmpdir/restore.db" "$bin" -audit
echo "restore drill ok: $which $enc"
