// DOVI app layer: service worker, install sheet, update toast, standalone polish and phone notifications.
// Loaded on every page. Never runs over sign-in, payment or claim flows.
import { esc } from './format.js?v=8be0a82316';
import { api } from './api.js?v=8be0a82316';

const LS = (() => { try { const k = '__dovi_t'; localStorage.setItem(k, '1'); localStorage.removeItem(k); return localStorage; } catch { return null; } })();
const get = (k) => (LS ? LS.getItem(k) : null);
const set = (k, v) => { try { if (LS) LS.setItem(k, String(v)); } catch { /* storage full or blocked */ } };
const DAY = 86400000;
const SNOOZE_DAYS = 14;
const ua = navigator.userAgent || '';
const isIOS = /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const isAndroid = /Android/i.test(ua);
const inApp = /FBAN|FBAV|Instagram|Twitter|TwitterAndroid|Telegram|LinkedInApp|Snapchat|Line\/|GSA\//i.test(ua);
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: window-controls-overlay)').matches || navigator.standalone === true;
const BLOCKED_PATH = /^\/(?:claim|c|pay|p|r|g|i|invoice|judges|data-request|unsubscribe)(?:\/|$)/;
const BLOCKED_HASH = /^#(?:announce|send|withdraw|batch|addmoney|payroll|invoices|autopay|swap)\b/;

let deferred = null;
let sheetOpen = false;
const html = document.documentElement;

/* ---------- styles ---------- */
function ensureCss() {
  if (document.querySelector('link[data-pwa-css]')) return;
  const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/pwa.css?v=8be0a82316'; l.dataset.pwaCss = '1'; document.head.appendChild(l);
}

/* ---------- standalone polish ---------- */
function applyMode() {
  html.classList.toggle('standalone', standalone());
  html.classList.toggle('ios', isIOS);
}
applyMode();
ensureCss();
// iOS zooms into a field whose text is under 16px. CSS covers the known fields; this catches any field a sheet adds later,
// raising it to 16px on the touch before focus, so nothing ever zooms. Larger fields (amounts) are left alone.
const COARSE = matchMedia('(pointer: coarse)').matches || isIOS;
const FIELD = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]):not([type=hidden]),select,textarea';
function no16(el) { try { if (el && el.matches && el.matches(FIELD) && parseFloat(getComputedStyle(el).fontSize) < 16) el.style.fontSize = '16px'; } catch { /* ignore */ } }
if (COARSE) {
  document.addEventListener('pointerdown', (e) => no16(e.target && e.target.closest && (e.target.closest('label') ? (e.target.closest('label').control || e.target) : e.target)), true);
  document.addEventListener('touchstart', (e) => no16(e.target), { capture: true, passive: true });
  document.addEventListener('focusin', (e) => no16(e.target), true);
}
matchMedia('(display-mode: standalone)').addEventListener?.('change', applyMode);

function busy() {
  if (sheetOpen) return true;
  if (document.querySelector('.sheet-back, dialog[open], [role="dialog"][aria-modal="true"]')) return true;
  if (BLOCKED_PATH.test(location.pathname)) return true;
  if (location.pathname.startsWith('/app') && BLOCKED_HASH.test(location.hash)) return true;
  if (document.querySelector('#view[data-screen="welcome"]') && document.querySelector('.sheet-back')) return true;
  return false;
}

/* Read the tabs from the bar itself instead of keeping a second list here. The old copy had drifted:
   it showed a back button on Stocks, which is a tab, and none on More, which is one too. */
const tabKeys = () => { const t = [...document.querySelectorAll('.tabbar .tab')].map((x) => x.dataset.t).filter(Boolean); return t.length ? t : ['home', 'send', 'stocks', 'money', 'more']; };
function mountStandaloneChrome() {
  const onApp = location.pathname === '/app' || location.pathname === '/app/';
  /* The back button is not a standalone-only thing: on a phone, every screen behind More needs a
     way back, and the tab bar sends you to the parent tab rather than where you came from. It is
     mounted in the browser too, and hidden by CSS on a wide screen where the sidebar is always there. */
  if (onApp) {
    ensureCss();
    const tb = document.querySelector('.topbar .in');
    if (tb && !document.getElementById('pwa-back')) {
      const b = document.createElement('button');
      b.id = 'pwa-back'; b.type = 'button'; b.className = 'pwa-back'; b.setAttribute('aria-label', 'Back'); b.hidden = true;
      b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
      b.addEventListener('click', () => { if (history.length > 1) history.back(); else location.hash = 'home'; });
      tb.prepend(b);
      const sync = () => { const h = location.hash.replace(/^#/, '').split(/[?&]/)[0] || 'home'; b.hidden = tabKeys().includes(h); html.classList.toggle('pwa-subscreen', !b.hidden); };
      addEventListener('hashchange', sync); sync();
    }
    return;
  }
  if (!standalone()) return;
  if (document.querySelector('.pwa-dock')) return;
  const dock = document.createElement('nav');
  dock.className = 'pwa-dock'; dock.setAttribute('aria-label', 'App');
  const item = (href, label, d) => '<a href="' + href + '"><svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + d + '"/></svg><b>' + label + '</b></a>';
  dock.innerHTML = item('/app#home', 'Home', 'M3 10.5 12 3l9 7.5M5.5 9v11h13V9') + item('/app#send', 'Send', 'M4 12 20 4l-4 16-4.5-6.5L4 12Z') + item('/app#money', 'Money', 'M3 7h18v10H3zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z') + item('/app#you', 'You', 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0');
  document.body.appendChild(dock);
  html.classList.add('pwa-docked');
}

/* ---------- a small accessible sheet ---------- */
function openSheet(inner, { label, onClose } = {}) {
  ensureCss();
  sheetOpen = true;
  const last = document.activeElement;
  const back = document.createElement('div');
  back.className = 'pwa-back-drop';
  back.innerHTML = '<div class="pwa-sheet" role="dialog" aria-modal="true" aria-labelledby="pwa-t" tabindex="-1"><span class="pwa-grab" aria-hidden="true"></span>' + inner + '</div>';
  const sh = back.firstElementChild;
  const close = (why) => {
    if (!back.isConnected) return;
    back.classList.add('out');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => { back.remove(); sheetOpen = false; if (last && last.focus && last.isConnected) last.focus(); }, reduced ? 0 : 220);
    if (onClose) onClose(why);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); close('esc'); }
    if (e.key === 'Tab') {
      const f = [...sh.querySelectorAll('button,[href],input,[tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0]; const lastEl = f[f.length - 1];
      if (!sh.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('click', (e) => { if (e.target === back) close('backdrop'); });
  // drag down to dismiss
  let y0 = null;
  sh.addEventListener('touchstart', (e) => { if (sh.scrollTop <= 0) y0 = e.touches[0].clientY; }, { passive: true });
  sh.addEventListener('touchmove', (e) => { if (y0 == null) return; const dy = Math.max(0, e.touches[0].clientY - y0); sh.style.transform = 'translateY(' + dy + 'px)'; }, { passive: true });
  sh.addEventListener('touchend', (e) => { if (y0 == null) return; const dy = (e.changedTouches[0].clientY - y0); y0 = null; sh.style.transform = ''; if (dy > 90) close('drag'); });
  document.body.appendChild(back);
  requestAnimationFrame(() => { back.classList.add('in'); const p = sh.querySelector('.pwa-primary') || sh; p.focus({ preventScroll: true }); });
  return { el: sh, close };
}

function art(name, alt = '') {
  return '<img class="pwa-art" src="/brand/pwa/pwa-' + name + '-20261207-480.webp" srcset="/brand/pwa/pwa-' + name + '-20261207-480.webp 480w, /brand/pwa/pwa-' + name + '-20261207-800.webp 800w" sizes="(max-width:520px) 88vw, 420px" width="480" height="362" alt="' + esc(alt) + '" loading="lazy" decoding="async">';
}

/* ---------- install ---------- */
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; html.classList.add('can-install'); syncInstallEntries(); });
addEventListener('appinstalled', () => {
  deferred = null; set('dovi.install.done', Date.now()); html.classList.remove('can-install'); syncInstallEntries(); celebrate();
  toast('DOVI is on your home screen', 'Open it any time, like any other app.');
  if (signedInDone && pushSupported()) {
    if (Notification.permission === 'granted') enablePush().catch(() => {});
    else if (Notification.permission === 'default') setTimeout(() => promptPushNow(), 1200);
  }
});

function installable() { return !standalone() && (deferred || isIOS || inApp); }

function syncInstallEntries() {
  const show = !standalone() && (deferred || isIOS || isAndroid || inApp || get('dovi.install.done') == null);
  document.querySelectorAll('[data-install]').forEach((el) => { el.hidden = !show; });
}

function injectInstallEntries() {
  if (standalone()) return;
  // footers on marketing and legal pages
  const cols = document.querySelector('.sf-cols > div, .foot-grid nav, .foot-grid .foot-col, footer nav');
  if (cols && !cols.querySelector('[data-install]')) {
    const ul = cols.querySelector('ul');
    const a = document.createElement('a'); a.href = '#install'; a.dataset.install = '1'; a.textContent = 'Install the DOVI app';
    if (ul) { const li = document.createElement('li'); li.appendChild(a); ul.appendChild(li); } else cols.appendChild(a);
  }
  // primary nav on the homepage
  const nav = document.querySelector('.nav-links');
  if (nav && !nav.querySelector('[data-install]')) {
    const a = document.createElement('a'); a.href = '#install'; a.dataset.install = '1'; a.className = 'pwa-nav-install'; a.textContent = 'Get the app';
    nav.appendChild(a);
  }
  syncInstallEntries();
}

document.addEventListener('click', (e) => {
  const t = e.target.closest && e.target.closest('[data-install], a[href="#install"]');
  if (!t) return;
  e.preventDefault();
  openInstall({ manual: true });
});

async function nativeInstall(s) {
  if (!deferred) return false;
  const d = deferred; deferred = null;
  try {
    await d.prompt();
    const r = await d.userChoice;
    if (r && r.outcome === 'accepted') { s.close('installed'); return true; }
  } catch { /* the browser refused, show manual steps */ }
  return false;
}

function iosSteps() {
  if (inApp) {
    return '<h2 id="pwa-t">Open DOVI in Safari first</h2><p class="pwa-sub">This in-app browser cannot add apps. Tap the menu, choose <b>Open in Safari</b>, then add DOVI from there.</p>' +
      '<ol class="pwa-steps"><li><span class="pwa-n">1</span><span>Tap <b>&#8230;</b> or the compass icon</span></li><li><span class="pwa-n">2</span><span>Choose <b>Open in Safari</b> or <b>Open in browser</b></span></li><li><span class="pwa-n">3</span><span>Tap Share, then <b>Add to Home Screen</b></span></li></ol>' +
      '<div class="pwa-acts"><button class="pwa-btn pwa-primary" type="button" data-copy>Copy link</button><button class="pwa-btn ghost" type="button" data-later>Not now</button></div>';
  }
  return '<h2 id="pwa-t">Add DOVI to your Home Screen</h2><p class="pwa-sub">Two taps and DOVI opens full screen, like a real app.</p>' +
    art('iossteps', '') +
    '<ol class="pwa-steps"><li><span class="pwa-n">1</span><span>Tap <span class="pwa-ico" aria-label="Share"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M5 11v9h14v-9"/></svg></span> <b>Share</b> in the toolbar</span></li><li><span class="pwa-n">2</span><span>Scroll and tap <span class="pwa-ico" aria-label="Add"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg></span> <b>Add to Home Screen</b></span></li><li><span class="pwa-n">3</span><span>Tap <b>Add</b>. That is it.</span></li></ol>' +
    '<div class="pwa-acts"><button class="pwa-btn pwa-primary" type="button" data-later>Got it</button><button class="pwa-btn ghost" type="button" data-never>Don\'t show again</button></div>';
}

function openInstall({ manual = false } = {}) {
  if (standalone()) { toast('You are already in the app', 'DOVI is installed on this device.'); return; }
  set('dovi.install.seen', Date.now());
  let inner;
  if (isIOS) inner = iosSteps();
  else if (deferred) {
    inner = '<h2 id="pwa-t">Put DOVI on your home screen</h2><p class="pwa-sub">Faster to open, full screen, and ready when money lands. Your dollars, one tap away.</p>' + art('install', '') +
      '<ul class="pwa-perks"><li>Opens in one tap, no browser bars</li><li>Works offline for the basics</li><li>No app store, no big download</li></ul>' +
      '<div class="pwa-acts"><button class="pwa-btn pwa-primary" type="button" data-go>Install DOVI</button><button class="pwa-btn ghost" type="button" data-later>Not now</button></div><button class="pwa-link" type="button" data-never>Don\'t show again</button>';
  } else {
    inner = '<h2 id="pwa-t">Install DOVI</h2><p class="pwa-sub">' + (isAndroid ? 'Open your browser menu and tap <b>Install app</b> or <b>Add to Home screen</b>.' : 'Use your browser menu or the install icon in the address bar to add DOVI as an app.') + '</p>' + art('install', '') +
      '<div class="pwa-acts"><button class="pwa-btn pwa-primary" type="button" data-later>Got it</button><button class="pwa-btn ghost" type="button" data-never>Don\'t show again</button></div>';
  }
  const s = openSheet(inner, { label: 'Install DOVI', onClose: (why) => { if (!manual && (why === 'esc' || why === 'backdrop' || why === 'drag')) set('dovi.install.snooze', Date.now()); } });
  s.el.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-go')) { if (!(await nativeInstall(s))) { s.close('fallback'); } }
    if (b.hasAttribute('data-later')) { set('dovi.install.snooze', Date.now()); s.close('later'); }
    if (b.hasAttribute('data-never')) { set('dovi.install.never', '1'); s.close('never'); }
    if (b.hasAttribute('data-copy')) { try { await navigator.clipboard.writeText(location.origin + '/app'); b.textContent = 'Link copied'; } catch { b.textContent = location.host + '/app'; } }
  });
}

function shouldAutoPrompt() {
  if (standalone() || get('dovi.install.never') || get('dovi.install.done')) return false;
  const sn = Number(get('dovi.install.snooze') || 0);
  if (sn && Date.now() - sn < SNOOZE_DAYS * DAY) return false;
  if (get('dovi.install.seen') && !sn) return false; // shown before and not snoozed means it was handled
  if (!(deferred || isIOS)) return false;
  if (navigator.webdriver && !new URLSearchParams(location.search).has('pwa-test')) return false;
  return true;
}

function scheduleAutoPrompt() {
  const views = Number(get('dovi.pv') || 0) + 1; set('dovi.pv', views);
  let fired = false; let visibleMs = 0; let t0 = document.visibilityState === 'visible' ? performance.now() : null;
  const tryShow = (why) => {
    if (fired || !shouldAutoPrompt()) return;
    if (busy()) { setTimeout(() => tryShow(why), 4000); return; }
    fired = true; openInstall();
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') t0 = performance.now(); else if (t0 != null) { visibleMs += performance.now() - t0; t0 = null; } });
  const tick = setInterval(() => { const ms = visibleMs + (t0 != null ? performance.now() - t0 : 0); if (ms >= 9000) { clearInterval(tick); tryShow('time'); } }, 1000);
  addEventListener('scroll', function onS() { const max = document.documentElement.scrollHeight - innerHeight; if (max > 400 && scrollY / max > 0.45) { removeEventListener('scroll', onS); tryShow('scroll'); } }, { passive: true });
  if (views >= 2) setTimeout(() => tryShow('second'), 2500);
}

/* ---------- fun, tasteful ---------- */
function celebrate() {
  if (reduced) return;
  ensureCss();
  const box = document.createElement('div'); box.className = 'pwa-burst'; box.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 26; i++) {
    const c = document.createElement('i');
    const a = (Math.PI * 2 * i) / 26 + Math.random() * 0.3; const r = 120 + Math.random() * 160;
    c.style.setProperty('--x', Math.cos(a) * r + 'px'); c.style.setProperty('--y', Math.sin(a) * r - 80 + 'px');
    c.style.setProperty('--d', (Math.random() * 0.25).toFixed(2) + 's'); c.style.setProperty('--s', (0.6 + Math.random() * 0.8).toFixed(2));
    if (i % 3 === 0) c.className = 'mint';
    box.appendChild(c);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 1800);
}

let toastEl = null;
function toast(title, body, { action, onAction, ms = 5000 } = {}) {
  ensureCss();
  if (toastEl) toastEl.remove();
  const t = document.createElement('div');
  t.className = 'pwa-toast'; t.setAttribute('role', 'status'); t.setAttribute('aria-live', 'polite');
  t.innerHTML = '<img src="/brand/pwa/icon-any-192.png" width="32" height="32" alt=""><div><b>' + esc(title) + '</b>' + (body ? '<span>' + esc(body) + '</span>' : '') + '</div>' + (action ? '<button type="button">' + esc(action) + '</button>' : '');
  if (action) t.querySelector('button').addEventListener('click', () => { t.remove(); if (onAction) onAction(); });
  document.body.appendChild(t); toastEl = t;
  requestAnimationFrame(() => t.classList.add('in'));
  if (ms) setTimeout(() => { t.classList.remove('in'); setTimeout(() => t.remove(), 300); }, ms);
  return t;
}

/* ---------- service worker and updates ---------- */
let userAskedReload = false;
async function registerSW() {
  if (!('serviceWorker' in navigator) || !isSecureContext) return null;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
    const offer = () => {
      if (!reg.waiting || !navigator.serviceWorker.controller) return;
      if (busy()) { setTimeout(offer, 5000); return; } // never interrupt a payment or sign-in
      toast('New version of DOVI', 'Tap to refresh when you are ready.', { action: 'Refresh', ms: 0, onAction: () => { userAskedReload = true; reg.waiting && reg.waiting.postMessage({ type: 'SKIP_WAITING' }); } });
    };
    if (reg.waiting) offer();
    reg.addEventListener('updatefound', () => { const w = reg.installing; if (w) w.addEventListener('statechange', () => { if (w.state === 'installed') offer(); }); });
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (userAskedReload) location.reload(); });
    setInterval(() => reg.update().catch(() => {}), 30 * 60000);
    return reg;
  } catch { return null; }
}

navigator.serviceWorker?.addEventListener('message', (e) => {
  const d = e.data || {};
  if (d.type === 'DOVI_PUSH') {
    // the signed-in app already shows live notifications; elsewhere show a light toast
    if (!document.querySelector('#bell:not([hidden])')) toast(d.title, d.body, { action: 'View', onAction: () => go(d.url) });
  }
  if (d.type === 'DOVI_OPEN') go(d.url);
});
function go(url) {
  try {
    const u = new URL(url, location.origin);
    if (u.origin !== location.origin) return;
    // already inside the app: change the hash (or re-run the router if it is the same hash) instead of reloading
    if (/^\/app\/?$/.test(location.pathname) && /^\/app\/?$/.test(u.pathname)) {
      document.querySelectorAll('.sheet-back .x').forEach((b) => b.click());
      if (u.hash && u.hash !== location.hash) location.hash = u.hash; else window.dispatchEvent(new HashChangeEvent('hashchange'));
      return;
    }
    location.href = u.href;
  } catch { /* ignore */ }
}

/* ---------- phone notifications ---------- */
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext;
function b64u(s) { const p = '='.repeat((4 - (s.length % 4)) % 4); const b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); }
function deviceLabel() { return (isIOS ? 'iPhone' : isAndroid ? 'Android' : 'Computer') + (standalone() ? ' app' : ' browser'); }

async function pushState() {
  if (!pushSupported()) return { state: isIOS && !standalone() ? 'install-first' : 'unsupported' };
  let cfg; try { const reg0 = await navigator.serviceWorker.ready; const s0 = await reg0.pushManager.getSubscription(); cfg = await api('/api/push/settings' + (s0 ? '?endpoint=' + encodeURIComponent(s0.endpoint) : '')); cfg.sub = s0; } catch (e) { return { state: e && e.status === 401 ? 'signed-out' : 'unavailable' }; }
  if (!cfg.enabled) return { state: 'unavailable' };
  if (Notification.permission === 'denied') return { state: 'denied', cfg };
  return { state: cfg.subscribed && Notification.permission === 'granted' ? 'on' : 'off', cfg };
}

async function enablePush() {
  if (isIOS && !standalone()) return { state: 'install-first' };
  if (!pushSupported()) return { state: 'unsupported' };
  const st = await pushState();
  if (!st.cfg) return st;
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return { state: perm === 'denied' ? 'denied' : 'off', cfg: st.cfg };
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = b64u(st.cfg.publicKey);
  if (sub && sub.options && sub.options.applicationServerKey) {
    const cur = new Uint8Array(sub.options.applicationServerKey);
    if (cur.length !== key.length || cur.some((v, i) => v !== key[i])) { await sub.unsubscribe().catch(() => {}); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON(), label: deviceLabel() } });
  set('dovi.push.asked', Date.now());
  return { state: 'on', cfg: st.cfg };
}

async function disablePush() {
  try {
    const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe().catch(() => {}); }
  } catch { /* already off */ }
  return { state: 'off' };
}

const STATE_COPY = {
  on: 'On for this device. We will tap you when money moves.',
  off: 'Off for this device.',
  denied: 'Blocked in your browser settings. Allow notifications for dovi.finance there, then come back.',
  unsupported: 'This browser cannot show notifications from DOVI.',
  unavailable: 'Phone notifications are not switched on yet. In-app alerts still work.',
  'install-first': 'On iPhone, add DOVI to your Home Screen first (iOS 16.4 or later), then turn notifications on from the app.',
  'signed-out': 'Sign in to turn on notifications.',
};

const CATS = [['money', 'Money', 'Received, sent, deposits, withdrawals, cash outs.'], ['links', 'Links and invoices', 'Paid invoices and payment requests.'], ['claims', 'Claims and giveaways', 'Opened, claimed, expiring, winners.'], ['news', 'News and live Naira rates', 'Live USD to Naira updates every 4 hours and product news.'], ['security', 'Security', 'New sign-ins, PIN changes, new addresses. Always on.']];
async function openPushSettings() {
  const s = openSheet('<h2 id="pwa-t">Phone notifications</h2>' + art('bell', '') + '<p class="pwa-sub" id="pwa-ps">Checking this device...</p><div class="pwa-rows" id="pwa-pr" hidden><label class="pwa-row"><span><b>Notifications on this device</b><small>Pop-ups on this phone when the app is closed.</small></span><input type="checkbox" role="switch" id="pwa-on"></label><label class="pwa-row"><span><b>Show sender names</b><small>Amounts always show. Turn this on to also show who sent it.</small></span><input type="checkbox" role="switch" id="pwa-amt"></label></div><div class="pwa-rows" id="pwa-cats" hidden><p class="pwa-cap">What to hear about, here and in the app</p>' + CATS.map(([k, t, d]) => '<label class="pwa-row"><span><b>' + t + '</b><small>' + d + '</small></span><input type="checkbox" role="switch" data-cat="' + k + '"' + (k === 'security' ? ' checked disabled' : '') + '></label>').join('') + '</div><div class="pwa-acts"><button class="pwa-btn ghost" type="button" id="pwa-test" hidden>Send a test</button><button class="pwa-btn pwa-primary" type="button" id="pwa-done">Done</button></div>', { label: 'Phone notifications' });
  const $ = (id) => s.el.querySelector('#' + id);
  const paint = (st) => {
    $('pwa-ps').textContent = STATE_COPY[st.state] || '';
    const ready = st.cfg && ['on', 'off'].includes(st.state);
    $('pwa-pr').hidden = !ready; $('pwa-test').hidden = st.state !== 'on';
    if (ready) { $('pwa-on').checked = st.state === 'on'; $('pwa-amt').checked = !!st.cfg.showAmounts; $('pwa-amt').disabled = st.state !== 'on'; }
    if (st.state === 'install-first') { const b = document.createElement('button'); b.className = 'pwa-btn'; b.type = 'button'; b.textContent = 'How to install'; b.addEventListener('click', () => { s.close('x'); openInstall({ manual: true }); }); $('pwa-ps').after(b); }
  };
  paint(await pushState());
  // per-category switches use the same settings as Account, so in-app, toasts and push agree
  api('/api/notification-settings').then((prefs) => {
    const box = $('pwa-cats'); box.hidden = false;
    box.querySelectorAll('[data-cat]').forEach((c) => {
      const k = c.dataset.cat; if (k === 'security') return;
      c.checked = prefs[k] !== false;
      c.addEventListener('change', async () => { c.disabled = true; try { const next = await api('/api/notification-settings', { method: 'POST', body: { ...prefs, [k]: c.checked, tzOffset: -new Date().getTimezoneOffset() } }); Object.assign(prefs, next); } catch { c.checked = !c.checked; } c.disabled = false; });
    });
  }).catch(() => {});
  $('pwa-on').addEventListener('change', async (e) => { e.target.disabled = true; try { paint(e.target.checked ? await enablePush() : await disablePush()); if (e.target.checked) celebrate(); } catch { paint({ state: 'unavailable' }); } e.target.disabled = false; });
  $('pwa-amt').addEventListener('change', async (e) => { try { await api('/api/push/preferences', { method: 'POST', body: { showAmounts: e.target.checked } }); } catch { e.target.checked = !e.target.checked; } });
  $('pwa-test').addEventListener('click', async (e) => { e.target.disabled = true; try { const r = await api('/api/push/test', { method: 'POST', body: {} }); e.target.textContent = r.sent ? 'Sent. Check your notifications' : 'No device reached'; } catch { e.target.textContent = 'Try again in a minute'; } });
  $('pwa-done').addEventListener('click', () => s.close('done'));
}

let pushPromptShown = false;
function promptPushNow() {
  if (pushPromptShown || !pushSupported() || (isIOS && !standalone())) return;
  if (Notification.permission !== 'default' || get('dovi.push.never') || get('dovi.push.asked')) return;
  const sn = Number(get('dovi.push.snooze') || 0); if (sn && Date.now() - sn < SNOOZE_DAYS * DAY) return;
  if (busy()) return;
  pushPromptShown = true;
  pushState().then((st) => {
    if (st.state !== 'off') return;
    const s = openSheet('<h2 id="pwa-t">Turn on DOVI notifications</h2><p class="pwa-sub">Get live Naira rates every 4 hours and instant alerts when money lands or a cash out finishes. Payment amounts stay private on your lock screen.</p>' + art('bell', '') + '<div class="pwa-acts"><button class="pwa-btn pwa-primary" type="button" data-yes>Turn on notifications</button><button class="pwa-btn ghost" type="button" data-later>Not now</button></div><button class="pwa-link" type="button" data-never>Don\'t ask again</button>', { label: 'Notifications', onClose: (w) => { if (w === 'esc' || w === 'backdrop' || w === 'drag') set('dovi.push.snooze', Date.now()); } });
    s.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.hasAttribute('data-yes')) { s.close('yes'); try { const r = await enablePush(); if (r.state === 'on') { celebrate(); toast('Notifications are on', 'You will get live Naira rates and payment alerts on this phone.'); } else toast('Notifications are off', STATE_COPY[r.state] || ''); } catch { toast('Could not turn on notifications', 'Try again from You, Phone notifications.'); } }
      if (b.hasAttribute('data-later')) { set('dovi.push.snooze', Date.now()); s.close('later'); }
      if (b.hasAttribute('data-never')) { set('dovi.push.never', '1'); s.close('never'); }
    });
  });
}

function pushSoftAsk() {
  if (!pushSupported() || (isIOS && !standalone())) return;
  if (Notification.permission !== 'default' || get('dovi.push.never') || get('dovi.push.asked')) return;
  const sn = Number(get('dovi.push.snooze') || 0); if (sn && Date.now() - sn < SNOOZE_DAYS * DAY) return;
  // Right after installing (or inside the installed Home Screen app), prompt on first sign-in so
  // users can enable mobile drawer notifications in one tap.
  if (standalone() || get('dovi.install.done')) {
    setTimeout(promptPushNow, 1500);
    return;
  }
  if (Number(get('dovi.app.sessions') || 0) < 2) return;
  let screens = 0;
  const maybe = () => { if (screens >= 2) promptPushNow(); };
  addEventListener('hashchange', () => { screens++; setTimeout(maybe, 1500); });
  document.addEventListener('dovi:notification', () => { screens = Math.max(screens, 2); setTimeout(maybe, 2500); });
}

let signedInDone = false;
function onSignedIn() {
  if (signedInDone) return; signedInDone = true;
  set('dovi.app.sessions', Number(get('dovi.app.sessions') || 0) + 1);
  pushSoftAsk();
  // Silently auto-subscribe whenever OS notification permission is already granted
  if (pushSupported() && Notification.permission === 'granted') pushState().then((st) => { if (st.state === 'off') enablePush().catch(() => {}); }).catch(() => {});
}
document.addEventListener('dovi:signed-in', onSignedIn);

/* ---------- boot ---------- */
const api_ = { openInstall, openPushSettings, enablePush, disablePush, pushState, installable, standalone, celebrate };
window.dovi = Object.assign(window.dovi || {}, { pwa: api_ });

function boot() {
  injectInstallEntries();
  mountStandaloneChrome();
  registerSW();
  if (document.querySelector('#bell:not([hidden])')) onSignedIn(); // the app finished signing in before this module ran
  if (location.hash === '#install') { history.replaceState(null, '', location.pathname + location.search); setTimeout(() => openInstall({ manual: true }), 400); }
  else scheduleAutoPrompt();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
