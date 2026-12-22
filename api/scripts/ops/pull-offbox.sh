#!/usr/bin/env bash
# Pull encrypted Dallas backups onto the operator machine.
set -euo pipefail

DEST="${APP_OFFBOX_DIR:-$HOME/.local/share/api/offbox}"
mkdir -p "$DEST"
chmod 700 "$DEST"
scp -o BatchMode=yes 'dallas:~/.local/share/api/backups/*.db.gz.age' "$DEST/"
# Keep the newest 48 files per database name prefix.
for name in prod staging; do
  ls -1t "$DEST"/${name}-*.db.gz.age 2>/dev/null | tail -n +49 | while read -r old; do
    rm -f "$old"
  done
done
echo "offbox copies in $DEST"
