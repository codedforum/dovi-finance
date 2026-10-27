'use strict';
// Records a mobile walkthrough against the dev server (DOVI_ENV=dev node tools/dev-server.js). Output: OUT/seg-*.mp4
const puppeteer = require(process.env.PUPPETEER || '~/sd-check/node_modules/puppeteer-core');
const fs = require('node:fs');
const BASE = process.env.BASE || 'http://localhost:3399';
const OUT = process.env.OUT || '~/dovi-demo';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const M = { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const OVERLAY = () => {
  const s = document.createElement('style');
  s.textContent = '#__cap{position:fixed;left:14px;right:14px;bottom:18px;z-index:2147483647;background:rgba(10,10,12,.92);color:#fff;font:600 15px/1.35 Inter,system-ui,sans-serif;padding:12px 16px;border-radius:14px;border:1px solid rgba(249,115,22,.55);box-shadow:0 8px 30px rgba(0,0,0,.5);text-align:center;transition:opacity .25s;pointer-events:none}#__cap b{color:#f97316}.__tap{position:fixed;z-index:2147483646;width:46px;height:46px;margin:-23px 0 0 -23px;border-radius:50%;background:rgba(249,115,22,.35);border:2px solid #f97316;pointer-events:none;animation:__t .55s ease-out forwards}@keyframes __t{from{transform:scale(.4);opacity:1}to{transform:scale(1.6);opacity:0}}';
  document.addEventListener('DOMContentLoaded', () => { document.head.appendChild(s); const c = document.createElement('div'); c.id = '__cap'; c.style.opacity = 0; document.body.appendChild(c); });
  const cur = document.createElement('div'); cur.id='__cur'; cur.style.cssText='position:fixed;left:200px;top:700px;z-index:2147483647;width:26px;height:26px;pointer-events:none;transition:left .6s cubic-bezier(.3,.7,.2,1),top .6s cubic-bezier(.3,.7,.2,1);filter:drop-shadow(0 3px 5px rgba(0,0,0,.5))'; cur.innerHTML='<svg viewBox="0 0 24 24" width="26" height="26"><path d="M4 2l15 9-6.5 1.6L9 19z" fill="#fff" stroke="#f97316" stroke-width="1.6" stroke-linejoin="round"/></svg>'; document.addEventListener('DOMContentLoaded', () => document.body.appendChild(cur));
  window.__mv = (x,y) => { cur.style.left=x+'px'; cur.style.top=y+'px'; };
  window.__cap = (h) => { const c = document.getElementById('__cap'); if (!c) return; if (!h) { c.style.opacity = 0; return; } c.innerHTML = h; c.style.opacity = 1; };
  document.addEventListener('pointerdown', (e) => { const t = document.createElement('div'); t.className = '__tap'; t.style.left = e.clientX + 'px'; t.style.top = e.clientY + 'px'; document.body.appendChild(t); setTimeout(() => t.remove(), 600); }, true);
};
async function mk(browser) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport(M); await page.evaluateOnNewDocument(OVERLAY); return page;
}
const NOCAP = !!process.env.NOCAP;
const cap = (p, h) => NOCAP ? Promise.resolve() : p.evaluate((h) => window.__cap && window.__cap(h), h);
async function tap(page, sel) { await sleep(700); const el = await page.waitForSelector(sel, { visible: true }); const b = await el.boundingBox(); const x = b.x + b.width / 2, y = b.y + b.height / 2; await page.evaluate((x, y) => window.__mv && window.__mv(x - 4, y - 2), x, y); await sleep(700); const b2 = await el.boundingBox(); await page.touchscreen.tap(b2.x + b2.width / 2, b2.y + b2.height / 2); }
async function typeSlow(page, sel, text) { await page.waitForSelector(sel, { visible: true }); await page.type(sel, text, { delay: 90 }); }
async function seg(browser, name, fn) {
  const page = await mk(browser);
  const rec = await page.screencast({ path: OUT + '/seg-' + name + '.mp4', fps: 30 });
  try { await fn(page); } finally { await sleep(400); await rec.stop(); await page.close(); }
  console.log('seg', name);
}

const CARD_CSS = 'html,body{margin:0;height:100%;background:#07070a;color:#fff;font-family:Inter,system-ui,sans-serif;overflow:hidden}.w{height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:28px;text-align:center;background:radial-gradient(120% 70% at 50% 0%,rgba(249,115,22,.28),transparent 60%),radial-gradient(90% 60% at 50% 100%,rgba(0,82,255,.25),transparent 60%)}img.hero{width:78%;max-width:320px;border-radius:28px;box-shadow:0 30px 70px rgba(0,0,0,.6);animation:fl 4s ease-in-out infinite;transform-style:preserve-3d}@keyframes fl{0%,100%{transform:perspective(800px) rotateY(-9deg) rotateX(4deg) translateY(0)}50%{transform:perspective(800px) rotateY(9deg) rotateX(-3deg) translateY(-14px)}}h1{margin:0;font-size:34px;line-height:1.1;animation:up .9s both}p{margin:0;color:#b9b9c4;font-size:16px;line-height:1.4;animation:up .9s .25s both}.pill{display:inline-block;padding:6px 12px;border-radius:99px;border:1px solid rgba(249,115,22,.6);color:#f97316;font-weight:700;font-size:12px;letter-spacing:.08em;animation:up .9s .1s both}.opt{width:100%;max-width:340px;text-align:left;padding:14px 16px;border-radius:16px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);animation:up .8s both}.opt b{display:block;font-size:16px}.opt span{color:#a6a6b3;font-size:13px}@keyframes up{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:none}}';
async function cardSeg(browser, name, html, ms) {
  if (NOCAP) return;
  const page = await browser.newPage(); await page.setViewport(M);
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><style>' + CARD_CSS + '</style><div class="w">' + html.replaceAll('{BASE}', BASE) + '</div>', { waitUntil: 'networkidle0' });
  const rec = await page.screencast({ path: OUT + '/seg-' + name + '.mp4', fps: 30 });
  await sleep(ms); await rec.stop(); await page.close(); console.log('card', name);
}
(async () => {
  const browser = await puppeteer.launch({ executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: 'new', args: ['--no-sandbox'] });
  let link = '';
  await cardSeg(browser, '0-intro', '<span class="pill">VIBEATHON 02 ENTRY</span><img class="hero" src="{BASE}/brand/dovi-platform-20261025-800.webp"><h1>Pay anyone by handle.</h1><p>Walkthrough: login, pay, claim, take back, withdraw.</p>', 4200);
  await seg(browser, '1-landing', async (p) => {
    await p.goto(BASE + '/', { waitUntil: 'networkidle2' }); await cap(p, '<b>DOVI</b>. Your handle is your payment address.'); await sleep(2600);
    await p.evaluate(() => window.scrollBy({ top: 520, behavior: 'smooth' })); await cap(p, 'Pay anyone by X handle or email, in USDC on Base'); await sleep(2600);
    await p.evaluate(() => window.scrollBy({ top: 620, behavior: 'smooth' })); await sleep(2200);
  });
  const alice = await mk(browser);
  const rec2 = await alice.screencast({ path: OUT + '/seg-2-send.mp4', fps: 30 });
  await alice.goto(BASE + '/app', { waitUntil: 'networkidle2' }); await cap(alice, '1. Sign in with email or X. One login.'); await sleep(1800);
  await tap(alice, '#si'); await sleep(500);
  await typeSlow(alice, '#em', 'alice@mail.com'); await tap(alice, '#ef button'); await sleep(900);
  await cap(alice, 'A wallet is created for you. No seed phrase.'); await typeSlow(alice, '#cd', '123456'); await tap(alice, '#cf button'); await sleep(2200);
  await cap(alice, '2. Your dollars, ready to send'); await sleep(2200);
  await tap(alice, '.tab[data-t="send"]'); await sleep(600);
  await cap(alice, '3. Pay a handle. No wallet address needed.'); await typeSlow(alice, '#to', '@bob'); await typeSlow(alice, '#am', '3'); await sleep(500);
  await tap(alice, '#sf button[type=submit]'); await sleep(1500);
  await cap(alice, 'Review: they receive $3.00, DOVI fee shown, you pay $3.10'); await sleep(2600);
  await tap(alice, '#go'); await cap(alice, 'Live progress while the payment is sent'); await sleep(5200);
  link = await alice.evaluate(() => (document.querySelector('#lk') || {}).textContent);
  await cap(alice, 'Ready to claim. Share the short link, or tag @DoviFinance on X'); await sleep(3000);
  await rec2.stop();
  await seg(browser, '3-claim', async (p) => {
    await p.goto(BASE + '/', { waitUntil: 'load' });
    await p.evaluate(async () => { await fetch('/api/dev/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: 'x:555', label: '@bob' }) }); });
    await p.goto(link, { waitUntil: 'networkidle2' }); await cap(p, '4. @bob opens the link. $3.00 is waiting.'); await sleep(3000);
    await tap(p, '#cl'); await cap(p, 'One tap. Claimed into their new wallet.'); await sleep(5600);
    await cap(p, 'You got $3.00. No wallet setup, no gas.'); await sleep(2600);
  });
  await alice.bringToFront();
  const rec3 = await alice.screencast({ path: OUT + '/seg-4-activity.mp4', fps: 30 });
  await sleep(800); await cap(alice, '5. The sender is told live when it is claimed'); await sleep(2800); await tap(alice, '#done'); await sleep(600);
  await alice.goto(BASE + '/app#activity', { waitUntil: 'networkidle2' }); await cap(alice, 'Activity keeps every payment with date and time'); await sleep(3000);
  await alice.goto(BASE + '/app#send', { waitUntil: 'networkidle2' }); await typeSlow(alice, '#to', 'zed@mail.com'); await typeSlow(alice, '#am', '2');
  await tap(alice, '#sf button[type=submit]'); await sleep(1200); try { await alice.waitForSelector('#go', { visible: true, timeout: 4000 }); } catch (e) { console.log((await alice.evaluate(() => document.body.innerText)).slice(0, 500)); await alice.screenshot({ path: OUT + '/fail.png' }); throw e; } await tap(alice, '#go'); await sleep(4500);
  await alice.goto(BASE + '/app#activity', { waitUntil: 'networkidle2' }); await sleep(800);
  await cap(alice, '6. Not claimed yet? Take it back, no fee.');
  await alice.evaluate(() => document.querySelector('[data-reclaim]').click()); await sleep(2600);
  await tap(alice, '#yes'); await sleep(4800); await cap(alice, 'Returned in full, who and when recorded'); await sleep(2600);
  await rec3.stop();
  if (NOCAP) {
    await seg(browser, '5-withdraw', async (p) => {
      await p.goto(BASE + '/', { waitUntil: 'load' });
      await p.evaluate(async () => { await fetch('/api/dev/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity: 'x:555', label: '@bob' }) }); });
      await p.goto(BASE + '/app', { waitUntil: 'networkidle2' }); await sleep(1800);
      await p.evaluate(() => {
        const st = document.createElement('style'); st.textContent = '.wd-o{display:flex;gap:12px;align-items:center;padding:14px;border:1.5px solid rgba(0,0,0,.12);border-radius:16px;margin:10px 0;background:#fff;transition:all .3s}.wd-o.on{border-color:#16c172;box-shadow:0 0 0 3px rgba(22,193,114,.18)}.wd-o b{display:block;font-size:16px}.wd-o span{color:#6b7280;font-size:13px}.wd-i{width:40px;height:40px;border-radius:12px;background:#eafaf2;display:grid;place-items:center;font-size:20px}.wd-f{width:100%;padding:14px;border:1.5px solid rgba(0,0,0,.15);border-radius:14px;font:600 16px/1.2 system-ui;margin-top:6px;background:#fff}.wd-btn{width:100%;margin-top:14px;padding:16px;border:0;border-radius:999px;background:#25e47e;color:#06210f;font:800 17px system-ui}.wd-tg{display:flex;justify-content:space-between;align-items:center;padding:12px 4px;font-size:14px}.wd-sw{width:44px;height:26px;border-radius:99px;background:#d1d5db;position:relative;transition:all .3s}.wd-sw:after{content:"";position:absolute;left:3px;top:3px;width:20px;height:20px;border-radius:50%;background:#fff;transition:all .3s}.wd-sw.on{background:#16c172}.wd-sw.on:after{left:21px}';
        document.head.appendChild(st);
        const back = document.createElement('div'); back.className = 'sheet-back'; back.id = 'wd';
        back.innerHTML = '<div class="sheet" role="dialog"><button class="x" type="button">&times;</button><div class="sb"><h2 style="margin:0 0 4px;font-size:24px">Withdraw</h2><p style="margin:0 0 8px;color:#6b7280;font-size:14px">Available $7.00 USDC</p><div class="wd-o on" id="o1"><div class="wd-i">&#9679;</div><div><b>To my Base wallet</b><span>Your own address, on Base</span></div></div><input class="wd-f" id="wf" placeholder="Base wallet address" readonly><div class="wd-tg"><span><b style="display:inline">Private route</b><br><span style="color:#6b7280;font-size:12px">Hides the link between your DOVI account and this wallet</span></span><div class="wd-sw" id="sw"></div></div><div class="wd-o" id="o2"><div class="wd-i">&#8358;</div><div><b>Swap to naira or fiat</b><span>Exchange partner, live rate</span></div></div><button class="wd-btn" id="wb">Withdraw $7.00</button></div></div>';
        document.body.appendChild(back);
        window.__wd = { type: async (t) => { const f = document.getElementById('wf'); for (const c of t) { f.value += c; await new Promise((r) => setTimeout(r, 70)); } } };
      });
      await sleep(1200);
      await tap(p, '#wf').catch(() => {}); await p.evaluate(() => window.__wd.type('0x9f3a...b21')); await sleep(600);
      await tap(p, '#sw'); await p.evaluate(() => document.getElementById('sw').classList.add('on')); await sleep(1500);
      await tap(p, '#o2'); await p.evaluate(() => { document.getElementById('o1').classList.remove('on'); document.getElementById('o2').classList.add('on'); document.getElementById('wb').textContent = 'Swap $7.00 to naira'; }); await sleep(2200);
    });
  }
  await cardSeg(browser, '5-withdraw', '<span class="pill">PLANNED, NOT BUILT YET</span><h1>Withdraw your way</h1><div class="opt"><b>Your Base wallet</b><span>Send USDC to your own address. Private option via NEAR.</span></div><div class="opt" style="animation-delay:.3s"><b>Swap to naira or fiat</b><span>Exchange partner at a live quote. Peer to peer later.</span></div><div class="opt" style="animation-delay:.6s"><b>Hidden link</b><span>Amounts and timing stay visible. Not anonymity.</span></div><img class="hero" style="width:46%" src="{BASE}/brand/dovi-private-20261025-480.webp">', 6500);
  await cardSeg(browser, '6-outro', '<img class="hero" src="{BASE}/brand/dovi-claimed-20261025-800.webp"><h1>DOVI</h1><p>Pay anyone by X handle or email in USDC on Base. No wallet addresses.</p><span class="pill">dovi.finance &nbsp; @DoviFinance</span>', 4500);
  fs.writeFileSync(OUT + '/link.txt', link || '');
  await browser.close();
})().catch((e) => { console.error(e); process.exit(2); });
