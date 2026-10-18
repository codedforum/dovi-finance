#!/bin/bash
# DOVI pre-deploy gate. Every server module and client module must parse, and the
# core libs must load. Run this BEFORE reloading dovi-app. Exit non-zero on any fail.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
fail=0
echo "== server + lib (script parse) =="
for f in server.js lib/*.js; do node --check "$f" >/dev/null 2>&1 && echo "ok  $f" || { echo "PARSE FAIL: $f"; fail=1; }; done
echo "== client (ES module parse) =="
for f in public/js/*.js; do node --input-type=module --check < "$f" >/dev/null 2>&1 && echo "ok  $f" || { echo "MODULE FAIL: $f"; fail=1; }; done
echo "== libs load (require) =="
node -e "['./lib/cdp-auth','./lib/evm-send','./lib/balances','./lib/email-otp','./lib/google-auth','./lib/cdp-sui','./lib/dovi-wallet','./lib/cdp-proxy','./lib/sui-send'].forEach(m=>require(m));console.log('all libs load')" || fail=1
echo "-----"
[ $fail -eq 0 ] && { echo "CI OK"; exit 0; } || { echo "CI FAILED"; exit 1; }
