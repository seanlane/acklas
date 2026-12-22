#!/usr/bin/env bash
# Restore a Litestream R2 replica to a temp path and audit it. Does not touch the live DB.
# Usage: restore-r2.sh <prod|staging>
set -euo pipefail

which="${1:?prod or staging}"
STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
BIN="${APP_LITESTREAM:-$HOME/.local/bin/litestream}"
ENVFILE="${APP_LITESTREAM_ENV:-/etc/api/litestream.env}"
mkdir -p "$STATE"

case "$which" in
  prod) bin=/usr/local/bin/api-prod; envfile=/etc/api/prod.env; path=prod ;;
  staging) bin=/usr/local/bin/api-staging; envfile=/etc/api/staging.env; path=staging ;;
  *) echo "which must be prod or staging" >&2; exit 2 ;;
esac

set -a
# shellcheck disable=SC1090
source "$ENVFILE"
set +a

out="$STATE/restore-r2-${which}.db"
rm -f "$out" "$out-wal" "$out-shm"
cleanup() { rm -f "$out" "$out-wal" "$out-shm"; }
trap cleanup EXIT

# Litestream v0.5 restore from S3-compatible replica URL.
"$BIN" restore -o "$out" \
  "s3://${LITESTREAM_BUCKET}/${path}?endpoint=${R2_ENDPOINT}&region=auto"

set -a
# shellcheck disable=SC1090
source "$envfile"
set +a
DB_PATH="$out" "$bin" -audit
echo "restore-r2 ok: $which"
