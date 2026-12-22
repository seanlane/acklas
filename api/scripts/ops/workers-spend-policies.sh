#!/usr/bin/env bash
# Create Workers spend policies: email at $10 and $50, hard block at $100.
# Requires a token with Billing Write (deploy tokens usually lack this).
#
# Usage:
#   export CLOUDFLARE_API_TOKEN=...   # Billing Write
#   export CLOUDFLARE_ACCOUNT_ID=...  # or source staging/prod env for account id
#   export NOTIFY_EMAIL=you@example.com
#   ./api/scripts/ops/workers-spend-policies.sh
#   ./api/scripts/ops/workers-spend-policies.sh --dry-run
set -euo pipefail

DRY_RUN=0
if [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=1
fi

: "${CLOUDFLARE_API_TOKEN:?set CLOUDFLARE_API_TOKEN with Billing Write}"
: "${CLOUDFLARE_ACCOUNT_ID:?set CLOUDFLARE_ACCOUNT_ID}"
: "${NOTIFY_EMAIL:?set NOTIFY_EMAIL}"

API="https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/billing/spend-policies"
AUTH=(-H "Authorization: Bearer ${CLOUDFLARE_API_TOKEN}" -H "Content-Type: application/json")

create_policy() {
  local name="$1" action="$2" cents="$3"
  local payload
  payload="$(python3 - "$name" "$action" "$cents" "$NOTIFY_EMAIL" <<'PY'
import json, sys
name, action, cents, email = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
body = {
    "name": name,
    "product_id": "workers",
    "enabled": True,
    "threshold_cents": cents,
    "action": action,
}
if action == "notification" or email:
    body["notification_email"] = email
print(json.dumps(body))
PY
)"
  echo "→ $name ($action @ \$$(python3 -c "print($cents/100)"))"
  if (( DRY_RUN )); then
    echo "  dry-run: $payload"
    return 0
  fi
  local resp
  resp="$(curl -sS -X POST "${AUTH[@]}" "$API" -d "$payload")"
  printf '%s' "$resp" | python3 -c '
import json,sys
r=json.load(sys.stdin)
if r.get("success"):
  p=r.get("result") or {}
  print("  ok id=%s threshold_cents=%s action=%s" % (p.get("id"), p.get("threshold_cents"), p.get("action")))
else:
  print("  FAILED:", json.dumps(r, indent=2))
  sys.exit(1)
'
}

echo "listing existing Workers spend policies..."
list="$(curl -sS "${AUTH[@]}" "$API" || true)"
printf '%s' "$list" | python3 -c '
import json,sys
try:
  r=json.load(sys.stdin)
except Exception as e:
  print("  (list failed — token may lack Billing Read/Write)", e)
  sys.exit(0)
if not r.get("success"):
  print("  list not ok:", json.dumps(r)[:500])
  sys.exit(0)
for p in r.get("result") or []:
  if p.get("product_id")!="workers":
    continue
  print("  existing: %s action=%s cents=%s enabled=%s id=%s" % (
    p.get("name"), p.get("action"), p.get("threshold_cents"), p.get("enabled"), p.get("id")))
'

create_policy "Workers alert \$10" notification 1000
create_policy "Workers alert \$50" notification 5000
create_policy "Workers hard cap \$100" usage_block 10000

echo "done. Dashboard: Billing → Spending limits (Workers)."
