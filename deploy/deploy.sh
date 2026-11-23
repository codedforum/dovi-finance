#!/bin/bash
# Ships a git COMMIT (not the working tree) to the host, runs the gates first, reloads, smoke tests.
# Usage: deploy/deploy.sh <ssh-command-prefix> <remote-dir> [commit]
#   example: deploy/deploy.sh "<ssh-helper>" /srv/dovi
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
COPYFILE_DISABLE=1 tar czf "$TAR" -C "$OUT" .
SUM=$(shasum -a 256 "$TAR" | cut -d' ' -f1)
echo "artifact sha256 $SUM"
echo "== ship (temp name, verify, then unpack)"
$SSH "cat > /tmp/dovi-$SHA.tgz.part" < "$TAR"
$SSH "set -eo pipefail; cd /tmp; [ \"\$(sha256sum dovi-$SHA.tgz.part | cut -d' ' -f1)\" = \"$SUM\" ] || { echo 'checksum mismatch, nothing was unpacked'; exit 1; }; mv dovi-$SHA.tgz.part dovi-$SHA.tgz; [ -s $REMOTE/.env ] || { echo 'no host .env at $REMOTE/.env, refusing to deploy'; exit 1; }; rm -rf $REMOTE.next; mkdir -p $REMOTE.next; tar xzf dovi-$SHA.tgz -C $REMOTE.next; cd $REMOTE.next && npm ci --omit=dev --ignore-scripts --no-audit --no-fund; cp $REMOTE/.env $REMOTE.next/.env; chmod 600 $REMOTE.next/.env; [ -s $REMOTE.next/.env ] || { echo 'host .env did not carry over'; exit 1; }; [ -d $REMOTE/data ] && cp -a $REMOTE/data $REMOTE.next/data || true; echo ready"
echo "== switch (previous release kept as $REMOTE.prev)"
$SSH "set -eo pipefail; pm2 stop dovi-v2 >/dev/null 2>&1 || true; rm -rf $REMOTE.next/data; [ -d $REMOTE/data ] && cp -a $REMOTE/data $REMOTE.next/data || true; rm -rf $REMOTE.prev; [ -d $REMOTE ] && mv $REMOTE $REMOTE.prev; mv $REMOTE.next $REMOTE; mkdir -p $REMOTE/logs; chmod 700 $REMOTE; pm2 startOrReload $REMOTE/deploy/ecosystem.config.cjs --update-env; ok=0; for i in \$(seq 1 40); do sleep 3; if curl -fsS http://127.0.0.1:3226/healthz >/dev/null 2>&1 && curl -fsS http://127.0.0.1:3226/api/status >/dev/null 2>&1; then ok=1; break; fi; done; if [ \$ok = 1 ]; then echo; echo 'health ok'; else echo 'HEALTH FAILED, rolling back to the previous release'; pm2 stop dovi-v2 >/dev/null 2>&1 || true; rm -rf $REMOTE.bad; mv $REMOTE $REMOTE.bad; mv $REMOTE.prev $REMOTE; pm2 startOrReload $REMOTE/deploy/ecosystem.config.cjs --update-env; exit 1; fi"
echo "== pm2 hygiene (a duplicate name crash loops on the same port)"
$SSH "pm2 jlist | node $REMOTE/deploy/pm2-dup-check.cjs dovi-v2; pm2 save >/dev/null 2>&1 || true"
echo "deployed $SHA. Rollback: ssh, mv $REMOTE $REMOTE.bad; mv $REMOTE.prev $REMOTE; pm2 reload dovi-v2"
