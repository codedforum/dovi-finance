export function particles(el, n = 16) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    p.className = 'pt';
    p.style.setProperty('--x', (Math.random() * 100).toFixed(1) + '%');
    p.style.setProperty('--s', (3 + Math.random() * 5).toFixed(1) + 'px');
    p.style.setProperty('--d', (7 + Math.random() * 9).toFixed(1) + 's');
    p.style.setProperty('--l', (-Math.random() * 14).toFixed(1) + 's');
    p.style.setProperty('--c', ['#24e47d', '#ffe59b', '#ded5ff', '#cde9ff'][i % 4]);
    el.appendChild(p);
  }
}

export function countUp(el, to, fmt, ms = 700) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !isFinite(to)) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  const step = (t) => { const k = Math.min(1, (t - t0) / ms); el.textContent = fmt(to * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

export function confetti(n = 42) {
  if (typeof document === 'undefined' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const host = document.createElement('div');
  host.className = 'cf-layer';
  host.setAttribute('aria-hidden', 'true');
  const colors = ['#24e47d', '#5cf0a0', '#ffe59b', '#f3f1e9', '#8fdcb2', '#0c6f45'];
  for (let i = 0; i < n; i++) {
    const p = document.createElement('i');
    p.className = 'cf-p';
    const x = 10 + Math.random() * 80;
    const dx = (Math.random() - 0.5) * 180;
    const dy = 220 + Math.random() * 260;
    const rot = (Math.random() - 0.5) * 720;
    const dur = 0.9 + Math.random() * 0.7;
    const delay = Math.random() * 0.16;
    p.style.cssText = 'left:' + x.toFixed(1) + '%;background:' + colors[i % colors.length]
      + ';--dx:' + dx.toFixed(0) + 'px;--dy:' + dy.toFixed(0) + 'px;--rot:' + rot.toFixed(0)
      + 'deg;animation-duration:' + dur.toFixed(2) + 's;animation-delay:' + delay.toFixed(2) + 's';
    host.appendChild(p);
  }
  document.body.appendChild(host);
  setTimeout(() => host.remove(), 1900);
}
