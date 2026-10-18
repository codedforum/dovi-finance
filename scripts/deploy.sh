#!/bin/bash
# DOVI deploy: gate first, then reload. Never reloads on a failing gate.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/ci-check.sh || { echo "DEPLOY ABORTED: CI gate failed"; exit 1; }
git add -A && git commit -q -m "deploy $(date -u +%Y-%m-%dT%H:%MZ)" 2>/dev/null || true
pm2 reload dovi-app --update-env
echo "deployed + committed."
