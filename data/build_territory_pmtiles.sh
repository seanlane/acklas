#!/usr/bin/env bash
# Build territories-vN.pmtiles (country / region / colo / atlas layers) for MapLibre.
# Requires: tippecanoe (brew install tippecanoe), optional pmtiles CLI for upload.
#
#   ./data/build_territory_pmtiles.sh
#   COLO=data/scratch/fixed-colo.geojson VERSION=7 ./data/build_territory_pmtiles.sh
#   VERSION=7 ./data/build_territory_pmtiles.sh --upload   # needs AWS_* + account for R2
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PUB="$ROOT/frontend/public"
OUT_DIR="${OUT_DIR:-$ROOT/data/scratch}"
VERSION="${VERSION:-1}"
OUT="$OUT_DIR/territories-v${VERSION}.pmtiles"
MAXZOOM="${MAXZOOM:-10}"

COUNTRY="${COUNTRY:-$PUB/simplified-countries-no-antartica-extended.geojson}"
REGION="${REGION:-$PUB/simplified-regions-extended.geojson}"
COLO="${COLO:-$PUB/simplified-fixed-colo.geojson}"
ATLAS="${ATLAS:-$PUB/simplified-atlas-extended.geojson}"

# Allow COLO=relative paths from repo root or cwd.
[[ "$COUNTRY" = /* ]] || COUNTRY="$ROOT/$COUNTRY"
[[ "$REGION" = /* ]] || REGION="$ROOT/$REGION"
[[ "$COLO" = /* ]] || COLO="$ROOT/$COLO"
[[ "$ATLAS" = /* ]] || ATLAS="$ROOT/$ATLAS"

for f in "$COUNTRY" "$REGION" "$COLO" "$ATLAS"; do
  [[ -f "$f" ]] || { echo "missing $f" >&2; exit 1; }
done

command -v tippecanoe >/dev/null || { echo "tippecanoe not found (brew install tippecanoe)" >&2; exit 1; }

mkdir -p "$OUT_DIR"
echo "building $OUT (z0–$MAXZOOM)…"
echo "  country=$COUNTRY"
echo "  region=$REGION"
echo "  colo=$COLO"
echo "  atlas=$ATLAS"

# Four source-layers; MapLibre promoteId maps each layer → property of the same name.
# Keep every territory at every zoom (no drop-densest). Game choropleth cannot
# lose a claimed code just because a low-zoom tile is over the byte budget.
# atlas = ADM1 for allowlisted countries + ADM0 elsewhere.
tippecanoe \
  --force \
  -o "$OUT" \
  -Z0 -z"$MAXZOOM" \
  --no-feature-limit \
  --no-tile-size-limit \
  -L country:"$COUNTRY" \
  -L region:"$REGION" \
  -L colo:"$COLO" \
  -L atlas:"$ATLAS"

ls -lh "$OUT"
if command -v pmtiles >/dev/null; then
  pmtiles show "$OUT" || true
fi

if [[ "${1:-}" == "--upload" ]]; then
  : "${CF_ACCOUNT_ID:?set CF_ACCOUNT_ID}"
  : "${AWS_ACCESS_KEY_ID:?}"
  : "${AWS_SECRET_ACCESS_KEY:?}"
  ENDPOINT="${R2_ENDPOINT:-https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com}"
  echo "uploading to R2 tiles/territories-v${VERSION}.pmtiles…"
  pmtiles upload "$OUT" "territories-v${VERSION}.pmtiles" \
    --bucket="s3://tiles?endpoint=${ENDPOINT}&region=auto"
  echo "TileJSON: https://t.acklas.com/territories-v${VERSION}.json"
fi
