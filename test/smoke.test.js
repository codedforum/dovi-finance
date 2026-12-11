'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { buildCtx } = require('../server/index');
const { createApp } = require('../server/app');

test('the real server boots with a temp database and reports Base live, claims off until a contract is set', async () => {
  const dir = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'dovi-smoke-'));
  const ctx = buildCtx({ DOVI_DB_PATH: dir + '/d.db', DOVI_ENV: 'production', CDP_PROJECT_ID: 'p', DOVI_URL: 'https://dovi.test', DOVI_CDP_JWT_KEY_PATH: dir + '/k.pem' });
  ctx.registry.assertRegistryHonest();
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  try {
    assert.equal((await fetch(base + '/healthz')).status, 200);
    const st = await (await fetch(base + '/api/status')).json();
    assert.deepEqual(st.live, ['base']);
    assert.equal(st.claims.enabled, false);
    assert.equal(st.environment, 'production');
    const cfg = await (await fetch(base + '/api/public/cdp-config')).json();
    assert.equal(cfg.mock, false);
    for (const p of ['/', '/app', '/help', '/terms', '/privacy', '/notifications']) assert.equal((await fetch(base + p)).status, 200, p);
    const hdr = (await fetch(base + '/')).headers;
    assert.equal(hdr.get('x-content-type-options'), 'nosniff');
    assert.equal(hdr.get('content-security-policy-report-only'), null);
    // Enforcing now, and the script policy holds without 'unsafe-inline': the two hash-pinned
    // one-liners are the only inline script left, so a new inline block fails here rather than
    // silently in a visitor's console.
    const csp = hdr.get('content-security-policy');
    const script = csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('script-src'));
    const connect = csp.split(';').map((x) => x.trim()).find((x) => x.startsWith('connect-src'));
    assert.ok(script, 'script-src is stated');
    assert.ok(!/unsafe-inline/.test(script), 'script-src has no unsafe-inline');
    assert.equal((script.match(/'sha256-[A-Za-z0-9+/=]+'/g) || []).length, 2, 'both one-liners are pinned');
    assert.ok(connect && connect.includes('blob:'), 'connect-src allows blob: for model-viewer');
  } finally { ctx.hub.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); }
});
