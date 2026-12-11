'use strict';
// Guards for the service worker: it must never cache or intercept API, auth or money routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadSw(stamp = 'abc123def0') {
  // The working tree is often mid-deploy, so the stamp is whatever the last bust wrote. Match any
  // stamp rather than only the dev one, or the test silently keeps the real value.
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8').replace(/'\?v=[A-Za-z0-9._-]*'/, "'?v=" + stamp + "'");
  const listeners = {};
  const self = { location: new URL('https://dovi.finance/sw.js'), addEventListener: (t, f) => { listeners[t] = f; }, registration: {}, clients: {}, skipWaiting() {} };
  const ctx = { self, URL, Response: class { constructor(b, i) { this.body = b; this.init = i; } }, caches: {}, fetch: async () => { throw new Error('no network in tests'); }, console };
  vm.createContext(ctx);
  vm.runInContext(src + '\n;globalThis.__t = { cacheable, storable, NEVER, PRECACHE, CACHE };', ctx);
  return { ...ctx.__t, listeners };
}

test('sw: API, auth and money routes are never cacheable and never intercepted', () => {
  const sw = loadSw();
  const never = ['/api/me', '/api/notifications/stream', '/api/auth/me', '/api/send/prepare', '/api/balances', '/api/activity?limit=5', '/api/public/stats', '/mcp', '/claim/0x' + 'a'.repeat(64), '/c/ABCDEFGH', '/pay/bob', '/p/ABCDEFGH', '/r/ABCDEFGHJKLM', '/invoice/ABCDEFGHJK', '/i/ABCDEFGHJK', '/judges', '/unsubscribe', '/data-request', '/sw.js', '/manifest.json', '/app', '/', '/help', '/terms'];
  for (const p of never) assert.equal(sw.cacheable(new URL('https://dovi.finance' + p)), false, p);
  // a disguised API path never matches the static rules either
  assert.equal(sw.cacheable(new URL('https://dovi.finance/api/x.js?v=abc123def0')), false);
  assert.equal(sw.cacheable(new URL('https://dovi.finance/api/brand/x.png')), false);
  // the fetch handler returns without respondWith for API requests
  let responded = false;
  const ev = (u, mode = 'cors', method = 'GET') => ({ request: { url: 'https://dovi.finance' + u, method, mode }, respondWith: () => { responded = true; } });
  for (const u of ['/api/me', '/api/balances', '/api/notifications/stream', '/pay/bob']) { responded = false; sw.listeners.fetch(ev(u)); assert.equal(responded, false, u); }
  responded = false; sw.listeners.fetch(ev('/api/push/subscribe', 'cors', 'POST')); assert.equal(responded, false);
  responded = false; sw.listeners.fetch({ request: { url: 'https://evil.example/x.js?v=abc123def0', method: 'GET', mode: 'cors' }, respondWith: () => { responded = true; } }); assert.equal(responded, false);
});

test('sw: only versioned static files and brand images are cacheable', () => {
  const sw = loadSw();
  for (const p of ['/js/app.js?v=abc123def0', '/dovi.css?v=abc123def0', '/pwa.css?v=abc123def0', '/brand/pwa/icon-any-192.png', '/fonts/inter.woff2', '/assets/ring.webp', '/mark.svg']) assert.equal(sw.cacheable(new URL('https://dovi.finance' + p)), true, p);
  for (const p of ['/js/app.js', '/js/app.js?v=dev', '/js/app.js?v=abc123def0&u=1', '/dovi.css', '/brand/pwa/icon-any-192.png?x=1', '/brand/x.html', '/assets/d.glb']) assert.equal(sw.cacheable(new URL('https://dovi.finance' + p)), false, p);
});

test('sw: refuses to store anything private, redirected, cookie-setting or non-static', () => {
  const sw = loadSw();
  const res = (h, o = {}) => ({ status: 200, type: 'basic', redirected: false, headers: new Map(Object.entries(h)), ...o });
  const H = (h) => { const m = res(h); m.headers.get = (k) => (h[k] == null ? null : h[k]); m.headers.has = (k) => h[k] != null; return m; };
  assert.equal(sw.storable(H({ 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=31536000, immutable' })), true);
  assert.equal(sw.storable(H({ 'content-type': 'application/json; charset=utf-8' })), false);
  assert.equal(sw.storable(H({ 'content-type': 'text/html; charset=utf-8' })), false);
  assert.equal(sw.storable(H({ 'content-type': 'image/png', 'cache-control': 'no-store' })), false);
  assert.equal(sw.storable(H({ 'content-type': 'image/png', 'cache-control': 'private' })), false);
  assert.equal(sw.storable(H({ 'content-type': 'image/png', 'set-cookie': 'a=b' })), false);
  const r = H({ 'content-type': 'image/png' }); r.redirected = true; assert.equal(sw.storable(r), false);
  const o = H({ 'content-type': 'image/png' }); o.status = 206; assert.equal(sw.storable(o), false);
});

test('sw: cache name follows the deploy stamp so old caches are cleaned on activate', () => {
  assert.equal(loadSw('abc123def0').CACHE, 'dovi-static-abc123def0');
  assert.notEqual(loadSw('abc123def0').CACHE, loadSw('fff999eee1').CACHE);
  for (const p of loadSw().PRECACHE) assert.ok(!/^\/api|\/app$|^\/$/.test(p), p);
});

test('sw: no skipWaiting on install, so an update never reloads mid-payment', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  const install = src.slice(src.indexOf("addEventListener('install'"), src.indexOf("addEventListener('activate'"));
  assert.ok(!/skipWaiting\(\)/.test(install));
});

test('static server: sw.js is no-cache with root scope and the manifest has the manifest type', () => {
  const { serveStatic } = require('../server/http');
  const pub = path.join(__dirname, '..', 'public');
  const run = (u) => { let head = null; const res = { writeHead: (s, h) => { head = { s, h }; }, end() {}, on() {}, once() {}, emit() {}, write() {}, removeListener() {} }; const req = { url: u, method: 'HEAD', headers: {} }; serveStatic(pub, u.split('?')[0], req, res); return head; };
  const sw = run('/sw.js');
  assert.equal(sw.s, 200); assert.match(sw.h['cache-control'], /no-cache/); assert.equal(sw.h['service-worker-allowed'], '/'); assert.match(sw.h['content-type'], /javascript/);
  const m = run('/manifest.json');
  assert.match(m.h['content-type'], /application\/manifest\+json/); assert.match(m.h['cache-control'], /no-cache/);
  const man = JSON.parse(fs.readFileSync(path.join(pub, 'manifest.json'), 'utf8'));
  assert.equal(man.display, 'standalone'); assert.ok(man.icons.some((i) => i.purpose === 'maskable' && i.sizes === '512x512'));
  for (const i of man.icons) assert.ok(fs.existsSync(path.join(pub, i.src)), i.src);
  for (const sc of man.shortcuts) assert.match(sc.url, /^\/app\?source=shortcut#(send|activity|withdraw)$/);
});
