const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const RE = /^(\$?)(\d[\d,]*)$/;
const seen = new Set();
const pend = new Map();
const byId = (id) => document.getElementById(id);

function countUp(el, raw) {
  if (!el || raw == null) return;
  const s = String(raw), m = RE.exec(s);
  if (!m || calm) { el.textContent = s; return; }
  const pre = m[1], target = Number(m[2].replace(/,/g, ''));
  if (!Number.isFinite(target) || target <= 0) { el.textContent = s; return; }
  const t0 = performance.now();
  el.textContent = pre + '0';
  const step = (now) => {
    const p = Math.min(1, (now - t0) / 900);
    el.textContent = pre + Math.round(target * (1 - Math.pow(1 - p, 3))).toLocaleString('en-US');
    if (p < 1) requestAnimationFrame(step); else el.textContent = s;
  };
  requestAnimationFrame(step);
}

function applyStats(pairs) {
  if (!Array.isArray(pairs)) return;
  for (const p of pairs) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const [id, raw] = p, el = byId(id);
    if (!el) continue;
    const text = raw == null ? '' : String(raw);
    if (calm || !RE.test(text) || seen.has(id)) countUp(el, text);
    else { pend.set(id, text); el.textContent = text.startsWith('$') ? '$0' : '0'; }
  }
}
window.__doviStats = applyStats;

function watchStats(root, ids) {
  if (!root) return;
  const flush = () => {
    for (const id of ids) {
      seen.add(id);
      if (pend.has(id)) { const v = pend.get(id); pend.delete(id); countUp(byId(id), v); }
    }
  };
  const r = root.getBoundingClientRect();
  if (calm || !('IntersectionObserver' in window) || (r.top < innerHeight && r.bottom > 0)) { flush(); return; }
  const io = new IntersectionObserver((es) => {
    if (es.some((e) => e.isIntersecting)) { io.disconnect(); flush(); }
  }, { threshold: 0.15 });
  io.observe(root);
}

function setIll(root, prep) {
  for (const s of root.querySelectorAll(prep ? '.ill .s' : '.ill .s[data-ill-len]')) {
    if (!prep) { s.style.strokeDasharray = s.style.strokeDashoffset = ''; delete s.dataset.illLen; continue; }
    if (typeof s.getTotalLength !== 'function') continue;
    try {
      const len = Math.ceil(s.getTotalLength());
      if (len > 0 && Number.isFinite(len)) s.style.strokeDasharray = s.style.strokeDashoffset = s.dataset.illLen = String(len);
    } catch {}
  }
}

function initReveals() {
  if (calm || !('IntersectionObserver' in window)) return;
  const els = [...document.querySelectorAll('.sec-head,article.step,article.feat,.metrics-strip .metric,.faq-list details,.end-cta-box h2')];
  if (!els.length) return;
  const vh = innerHeight || 800, obs = [];
  for (const el of els) {
    el.classList.add('m-rev');
    if (el.getBoundingClientRect().top < vh * 0.94) el.classList.add('is-in', 'm-done');
    else { setIll(el, true); obs.push(el); }
  }
  document.documentElement.classList.add('js-motion');
  if (!obs.length) return;
  const io = new IntersectionObserver((es) => {
    const groups = new Map();
    for (const e of es) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const p = e.target.parentElement || document.body;
      if (!groups.has(p)) groups.set(p, []);
      groups.get(p).push(e.target);
    }
    for (const g of groups.values()) g.forEach((el, i) => {
      const d = Math.min(i, 5) * 70;
      if (d) el.style.setProperty('--m-d', d + 'ms');
      el.classList.add('is-in');
      const settle = () => {
        if (!el.classList.contains('m-done')) { el.classList.add('m-done'); el.style.removeProperty('--m-d'); }
      };
      el.addEventListener('transitionend', (ev) => {
        if (ev.target === el && ev.propertyName === 'transform') settle();
      }, { once: true });
      setTimeout(settle, d + 580);
      setTimeout(() => setIll(el, false), d + 740);
    });
  }, { threshold: 0.08, rootMargin: '0px 0px -24px 0px' });
  for (const el of obs) io.observe(el);
}

watchStats(document.querySelector('.hero-telemetry'), ['ht-sent', 'ht-vol', 'ht-blk']);
watchStats(byId('metrics-strip'), ['st-sent', 'st-handles', 'st-claimed', 'st-returned']);
if (window.__doviStatsQueue) { const q = window.__doviStatsQueue; delete window.__doviStatsQueue; applyStats(q); }
initReveals();
