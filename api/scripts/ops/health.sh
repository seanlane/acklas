#!/usr/bin/env bash
# Tiny health signal: snapshot age, recent queue/publish errors, last audit, replication.
set -euo pipefail

STATE="${APP_OPS_STATE:-$HOME/.local/state/api}"
mkdir -p "$STATE"
now_ms="$(python3 -c 'import time; print(int(time.time()*1000))')"
since_file="$STATE/health.since"
if [[ -f "$since_file" ]]; then
  since="$(cat "$since_file")"
else
  since="$(date -u -d '10 minutes ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v-10M +%Y-%m-%dT%H:%M:%SZ)"
fi

snapshot_age() {
  local url="$1"
  local tmp
  tmp="$(mktemp "$STATE/snap.XXXXXX")"
  if ! curl -fsS --max-time 15 -o "$tmp" "$url"; then
    echo -1
    rm -f "$tmp"
    return
  fi
  python3 - "$now_ms" "$tmp" <<'PY'
import json, sys
now_ms = int(sys.argv[1])
try:
    with open(sys.argv[2]) as f:
        data = json.load(f)
    gen = int(data.get("generated_at_ms") or 0)
    print(now_ms - gen if gen else -1)
except Exception:
    print(-1)
PY
  rm -f "$tmp"
}

prod_age="$(snapshot_age https://s.acklas.com/unified-state.json)"
stg_age="$(snapshot_age https://s.dev.acklas.com/unified-state.json)"

journal_count() {
  local unit="$1" pattern="$2"
  journalctl -u "$unit" --since "$since" --no-pager -o cat 2>/dev/null | grep -c "$pattern" || true
}

prod_pull_err="$(journal_count api-prod 'pull messages error')"
stg_pull_err="$(journal_count api-staging 'pull messages error')"
prod_pub_err="$(journal_count api-prod 'snapshot publish failed')"
stg_pub_err="$(journal_count api-staging 'snapshot publish failed')"

audit_state="missing"
if [[ -f "$STATE/audit.status" ]]; then
  audit_state="$(awk '{print $2}' "$STATE/audit.status")"
fi

repl="down"
if [[ -f "$STATE/litestream.pid" ]] && kill -0 "$(cat "$STATE/litestream.pid")" 2>/dev/null; then
  repl="up"
fi

problems=()
# Refresh is 10s; five minutes without a new snapshot means publish stalled.
if [[ "$prod_age" -lt 0 || "$prod_age" -gt 300000 ]]; then problems+=("prod_snapshot_age"); fi
if [[ "$stg_age" -lt 0 || "$stg_age" -gt 300000 ]]; then problems+=("staging_snapshot_age"); fi
if [[ "$prod_pull_err" -gt 0 ]]; then problems+=("prod_queue_pull_errors"); fi
if [[ "$stg_pull_err" -gt 0 ]]; then problems+=("staging_queue_pull_errors"); fi
if [[ "$prod_pub_err" -gt 0 ]]; then problems+=("prod_publish_errors"); fi
if [[ "$stg_pub_err" -gt 0 ]]; then problems+=("staging_publish_errors"); fi
if [[ "$audit_state" == "fail" ]]; then problems+=("audit_failed"); fi
if [[ "$repl" != "up" ]]; then problems+=("litestream_down"); fi

status="ok"
if [[ "${#problems[@]}" -gt 0 ]]; then
  status="degraded"
fi

python3 - "$STATE/health.json" "$status" "$prod_age" "$stg_age" "$prod_pull_err" "$stg_pull_err" "$prod_pub_err" "$stg_pub_err" "$audit_state" "$repl" "${problems[*]-}" <<'PY'
import json, sys, time
path = sys.argv[1]
problems = [p for p in sys.argv[11].split() if p]
doc = {
    "checked_at_ms": int(time.time() * 1000),
    "status": sys.argv[2],
    "last_publish_age_ms": {"prod": int(sys.argv[3]), "staging": int(sys.argv[4])},
    "queue_pull_errors": {"prod": int(sys.argv[5]), "staging": int(sys.argv[6])},
    "publish_errors": {"prod": int(sys.argv[7]), "staging": int(sys.argv[8])},
    "last_audit": sys.argv[9],
    "litestream": sys.argv[10],
    "problems": problems,
}
with open(path, "w") as f:
    json.dump(doc, f, indent=2)
    f.write("\n")
PY

date -u +%Y-%m-%dT%H:%M:%SZ >"$since_file"

if [[ "$status" != "ok" ]]; then
  logger -t api-health -p user.err "degraded: ${problems[*]}"
  exit 1
fi
logger -t api-health "ok"
