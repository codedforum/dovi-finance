/* DOVI service worker.
   Security rules for a money app:
   - Never cache API responses, auth, balances, transactions, or any page HTML.
   - Only same-origin, versioned static files (?v=<hash>) and fixed brand images are cached.
   - Every /api, /mcp, auth and dynamic route goes straight to the network: we do not call respondWith for them.
   - Page navigations are network only; the offline page is shown only when the network fails. */
const STAMP = '?v=8be0a82316';
const VERSION = STAMP.slice(3);
const CACHE = 'dovi-static-' + VERSION;
const OFFLINE_URL = '/offline.html' + STAMP;
const PRECACHE = [
  OFFLINE_URL,
  '/js/offline.js' + STAMP,
  '/pwa.css' + STAMP,
  '/brand/pwa/pwa-offline-20261207-480.webp',
  '/brand/pwa/icon-any-192.png',
  '/brand/pwa/badge-96.png',
  '/mark.svg',
];
const MAX_ENTRIES = 160;
/* A dead connection rejects at once, but a bad one can hang for a minute. The offline
   page beats a white screen, so a navigation that has not answered in time falls back. */
const NAV_TIMEOUT_MS = 8000;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

const NEVER = /^\/(?:api|mcp|auth|unsubscribe|claim|c|pay|p|r|g|i|invoice|judges|data-request|waitlist)(?:\/|$)/;
const STATIC_IMG = /^\/(?:brand|assets|fonts)\/[A-Za-z0-9._\/-]+\.(?:webp|avif|png|jpg|jpeg|svg|woff2)$/;
const STATIC_CODE = /^\/(?:js\/[A-Za-z0-9._-]+\.js|[A-Za-z0-9._-]+\.css)$/;

function cacheable(url) {
  if (url.origin !== self.location.origin) return false;
  const p = url.pathname;
  if (NEVER.test(p) || p === '/sw.js' || p === '/manifest.json') return false;
  if (STATIC_IMG.test(p) && !url.search) return true;
  if (p === '/mark.svg' && !url.search) return true;
  // code and styles only when pinned to a real content hash, never the dev stamp
  if (STATIC_CODE.test(p)) {
    const v = url.searchParams.get('v');
    return !!v && v !== 'dev' && /^[A-Za-z0-9._-]{6,40}$/.test(v) && [...url.searchParams.keys()].length === 1;
  }
  return false;
}

function storable(res) {
  if (!res || res.status !== 200 || res.type !== 'basic' || res.redirected) return false;
  const cc = (res.headers.get('cache-control') || '').toLowerCase();
  if (cc.includes('no-store') || cc.includes('private')) return false;
  if (!/max-age=\d+/.test(cc) && !cc.includes('immutable')) return false;
  if (res.headers.has('set-cookie')) return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  return /^(?:image\/|font\/|text\/css|text\/javascript|application\/javascript)/.test(ct);
}

async function trim(cache) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - MAX_ENTRIES; i++) await cache.delete(keys[i]);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    /* The offline page is the one entry that must be there. One failed asset used to fail
       the whole addAll silently, and the next activate then deleted the only cache that
       could still show it. So it is cached alone, and a failure fails the install on
       purpose: the old worker and its working cache stay in place. The rest is best effort. */
    await c.add(OFFLINE_URL);
    await Promise.all(PRECACHE.filter((u) => u !== OFFLINE_URL).map((u) => c.add(u).catch(() => {})));
  })());
  // No skipWaiting here: the page asks first, so an update never reloads mid-payment.
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('dovi-') && n !== CACHE).map((n) => caches.delete(n)));
    if (self.registration.navigationPreload) { try { await self.registration.navigationPreload.enable(); } catch (e) { /* optional */ } }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.origin && event.origin !== self.location.origin) return;
  const d = event.data || {};
  if (d.type === 'SKIP_WAITING') self.skipWaiting();
  if (d.type === 'VERSION' && event.ports && event.ports[0]) event.ports[0].postMessage({ version: VERSION });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url; try { url = new URL(req.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (NEVER.test(url.pathname)) return; // network only, untouched

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const pre = await withTimeout(Promise.resolve(event.preloadResponse), NAV_TIMEOUT_MS);
        if (pre) return pre;
        return await withTimeout(fetch(req), NAV_TIMEOUT_MS);
      } catch (e) {
        // By path, ignoring the stamp, so a version change can never lose the offline page.
        const off = await caches.match('/offline.html', { ignoreSearch: true });
        return off || new Response('You are offline.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
      }
    })());
    return;
  }

  if (!cacheable(url)) return; // network only

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (storable(res)) { cache.put(req, res.clone()).then(() => trim(cache)).catch(() => {}); }
    return res;
  })());
});

/* Web Push. Payment amounts show; the server strips names unless the user chose to show details. */
function safePath(href) {
  const s = String(href || '');
  return s.startsWith('/') && !s.startsWith('//') && !s.includes('\\') ? s : '/app#activity';
}

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = {}; }
  const title = String(d.title || 'DOVI').slice(0, 120);
  const options = {
    body: String(d.body || 'Open DOVI to see the details.').slice(0, 240),
    icon: '/brand/pwa/icon-any-192.png',
    badge: '/brand/pwa/badge-96.png',
    tag: String(d.tag || 'dovi').slice(0, 60),
    renotify: true,
    data: { url: safePath(d.url) },
    actions: [{ action: 'view', title: 'View' }],
  };
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const visible = wins.find((w) => w.visibilityState === 'visible' && w.focused);
    if (visible) { visible.postMessage({ type: 'DOVI_PUSH', title, body: options.body, url: options.data.url }); return; }
    await self.registration.showNotification(title, options);
  })());
});

/* Where a tapped notification goes. Announcements always open the news screen: an older server sent plain /app,
   which only reopened the home screen and looked like the tap did nothing. */
function targetFor(data, tag) {
  let p = safePath(data && data.url);
  if (String(tag || '') === 'dovi-announcement' && (p === '/app' || p === '/app/')) p = '/app#news';
  return new URL(p, self.location.origin).href;
}

/* The default tap and the action button do the same thing (iOS shows no action buttons, so the tap must work alone).
   Every await is inside waitUntil, and a failed focus or navigate falls through to openWindow, so a tap never ends silently. */
async function openTarget(target) {
  const wins = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((w) => { try { return new URL(w.url).origin === self.location.origin; } catch (e) { return false; } });
  // prefer a window that is already in the app, so a marketing tab is not navigated away
  wins.sort((a, b) => (new URL(b.url).pathname.startsWith('/app') ? 1 : 0) - (new URL(a.url).pathname.startsWith('/app') ? 1 : 0));
  const w = wins[0];
  if (w) {
    try { await w.focus(); } catch (e) { /* focus can be refused; the message below still lands */ }
    const inApp = /^\/app\/?$/.test(new URL(w.url).pathname);
    // an open app routes itself on a message (a hash-only navigate would not reload it); other pages are navigated
    try { w.postMessage({ type: 'DOVI_OPEN', url: target }); } catch (e) { /* ignore */ }
    if (inApp) return;
    try { const nav = w.navigate ? await w.navigate(target) : null; if (nav) return; } catch (e) { /* fall through to a new window */ }
  }
  try { await self.clients.openWindow(target); } catch (e) { /* nothing more a worker can do */ }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = targetFor(event.notification.data, event.notification.tag);
  event.waitUntil(openTarget(target));
});

self.addEventListener('pushsubscriptionchange', (event) => {
  // The page re-subscribes on its next open; nothing is sent from here because the server needs the signed-in session.
  event.waitUntil(Promise.resolve());
});
