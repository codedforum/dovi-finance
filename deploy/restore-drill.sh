#!/bin/bash
# Restore drill for the DOVI database. Extracts the newest nightly snapshot into a scratch folder,
# checks the checksum and the database, boots a copy of the app on a spare port against the restored file
# with email, X reading and giveaways switched off, and prints PASS or FAIL.
# Usage: deploy/restore-drill.sh [app dir, default /srv/dovi] [snapshot dir, default /srv/backups/snapshots]
set -uo pipefail
APP="${1:-/srv/dovi}"; SNAPS="${2:-/srv/backups/snapshots}"
SNAP=$(ls -1t "$SNAPS"/vps-backup-2*.tgz 2>/dev/null | head -1)
[ -n "$SNAP" ] || { echo "FAIL no snapshot found in $SNAPS"; exit 1; }
D=$(mktemp -d /tmp/dovi-restore-drill-XXXXXX)
want=$(tr -d '[:space:]' < "$SNAP.md5" | cut -c1-32); have=$(md5sum "$SNAP" | cut -c1-32)
[ "$want" = "$have" ] || { echo "FAIL checksum mismatch for $SNAP"; exit 1; }
tar -xzf "$SNAP" -C "$D" --wildcards 'db/root_dovi-v2_data_dovi.db' || { echo "FAIL the snapshot has no DOVI database"; exit 1; }
cp "$D/db/root_dovi-v2_data_dovi.db" "$D/dovi.db"
ic=$(sqlite3 "$D/dovi.db" 'pragma integrity_check;' 2>&1 | head -1)
[ "$ic" = "ok" ] || { echo "FAIL integrity check said: $ic"; exit 1; }
users=$(sqlite3 "$D/dovi.db" 'select count(*) from users;' 2>/dev/null || echo "?")
claims=$(sqlite3 "$D/dovi.db" 'select count(*) from claims;' 2>/dev/null || echo "?")
cd "$APP" || exit 1
( PORT=3299 HOST=127.0.0.1 DOVI_DB_PATH="$D/dovi.db" DOVI_REQUEST_LOG=0 RESEND_API_KEY= EMAIL_FROM= DOVI_XPAY=0 DOVI_GIVEAWAY=0 timeout 15 node server/index.js > "$D/boot.log" 2>&1 & )
sleep 7
st=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3299/api/status)
[ "$st" = "200" ] || { echo "FAIL the app did not boot on the restored copy (http $st), see $D/boot.log"; exit 1; }
echo "PASS snapshot $(basename "$SNAP"), integrity ok, users $users, claims $claims, app booted on the restored copy. Scratch folder $D"
