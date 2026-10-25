'use strict';
// Load-time measurement. node tools/perf.cjs [baseUrl]. Cold load then warm reload per page, on a throttled mobile profile and on desktop.
const puppeteer = require(process.env.PUPPETEER || '~/sd-check/node_modules/puppeteer-core');
const BASE = (process.argv[2] || 'https://dovi.corvoedge.xyz').replace(/\/$/, '');
const PAGES = ['/', '/app', '/help', '/c/zzzzzzzz'];
const PROFILES = {
  'phone 4G': { vp: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, net: { offline: false, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (4 * 1024 * 1024) / 8, latency: 170 }, cpu: 4 },
  'desktop': { vp: { width: 1280, height: 860, deviceScaleFactor: 1 }, net: null, cpu: 1 },
};
const kb = (n) => (n / 1024).toFixed(0) + 'KB';

async function measure(page, url) {
  await page.evaluateOnNewDocument(() => {
    window.__m = { lcp: 0, cls: 0 };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: 'layout-shift', buffered: true });
  });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await new Promise((r) => setTimeout(r, 1200));
  return page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0];
    const fcp = (performance.getEntriesByName('first-contentful-paint')[0] || {}).startTime || 0;
    const res = performance.getEntriesByType('resource').map((r) => ({ n: r.name.replace(location.origin, '').slice(0, 60), t: r.transferSize, b: r.encodedBodySize, d: Math.round(r.duration), c: r.transferSize === 0 && r.encodedBodySize > 0 }));
    return { ttfb: Math.round(n.responseStart), dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd), fcp: Math.round(fcp), lcp: Math.round(window.__m.lcp), cls: +window.__m.cls.toFixed(3), reqs: res.length, bytes: res.reduce((a, r) => a + r.t, 0), top: res.sort((a, b) => b.t - a.t).slice(0, 5), uncached: res.filter((r) => !r.c && r.t > 0).length, cachedHits: res.filter((r) => r.c).length };
  });
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: 'new', args: ['--no-sandbox'] });
  for (const [pname, p] of Object.entries(PROFILES)) {
    console.log('\n=== ' + pname + ' ===');
    for (const path of PAGES) {
      const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport(p.vp);
      const cdp = await page.createCDPSession();
      if (p.net) await cdp.send('Network.emulateNetworkConditions', p.net);
      if (p.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: p.cpu });
      await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: false });
      const cold = await measure(page, BASE + path);
      const warm = await measure(page, BASE + path);
      const line = (k, m) => k + ' ttfb ' + m.ttfb + 'ms fcp ' + m.fcp + 'ms lcp ' + m.lcp + 'ms load ' + m.load + 'ms cls ' + m.cls + ' reqs ' + m.reqs + ' xfer ' + kb(m.bytes) + ' (fresh ' + m.uncached + ', cache hits ' + m.cachedHits + ')';
      console.log(path.padEnd(12) + line('COLD', cold)); console.log(' '.repeat(12) + line('WARM', warm));
      if (process.env.TOP) console.log('   heaviest cold:', cold.top.map((r) => r.n + ' ' + kb(r.t)).join(' | '));
      await ctx.close();
    }
  }
  await browser.close();
})().catch((e) => { console.error('PERF ERROR', e.message); process.exit(1); });
