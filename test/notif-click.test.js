'use strict';
// Tapping a notification must always land somewhere visible. Regression: the announcement push opened plain /app,
// which on an open app changed nothing, so "Open" looked dead on iOS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { payloadFor } = require('../server/push');
const { NEWS_HREF } = require('../server/announce');

function harness(clients) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
  const listeners = {}; const calls = { opened: [], closed: 0 };
  const self = {
    location: new URL('https://dovi.finance/sw.js'), addEventListener: (t, f) => { listeners[t] = f; }, registration: {},
    clients: { matchAll: async () => clients, openWindow: async (u) => { calls.opened.push(u); return { url: u }; } },
  };
  const ctx = { self, URL, Response: class {}, caches: {}, fetch: async () => { throw new Error('offline'); }, console };
  vm.createContext(ctx); vm.runInContext(src, ctx);
  const click = async (data, tag = 'dovi-announcement', action = '') => {
    let p; const event = { action, notification: { data, tag, close() { calls.closed++; } }, waitUntil(x) { p = x; } };
    listeners.notificationclick(event); assert.ok(p, 'the click must be wrapped in waitUntil'); await p;
  };
  return { click, calls };
}
const win = (url, extra = {}) => { const w = { url, messages: [], navigated: [], focused: 0, focus: async () => { w.focused++; return w; }, postMessage: (m) => w.messages.push(m), navigate: async (u) => { w.navigated.push(u); return w; }, ...extra }; return w; };

test('notification tap: no window open, a new window opens the absolute announcement URL', async () => {
  const h = harness([]);
  await h.click({ url: '/app#news' });
  assert.equal(h.calls.closed, 1);
  assert.deepEqual(h.calls.opened, ['https://dovi.finance/app#news']);
});

test('notification tap: an open app is focused and told to route itself, not reloaded or duplicated', async () => {
  const w = win('https://dovi.finance/app#home'); const h = harness([w]);
  await h.click({ url: '/app#news' });
  assert.equal(w.focused, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(w.messages)), [{ type: 'DOVI_OPEN', url: 'https://dovi.finance/app#news' }]);
  assert.deepEqual(w.navigated, []);
  assert.deepEqual(h.calls.opened, []);
});

test('notification tap: an older push that carries plain /app still lands on the news screen', async () => {
  const w = win('https://dovi.finance/app#home'); const h = harness([w]);
  await h.click({ url: '/app' }, 'dovi-announcement');
  assert.equal(w.messages[0].url, 'https://dovi.finance/app#news');
  const other = harness([]); await other.click({ url: '/app' }, 'dovi-payment_received');
  assert.deepEqual(other.calls.opened, ['https://dovi.finance/app'], 'only announcements are remapped');
});

test('notification tap: a marketing tab is navigated, an app tab is preferred, and a refused focus or navigate still opens a window', async () => {
  const site = win('https://dovi.finance/'); const app = win('https://dovi.finance/app#you');
  await harness([site, app]).click({ url: '/app#news' });
  assert.equal(app.messages.length, 1); assert.equal(site.messages.length, 0);
  const lone = win('https://dovi.finance/help'); await harness([lone]).click({ url: '/app#news' });
  assert.deepEqual(lone.navigated, ['https://dovi.finance/app#news']);
  const broken = win('https://dovi.finance/help', { focus: async () => { throw new Error('refused'); }, navigate: async () => { throw new Error('uncontrolled'); } });
  const h = harness([broken]); await h.click({ url: '/app#news' });
  assert.deepEqual(h.calls.opened, ['https://dovi.finance/app#news']);
  const nul = win('https://dovi.finance/help', { navigate: async () => null }); const h2 = harness([nul]); await h2.click({ url: '/app#news' });
  assert.deepEqual(h2.calls.opened, ['https://dovi.finance/app#news']);
});

test('notification tap: the action button behaves like the tap, and a hostile url never leaves the origin', async () => {
  const h = harness([]); await h.click({ url: '/app#news' }, 'dovi-announcement', 'view');
  assert.deepEqual(h.calls.opened, ['https://dovi.finance/app#news']);
  for (const bad of ['//evil.example/x', 'https://evil.example/', '\\evil', undefined]) {
    const g = harness([]); await g.click({ url: bad }, 'dovi-x');
    assert.ok(g.calls.opened[0].startsWith('https://dovi.finance/'), String(bad));
  }
});

test('announcement push payload and notification both point at the news screen', () => {
  assert.equal(NEWS_HREF, '/app#news');
  const view = { id: 1, type: 'announcement', title: 'News from DOVI', privateTitle: 'News from DOVI', body: 'hello', action: { label: 'Open', href: '/app' } };
  assert.equal(payloadFor(view, false).url, '/app#news');
  assert.equal(payloadFor(view, true).tag, 'dovi-announcement');
  assert.equal(payloadFor({ ...view, type: 'payment_received', action: { href: '/app#activity' } }, true).url, '/app#activity');
});

test('the app handles DOVI_OPEN and has a news screen to land on', () => {
  const pwa = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'pwa.js'), 'utf8');
  assert.match(pwa, /d\.type === 'DOVI_OPEN'\) go\(d\.url\)/);
  const app = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app.js'), 'utf8');
  /* Tolerant on purpose: the screen may be imported eagerly or loaded on first tap, and this test is
     about the news screen existing, not about how it is wired. */
  assert.match(app, /news: (renderNews|lazy\('news', 'renderNews'\))/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'js', 'news.js')));
});
