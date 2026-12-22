#!/usr/bin/env bash
# Keep the user Litestream process running. Safe to call from cron.
set -euo pipefail

ROOT="${APP_OPS_ROOT:-$HOME/.local/lib/api-ops}"
STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
BIN="${APP_LITESTREAM:-$HOME/.local/bin/litestream}"
CONF="$ROOT/litestream.yml"
ENVFILE="${APP_LITESTREAM_ENV:-/etc/api/litestream.env}"
PIDFILE="$STATE/litestream.pid"
LOG="$STATE/litestream.log"

mkdir -p "$STATE"

if [[ -f "$PIDFILE" ]]; then
  pid="$(cat "$PIDFILE" || true)"
  if [[ -n "${pid}" ]] && kill -0 "$pid" 2>/dev/null; then
    exit 0
  fi
fi

if [[ ! -x "$BIN" ]]; then
  logger -t api-litestream "litestream binary missing: $BIN"
  exit 1
fi

if [[ ! -f "$ENVFILE" ]]; then
  logger -t api-litestream "missing env file: $ENVFILE"
  exit 1
fi

set -a
# shellcheck disable=SC1090
source "$ENVFILE"
set +a

nohup "$BIN" replicate -config "$CONF" >>"$LOG" 2>&1 &
echo $! >"$PIDFILE"
logger -t api-litestream "started pid $(cat "$PIDFILE")"
