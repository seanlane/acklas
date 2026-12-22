#!/usr/bin/env bash
# Compat wrapper → bench_staging.py (uv script).
# Prefer: APP_LOAD_CONFIRM=staging uv run api/scripts/ops/bench_staging.py …
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
SCRIPT="$ROOT/api/scripts/ops/bench_staging.py"

if ! command -v uv >/dev/null 2>&1; then
  echo "uv required: https://docs.astral.sh/uv/ (or run: uv run $SCRIPT …)" >&2
  exit 127
fi

CLAIMS=2000
BATCH=50
RATE=50
NAME_PREFIX="loadtest"
WATCH=0
WATCH_SECS=60
DRY_RUN=0
GEO=cycle

while [[ $# -gt 0 ]]; do
  case "$1" in
    --claims) CLAIMS="${2:?}"; shift 2 ;;
    --batch) BATCH="${2:?}"; shift 2 ;;
    --rate) RATE="${2:?}"; shift 2 ;;
    --name) NAME_PREFIX="${2:?}"; shift 2 ;;
    --geo) GEO="${2:?}"; shift 2 ;;
    --watch) WATCH=1; shift ;;
    --seconds) WATCH_SECS="${2:?}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help)
      uv run "$SCRIPT" --help
      exit 0
      ;;
    *)
      echo "unknown arg: $1 (full CLI: uv run $SCRIPT --help)" >&2
      exit 2
      ;;
  esac
done

if (( WATCH )); then
  exec uv run "$SCRIPT" watch --seconds "$WATCH_SECS"
fi

args=(run --claims "$CLAIMS" --batch "$BATCH" --rate "$RATE" --name-prefix "$NAME_PREFIX" --geo "$GEO" --watch-seconds 0)
if (( DRY_RUN )); then
  args+=(--dry-run)
fi
exec uv run "$SCRIPT" "${args[@]}"
