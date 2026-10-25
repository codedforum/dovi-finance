'use strict';
// Layout audit at phone and desktop widths against the dev server. Run: DOVI_ENV=dev node tools/dev-server.js, then node tools/audit.cjs
const puppeteer = require(process.env.PUPPETEER || '~/sd-check/node_modules/puppeteer-core');
const fs = require('node:fs');
const BASE = process.env.BASE || 'http://localhost:3399';
const OUT = process.env.SHOTS || '/tmp/dovi-audit';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VPS = { phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, small: { width: 360, height: 640, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desktop: { width: 1280, height: 860, deviceScaleFactor: 1 } };
const problems = [];

async function inspect(page, name, vp) {
  const r = await page.evaluate(() => {
    const out = { overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1, clipped: [], small: [], broken: [], noname: 0 };
    document.querySelectorAll('body *').forEach((el) => {
      const cs = getComputedStyle(el); if (cs.display === 'none' || cs.visibility === 'hidden') return;
      const r = el.getBoundingClientRect(); if (!r.width || !r.height) return;
      if (r.right > innerWidth + 2 && r.left < innerWidth && !el.closest('.sheet-back,.toasts,.aurora,.stage,.hero,.enginestage,.claimhero,.pfp,.burst,.fxp,.phone,.frame,.chip-float')) out.clipped.push(el.tagName + '.' + String(el.className).slice(0, 30));
      if (['A', 'BUTTON'].includes(el.tagName) && (r.height < 32 || r.width < 32) && !el.closest('.mobile-bar') && !el.classList.contains('sr') && cs.position !== 'absolute') out.small.push((el.innerText || el.getAttribute('aria-label') || el.className || '').trim().slice(0, 24) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
      if (el.tagName === 'IMG' && el.complete && el.naturalWidth === 0) out.broken.push(el.getAttribute('src'));
    });
    document.querySelectorAll('button,a,input').forEach((el) => { if (!(el.innerText || el.textContent || '').trim() && !el.getAttribute('aria-label') && !el.getAttribute('title') && !el.labels?.length && el.type !== 'hidden' && !el.closest('.sr') && !(el.querySelector && el.querySelector('img[alt]'))) out.noname++; });
    out.clipped = [...new Set(out.clipped)].slice(0, 6); out.small = [...new Set(out.small)].slice(0, 6); out.broken = [...new Set(out.broken)].slice(0, 4);
    return out;
  });
  const tag = name + ' @' + vp;
  if (r.overflowX) problems.push(tag + ': horizontal overflow');
  if (r.clipped.length) problems.push(tag + ': clipped ' + r.clipped.join(', '));
  if (r.small.length) problems.push(tag + ': small targets ' + r.small.join(' | '));
  if (r.broken.length) problems.push(tag + ': broken images ' + r.broken.join(', '));
  if (r.noname) problems.push(tag + ': ' + r.noname + ' controls without a name');
}

(async () => {
  const browser = await puppeteer.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: 'new', args: ['--no-sandbox'] });
  for (const [vpName, vp] of Object.entries(VPS)) {
    const ctx = await browser.createBrowserContext(); const page = await ctx.newPage(); await page.setViewport(vp);
    page.on('console', (m) => { if (m.type() === 'error' && !/fonts\.g/.test(m.text())) problems.push('console @' + vpName + ': ' + m.text().slice(0, 100)); });
    page.on('pageerror', (e) => problems.push('pageerror @' + vpName + ': ' + e.message));
    const shot = async (name, full = false) => { await sleep(900); await inspect(page, name, vpName); await page.screenshot({ path: OUT + '/' + vpName + '-' + name + '.png', fullPage: full }); };
    for (const [n, path] of [['landing', '/'], ['help', '/help'], ['terms', '/terms'], ['privacy', '/privacy']]) { await page.goto(BASE + path, { waitUntil: 'networkidle2' }); await page.evaluate(() => document.querySelectorAll('.reveal').forEach((e) => e.classList.add('in'))); await shot(n, true); }
    await page.goto(BASE + '/app', { waitUntil: 'networkidle2' }); await shot('welcome');
    await page.evaluate(async () => { await fetch('/api/dev/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: 'email:aud@x.com', label: 'Audit' }) }); });
    await page.goto(BASE + '/app', { waitUntil: 'networkidle2' }); await sleep(900); await shot('home', true);
    for (const t of ['send', 'activity', 'agent']) { await page.click('.tab[data-t="' + t + '"]'); await shot(t); }
    await page.click('#me'); await sleep(1300); await shot('account-sheet'); await page.keyboard.press('Escape'); await sleep(300);
    await page.goto(BASE + '/app#account', { waitUntil: 'networkidle2' }); await sleep(1200); await shot('dashboard', true);
    await page.click('.tab[data-t="send"]'); await sleep(300);
    await page.type('#to', '@amara'); await sleep(1200); await page.type('#am', '8'); await page.type('#nt', 'for lunch and the long walk home');
    await shot('send-filled');
    await page.click('#sf button[type=submit]'); await sleep(1500); await shot('review-modal');
    if (!(await page.$('#go'))) { await page.screenshot({ path: OUT + '/' + vpName + '-DEBUG.png' }); problems.push('review modal did not open @' + vpName + ': ' + (await page.evaluate(() => (document.querySelector('#msg') || {}).textContent))); await ctx.close(); continue; }
    await page.click('#go'); await sleep(500); await shot('progress-or-success'); await sleep(4500); await shot('success-modal');
    const link = await page.evaluate(() => (document.querySelector('#lk') || {}).textContent);
    if (link) { const cp = await ctx.newPage(); await cp.setViewport(vp); await cp.goto(link, { waitUntil: 'networkidle2' }); await sleep(900); await inspect(cp, 'claim', vpName); await cp.screenshot({ path: OUT + '/' + vpName + '-claim.png', fullPage: true }); await cp.goto(BASE + '/c/zzzzzzzz', { waitUntil: 'networkidle2' }); await sleep(700); await inspect(cp, 'claim-invalid', vpName); await cp.screenshot({ path: OUT + '/' + vpName + '-claim-invalid.png' }); }
    await ctx.close();
  }
  await browser.close();
  console.log(problems.length ? problems.join('\n') : 'no problems found');
  console.log('screens in ' + OUT);
})().catch((e) => { console.error('AUDIT ERROR', e.message); process.exit(1); });
