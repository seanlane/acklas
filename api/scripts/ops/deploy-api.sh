#!/usr/bin/env bash
# Build linux/amd64 API binary and install on Dallas (ssh host "dallas").
# Staging first is the default path; prod requires an explicit confirm.
#
# Usage:
#   ./api/scripts/ops/deploy-api.sh staging
#   APP_DEPLOY_CONFIRM=prod ./api/scripts/ops/deploy-api.sh prod
#
# Needs: go, ssh/scp to dallas. Install into /usr/local/bin + systemctl restart
# needs sudo on Dallas (passwordless, or run the printed ssh -t one-liner).
set -euo pipefail

ENV="${1:?usage: deploy-api.sh staging|prod}"
case "$ENV" in
  staging|prod) ;;
  *) echo "usage: deploy-api.sh staging|prod" >&2; exit 2 ;;
esac

CONFIRM="${APP_DEPLOY_CONFIRM:-}"
if [[ "$ENV" == "prod" && "$CONFIRM" != "prod" ]]; then
  echo "refusing prod: set APP_DEPLOY_CONFIRM=prod" >&2
  exit 2
fi

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
HOST="${APP_DEPLOY_HOST:-dallas}"
BIN_NAME="api-${ENV}"
UNIT="api-${ENV}.service"
LOCAL_OUT="/tmp/${BIN_NAME}.build.$$"
REMOTE_TMP="/tmp/${BIN_NAME}.new"
HEALTH_URL="http://127.0.0.1:8123/healthz"
[[ "$ENV" == "prod" ]] && HEALTH_URL="http://127.0.0.1:8122/healthz"
SYS_BIN="/usr/local/bin/${BIN_NAME}"
USER_BIN="/var/lib/api/bin/${BIN_NAME}"

cleanup() { rm -f "$LOCAL_OUT"; }
trap cleanup EXIT

echo "building $BIN_NAME (linux/amd64, CGO_ENABLED=0)…"
(
  cd "$ROOT/api"
  CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o "$LOCAL_OUT" .
)

echo "copy → ${HOST}:${REMOTE_TMP}"
scp -q "$LOCAL_OUT" "${HOST}:${REMOTE_TMP}"

echo "install + restart ${UNIT}"
set +e
ssh -o BatchMode=yes "$HOST" bash -s -- "$UNIT" "$REMOTE_TMP" "$HEALTH_URL" "$USER_BIN" "$SYS_BIN" <<'REMOTE'
set -euo pipefail
unit="$1"; tmp="$2"; health="$3"; user_bin="$4"; sys_bin="$5"
mkdir -p "$(dirname "$user_bin")"
install -m 755 "$tmp" "$user_bin"
rm -f "$tmp"

if sudo -n true 2>/dev/null; then
  sudo install -o root -g root -m 755 "$user_bin" "$sys_bin"
  sudo systemctl restart "$unit"
else
  echo "no passwordless sudo on this host" >&2
  exit 3
fi

sleep 1
systemctl is-active --quiet "$unit"
code="$(curl -sS -o /tmp/api-healthz.json -w '%{http_code}' --max-time 5 "$health" || echo 000)"
echo "healthz HTTP $code"
cat /tmp/api-healthz.json 2>/dev/null || true
echo
if [[ "$code" != "200" && "$code" != "503" ]]; then
  echo "expected 200/503 from /healthz (got $code)" >&2
  exit 1
fi
REMOTE
ec=$?
set -e

if [[ "$ec" -ne 0 ]]; then
  echo "" >&2
  echo "remote install needs interactive sudo. Binaries already on ${HOST}:" >&2
  echo "  ${USER_BIN} (and/or /var/lib/api/bin/api-prod)" >&2
  echo "  (/tmp/*.new is removed after staging into /var/lib/api/bin/)" >&2
  echo "" >&2
  echo "Run:" >&2
  cat >&2 <<'EOF'
ssh -t dallas '
  sudo install -o root -g root -m 755 /var/lib/api/bin/api-staging /usr/local/bin/api-staging &&
  sudo systemctl restart api-staging &&
  sudo install -o root -g root -m 755 /var/lib/api/bin/api-prod /usr/local/bin/api-prod &&
  sudo systemctl restart api-prod &&
  echo -n "staging: " && curl -sS http://127.0.0.1:8123/healthz && echo &&
  echo -n "prod: " && curl -sS http://127.0.0.1:8122/healthz && echo
'
EOF
  exit "$ec"
fi

echo "done: $ENV on $HOST"
echo "after scores changes: ssh $HOST '~/.local/lib/api-ops/audit.sh'"
