const KEY = 'dovi.cookie-notice';
const seen = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
const remember = () => { try { localStorage.setItem(KEY, '1'); } catch { /* storage blocked, the notice shows again next visit */ } };

function loadPosthog(key, host) {
  if (!key || !host || window.__doviPhInit) return;
  window.__doviPhInit = true;
  const assets = host.replace('.i.posthog.com', '-assets.i.posthog.com');
  const stub = window.posthog = window.posthog || [];
  if (!stub.__SV) {
    stub._i = stub._i || [];
    stub.init = function (k, opts, name) {
      function addMethod(target, fn) {
        const parts = fn.split('.');
        let t = target;
        if (parts.length === 2) { t = target[parts[0]]; fn = parts[1]; }
        t[fn] = function () { t.push([fn].concat([].slice.call(arguments, 0))); };
      }
      const target = name && name !== 'posthog' ? (stub[name] = []) : stub;
      target._i = target._i || [];
      target.people = target.people || [];
      target.toString = function (noStub) {
        let s = 'posthog';
        if (name && name !== 'posthog') s += '.' + name;
        if (!noStub) s += ' (stub)';
        return s;
      };
      target.people.toString = function () { return target.toString(1) + '.people (stub)'; };
      const methods = 'init capture register register_once register_for_session unregister opt_out_capturing has_opted_out_capturing opt_in_capturing reset isFeatureEnabled getFeatureFlag getFeatureFlagPayload reloadFeatureFlags group identify setPersonProperties setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags resetGroups onFeatureFlags addFeatureFlagsHandler onSessionId getSurveys getActiveMatchingSurveys renderSurvey canRenderSurvey getNextSurveyStep'.split(' ');
      for (let i = 0; i < methods.length; i++) addMethod(target, methods[i]);
      stub._i.push([k, opts, name]);
    };
    stub.__SV = 1;
    const s = document.createElement('script');
    s.type = 'text/javascript';
    s.async = true;
    s.src = assets + '/static/array.js';
    const first = document.getElementsByTagName('script')[0];
    if (first && first.parentNode) first.parentNode.insertBefore(s, first); else document.head.appendChild(s);
  }
  stub.init(key, {
    api_host: host,
    autocapture: true,
    capture_pageview: true,
    capture_pageleave: true,
    disable_session_recording: true,
    respect_dnt: true,
  });
  window.addEventListener('hashchange', () => {
    if (window.posthog && typeof window.posthog.capture === 'function') window.posthog.capture('$pageview');
  });
}

function initAnalytics() {
  fetch('/api/status', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      const ph = s && s.analytics && s.analytics.posthogKey ? s.analytics : null;
      if (!ph) return;
      const p = document.querySelector('#cookie-notice p');
      if (p) p.innerHTML = 'DOVI uses essential cookies to keep you signed in and PostHog product analytics to improve the app. No ads. <a href="/cookies">Cookie policy</a>';
      loadPosthog(ph.posthogKey, ph.posthogHost || 'https://us.i.posthog.com');
    })
    .catch(() => {});
}

function mount() {
  initAnalytics();
  if (seen() || document.getElementById('cookie-notice')) return;
  const st = document.createElement('style');
  st.textContent = '#cookie-notice{position:fixed;left:16px;bottom:16px;z-index:50;width:min(340px,calc(100vw - 32px));background:#07130f;color:#f3f1e9;border:1px solid rgba(255,255,255,.18);border-radius:16px;padding:8px 10px 8px 12px;display:flex;gap:10px;align-items:center;flex-wrap:nowrap;font-size:13px;animation:cn-in .25s ease-out;box-shadow:0 18px 50px rgba(5,25,16,.35);font:500 12.5px/1.35 Inter,system-ui,sans-serif}'
    + '#cookie-notice p{margin:0;flex:1 1 auto;min-width:0}@keyframes cn-in{from{opacity:0;transform:translateY(8px)}}@media (prefers-reduced-motion:reduce){#cookie-notice{animation:none}}#cookie-notice a{color:#5cf0a0;text-decoration:underline}'
    + '#cookie-notice button{background:#24e47d;color:#07130f;border:0;border-radius:99px;padding:6px 16px;min-height:40px;font:800 13px Inter,system-ui,sans-serif;cursor:pointer}'
    + '#cookie-notice a:focus-visible,#cookie-notice button:focus-visible{outline:3px solid #ffe59b;outline-offset:2px}'
    + 'body.has-tabs #cookie-notice{bottom:84px}body:has(.ask-dock) #cookie-notice{top:68px;bottom:auto}@media (max-width:480px){#cookie-notice{left:12px;width:calc(100vw - 24px)}}';
  document.head.appendChild(st);
  const n = document.createElement('div');
  n.id = 'cookie-notice'; n.setAttribute('role', 'region'); n.setAttribute('aria-label', 'Cookie notice');
  n.innerHTML = '<p>DOVI only uses the cookies it needs to work, such as keeping you signed in. No ads, no analytics, no tracking. <a href="/cookies">Cookie policy</a></p><button type="button">OK</button>';
  const close = () => { clearTimeout(timer); remember(); n.remove(); document.body.classList.remove('has-notice'); };
  const timer = setTimeout(close, 30000);
  n.querySelector('button').addEventListener('click', close);
  n.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(n); document.body.classList.add('has-notice');
  if (document.querySelector('.tabs,.tabbar,nav.tab')) document.body.classList.add('has-tabs');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
