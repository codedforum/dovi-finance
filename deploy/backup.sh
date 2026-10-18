#!/bin/bash
# Nightly SQLite backup with checksum and retention. Offsite copy is a separate, VERIFIED step (see the operations notes).
# Run by a wrapper script from cron, never inline. Usage: deploy/backup.sh /srv/dovi /srv/backups/dovi
set -euo pipefail
APP="${1:-/srv/dovi}"; DEST="${2:-/srv/backups/dovi}"
mkdir -p "$DEST"; chmod 700 "$DEST"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
TMP="$DEST/.dovi-$STAMP.db.part"
node -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);db.exec(\"VACUUM INTO '\"+process.argv[2]+\"'\");" "$APP/data/dovi.db" "$TMP"
node -e "const {DatabaseSync}=require('node:sqlite');const r=new DatabaseSync(process.argv[1]).prepare('PRAGMA integrity_check').get();if(Object.values(r)[0]!=='ok'){console.error('integrity failed');process.exit(1)}" "$TMP"
mv "$TMP" "$DEST/dovi-$STAMP.db"
shasum -a 256 "$DEST/dovi-$STAMP.db" > "$DEST/dovi-$STAMP.db.sha256"
ls -1t "$DEST"/dovi-*.db | tail -n +15 | while read f; do echo "retention: moving $f to $DEST/old"; mkdir -p "$DEST/old"; mv "$f" "$f.sha256" "$DEST/old/" 2>/dev/null || true; done
echo "backup ok $DEST/dovi-$STAMP.db"
