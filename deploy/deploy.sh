#!/bin/bash
# Ships a git COMMIT (not the working tree) to the host, runs the gates first, reloads, smoke tests.
# Usage: deploy/deploy.sh <ssh-command-prefix> <remote-dir> [commit]
#   example: deploy/deploy.sh "$HOME/<ssh-helper>" /srv/dovi
# Needs: git, node 25, tar. Never copies .env or data/.
set -euo pipefail
SSH="$1"; REMOTE="$2"; COMMIT="${3:-HEAD}"
cd "$(dirname "$0")/.."
SHA=$(git rev-parse --short "$COMMIT")
echo "== gates for $SHA"
git diff --quiet "$COMMIT" -- . || { echo "working tree differs from $COMMIT, commit first"; exit 1; }
node tools/check.mjs
node --test --test-concurrency=1 test/*.test.js
echo "== build artifact"
OUT=$(mktemp -d)
git archive "$COMMIT" | tar -x -C "$OUT"
( cd "$OUT" && node tools/bust.mjs )
TAR=$(mktemp -u).tgz
tar czf "$TAR" -C "$OUT" .
SUM=$(shasum -a 256 "$TAR" | cut -d' ' -f1)
echo "artifact sha256 $SUM"
echo "== ship (temp name, verify, then unpack)"
$SSH "cat > /tmp/dovi-$SHA.tgz.part" < "$TAR"
$SSH "set -e; cd /tmp; [ \"\$(sha256sum dovi-$SHA.tgz.part | cut -d' ' -f1)\" = \"$SUM\" ] && mv dovi-$SHA.tgz.part dovi-$SHA.tgz; mkdir -p $REMOTE.next; tar xzf dovi-$SHA.tgz -C $REMOTE.next; cd $REMOTE.next && npm ci --omit=dev --no-audit --no-fund; for s in \$(ls $REMOTE/.env 2>/dev/null); do cp \$s $REMOTE.next/.env; chmod 600 $REMOTE.next/.env; done; [ -d $REMOTE/data ] && cp -a $REMOTE/data $REMOTE.next/data || true; echo ready"
echo "== switch (previous release kept as $REMOTE.prev)"
$SSH "set -e; pm2 stop dovi-v2 >/dev/null 2>&1 || true; rm -rf $REMOTE.next/data; [ -d $REMOTE/data ] && cp -a $REMOTE/data $REMOTE.next/data || true; rm -rf $REMOTE.prev; [ -d $REMOTE ] && mv $REMOTE $REMOTE.prev; mv $REMOTE.next $REMOTE; mkdir -p $REMOTE/logs; chmod 700 $REMOTE; pm2 startOrReload $REMOTE/deploy/ecosystem.config.cjs --update-env; sleep 3; curl -fsS http://127.0.0.1:3226/healthz && echo; curl -fsS http://127.0.0.1:3226/api/status | head -c 200; echo"
echo "deployed $SHA. Rollback: ssh, mv $REMOTE $REMOTE.bad; mv $REMOTE.prev $REMOTE; pm2 reload dovi-v2"
