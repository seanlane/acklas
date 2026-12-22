#!/usr/bin/env bash
# Daily read-only drift check. Never runs -rebuild.
set -euo pipefail

STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
mkdir -p "$STATE"
stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
overall=0

run_one() {
  local name="$1" envfile="$2" bin="$3"
  local out="$STATE/audit-${name}.log"
  local status="$STATE/audit-${name}.status"
  set -a
  # shellcheck disable=SC1090
  source "$envfile"
  set +a
  if "$bin" -audit >"$out" 2>&1; then
    if grep -q '^audit ok:' "$out"; then
      printf '%s ok\n' "$stamp" >"$status"
      logger -t api-audit "$name audit ok"
      return 0
    fi
  fi
  printf '%s fail\n' "$stamp" >"$status"
  logger -t api-audit -p user.err "$name audit failed"
  return 1
}

run_one prod /etc/api/prod.env /usr/local/bin/api-prod || overall=1
run_one staging /etc/api/staging.env /usr/local/bin/api-staging || overall=1

if [[ "$overall" -ne 0 ]]; then
  printf '%s fail\n' "$stamp" >"$STATE/audit.status"
  exit 1
fi
printf '%s ok\n' "$stamp" >"$STATE/audit.status"
