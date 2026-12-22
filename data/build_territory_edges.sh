#!/usr/bin/env bash
# Build territory-edges-vN.pmtiles (shared border arcs with left_id/right_id).
# Empire-style borders where adjacent territories have different holders.
# Does NOT replace territories-vN fills — separate archive.
#
# Requires: tippecanoe (brew install tippecanoe), uv (for extract_territory_edges.py).
#
#   ./data/build_territory_edges.sh
#   VERSION=5 ./data/build_territory_edges.sh
#   VERSION=5 ./data/build_territory_edges.sh --upload   # needs AWS_* + CF_ACCOUNT_ID
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUB="$ROOT/frontend/public"
OUT_DIR="${OUT_DIR:-$ROOT/data/scratch}"
VERSION="${VERSION:-1}"
OUT="$OUT_DIR/territory-edges-v${VERSION}.pmtiles"
MAXZOOM="${MAXZOOM:-10}"
EXTRACT="$ROOT/data/extract_territory_edges.py"

COUNTRY="${COUNTRY:-$PUB/simplified-countries-no-antartica-extended.geojson}"
REGION="${REGION:-$PUB/simplified-regions-extended.geojson}"
COLO="${COLO:-$PUB/simplified-fixed-colo.geojson}"
ATLAS="${ATLAS:-$PUB/simplified-atlas-extended.geojson}"

[[ "$COUNTRY" = /* ]] || COUNTRY="$ROOT/$COUNTRY"
[[ "$REGION" = /* ]] || REGION="$ROOT/$REGION"
[[ "$COLO" = /* ]] || COLO="$ROOT/$COLO"
[[ "$ATLAS" = /* ]] || ATLAS="$ROOT/$ATLAS"

for f in "$COUNTRY" "$REGION" "$COLO" "$ATLAS" "$EXTRACT"; do
  [[ -f "$f" ]] || { echo "missing $f" >&2; exit 1; }
done

command -v tippecanoe >/dev/null || { echo "tippecanoe not found (brew install tippecanoe)" >&2; exit 1; }
command -v uv >/dev/null || { echo "uv not found" >&2; exit 1; }

mkdir -p "$OUT_DIR"
EDGES_COUNTRY="$OUT_DIR/edges-country.geojson"
EDGES_REGION="$OUT_DIR/edges-region.geojson"
EDGES_COLO="$OUT_DIR/edges-colo.geojson"
EDGES_ATLAS="$OUT_DIR/edges-atlas.geojson"

echo "extracting shared edges…"
echo "  country=$COUNTRY"
echo "  region=$REGION"
echo "  colo=$COLO"
echo "  atlas=$ATLAS"

uv run --script "$EXTRACT" "$COUNTRY" --id-field country -o "$EDGES_COUNTRY"
uv run --script "$EXTRACT" "$REGION" --id-field region -o "$EDGES_REGION"
uv run --script "$EXTRACT" "$COLO" --id-field colo -o "$EDGES_COLO"
uv run --script "$EXTRACT" "$ATLAS" --id-field atlas -o "$EDGES_ATLAS"

echo "building $OUT (z0–$MAXZOOM)…"
# Line layers; keep all arcs (empire borders must not drop at low zoom).
tippecanoe \
  --force \
  -o "$OUT" \
  -Z0 -z"$MAXZOOM" \
  --no-feature-limit \
  --no-tile-size-limit \
  -L country:"$EDGES_COUNTRY" \
  -L region:"$EDGES_REGION" \
  -L colo:"$EDGES_COLO" \
  -L atlas:"$EDGES_ATLAS"

ls -lh "$OUT"
if command -v pmtiles >/dev/null; then
  pmtiles show "$OUT" || true
fi

# Smoke: sample feature has left_id + right_id
python3 - <<PY
import json
from pathlib import Path
for path in [Path("$EDGES_COUNTRY"), Path("$EDGES_REGION"), Path("$EDGES_COLO"), Path("$EDGES_ATLAS")]:
    fc = json.loads(path.read_text())
    n = len(fc["features"])
    print(f"{path.name}: {n} edges")
    if n == 0:
        continue
    props = fc["features"][0]["properties"]
    assert "left_id" in props and "right_id" in props and "id" in props, props
    print(f"  sample id={props['id']} left={props['left_id']} right={props['right_id']}")
PY

if [[ "${1:-}" == "--upload" ]]; then
  : "${CF_ACCOUNT_ID:?set CF_ACCOUNT_ID}"
  : "${AWS_ACCESS_KEY_ID:?}"
  : "${AWS_SECRET_ACCESS_KEY:?}"
  ENDPOINT="${R2_ENDPOINT:-https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com}"
  echo "uploading to R2 tiles/territory-edges-v${VERSION}.pmtiles…"
  pmtiles upload "$OUT" "territory-edges-v${VERSION}.pmtiles" \
    --bucket="s3://tiles?endpoint=${ENDPOINT}&region=auto"
  echo "TileJSON: https://t.acklas.com/territory-edges-v${VERSION}.json"
fi
